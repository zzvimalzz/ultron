'use strict';
// Runs delegations: the job one account asked another for. The hub writes the request, this starts the target account's own CLI
// headless in the job's folder, and the answer goes back into the record. A follow-up, or a resume after a pause, resumes the
// same session. The delegate gets the hub in job mode, whose one tool (ask) puts a question in the record and waits.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { CLIS, spawnCli, which, cliEnv, killTree, signedIn } = require('../hub/cli');
const { SERVER } = require('./agents');
const store = require('../hub/delegations');
const { log } = require('../hub/log');
const { isFolder } = require('./folders');
const { needsOwnHome } = require('./limits');
const worktree = require('./worktree');

const TICK_MS = 1500;
const MAX_RUNNING = 3;
const RUN_TIMEOUT_MS = 40 * 60 * 1000;
// An ask waits this long for its answer, so the CLI must allow a tool call that long.
const TOOL_WAIT_MS = store.ANSWER_WAIT_MS + 60 * 1000;
const HUB = 'ultron-hub';
// The hub in job mode. Both CLIs get it from here, not from the user's config, so it is always this build's hub with ask only.
const hubEntry = (provider, id) => ({ command: process.execPath, args: [SERVER, provider], env: { ELECTRON_RUN_AS_NODE: '1', ULTRON_DELEGATION: id } });
// Codex takes the same entry as config overrides (JSON strings are valid TOML), and its exec mode needs ask approved up front.
function codexHub(id) {
  const { command, args, env } = hubEntry('chatgpt', id);
  const settings = { command, args, ...Object.fromEntries(Object.entries(env).map(([name, value]) => [`env.${name}`, value])), tool_timeout_sec: TOOL_WAIT_MS / 1000, 'tools.ask.approval_mode': 'approve' };
  return Object.entries(settings).flatMap(([name, value]) => ['-c', `mcp_servers.${HUB}.${name}=${JSON.stringify(value)}`]);
}
const SHOWN = 100;
// A finished job's caller has this long to collect it before the user is told; records older than NOTICE_MS are history.
const PICKUP_MS = 8 * 1000;
const NOTICE_MS = 60 * 60 * 1000;
const bashOf = cmds => cmds.flatMap(cmd => [`Bash(${cmd})`, `Bash(${cmd} *)`]);
const GIT_READS = bashOf(['git log', 'git diff', 'git show', 'git status', 'git ls-files']);
// A job that writes may edit inside its own folder (the rules are relative to it) and run the project's tests, but never commit:
// Ultron does that, outside the sandbox.
const WRITES = ['Edit(./**)', 'Write(./**)', ...bashOf(['npm test', 'npm run'])];
const IMAGES = /\.(png|jpe?g|webp|gif)$/i;
const MAX_IMAGE_BYTES = 12 * 1024 * 1024;

// Jobs read unless their kind writes: Claude may use search tools and read-only git commands, Codex runs in a read-only sandbox.
// The hub it sees is in job mode (ask only), so a delegate can't delegate again. Prompts go through stdin; the answer is Claude's
// JSON result or the file Codex writes.
const HEADLESS = {
  claude: {
    env: { MCP_TOOL_TIMEOUT: String(TOOL_WAIT_MS) },
    mcpConfig: id => ({ mcpServers: { [HUB]: hubEntry('claude', id) } }),
    args: ({ sessionId, resume, mcpFile, write }) => ['-p', '--output-format', 'json', resume ? '--resume' : '--session-id', sessionId,
      '--tools', write ? 'Read,Grep,Glob,Edit,Write,Bash' : 'Read,Grep,Glob,Bash',
      '--allowedTools', ['Read', 'Grep', 'Glob', ...GIT_READS, ...(write ? WRITES : []), `mcp__${HUB}__ask`].join(' '), '--permission-mode', 'dontAsk',
      '--mcp-config', mcpFile, '--strict-mcp-config', '--setting-sources', 'project', '--disable-slash-commands'],
    answer: ({ stdout }) => {
      const reply = JSON.parse(stdout);
      if (reply.is_error) throw new Error(reply.result || 'The job failed');
      return reply.result;
    },
  },
  chatgpt: {
    args: ({ id, sessionId, resume, out, write }) => ['exec', ...(resume ? ['resume'] : []), '--json', '-o', out, '--skip-git-repo-check',
      '-c', `sandbox_mode=${write ? 'workspace-write' : 'read-only'}`, ...codexHub(id), ...(resume ? [sessionId] : [])],
    answer: ({ out }) => fs.readFileSync(out, 'utf8'),
    // Codex names its session in the first line of its JSON output.
    sessionFrom: stdout => /"thread_id":"([0-9a-f-]{36})"/.exec(stdout)?.[1],
  },
};

