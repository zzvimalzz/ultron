'use strict';
// Keeps the memory vault tidy: after a session ends it asks a chosen account's CLI to write the session up, and once a week it
// reviews the whole vault. The model only returns operations; memory.js applies them, so it never writes files itself.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { CLIS, spawnCli, which, cliEnv, killTree } = require('../hub/cli');
const memory = require('../hub/memory');
const { HUB_DIR, appendEvent, readJson, readText, writeJson } = require('../hub/files');
const { log, timed } = require('../hub/log');
const { condense } = require('./usage/transcript');

const STATE_FILE = path.join(HUB_DIR, 'curator.json');
const TICK_MS = 60 * 1000;
const IDLE_MS = 15 * 60 * 1000;
const DAY_MS = 24 * 3600 * 1000;
const WEEK_MS = 7 * DAY_MS;
// A run that fails is tried again after a while, a few times, before it counts as done.
const RETRY_MS = 30 * 60 * 1000;
const MAX_TRIES = 3;
const RUN_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_RUNS_PER_DAY = 10;
const MIN_TURNS = 3;
const INBOX_LIMIT = 10;
const WEEKLY_CAP = 30000;

// One headless run per provider: no tools, no MCP servers, nothing saved to the CLI's own history.
const HEADLESS = {
  claude: model => ({
    args: ['-p', '--output-format', 'json', ...(model ? ['--model', model] : []), '--tools', '', '--strict-mcp-config', '--no-session-persistence', '--permission-prompts', 'none'],
    answer: ({ stdout }) => {
      const reply = JSON.parse(stdout);
      if (reply.is_error) throw new Error(reply.result || 'The run failed');
      return reply.result;
    },
  }),
  chatgpt: model => {
    const out = path.join(os.tmpdir(), `ultron-curator-${process.pid}-${Date.now()}.txt`);
    return {
      args: ['exec', ...(model ? ['-m', model] : []), '-s', 'read-only', '--skip-git-repo-check', '--ephemeral', '-o', out, '-'],
      answer: () => { try { return fs.readFileSync(out, 'utf8'); } finally { fs.rmSync(out, { force: true }); } },
    };
  },
};

const INSTRUCTION = 'Return only a JSON array of operations in a json code block: '
  + '{op:"remember", kind, title, text, project?, topic?}, {op:"update", file, text}, {op:"forget", file}. '
  + `kind is one of ${memory.KINDS.join(', ')}; ${memory.NEEDS_TITLE.join(', ')} need a title; a profile needs a topic, one of ${memory.PROFILE_TOPICS.join(', ')}. `;

const SESSION_TASK = `${INSTRUCTION}Record one session entry (kind "session") and, if the session has a project folder, the updated project state (kind "project-state"). `
  + 'Add facts about the user only as kind "fact" or "profile". Never include secrets.';

const WEEKLY_TASK = `${INSTRUCTION}Merge duplicates, replace stale facts with update, archive obsolete notes with forget, `
  + 'and turn contradictions into {op:"remember", kind:"inbox", text:"Question: …"}. Bump "Last reviewed" in MEMORY.md and INDEX.md through update. Never include secrets.';

const VALID = {
  remember: o => typeof o.kind === 'string' && typeof o.text === 'string',
  update: o => typeof o.file === 'string' && typeof o.text === 'string',
  forget: o => typeof o.file === 'string',
};

// Accepts a fenced json block or bare JSON, without its malformed operations; null when there is no list in it.
function parseOperations(reply) {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(reply || '');
  let list;
  try { list = JSON.parse((fenced ? fenced[1] : reply).trim()); } catch { return null; }
  return Array.isArray(list) ? list.filter(o => o && VALID[o.op]?.(o)) : null;
}

// `cwd` is the folder of the session written up: what it says about a project goes to that folder's project.
function apply(vault, operations, source, cwd) {
  const project = memory.projectFor(vault, cwd)?.slug;
  const applied = [];
  for (const o of operations) {
    try {
      if (o.op === 'remember') memory.remember(vault, { ...o, cwd, project: project || o.project }, source);
      else if (o.op === 'update') memory.update(vault, o.file, o.text, source);
      else memory.forget(vault, o.file);
      applied.push(o);
    } catch (err) {
      log('curator.skip', { op: o.op, ok: false }, err);
    }
  }
  return applied;
}

