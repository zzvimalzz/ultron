'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const HOUR = 3600000;
const DAY = 24 * HOUR;
const CLAUDE_MODELS = ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5', 'claude-sonnet-5', 'claude-opus-5',
  'claude-fable-5-2', 'claude-sonnet-4-5', 'claude-opus-4-1', 'claude-haiku-4-5'];

function seeded(seed) {
  let s = seed >>> 0;
  return () => (s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32;
}

const iso = t => new Date(t).toISOString();
const jsonl = lines => lines.map(l => JSON.stringify(l)).join('\n') + '\n';

function claudeTurn({ sessionId, cwd, t, model, id, input = 10, cacheWrite = 100, cacheRead = 1000, output = 50, entrypoint = 'cli' }) {
  const usage = { input_tokens: input, cache_creation_input_tokens: cacheWrite, cache_read_input_tokens: cacheRead, output_tokens: output };
  return [
    { type: 'user', sessionId, cwd, entrypoint, timestamp: iso(t - 2000) },
    { type: 'assistant', sessionId, cwd, entrypoint, timestamp: iso(t), message: { id, model, usage } },
  ];
}

// A turn is one reply; `at` puts each at a time of its own, else they follow `start` a minute apart.
function codexRollout({ sessionId, cwd, start, turns, at, model = 'gpt-6-luna', originator = 'codex_cli_rs' }) {
  const lines = [
    { timestamp: iso(start), type: 'session_meta', payload: { id: sessionId, cwd, originator } },
    { timestamp: iso(start), type: 'turn_context', payload: { model, cwd } },
  ];
  const total = { input_tokens: 0, cached_input_tokens: 0, cache_write_input_tokens: 0, output_tokens: 0 };
  turns.forEach((turn, i) => {
    total.input_tokens += turn.input;
    total.cached_input_tokens += turn.cached;
    total.output_tokens += turn.output;
    const t = at ? at[i] : start + (i + 1) * 60000;
    lines.push({ timestamp: iso(t), ordinal: lines.length, type: 'response_item', payload: { type: 'message' } });
    lines.push({ timestamp: iso(t), ordinal: lines.length, type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { ...total } } } });
  });
  return lines;
}

