'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { emptyRecord, readLines } = require('../src/main/usage/parsers');
const { createScanner } = require('../src/main/usage/scan');
const { createHistory } = require('../src/main/usage/history');
const { aggregate, createRhythm, prettyModel } = require('../src/main/usage/aggregate');
const { linkCallers, linkSpawned } = require('../src/main/usage');
const { claudeTurn, codexRollout, jsonl, writeFixtureHome, HOUR, DAY } = require('./fixtures');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ultron-test-'));
const noContext = { sessionOwner: new Map(), firstLaunch: {} };
const claudeAccount = { id: 'claude-a', provider: 'claude' };
const chatgptAccount = { id: 'chatgpt-a', provider: 'chatgpt' };

test('claude: streamed blocks with the same message id count once', () => {
  const t = Date.now();
  const turn = claudeTurn({ sessionId: 's', cwd: 'x', t, model: 'claude-opus-5-5', id: 'm1' });
  const rec = readLines(emptyRecord(), 'claude', jsonl([...turn, turn[1]]));
  assert.equal(rec.msgs.length, 2);
  const totals = aggregate({ f: { ...rec, provider: 'claude' } }, noContext, [claudeAccount], { range: '24h' }, t + 1000).totals;
  assert.equal(totals.messages, 1);
  assert.equal(totals.total, 10 + 100 + 1000 + 50);
});

test('codex: usage is the delta between cumulative totals', () => {
  const start = Date.now() - HOUR;
  const lines = codexRollout({ sessionId: 'c', cwd: 'x', start, turns: [{ input: 1000, cached: 800, output: 50 }, { input: 2000, cached: 1500, output: 70 }] });
  lines.push(lines[lines.length - 1]);
  const rec = readLines(emptyRecord(), 'chatgpt', jsonl(lines));
  assert.equal(rec.msgs.length, 2);
  const [first, second] = rec.msgs;
  assert.deepEqual(first.slice(2, 6), [200, 0, 800, 50]);
  assert.deepEqual(second.slice(2, 6), [500, 0, 1500, 70]);
  assert.equal(first[1], 'gpt-6-luna');
});

test('codex: wrapped hub output identifies the chat that started a delegation', () => {
  const reply = JSON.stringify({ content: [{ type: 'text', text: 'Started d-123abc: Plan by Claude' }] });
  const rec = readLines(emptyRecord(), 'chatgpt', jsonl([{
    timestamp: '2026-01-01T00:00:00.000Z',
    type: 'response_item',
    payload: { type: 'custom_tool_call_output', output: [{ type: 'input_text', text: 'Script completed' }, { type: 'input_text', text: reply }] },
  }]));
  assert.deepEqual(rec.delegatedJobs, ['d-123abc']);
});

test('claude: recent actions, title and turn end are read from the transcript', () => {
  const t = Date.parse('2026-01-05T10:00:00Z');
  const assistant = (offset, content, stop) => ({ type: 'assistant', sessionId: 's', cwd: 'x', timestamp: new Date(t + offset).toISOString(), message: { id: `m${offset}`, content, stop_reason: stop } });
  const lines = [
    { type: 'ai-title', aiTitle: 'Fix the parser', sessionId: 's' },
    assistant(0, [{ type: 'tool_use', name: 'Read', input: { file_path: 'C:\\repo\\src\\parse.js' } }], 'tool_use'),
    assistant(1000, [{ type: 'tool_use', name: 'Bash', input: { command: 'npm test\nmore', description: 'Run the tests' } }], 'tool_use'),
  ];
  const rec = readLines(emptyRecord(), 'claude', jsonl(lines));
  assert.equal(rec.title, 'Fix the parser');
  assert.equal(rec.ended, false);
  assert.deepEqual(rec.acts.map(a => a.slice(1)), [['Read', 'C:\\repo\\src\\parse.js'], ['Bash', 'Run the tests']]);
  readLines(rec, 'claude', jsonl([assistant(2000, [{ type: 'text', text: 'All tests pass.\nDetails follow.' }], 'end_turn')]));
  assert.equal(rec.ended, true);
  assert.deepEqual(rec.acts[rec.acts.length - 1].slice(1), ['', 'All tests pass.']);
  readLines(rec, 'claude', jsonl(Array.from({ length: 8 }, (_, i) => assistant(3000 + i, [{ type: 'tool_use', name: 'Grep', input: { pattern: `p${i}` } }], 'tool_use'))));
  assert.equal(rec.acts.length, 6);
  assert.equal(rec.acts[5][2], 'p7');
});

