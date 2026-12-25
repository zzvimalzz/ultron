'use strict';
// Runs delegations: the job one account asked another for. The hub writes the request, this starts the target account's own CLI
// headless in the job's folder, and the answer goes back into the record. A follow-up, or a resume after a pause, resumes the
// same session. The delegate gets the hub in job mode, whose one tool (ask) puts a question in the record and waits.
// The CLI runs under a host process (hub/job-host.js) that outlives Ultron, so a job goes on while Ultron is closed.
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { CLIS, which, cliEnv, killTree, signedIn } = require('../hub/cli');
const { SERVER } = require('./agents');
const store = require('../hub/delegations');
const { log } = require('../hub/log');
const { HUB_DIR, readJson, readText, unpacked } = require('../hub/files');
const { runFiles } = require('../hub/job-host');
const { isFolder } = require('./folders');
const { needsOwnHome } = require('./limits');
const worktree = require('./worktree');
const gate = require('./gate');

const HOST = unpacked(require.resolve('../hub/job-host'));
// A run's prompt, output and ending, kept until its job concludes so an Ultron opened later can still read them.
const runDir = id => path.join(HUB_DIR, 'runs', id);
const TICK_MS = 1500;
const POLL_MS = 250;
// A host touches its beat every second; one this old is gone, and its process id may belong to something else by now.
const STALE_MS = 30 * 1000;
// Enough for a whole team to run at once, as long as its jobs are in different sessions.
const MAX_RUNNING = store.MAX_JOBS;
const ASKER_GRACE_MS = 8000;
const UNKNOWN_ASKER = 'Ultron could not tell which chat asked, so this job has a session of its own';
const RUN_TIMEOUT_MS = 40 * 60 * 1000;
// How many times failing tests go back to the delegate before the job is called done with them failing.
const MAX_FIXES = 2;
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
    args: ({ id, sessionId, resume, out, write, cwd }) => ['exec', ...(resume && write ? ['-C', cwd] : []), ...(resume ? ['resume'] : []), '--json', '-o', out, '--skip-git-repo-check',
      '-c', `sandbox_mode=${write ? 'workspace-write' : 'read-only'}`, ...codexHub(id), ...(resume ? [sessionId] : [])],
    answer: ({ out }) => fs.readFileSync(out, 'utf8'),
    // Codex names its session in the first line of its JSON output.
    sessionFrom: stdout => /"thread_id":"([0-9a-f-]{36})"/.exec(stdout)?.[1],
  },
};

const firstLine = text => String(text || '').trim().split('\n')[0].slice(0, 160);
const answerFile = id => path.join(runDir(id), 'answer.txt');
const beating = file => { try { return Date.now() - fs.statSync(file).mtimeMs < STALE_MS; } catch { return false; } };
const isAlive = pid => { try { return Boolean(pid) && process.kill(pid, 0); } catch { return false; } };