// A synthetic home with `days` of Claude and Codex activity ending at `now`.
function writeFixtureHome(home, { days = 30, now = Date.now(), seed = 7, projects = 24 } = {}) {
  const rand = seeded(seed);
  for (let d = 0; d < days; d++) {
    if (rand() < 0.25) continue;
    const dayStart = now - (d + 1) * DAY;
    const project = `project-${String(Math.floor(rand() * projects)).padStart(2, '0')}`;
    const cwd = path.join(home, 'work', project);
    const sessionId = `claude-${d}`;
    const lines = [];
    const turns = 3 + Math.floor(rand() * 20);
    for (let i = 0; i < turns; i++) {
      const t = dayStart + 9 * HOUR + Math.floor(rand() * 12 * HOUR);
      lines.push(...claudeTurn({ sessionId, cwd, t, model: CLAUDE_MODELS[(d + i) % CLAUDE_MODELS.length], id: `msg-${d}-${i}`, output: 20 + Math.floor(rand() * 400) }));
    }
    lines.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    const dir = path.join(home, '.claude', 'projects', project.replace(/[^a-z0-9]/gi, '-'));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${sessionId}.jsonl`), jsonl(lines));

    if (d % 3 === 0) {
      const day = new Date(dayStart);
      const dir2 = path.join(home, '.codex', 'sessions', String(day.getFullYear()), String(day.getMonth() + 1).padStart(2, '0'), String(day.getDate()).padStart(2, '0'));
      fs.mkdirSync(dir2, { recursive: true });
      const rollout = codexRollout({
        sessionId: `codex-${d}`, cwd, start: dayStart + 14 * HOUR,
        turns: Array.from({ length: 4 }, () => ({ input: 5000, cached: 4000, output: 300 })),
      });
      fs.writeFileSync(path.join(dir2, `rollout-codex-${d}.jsonl.zst`), zlib.zstdCompressSync(Buffer.from(jsonl(rollout))));
    }
  }
  return home;
}

// Finished jobs of one asking chat to one account: a plan with a question, its implementation (still to merge) and a review in
// one delegate session, and a parallel job in another. The transcripts of the asker and of both delegate sessions give tokens.
function writeDelegationFixture(home, { from, to, folder = path.join(home, 'work', 'shop'), now = Date.now() }) {
  const dir = path.join(home, '.ultron', 'delegations');
  fs.mkdirSync(dir, { recursive: true });
  const at = minutes => now - (30 - minutes) * 60000;
  const transcripts = path.join(home, '.claude', 'projects', 'delegation');
  fs.mkdirSync(transcripts, { recursive: true });
  const asked = [3, 8, 11].flatMap(minute => claudeTurn({ sessionId: 'asker', cwd: folder, t: at(minute), model: 'claude-opus-5-5', id: `asker-${minute}` }));
  fs.writeFileSync(path.join(transcripts, 'asker.jsonl'), jsonl(asked));
  // The delegate is ChatGPT, so its two sessions are Codex rollouts.
  const day = new Date(now);
  const sessions = path.join(home, '.codex', 'sessions', String(day.getFullYear()), String(day.getMonth() + 1).padStart(2, '0'), String(day.getDate()).padStart(2, '0'));
  fs.mkdirSync(sessions, { recursive: true });
  for (const [sessionId, minutes] of Object.entries({ 'session-main': [3, 8, 11], 'session-side': [9, 10] })) {
    const rollout = codexRollout({ sessionId, cwd: folder, start: at(minutes[0]) - 1000, at: minutes.map(at), turns: minutes.map(() => ({ input: 5000, cached: 4000, output: 300 })) });
    fs.writeFileSync(path.join(sessions, `rollout-${sessionId}.jsonl`), jsonl(rollout));
  }
  const job = (id, kind, title, start, end, extra, thread) => fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({
    id, createdAt: at(start), startedAt: at(start), endedAt: at(end), runs: [[at(start), at(end)]], from: { agent: from, session: 'asker' }, to, kind, title, folder,
    model: '', effort: '', cacheKey: '', picked: '', group: '', seat: 0, after: [], budget: 0, notBefore: 0, fresh: false, parallel: false, state: 'done',
    askerSession: 'asker', error: '', result: 'Done.', resultFile: '', question: null, told: true, stop: false, hold: false, approval: null, notified: true,
    thread: thread.map(([minute, who, type, text]) => ({ t: at(minute), from: who, type, text })), ...extra,
  }));
  job('d-100001', 'plan', 'Plan the shop pages', 0, 6, { sessionId: 'session-main' }, [
    [0, 'caller', 'brief', 'Plan the shop pages'], [1, 'delegate', 'question', 'Which colours?'], [2, 'user', 'answer', 'Cream and brown'], [6, 'delegate', 'result', 'Three pages, in this order.'],
  ]);
  job('d-100002', 'implement', 'Build the shop pages', 7, 9, {
    sessionId: 'session-main', after: ['d-100001'], continues: 'd-100001', worktree: folder, commit: 'fixture', branch: 'ultron/fixture', target: 'main',
  }, [
    [7, 'caller', 'brief', 'Build the shop pages'], [9, 'delegate', 'result', 'Built three pages.'],
  ]);
  job('d-100003', 'review', 'Review the pages against the plan', 10, 12, { sessionId: 'session-main', after: ['d-100002'] }, [
    [10, 'caller', 'brief', 'Review the pages against the plan'], [12, 'delegate', 'result', 'Verdict: OK'],
  ]);
  // Long enough to need a second page of conversation.
  const checks = Array.from({ length: 30 }, (_, i) => [9 + i / 30, 'delegate', 'result', `Checked page ${i + 1}.`]);
  job('d-100004', 'plan', 'Plan the opening hours', 8, 11, { sessionId: 'session-side', parallel: true }, [
    [8, 'caller', 'brief', 'Plan the opening hours'], ...checks, [11, 'delegate', 'result', 'In the footer.'],
  ]);
}

module.exports = { claudeTurn, codexRollout, jsonl, writeFixtureHome, writeDelegationFixture, HOUR, DAY };