test('a claude command that runs or resumes codex is linked to that codex session', () => {
  const t = Date.parse('2026-01-05T10:00:00Z');
  const thread = 'f'.repeat(36);
  const bash = (offset, command) => ({ type: 'assistant', sessionId: 's', cwd: 'x', timestamp: new Date(t + offset).toISOString(), message: { id: `m${offset}`, content: [{ type: 'tool_use', name: 'Bash', input: { command, description: 'Make an image' } }] } });
  const rec = readLines(emptyRecord(), 'claude', jsonl([
    bash(0, "cd site\ncodex exec -s workspace-write - <<'EOF'"),
    bash(1000, 'codex --version && cat codex-exec.md'),
    bash(600000, `timeout 60 codex exec resume ${thread} -`),
  ]));
  assert.deepEqual(rec.codexCalls, [[t, ''], [t + 600000, thread]]);

  const codex = (id, started, entrypoint = 'codex_exec', sessionId = id) => ({ id, provider: 'chatgpt', entrypoint, sessionId, started, codexCalls: [] });
  const linked = linkCallers([
    { id: 'claude', provider: 'claude', codexCalls: rec.codexCalls },
    codex('fresh', t + 4000),
    codex('resumed', t - HOUR, 'Codex Desktop', thread),
    codex('too-late', t + 5 * 60000),
    codex('typed', t + 4000, 'codex_cli_rs'),
  ]);
  assert.deepEqual(linked.map(s => s.caller), [undefined, 'claude', 'claude', null, null]);
});