// What a finished job that wrote leaves for the caller to find: the commit on its branch, or the images it saved.
async function keep(record) {
  if (record.kind === 'implement') {
    const { commit, changes } = await worktree.commit(record);
    if (!commit) {
      await worktree.discard(record);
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

// `accounts()` is the config's account list, `sessionsOf()` the sessions seen, `repliesOf(ids)` the replies each has had,
// `ranWith(ids)` the model and effort each ran with (the transcript knows what a default turned out to be),
// `onChange` tells the window and `notify(title, body)` the user. `isAllowed(record)` and `remember(record)` are the standing
// approvals for jobs that change files.
function createDelegate({ accounts, sessionsOf, repliesOf, ranWith = () => ({}), onChange, notify, isAllowed, remember }) {
  const running = new Map();
  // Jobs whose copy is being made, committed, merged or removed: the tick leaves them alone until that is done.
  const busy = new Set();
  // The same failure in a row is logged once, not every tick.
  let failure = '';
  const logFailure = err => {
    if (err.message !== failure) log('delegation.runner', { ok: false }, err);
    failure = err.message;
  };
  const accountOf = id => accounts().find(a => a.id === id);
  const nameOf = id => accountOf(id)?.name || 'An agent';
  const finish = (id, change) => { store.update(id, change); onChange(); };
  const teamOf = (record, records) => (record.group ? records.filter(x => x.group === record.group) : [record]);

  function leftover(id, needsCommit = false) {
    const record = store.get(id);
    if (!record?.worktree || record.merged || !store.FINISHED.includes(record.state) || (needsCommit && !record.commit)) throw new Error('Nothing is left to merge or discard');
    if (busy.has(id)) throw new Error('Ultron is still working on that copy');
    return record;
  }

  async function clearCopy(record, action, merged) {
    busy.add(record.id);
    try { await action(record); } finally { busy.delete(record.id); }
    finish(record.id, () => ({ merged }));
  }

  // The job starts once its copy is there, on a later tick.
  async function prepare(record) {
    const { id } = record;
    busy.add(id);
    try {
      const workspace = await worktree.create(record);
      if (store.FINISHED.includes(store.get(id)?.state)) await worktree.discard({ ...record, ...workspace });
      else store.update(id, () => workspace);
    } catch (err) {
      finish(id, () => ({ state: 'failed', error: firstLine(err.message), endedAt: Date.now() }));
    } finally {
      busy.delete(id);
    }
  }

  // Failing tests go back to the delegate's own session, up to MAX_FIXES times; the job is done once they pass or the tries run out.
  function checkTests(job, text, conclude) {
    finish(job.id, r => store.post(r, 'ultron', 'note', "Running the project's tests"));
    gate.runTests(job.workdir, pid => running.set(job.id, pid)).then(({ ok, tail }) => {
      running.delete(job.id);
      const now = store.get(job.id);
      const fixes = now.fixes || 0;
      if (now.stop || now.hold) return conclude(now.stop ? 'stopped' : 'held', text);
      if (!ok && fixes < MAX_FIXES) {
        const ask = `The project's tests fail with your changes. Fix what is needed, then say what you changed. Test output:\n${tail}`;
        return finish(job.id, r => ({ ...store.post(r, 'ultron', 'reply', ask), state: 'queued', fixes: fixes + 1, error: '' }));
      }
      conclude('done', `${text}\n\nTests: ${ok ? 'passed' : `still failing after ${fixes} fix${fixes === 1 ? '' : 'es'}:\n${tail}`}`, { ok, fixes });
    });
  }

  // The chat that asked is found as soon as a job is seen, not when it starts: that may be much later (approval, a deferral, a busy
  // session), when the chat is idle and no longer among the sessions Ultron lists.
  // The transcript names the asking chat within seconds, so a job already bound is only looked at again while it is that new;
  // one with no chat yet is looked for as long as it can still run.
  function bindAskers(records) {
    const unbound = records.filter(r => !r.askerExact && (Date.now() - r.createdAt < ASKER_GRACE_MS || (!r.askerSession && store.ACTIVE.includes(r.state))));
    const sessions = unbound.length ? sessionsOf() : [];
    for (const r of unbound) {
      const source = r.continues && store.get(r.continues);
      const exact = store.exactCallerOf(sessions, r);
      if (r.awaitAsker && !exact && Date.now() - r.createdAt < ASKER_GRACE_MS) continue;
      const asker = exact || store.callerOf(sessions, r);
      const session = source?.askerSession || asker?.id;
      if (!session || (r.askerSession === session && !exact)) continue;
      const askerFolder = source?.askerFolder || asker?.cwd;
      const fields = { askerSession: session, askerFolder, askerExact: Boolean(exact || source?.askerExact) };
      if (!r.from.agent && exact?.account) fields.from = { ...r.from, agent: exact.account };
      if (r.state === 'queued' && r.inferredFolder && askerFolder) fields.folder = askerFolder;
      finish(r.id, current => ({
        ...fields,
        thread: current.thread.filter(m => !(m.type === 'note' && m.text === UNKNOWN_ASKER)),
      }));
      Object.assign(r, fields);
    }
  }

  const endRuns = (runs, at) => runs?.map(([from, to]) => [from, to ?? at]);

  // `carried` is the session this account already has for the asker, if any.
  function launch(record, carried) {
    const account = accountOf(record.to);
    const cli = account && CLIS[account.provider];
    const fail = error => finish(record.id, () => ({ state: 'failed', error, endedAt: Date.now() }));
    if (!account || !signedIn(account) || needsOwnHome(account, accounts())) return fail('Not signed in');
    const exe = which(cli.command);
    if (!exe) return fail(`${cli.command} isn't installed`);
    if (!isFolder(record.folder)) return fail("That folder isn't there any more");
    const message = record.thread.findLast(entry => entry.type !== 'note');
    const followUp = message.type === 'reply';
    let images;
    try {
      images = store.referenceImages((followUp ? message : record.thread[0]).images || [], account.provider, record.folder);
    } catch (err) {
      return fail(firstLine(err.message));
    }
    // cmd.exe expands percent variables even in quoted arguments.
    if (/\.(cmd|bat)$/i.test(exe) && images.some(image => image.includes('%'))) {
      return fail('Move reference images to a path without % before using a Codex command shim.');
    }
    // A job that writes gets its own place to do it, made once; a follow-up goes back to the same one.
    if (record.kind === 'implement' && !record.workdir) return prepare(record);
    const workspace = store.KINDS[record.kind].write && !record.workdir ? worktree.emptyFolder(record) : {};
    const cwd = workspace.workdir || record.workdir || record.folder;

    // A job that comes after others is told what they answered, each time its brief is sent; a team's jobs also know of each other.
    const named = job => ({ name: nameOf(job.to), record: job });
    const earlier = followUp ? [] : record.after.map(id => named(store.get(id)));
    const mates = followUp || !record.group ? [] : store.team(record.group).filter(x => x.id !== record.id && !record.after.includes(x.id)).map(named);
    const caller = accountOf(record.from.agent)?.name || 'Another account';
    const parallelDone = store.parallelToTell(store.list(), record);
    const spec = HEADLESS[account.provider];
    const dir = runDir(record.id);
    // A follow-up needs an empty folder, or the last run's ending would be read as its own.
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const out = answerFile(record.id);
    const mcpFile = path.join(dir, 'mcp.json');
    if (spec.mcpConfig) fs.writeFileSync(mcpFile, JSON.stringify(spec.mcpConfig(record.id)));
    // A first start carries on in the session this account already has for the asker, with a full brief; a follow-up sends only the new message.
    const inherited = !record.sessionId && carried;
    const resume = followUp || Boolean(inherited);
    const sessionId = record.sessionId || inherited || (account.provider === 'claude' ? crypto.randomUUID() : null);
    const args = [...spec.args({ id: record.id, sessionId, resume, out, mcpFile, cwd, write: store.KINDS[record.kind].write }),
      ...(record.model ? cli.modelArgs(record.model) : []), ...(record.effort ? cli.effortArgs(record.effort) : [])];
    if (images.length) args.push(...images.map(image => `--image=${image}`), '--');
    if (account.provider === 'chatgpt') args.push('-');
    const started = Date.now();
    // A record from before `runs` has had its earlier runs by now.
    const runs = record.runs || (record.sessionId ? [[0, record.endedAt || started]] : []);
    fs.writeFileSync(runFiles(dir).in, followUp ? store.followUpOf(record, caller, parallelDone) : store.briefOf({ ...record, ...workspace }, caller, earlier, mates, parallelDone));
    // The first beat is written here, or an Ultron opened before the host has started would take the job for a dead one.
    fs.writeFileSync(runFiles(dir).beat, '');
    const child = spawn(process.execPath, [HOST, dir, String(RUN_TIMEOUT_MS), exe, ...args], {
      env: { ...cliEnv(account), ...spec.env, ELECTRON_RUN_AS_NODE: '1' }, cwd, detached: true, stdio: 'ignore', windowsHide: true,
    });
    // A host that can't start has no process id, which reads as one that stopped.
    child.once('error', () => {});
    child.unref();
    const { askerSession } = record;
    const notes = record.startedAt ? [] : [
      earlier.length && `Given ${earlier.map(e => `${e.name}'s ${store.KINDS[e.record.kind].label.toLowerCase()} answer`).join(' and ')}`,
      !askerSession && !record.fresh && !record.parallel && !record.continues && UNKNOWN_ASKER,
    ].filter(Boolean);
    finish(record.id, () => ({
      ...workspace, state: 'working', startedAt: record.startedAt || started, sessionId, pid: child.pid, hold: false, waitNoted: false, runs: [...runs, [started, null]],
      ...(notes.length ? notes.reduce((r, text) => store.post(r, 'ultron', 'note', text), record) : {}),
    }));

    for (const job of parallelDone) store.update(job.id, () => ({ passedOn: true }));
    follow(record.id, child.pid);
  }

  // Watches a run until its host is gone, whether this Ultron started it or one that has since been closed.
  function follow(id, pid) {
    running.set(id, pid);
    const check = () => {
      const alive = isAlive(pid);
      try { noteSession(id); } catch (err) { logFailure(err); }
      if (alive) return;
      clearInterval(timer);
      running.delete(id);
      busy.add(id);
      settle(id).catch(logFailure).finally(() => busy.delete(id));
    };
    const timer = setInterval(check, POLL_MS);
    check();
  }

  // ChatGPT's CLI names a new session in its output, which a job waiting for that session needs as early as possible.
  function noteSession(id) {
    const record = store.get(id);
    const spec = HEADLESS[accountOf(record?.to)?.provider];
    if (record?.sessionId || !spec?.sessionFrom) return;
    const sessionId = spec.sessionFrom(readText(runFiles(runDir(id)).out));
    if (sessionId) store.update(id, () => ({ sessionId }));
  }

  async function settle(id) {
    const record = store.get(id);
    const files = runFiles(runDir(id));
    const clear = () => fs.rmSync(runDir(id), { recursive: true, force: true });
    if (!record) return clear();
    const account = accountOf(record.to);
    const end = readJson(files.end, null);
    const ended = end?.at || Date.now();
    const started = record.runs?.at(-1)?.[0];
    // Closed before anything else can start in the session.
    store.update(id, r => ({ runs: endRuns(r.runs, ended) }));
    const { stop: stopped, hold: held } = record;
    const interrupted = stopped || held;
    const failure = !account ? 'Its account was removed' : end ? end.error : 'It stopped before it finished';
    let err = !interrupted && failure ? new Error(failure) : null;
    let text = '';
    let report = null;
    const saved = {};
    try {
      if (!interrupted && !err) ({ text, report } = store.splitReport(HEADLESS[account.provider].answer({ stdout: readText(files.out), out: answerFile(id) }).trim()));
      if (!interrupted && !err && !text) err = new Error('No answer came back');
    } catch (e) {
      // Without a readable answer the CLI's own complaint says more; an error it did report is already the reason.
      const unreadable = e instanceof SyntaxError || e.code === 'ENOENT';
      err = new Error((unreadable && firstLine(readText(files.err).slice(-500))) || e.message);
    }
    if (!interrupted && !err) {
      try { Object.assign(saved, await keep(store.get(id))); } catch (e) { err = e; }
    }
    if (saved.note) text += `\n\n${saved.note}`;
    const conclude = (state, answer, tests = null) => {
      log('delegation.run', { id, kind: record.kind, to: record.to, provider: account?.provider, state, ok: state !== 'failed', ms: Date.now() - started });
      finish(id, r => ({
        state, question: null, stop: false, ...(state === 'held' ? {} : { hold: false, endedAt: tests ? Date.now() : ended }),
        error: state === 'failed' ? firstLine(err.message) : '',
        ...(state === 'done' ? { ...store.post(r, 'delegate', 'result', answer), result: answer, resultFile: store.keepResult(r.id, answer), ...saved.fields, tests, report } : {}),
      }));
      if (state === 'done' && record.cacheKey) store.cache(record.cacheKey, answer);
      clear();
    };
    const state = stopped ? 'stopped' : held ? 'held' : err ? 'failed' : 'done';
    const job = state === 'done' && saved.fields?.commit && store.get(id);
    const testing = job && await gate.status(job);
    if (testing === 'ready') return checkTests(job, text, conclude);
    conclude(state, testing === 'changed' ? `${text}\n\nTests: not run, because the delegate changed the test script.` : text);
  }

  // A request that set a budget is stopped once its delegates' sessions have used it up, finished ones included.
  function enforceBudgets(records) {
    for (const r of records.filter(x => x.budget && store.ACTIVE.includes(x.state) && !x.stop)) {
      const team = teamOf(r, records);
      const replies = repliesOf(team.map(x => x.sessionId).filter(Boolean));
      const total = team.reduce((sum, x) => sum + store.tokensUsed(x, replies), 0);
      if (total <= r.budget) continue;
      const reason = `Stopped: the jobs of this request used ${Math.round(total / 1000)}k tokens, over the ${Math.round(r.budget / 1000)}k set for them.`;
      for (const x of team.filter(job => store.ACTIVE.includes(job.state))) store.update(x.id, job => ({ ...store.post(job, 'ultron', 'note', reason), stop: true, stopReason: reason }));
    }
  }

  // Pausing ends the process and keeps the session; resuming starts it again with --resume.
  function tick() {
    const records = store.list();
    enforceBudgets(records);
    bindAskers(records);
    for (const r of records.filter(x => !busy.has(x.id))) {
      const live = running.has(r.id);
      const asked = r.state === 'waiting' && r.question;
      // Ultron was closed while this ran: its host says whether it is still going, and what it left if not.
      if (!live && (r.state === 'working' || r.state === 'waiting')) follow(r.id, beating(runFiles(runDir(r.id)).beat) ? r.pid : null);
      else if (live && (r.stop || r.hold)) killTree(running.get(r.id));
      else if (r.stop && (r.state === 'queued' || r.state === 'held')) finish(r.id, () => ({ state: 'stopped', stop: false, hold: false, endedAt: Date.now() }));
      else if (r.hold && r.state === 'queued') finish(r.id, () => ({ state: 'held' }));
      else if (r.approval === 'pending' && r.state === 'queued') {
        if (!r.continues && isAllowed(r)) { store.update(r.id, () => ({ approval: 'allowed' })); r.approval = 'allowed'; }
        else if (!r.notified) {
          // One question covers every job of a team that wants to change files.
          const asking = teamOf(r, records).filter(x => x.approval === 'pending');
          for (const x of asking) { x.notified = true; store.update(x.id, () => ({ notified: true })); }
          const names = [...new Set(asking.map(x => nameOf(x.to)))];
          notify(`${names.join(' and ')} ${names.length > 1 ? 'need' : 'needs'} your approval`, `${nameOf(r.from.agent)} wants to change files: ${asking.map(x => x.title).join(', ')}`);
        }
      } else if (asked && r.question.for === 'delegator' && Date.now() - r.question.at > store.ESCALATE_MS) { store.escalate(r.id); onChange(); }
      else if (asked && r.question.for === 'user' && !r.question.notified) {
        store.update(r.id, x => ({ question: { ...x.question, notified: true } }));
        notify(`${nameOf(r.to)} has a question`, r.question.text);
      }
    }
    // A finished job nobody picked up is told to the user (a caller that was waiting for it has a few seconds to collect it).
    // A team is announced once, when its last job ends.
    for (const r of records) {
      if (!store.FINISHED.includes(r.state) || r.finishNotified || r.state === 'stopped') continue;
      const team = teamOf(r, records);
      if (!team.every(x => store.FINISHED.includes(x.state))) continue;
      const age = Date.now() - Math.max(...team.map(x => x.endedAt || 0));
      if (age < PICKUP_MS) continue;
      for (const x of team) { x.finishNotified = true; store.update(x.id, () => ({ finishNotified: true })); }
      if (team.every(x => x.told) || age >= NOTICE_MS) continue;
      const failed = team.filter(x => x.state === 'failed');
      if (team.length > 1) notify(failed.length ? `${failed.length} of ${team.length} team jobs couldn't finish` : `Your team of ${team.length} finished`, team.map(x => x.title).join(', '));
      else notify(r.state === 'done' ? `${nameOf(r.to)} finished` : `${nameOf(r.to)} couldn't finish`, r.state === 'done' ? r.title : r.error || r.title);
    }
    // A job that fails to start takes no place, so the count is of what is running.
    for (const r of records.filter(x => x.state === 'queued' && !busy.has(x.id) && !x.stop && !x.hold && x.approval !== 'pending').sort((a, b) => a.createdAt - b.createdAt)) {
      if (r.awaitAsker && !r.askerSession && Date.now() - r.createdAt < ASKER_GRACE_MS) continue;
      if (r.notBefore > Date.now()) continue;
      if (r.after.length && !r.startedAt) {
        const earlier = r.after.map(id => store.get(id));
        if (earlier.some(job => !job || ['failed', 'stopped'].includes(job.state))) finish(r.id, () => ({ state: 'failed', error: 'A job it waited for did not finish', endedAt: Date.now() }));
        if (earlier.some(job => job?.state !== 'done')) continue;
      }
      if (running.size >= MAX_RUNNING) continue;
      const all = store.list();
      const previous = r.sessionId ? null : store.previousSession(all, r, r.askerSession);
      if (r.continues && !r.sessionId && !previous) {
        finish(r.id, () => ({ state: 'failed', error: 'The plan’s delegate session is missing', endedAt: Date.now() }));
        continue;
      }
      if (!store.sessionBusy(all, r, previous)) launch(r, previous);
      else if (!r.waitNoted) finish(r.id, x => ({ ...store.post(x, 'ultron', 'note', `Waits for ${nameOf(r.to)}'s session to be free`), waitNoted: true }));
    }
  }

  return {
    start() {
      store.prune(r => {
        if (r.worktree && !r.merged) worktree.discard(r).catch(logFailure);
        fs.rmSync(runDir(r.id), { recursive: true, force: true });
      });
      setInterval(() => { try { tick(); failure = ''; } catch (err) { logFailure(err); } }, TICK_MS);
    },
    tick,
    stop(id) { store.update(id, () => ({ stop: true })); tick(); },
    pause(id) { store.update(id, () => ({ hold: true })); tick(); },
    resume(id) { store.resume(id); tick(); },
    // The user answering a question the delegate put to them.
    answer(id, text) { store.answer(id, 'user', text); onChange(); },
    implement(id) {
      const next = store.implementPlan(id);
      onChange();
      return next.id;
    },
    // The user's choice on a job that wants to change files: 'once', 'always' or 'deny'.
    approve(id, choice) {
      const record = store.get(id);
      if (record?.approval !== 'pending') return;
      for (const job of teamOf(record, store.list()).filter(x => x.approval === 'pending')) {
        if (choice === 'deny') finish(job.id, r => ({ ...store.post(r, 'user', 'note', 'Denied'), approval: 'denied', state: 'failed', error: 'You denied this job', endedAt: Date.now() }));
        else {
          if (choice === 'always' && !job.continues) remember(job);
          finish(job.id, () => ({ approval: 'allowed' }));
        }
      }
    },
    // An image a job saved, for its conversation: only files inside the folder jobs work in.
    image(file) {
      const full = path.resolve(file);
      if (!full.startsWith(worktree.WORK_DIR + path.sep) || !IMAGES.test(full) || fs.statSync(full).size > MAX_IMAGE_BYTES) throw new Error('Not an image from a job');
      return `data:image/${path.extname(full).slice(1).toLowerCase().replace('jpg', 'jpeg')};base64,${fs.readFileSync(full).toString('base64')}`;
    },
    // What a finished implement job left: merge its branch into the one it came from, or throw it away.
    merge: async id => clearCopy(leftover(id, true), worktree.merge, 'merged'),
    discard: async id => clearCopy(leftover(id), worktree.discard, 'discarded'),
    // Newest first. `tokens` is what the job used in the delegate's session; `askerTokens` what the asking session used while it lasted.
    // `model` and `effort` are what it ran with, else what was asked for, else the account's own choice.
    view() {
      const records = store.list().sort((a, b) => b.createdAt - a.createdAt).slice(0, SHOWN);
      const ids = records.flatMap(r => [r.sessionId, r.askerSession]).filter(Boolean);
      const replies = repliesOf(ids);
      const ran = ranWith(ids);
      // A follow-up can stretch an earlier job over later ones in the same session, and the page adds them up, so each job
      // counts the asker's tokens only from where the ones before it stopped.
      const askerTokens = new Map();
      const counted = new Map();
      for (const r of records.filter(job => job.askerSession && job.startedAt).sort((a, b) => a.startedAt - b.startedAt)) {
        const session = r.sessionId || r.id;
        const from = Math.max(r.startedAt, counted.get(session) || 0);
        const to = store.FINISHED.includes(r.state) ? r.endedAt : Infinity;
        askerTokens.set(r.id, store.tokensBetween(replies[r.askerSession], from, to));
        counted.set(session, Math.max(from, to));
      }
      return records.map(r => ({
        ...r, tokens: store.tokensUsed(r, replies),
        model: ran[r.sessionId]?.model || r.model || accountOf(r.to)?.model || '',
        effort: ran[r.sessionId]?.effort || r.effort || accountOf(r.to)?.effort || '',
        askerModel: ran[r.askerSession]?.model || '',
        askerTokens: askerTokens.get(r.id) || 0,
      }));
    },
  };
}

module.exports = { createDelegate };