const firstLine = text => String(text || '').trim().split('\n')[0].slice(0, 160);

// What a finished job that wrote leaves for the caller to find: the commit on its branch, or the images it saved.
function keep(record) {
  if (record.kind === 'implement') {
    const { commit, changes } = worktree.commit(record);
    if (!commit) {
      worktree.discard(record);
      return { note: 'It made no changes.', fields: { merged: 'discarded' } };
    }
    return { note: `Changes: ${changes}, on branch ${record.branch} (git diff ${record.base.slice(0, 8)}..${record.branch}). The user merges it in Ultron.`, fields: { commit, changes } };
  }
  if (record.kind === 'generate') {
    const files = fs.readdirSync(record.workdir).filter(name => IMAGES.test(name)).map(name => path.join(record.workdir, name));
    if (!files.length) throw new Error('No image was saved');
    return { note: `Saved:\n${files.join('\n')}`, fields: { files } };
  }
  return {};
}

// `accounts()` is the config's account list, `sessionsOf()` the sessions seen, `tokensOf(ids)` the tokens each has used,
// `ranWith(ids)` the model and effort each ran with (the transcript knows what a default turned out to be),
// `onChange` tells the window and `notify(title, body)` the user. `isAllowed(record)` and `remember(record)` are the standing
// approvals for jobs that change files.
function createDelegate({ accounts, sessionsOf, tokensOf, ranWith = () => ({}), onChange, notify, isAllowed, remember }) {
  const running = new Map();
  const accountOf = id => accounts().find(a => a.id === id);
  const nameOf = id => accountOf(id)?.name || 'An agent';
  const finish = (id, change) => { store.update(id, change); onChange(); };

  function leftover(id, needsCommit = false) {
    const record = store.get(id);
    if (!record?.worktree || record.merged || !store.FINISHED.includes(record.state) || (needsCommit && !record.commit)) throw new Error('Nothing is left to merge or discard');
    return record;
  }

  function launch(record) {
    const account = accountOf(record.to);
    const cli = account && CLIS[account.provider];
    const fail = error => finish(record.id, () => ({ state: 'failed', error, endedAt: Date.now() }));
    if (!account || !signedIn(account) || needsOwnHome(account, accounts())) return fail('Not signed in');
    const exe = which(cli.command);
    if (!exe) return fail(`${cli.command} isn't installed`);
    if (!isFolder(record.folder)) return fail("That folder isn't there any more");
    // A job that writes gets its own place to do it, made once; a follow-up goes back to the same one.
    let workspace = {};
    if (store.KINDS[record.kind].write && !record.workdir) {
      try { workspace = record.kind === 'implement' ? worktree.create(record) : worktree.emptyFolder(record); } catch (err) { return fail(firstLine(err.message)); }
    }
    const cwd = workspace.workdir || record.workdir || record.folder;

    const resume = record.thread[record.thread.length - 1].type === 'reply';
    const caller = accountOf(record.from.agent)?.name || 'Another account';
    const spec = HEADLESS[account.provider];
    const out = path.join(os.tmpdir(), `ultron-delegation-${record.id}.txt`);
    const mcpFile = path.join(os.tmpdir(), `ultron-delegation-${record.id}.mcp.json`);
    if (spec.mcpConfig) fs.writeFileSync(mcpFile, JSON.stringify(spec.mcpConfig(record.id)));
    let sessionId = record.sessionId || (account.provider === 'claude' ? crypto.randomUUID() : null);
    const args = [...spec.args({ id: record.id, sessionId, resume, out, mcpFile, write: store.KINDS[record.kind].write }),
      ...(record.model ? cli.modelArgs(record.model) : []), ...(record.effort ? cli.effortArgs(record.effort) : [])];
    if (account.provider === 'chatgpt') args.push('-');
    const child = spawnCli(exe, args, { env: { ...cliEnv(account), ...spec.env }, cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    running.set(record.id, child.pid);
    // The session that asked is noted once, so its tokens can be counted from here to the end.
    const asker = record.askerSession ? null : store.callerOf(sessionsOf(), record);
    finish(record.id, () => ({
      ...workspace, state: 'working', startedAt: record.startedAt || Date.now(), sessionId, hold: false, askerEnd: undefined,
      ...(asker ? { askerSession: asker.id, askerBase: tokensOf([asker.id])[asker.id] || 0 } : {}),
    }));

    const started = Date.now();
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => { stderr = 'Timed out'; killTree(child.pid); }, RUN_TIMEOUT_MS);
    const settle = err => {
      clearTimeout(timer);
      running.delete(record.id);
      const { stop: stopped, hold: held } = store.get(record.id) || {};
      const interrupted = stopped || held;
      let text = '';
      const saved = {};
      try {
        if (!interrupted && !err) text = spec.answer({ stdout, out }).trim();
        if (!interrupted && !err && !text) err = new Error('No answer came back');
        if (!interrupted && !err) Object.assign(saved, keep(store.get(record.id)));
      } catch (e) { err = new Error(firstLine(stderr) || e.message); }
      if (saved.note) text += `\n\n${saved.note}`;
      fs.rmSync(out, { force: true });
      fs.rmSync(mcpFile, { force: true });
      const state = stopped ? 'stopped' : held ? 'held' : err ? 'failed' : 'done';
      log('delegation.run', { id: record.id, kind: record.kind, to: record.to, provider: account.provider, state, ok: state !== 'failed', ms: Date.now() - started });
      finish(record.id, r => ({
        state, question: null, stop: false, ...(state === 'held' ? {} : { endedAt: Date.now() }),
        error: state === 'failed' ? firstLine(err.message) : '',
        ...(r.askerSession && state !== 'held' ? { askerEnd: tokensOf([r.askerSession])[r.askerSession] || 0 } : {}),
        ...(state === 'done' ? { ...store.post(r, 'delegate', 'result', text), result: text, resultFile: store.keepResult(r.id, text), ...saved.fields } : {}),
      }));
      if (state === 'done' && record.cacheKey) store.cache(record.cacheKey, text);
    };
    child.stdout.on('data', chunk => {
      stdout += chunk;
      const found = !sessionId && spec.sessionFrom?.(stdout);
      if (found) { sessionId = found; store.update(record.id, () => ({ sessionId })); }
    });
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-500); });
    child.stdin.on('error', () => {});
    child.stdin.end((resume ? store.followUpOf : store.briefOf)({ ...record, ...workspace }, caller));
    child.once('error', settle);
    child.once('exit', () => settle());
  }

  // Pausing ends the process and keeps the session; resuming starts it again with --resume.
  function tick() {
    const records = store.list();
    for (const r of records) {
      const live = running.has(r.id);
      const asked = r.state === 'waiting' && r.question;
      if (!live && (r.state === 'working' || r.state === 'waiting')) finish(r.id, () => ({ state: 'failed', error: 'Ultron closed while this was running', question: null, endedAt: Date.now() }));
      else if (live && (r.stop || r.hold)) killTree(running.get(r.id));
      else if (r.stop && (r.state === 'queued' || r.state === 'held')) finish(r.id, () => ({ state: 'stopped', stop: false, hold: false, endedAt: Date.now() }));
      else if (r.hold && r.state === 'queued') finish(r.id, () => ({ state: 'held' }));
      else if (r.approval === 'pending' && r.state === 'queued') {
        if (isAllowed(r)) { store.update(r.id, () => ({ approval: 'allowed' })); r.approval = 'allowed'; }
        else if (!r.notified) { store.update(r.id, () => ({ notified: true })); notify(`${nameOf(r.to)} needs your approval`, `${nameOf(r.from.agent)} wants it to change files: ${r.title}`); }
      } else if (asked && r.question.for === 'delegator' && Date.now() - r.question.at > store.ESCALATE_MS) { store.escalate(r.id); onChange(); }
      else if (asked && r.question.for === 'user' && !r.question.notified) {
        store.update(r.id, x => ({ question: { ...x.question, notified: true } }));
        notify(`${nameOf(r.to)} has a question`, r.question.text);
      }
    }
    // A finished job nobody picked up is told to the user (a caller that was waiting for it has a few seconds to collect it).
    for (const r of records) {
      if (!store.FINISHED.includes(r.state) || r.finishNotified || r.state === 'stopped') continue;
      const age = Date.now() - (r.endedAt || 0);
      if (age < PICKUP_MS) continue;
      store.update(r.id, () => ({ finishNotified: true }));
      if (!r.told && age < NOTICE_MS) notify(r.state === 'done' ? `${nameOf(r.to)} finished` : `${nameOf(r.to)} couldn't finish`, r.state === 'done' ? r.title : r.error || r.title);
    }
    // A job that fails to start takes no place, so the count is of what is running.
    for (const r of records.filter(x => x.state === 'queued' && !x.stop && !x.hold && x.approval !== 'pending').sort((a, b) => a.createdAt - b.createdAt)) {
      if (running.size >= MAX_RUNNING) break;
      launch(r);
    }
  }

  return {
    start() { store.prune(r => { if (r.worktree && !r.merged) worktree.discard(r); }); setInterval(tick, TICK_MS); },
    tick,
    stop(id) { store.update(id, () => ({ stop: true })); tick(); },
    pause(id) { store.update(id, () => ({ hold: true })); tick(); },
    resume(id) { store.resume(id); tick(); },
    // The user answering a question the delegate put to them.
    answer(id, text) { store.answer(id, 'user', text); onChange(); },
    // The user's choice on a job that wants to change files: 'once', 'always' or 'deny'.
    approve(id, choice) {
      const record = store.get(id);
      if (record?.approval !== 'pending') return;
      if (choice === 'deny') finish(id, r => ({ ...store.post(r, 'user', 'note', 'Denied'), approval: 'denied', state: 'failed', error: 'You denied this job', endedAt: Date.now() }));
      else {
        if (choice === 'always') remember(record);
        finish(id, () => ({ approval: 'allowed' }));
      }
    },
    // An image a job saved, for its conversation: only files inside the folder jobs work in.
    image(file) {
      const full = path.resolve(file);
      if (!full.startsWith(worktree.WORK_DIR + path.sep) || !IMAGES.test(full) || fs.statSync(full).size > MAX_IMAGE_BYTES) throw new Error('Not an image from a job');
      return `data:image/${path.extname(full).slice(1).toLowerCase().replace('jpg', 'jpeg')};base64,${fs.readFileSync(full).toString('base64')}`;
    },
    // What a finished implement job left: merge its branch into the one it came from, or throw it away.
    merge(id) { worktree.merge(leftover(id, true)); finish(id, () => ({ merged: 'merged' })); },
    discard(id) { worktree.discard(leftover(id)); finish(id, () => ({ merged: 'discarded' })); },
    // Newest first. `tokens` is what the delegate's session used; `askerTokens` what the asking session used while the job lasted.
    // `model` and `effort` are what it ran with, else what was asked for, else the account's own choice.
    view() {
      const records = store.list().sort((a, b) => b.createdAt - a.createdAt).slice(0, SHOWN);
      const ids = records.flatMap(r => [r.sessionId, r.askerSession]).filter(Boolean);
      const tokens = tokensOf(ids);
      const ran = ranWith(ids);
      return records.map(r => ({
        ...r, tokens: tokens[r.sessionId] || 0,
        model: ran[r.sessionId]?.model || r.model || accountOf(r.to)?.model || '',
        effort: ran[r.sessionId]?.effort || r.effort || accountOf(r.to)?.effort || '',
        askerModel: ran[r.askerSession]?.model || '',
        askerTokens: r.askerSession ? Math.max(0, (r.askerEnd ?? tokens[r.askerSession] ?? 0) - r.askerBase) : 0,
      }));
    },
  };
}

module.exports = { createDelegate };