test('a session another one started is linked through the desktop session record', () => {
  const t = Date.parse('2026-01-05T10:00:00Z');
  const local = `local_${'a'.repeat(8)}-0000-0000-0000-${'b'.repeat(12)}`;
  const reply = text => ({ type: 'user', timestamp: new Date(t).toISOString(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x', content: [{ type: 'text', text }] }] } });
  const rec = readLines(emptyRecord(), 'claude', jsonl([
    reply(`Started session "Build the thing" (session_id: ${local}, name: build). It runs on its own.`),
    reply(`Started session "Build the thing" (session_id: ${local}, name: build). It runs on its own.`),
    reply('Proposed "Later" (task_id: task_1). The user sees a card.'),
  ]));
  assert.deepEqual(rec.spawned, [local]);

  const linked = linkSpawned([
    { id: 'parent', spawned: rec.spawned },
    { id: 'child', spawned: [] },
    { id: 'other', spawned: [] },
  ], new Map([[local, ['child-old', 'child']]]));
  assert.deepEqual(linked.map(s => s.spawnedBy), [null, 'parent', null]);
  assert.ok(linked.every(s => !('spawned' in s)));
});

test('codex: tool calls inside exec, patches and task completion become actions', () => {
  const start = Date.parse('2026-01-05T10:00:00Z');
  const item = (offset, payload, type = 'response_item') => ({ timestamp: new Date(start + offset).toISOString(), type, payload });
  const lines = [
    item(0, { type: 'task_started' }, 'event_msg'),
    item(1000, { type: 'custom_tool_call', name: 'exec', input: 'const r = await tools.exec_command({cmd:"rg -n \\"todo\\" src"});' }),
    item(2000, { type: 'custom_tool_call', name: 'apply_patch', input: '*** Begin Patch\n*** Update File: src/app.js\n@@' }),
    item(3000, { type: 'function_call', name: 'shell', arguments: JSON.stringify({ command: ['npm', 'test'] }) }),
    item(4000, { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Done.' }] }),
  ];
  const rec = readLines(emptyRecord(), 'chatgpt', jsonl(lines));
  assert.equal(rec.ended, false);
  assert.deepEqual(rec.acts.map(a => a.slice(1)), [['exec_command', 'rg -n "todo" src'], ['apply_patch', 'src/app.js'], ['shell', 'npm test'], ['', 'Done.']]);
  readLines(rec, 'chatgpt', jsonl([item(5000, { type: 'task_complete' }, 'event_msg')]));
  assert.equal(rec.ended, true);
});

test('scanner reads appended lines only and waits for a complete line', async () => {
  const dir = tmp();
  const file = path.join(dir, 'p', 's.jsonl');
  fs.mkdirSync(path.dirname(file));
  const t = Date.now();
  fs.writeFileSync(file, jsonl(claudeTurn({ sessionId: 's', cwd: 'x', t, model: 'claude-opus-5-5', id: 'a' })));
  const scanner = createScanner(path.join(dir, 'cache.json'));
  const sources = [{ provider: 'claude', root: dir, account: null }];
  assert.equal(await scanner.refresh(sources), true);
  const second = jsonl(claudeTurn({ sessionId: 's', cwd: 'x', t: t + 1000, model: 'claude-opus-5-5', id: 'b' }));
  fs.appendFileSync(file, second.slice(0, 40));
  await scanner.refresh(sources);
  assert.equal(scanner.records()[file].msgs.length, 1);
  fs.appendFileSync(file, second.slice(40));
  await scanner.refresh(sources);
  assert.deepEqual(scanner.records()[file].msgs.map(m => m[6]), ['a', 'b']);
  assert.equal(await scanner.refresh(sources), false);
});

test('ranges pick hourly, daily and weekly buckets and keep rhythm sizes fixed', async () => {
  const home = writeFixtureHome(tmp(), { days: 700 });
  const scanner = createScanner(path.join(home, 'cache.json'));
  await scanner.refresh([
    { provider: 'claude', root: path.join(home, '.claude', 'projects'), account: null },
    { provider: 'chatgpt', root: path.join(home, '.codex', 'sessions'), account: null },
  ]);
  const accounts = [claudeAccount, chatgptAccount];
  const run = range => aggregate(scanner.records(), noContext, accounts, { range });
  const day = run('24h');
  assert.equal(day.timeline.unit, 'hour');
  assert.ok(day.timeline.buckets.length >= 24 && day.timeline.buckets.length <= 25);
  assert.equal(run('90d').timeline.unit, 'day');
  const all = run('all');
  assert.equal(all.timeline.unit, 'week');
  assert.ok(all.totals.messages > 1000);
  assert.ok(all.perAccount['chatgpt-a'].total > 0, 'codex sessions belong to the ChatGPT account');
  assert.equal(all.rhythm.week.length, 7);
  assert.equal(all.rhythm.days.length, run('7d').rhythm.days.length);
  assert.ok(all.projects.length > 8);
});

test('an account with its own CLI home owns its transcripts', () => {
  const rec = { ...emptyRecord(), provider: 'claude', account: 'claude-b', msgs: [[Date.now(), 'claude-opus-5-5', 1, 0, 0, 1, 'x']] };
  const stats = aggregate({ f: rec }, noContext, [claudeAccount, { id: 'claude-b', provider: 'claude' }], { range: '7d' });
  assert.equal(stats.perAccount['claude-b'].total, 2);
});

test('usage from a deleted transcript is kept, once, across restarts', async () => {
  const dir = tmp();
  const root = path.join(dir, 'projects');
  const file = path.join(root, 'p', 's.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const t = Date.now() - HOUR;
  const text = jsonl(claudeTurn({ sessionId: 's', cwd: 'x', t, model: 'claude-opus-5-5', id: 'a' }));
  fs.writeFileSync(file, text);
  const open = () => {
    const history = createHistory(path.join(dir, 'history.json'));
    const scanner = createScanner(path.join(dir, 'cache.json'), (lost, present) => history.settle(lost, present, () => claudeAccount.id));
    const total = async () => {
      await scanner.refresh([{ provider: 'claude', root, account: null }]);
      return aggregate({ ...history.records(), ...scanner.records() }, noContext, [claudeAccount], { range: 'all' }).totals;
    };
    return { history, total };
  };
  const before = await open().total();
  fs.rmSync(file);
  const after = open();
  assert.deepEqual(await after.total(), before);
  assert.equal(after.history.records()[file].account, claudeAccount.id);
  assert.deepEqual(await open().total(), before);

  fs.writeFileSync(`${file}.zst`, require('zlib').zstdCompressSync(Buffer.from(text)));
  const restored = open();
  assert.deepEqual(await restored.total(), before);
  assert.deepEqual(restored.history.records(), {});
});

test('model names read naturally', () => {
  assert.equal(prettyModel('claude-opus-5-5'), 'Opus 5.5');
  assert.equal(prettyModel('claude-3-5-sonnet-20241022'), 'Sonnet 3.5');
  assert.equal(prettyModel('gpt-6-luna'), 'GPT-6 Luna');
  assert.equal(prettyModel('something-else'), 'something-else');
});

test('fixture timestamps stay inside the requested window', () => {
  const now = Date.now();
  const home = writeFixtureHome(tmp(), { days: 3, now });
  const file = fs.readdirSync(path.join(home, '.claude', 'projects'), { recursive: true }).find(f => f.endsWith('.jsonl'));
  const rec = readLines(emptyRecord(), 'claude', fs.readFileSync(path.join(home, '.claude', 'projects', file), 'utf8'));
  assert.ok(rec.msgs.every(m => m[0] > now - 4 * DAY && m[0] < now));
});

test('opening a skill is kept for both agents, but not editing a project\'s skill file', () => {
  const claude = readLines(emptyRecord(), 'claude', jsonl([{ type: 'assistant', timestamp: '2026-01-01T00:00:00.000Z', message: { id: 'm', content: [{ type: 'tool_use', name: 'Skill', input: { skill: 'kiss' } }] } }]));
  assert.deepStrictEqual(Object.keys(claude.skills), ['kiss']);
  const call = input => ({ timestamp: '2026-01-01T00:00:00.000Z', type: 'response_item', payload: { type: 'custom_tool_call', name: 'exec', input } });
  const codex = readLines(emptyRecord(), 'chatgpt', jsonl([
    call('cat C:\\agent\\.codex\\skills\\repo-structure\\SKILL.md'),
    call('cat /agent/.ultron/homes/acct-9/skills/kiss/SKILL.md'),
    call('cat src/hub/skills/other/SKILL.md'),
  ]));
  assert.deepStrictEqual(Object.keys(codex.skills).sort(), ['kiss', 'repo-structure']);
});

test('the weekly rhythm counts every day of the week across a clock change', () => {
  const zone = process.env.TZ;
  process.env.TZ = 'America/New_York';
  try {
    // Clocks went back on 1 November, so six days before this midnight is not a midnight.
    const now = new Date(2026, 10, 4, 15).getTime();
    const { rhythm, add } = createRhythm(now);
    for (let back = 0; back < 7; back++) add(new Date(2026, 10, 4 - back, 10).getTime());
    assert.deepStrictEqual(rhythm.week.map(hours => hours[10]), [1, 1, 1, 1, 1, 1, 1]);
    assert.equal(new Date(rhythm.weekStart).getHours(), 0);
  } finally {
    if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone;
  }
});