function runModel(account, model, prompt) {
  return new Promise((resolve, reject) => {
    const exe = which(CLIS[account.provider].command);
    if (!exe) return reject(new Error('CLI not installed'));
    const { args, answer } = HEADLESS[account.provider](model);
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ultron-curator-'));
    const child = spawnCli(exe, args, { env: cliEnv(account), cwd, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    let stdout = '';
    let timedOut = false;
    // Something the CLI started can outlive it and hold its output open, so the output is closed here for the run to end.
    const timer = setTimeout(() => {
      timedOut = child.exitCode === null;
      if (timedOut) killTree(child.pid);
      child.stdout.destroy();
    }, RUN_TIMEOUT_MS);
    const done = finish => {
      clearTimeout(timer);
      fs.rm(cwd, { recursive: true, force: true, maxRetries: 3 }, () => {});
      try { resolve(finish()); } catch (err) { reject(err); }
    };
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.once('error', err => done(() => { throw err; }));
    child.once('close', () => done(() => {
      if (timedOut) throw new Error('Timed out');
      return answer({ stdout });
    }));
    child.stdin.on('error', () => {});
    child.stdin.end(prompt);
  });
}

const read = (vault, file) => readText(path.join(vault, file));

function sessionPrompt(vault, session, transcript) {
  const project = memory.projectFor(vault, session.cwd);
  return [read(vault, 'PROTOCOL.md'), read(vault, 'MEMORY.md'), project ? read(vault, `projects/${project.slug}/state.md`) : '',
    `Session folder: ${memory.isWorkFolder(session.cwd) ? session.cwd : 'none'}\n\n${transcript}`, SESSION_TASK].join('\n\n---\n\n');
}

function weeklyPrompt(vault) {
  const projects = memory.mdFiles(vault, 'projects').filter(f => f.endsWith('/state.md')).map(f => `${f}\n${read(vault, f)}`);
  const parts = ['INDEX.md', 'MEMORY.md', ...memory.mdFiles(vault, 'profile'), ...memory.mdFiles(vault, 'inbox').filter(f => !f.endsWith('README.md'))].map(f => `# ${f}\n${read(vault, f)}`);
  return [[...parts, ...projects].join('\n\n---\n\n').slice(0, WEEKLY_CAP), WEEKLY_TASK].join('\n\n---\n\n');
}

const dayKey = () => new Date().toDateString();

// `eligible(id)` says whether an account may be used now; `onChange` tells the UI that memory moved.
function createCurator({ store, usage, accounts, eligible, vault, onChange }) {
  let busy = false;

  const state = () => ({ tries: {}, retryAt: 0, ...readJson(STATE_FILE, { done: {}, lastWeekly: 0, day: '', runs: 0 }) });

  async function run(account, model, prompt, title, cwd) {
    const operations = parseOperations(await runModel(account, model, prompt));
    if (!operations) throw new Error("The reply wasn't a list of operations");
    const applied = apply(vault(), operations, `Ultron curator (${model || 'default model'})`, cwd);
    if (applied.length) appendEvent({ type: 'memory', action: 'curated', title, from: { agent: account.id, provider: account.provider } });
    onChange();
    return { operations: operations.length, applied: applied.length };
  }

  async function curateSession(account, model, session, saved) {
    const { text, turns } = await condense(session.file, session.provider);
    if (turns < MIN_TURNS) return;
    saved.runs++;
    return run(account, model, sessionPrompt(vault(), session, text), memory.projectFor(vault(), session.cwd)?.slug || path.basename(session.cwd || 'sessions'), session.cwd);
  }

  async function tick() {
    const { memory: settings } = store.get();
    const account = settings.tidy && store.get().accounts.find(a => a.id === settings.curator.account);
    if (busy || !account || !eligible(account.id) || !memory.isVault(vault())) return;
    const saved = state();
    if (saved.day !== dayKey()) Object.assign(saved, { day: dayKey(), runs: 0 });
    const now = Date.now();
    if (saved.runs >= MAX_RUNS_PER_DAY || now < saved.retryAt) return;
    const due = usage.sessions(accounts(), WEEK_MS).find(s => !s.parent && !s.delegation && now - s.lastActivity > IDLE_MS && saved.done[s.id] !== s.lastActivity);
    // A full inbox brings the review forward, but what the review leaves in it doesn't start another the same day.
    const sinceWeekly = now - saved.lastWeekly;
    const weekly = sinceWeekly > WEEK_MS || (sinceWeekly > DAY_MS && memory.pending(vault()).inbox.length >= INBOX_LIMIT);
    if (!due && !weekly) return;
    busy = true;
    const task = due ? due.id : 'weekly';
    let settled = true;
    const entry = { account: account.id, provider: account.provider, kind: due ? 'session' : 'weekly' };
    try {
      await timed('curator.run', entry, async () => {
        if (due) {
          Object.assign(entry, await curateSession(account, settings.curator.model, due, saved));
          return;
        }
        saved.runs++;
        Object.assign(entry, await run(account, settings.curator.model, weeklyPrompt(vault()), 'vault'));
      });
    } catch {
      // The log has the failure.
      saved.tries[task] = (saved.tries[task] || 0) + 1;
      saved.retryAt = now + RETRY_MS;
      settled = saved.tries[task] >= MAX_TRIES;
    } finally {
      busy = false;
      if (settled) {
        delete saved.tries[task];
        if (due) saved.done[due.id] = due.lastActivity; else saved.lastWeekly = now;
      }
      writeJson(STATE_FILE, saved);
    }
  }

  return { start: () => setInterval(tick, TICK_MS), tick };
}

module.exports = { createCurator, parseOperations };
