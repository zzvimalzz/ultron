'use strict';
// A delegation is a JSON record: the hub creates and answers about it, Ultron's runner starts the other account's CLI.
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert');
const { spawn, execFileSync } = require('child_process');

// Set before anything reads the home folder: the records and the credentials check live under it.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ultron-delegation-'));
process.env.USERPROFILE = home;
process.env.HOME = home;
const store = require('../src/hub/delegations');
const { createDelegate } = require('../src/main/delegate');
const { createUsage } = require('../src/main/usage');
const { emptyRecord, readLines } = require('../src/main/usage/parsers');
const { claudeTurn, jsonl } = require('./fixtures');

const SERVER = path.join(__dirname, '..', 'src', 'hub', 'server.js');
const project = path.join(home, 'project');
fs.mkdirSync(project, { recursive: true });
fs.mkdirSync(path.join(home, '.ultron'), { recursive: true });
test.after(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

function hub(account, env = {}) {
  const child = spawn(process.execPath, [SERVER, 'claude', account], { cwd: project, env: { ...process.env, CLAUDE_CODE_ACCOUNT_UUID: '', CLAUDE_CONFIG_DIR: '', ...env } });
  const pending = new Map();
  let buffer = '';
  let id = 0;
  child.stdout.on('data', chunk => {
    buffer += chunk;
    for (let nl = buffer.indexOf('\n'); nl >= 0; nl = buffer.indexOf('\n')) {
      const msg = JSON.parse(buffer.slice(0, nl));
      buffer = buffer.slice(nl + 1);
      pending.get(msg.id)(msg);
    }
  });
  const call = (method, params) => new Promise(resolve => {
    pending.set(++id, resolve);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
  return {
    tool: async (name, args = {}) => (await call('tools/call', { name, arguments: args })).result,
    tools: async () => (await call('tools/list', {})).result.tools.map(t => t.name),
    stop: () => child.kill(),
  };
}

const text = reply => reply.content[0].text;
const THREAD = [8, 4, 4, 4, 12].map(n => '1'.repeat(n)).join('-');
const models = [
  { id: '', efforts: ['low', 'high'] },
  { id: 'claude-haiku-x', efforts: [] },
  { id: 'claude-opus-x', efforts: ['low', 'medium', 'high'] },
];

test('the hub gives a read-only job to another account with the right model, and refuses what cannot run', async () => {
  const agent = (id, name, tier, extra = {}) => ({ id, name, provider: 'claude', tier, model: '', effort: '', status: 'idle', models, ...extra });
  fs.writeFileSync(path.join(home, '.ultron', 'crew.json'), JSON.stringify({ agents: [agent('c1', 'Claude 1', 'paid'), agent('c2', 'Claude 2', 'paid', { effort: 'high' }), agent('c3', 'Claude 3', 'free')] }));
  const caller = hub('c1');
  try {
    assert.match(text(await caller.tool('crew')), /Claude 2: paid.*\n {4}models \(effort levels\): claude-haiku-x, claude-opus-x \(low\/medium\/high\)/);

    const started = text(await caller.tool('delegate', { to: 'claude 2', kind: 'explorer', task: 'Map the parser folder', folder: project }));
    assert.match(started, /Started d-[0-9a-f]{6}: Explorer by Claude 2 \(claude-haiku-x\)/);
    const [record] = store.list();
    assert.deepStrictEqual([record.to, record.kind, record.model, record.effort, record.state, record.folder, record.from.agent], ['c2', 'explorer', 'claude-haiku-x', '', 'queued', project, 'c1']);

    await caller.tool('delegate', { to: 'Claude 2', kind: 'review', task: 'Check the diff', model: 'claude-opus-x', effort: 'medium' });
    const review = store.list().find(r => r.kind === 'review');
    assert.deepStrictEqual([review.model, review.effort], ['claude-opus-x', 'medium']);
    await caller.tool('delegate', { to: 'Claude 2', kind: 'plan', task: 'Plan the change' });
    assert.deepStrictEqual(store.list().filter(r => r.kind === 'plan').map(r => [r.model, r.effort]), [['', 'high']], "the account's own effort stands when the kind has no better one");

    const refused = async args => { const reply = await caller.tool('delegate', { kind: 'review', task: 'x', ...args }); assert.ok(reply.isError); return text(reply); };
    assert.match(await refused({ to: 'Claude 2', model: 'gpt-x' }), /no model "gpt-x". It has: claude-haiku-x, claude-opus-x/);
    assert.match(await refused({ to: 'Claude 2', model: 'claude-opus-x', effort: 'max' }), /low, medium, high/);
    assert.match(await refused({ to: 'Claude 3' }), /free plan/);
    assert.match(await refused({ to: 'Nobody' }), /No agent called/);
    assert.match(await refused({ to: 'Claude 2', kind: 'paint' }), /Unknown kind/);
    assert.match(await refused({ to: 'Claude 2', folder: path.join(home, 'missing') }), /isn't a folder/);
    assert.match(await refused({ to: 'Claude 2', task: 'password: hunter2' }), /secret|looks like/i);
    assert.strictEqual(store.list().length, 3);
  } finally { caller.stop(); }
});

test('an answer, a follow-up and a stop travel through the record', async () => {
  const caller = hub('c1');
  try {
    const [job] = store.list().filter(r => r.kind === 'explorer');
    assert.match(text(await caller.tool('delegation', { id: job.id })), /Still running/);
    assert.ok((await caller.tool('delegation_reply', { id: job.id, text: 'More?' })).isError, 'only a finished job takes a follow-up');
    assert.ok((await caller.tool('delegation', { id: '../crew' })).isError, 'an id is never a path');

    store.update(job.id, () => ({ state: 'done', sessionId: 'abc', result: 'Found it.', endedAt: Date.now() }));
    assert.match(text(await caller.tool('crew')), /Delegation d-[0-9a-f]{6} \(Explorer\) is done/, 'a finished job is mentioned on the next call');
    assert.doesNotMatch(text(await caller.tool('crew')), /Delegation d-/, 'and only once');
    assert.match(text(await caller.tool('delegation', { id: job.id, wait: true })), /Explorer by Claude 2 .* · done\n\nFound it\./);

    assert.match(text(await caller.tool('delegation_reply', { id: job.id, text: 'And the tests?' })), /remains read-only.*start an implement job/);
    const after = store.get(job.id);
    assert.deepStrictEqual([after.state, after.thread.at(-1).type, after.thread.at(-1).text], ['queued', 'reply', 'And the tests?']);
    assert.match(store.followUpOf(after, 'Claude 1'), /followed up:\n\nAnd the tests\?/);

    store.update(job.id, () => ({ state: 'working' }));
    assert.match(text(await caller.tool('delegation_control', { id: job.id, action: 'pause' })), /Pausing/);
    assert.strictEqual(store.get(job.id).hold, true);
    assert.ok((await caller.tool('delegation_control', { id: job.id, action: 'resume' })).isError, 'only a paused job resumes');
    store.update(job.id, () => ({ state: 'held' }));
    await caller.tool('delegation_control', { id: job.id, action: 'resume' });
    assert.deepStrictEqual([store.get(job.id).state, store.get(job.id).hold, store.get(job.id).thread.at(-1).type], ['queued', false, 'reply']);
    await caller.tool('delegation_control', { id: job.id, action: 'stop' });
    assert.strictEqual(store.get(job.id).stop, true);
    assert.ok((await caller.tool('delegation_control', { id: job.id, action: 'dance' })).isError);
  } finally { caller.stop(); }
});

test('a delegate asks the one who gave the job, or the user, and waits for the answer', async () => {
  const caller = hub('c1');
  const record = store.create({ from: { agent: 'c1', provider: 'claude', cwd: project }, to: 'c2', kind: 'review', task: 'Check the diff', folder: project });
  const delegate = hub('c2', { ULTRON_DELEGATION: record.id });
  const asking = async () => { await until(() => store.get(record.id).state === 'waiting'); };
  try {
    assert.deepStrictEqual(await delegate.tools(), ['ask'], 'a delegate sees nothing of the hub but ask');

    const first = delegate.tool('ask', { question: 'Which parser?', options: ['old', 'new'], audience: 'delegator' });
    await asking();
    assert.match(text(await caller.tool('delegation', { id: record.id, wait: true })), /asks: "Which parser\?" \(options: old \/ new\)/);
    await caller.tool('delegation_answer', { id: record.id, text: 'the new one' });
    assert.strictEqual(text(await first), 'the new one');
    assert.strictEqual(store.get(record.id).state, 'working');

    const second = delegate.tool('ask', { question: 'Delete the cache?', audience: 'user' });
    await asking();
    assert.ok((await caller.tool('delegation_answer', { id: record.id, text: 'yes' })).isError, "the asker can't answer for the user");
    store.answer(record.id, 'user', 'No');
    assert.strictEqual(text(await second), 'No');

    const third = delegate.tool('ask', { question: 'Which key?', audience: 'delegator' });
    await asking();
    assert.match(text(await caller.tool('crew')), /asks: "Which key\?".*delegation_answer/s, 'the next hub call mentions it');
    assert.doesNotMatch(text(await caller.tool('crew')), /Which key/, 'only once');
    await caller.tool('delegation_answer', { id: record.id, ask_user: true });
    assert.strictEqual(store.get(record.id).question.for, 'user');
    store.answer(record.id, 'user', 'k1');
    assert.strictEqual(text(await third), 'k1');
    assert.deepStrictEqual(store.get(record.id).thread.filter(m => m.type === 'answer').map(m => m.from), ['caller', 'user', 'user']);
  } finally { delegate.stop(); caller.stop(); }
});

test('a brief holds the task and the rules, never the caller\'s conversation', () => {
  const record = { kind: 'review', folder: 'C:\\work\\app', thread: [{ type: 'brief', text: 'Check src/a.js' }] };
  const brief = store.briefOf(record, 'Claude 1');
  assert.match(brief, /Claude 1 asked you for this. You are read-only/);
  assert.match(brief, /Folder: C:\\work\\app/);
  assert.match(brief, /Task:\nCheck src\/a\.js/);
  assert.match(brief, /at most 300 words/);
});

test('the live map ties a delegation to the session that asked and the session that ran it', () => {
  const { liveMap } = require('../src/main/crew');
  const record = store.create({ from: { agent: 'c1', provider: 'claude', cwd: project }, to: 'c2', kind: 'review', task: 'Check the diff', folder: project });
  const session = (id, account, extra = {}) => ({ id, account, provider: 'claude', cwd: project, started: 0, lastActivity: Date.now(), working: true, acts: [], title: `session ${id}`, ...extra });
  const map = liveMap({ accounts: [], memory: { dir: home } }, [session('asker', 'c1'), session('older', 'c1', { lastActivity: Date.now() - 5000 }), session('runner', 'c2', { delegation: record.id })]);
  assert.deepStrictEqual(map.delegations.find(d => d.id === record.id), { id: record.id, kind: 'review', state: 'queued', fromAgent: 'c1', from: 'asker', toAgent: 'c2', to: 'runner' });
  const runner = map.sessions.find(s => s.id === 'runner');
  assert.deepStrictEqual([runner.title, runner.delegated, map.sessions.find(s => s.id === 'asker').delegated], ['Review: Check the diff', 'queued', '']);
});

test('with no account named, the hub picks the one with room for the job; a named one is used as asked', async () => {
  const agent = (id, name, provider = 'claude', tier = 'paid') => ({ id, name, provider, tier, model: '', effort: '', status: 'idle', models });
  fs.writeFileSync(path.join(home, '.ultron', 'crew.json'), JSON.stringify({ agents: [agent('c1', 'Claude 1'), agent('c2', 'Claude 2'), agent('c3', 'Claude 3'), agent('c4', 'Claude 4', 'claude', 'free'), agent('g1', 'ChatGPT', 'chatgpt')] }));
  const publish = (rows, age = 0) => fs.writeFileSync(path.join(home, '.ultron', 'availability.json'), JSON.stringify({
    updatedAt: Date.now() - age, accounts: Object.entries(rows).map(([id, verdict]) => ({ id, name: id, head: `${id} head`, lines: [], verdicts: { 0.5: verdict, 1: verdict, 2: verdict, 4: verdict } })),
  }));
  const caller = hub('c1');
  const start = async args => text(await caller.tool('delegate', { kind: 'review', task: 'Check it', ...args }));
  const lastTo = () => store.list().sort((a, b) => b.createdAt - a.createdAt)[0].to;
  try {
    publish({ c1: 'go', c2: 'wait', c3: 'go', c4: 'go', g1: 'tight' });
    assert.match(await start({}), /Picked Claude 3: it has room for a 0\.5 h job/, 'not the asker, not a full account, not a free plan');
    assert.strictEqual(lastTo(), 'c3');
    publish({ c1: 'go', c2: 'wait', c3: 'paused', g1: 'tight' });
    assert.match(await start({ to: 'auto' }), /Picked ChatGPT: it has the most room, though little/);
    publish({ c1: 'go', c2: 'wait', c3: 'paused', g1: 'paused' });
    const none = await caller.tool('delegate', { kind: 'review', task: 'Check it' });
    assert.ok(none.isError);
    assert.match(text(none), /No account has room for a 0\.5 h job right now: Claude 2 should wait for its limit to reset, Claude 3 is paused, ChatGPT is paused/);
    publish({ c2: 'go', g1: 'go' });
    assert.match(await start({ kind: 'generate' }), /Picked ChatGPT/, 'only ChatGPT makes images, whatever the ranking');
    publish({ c3: 'go' }, 20 * 60 * 1000);
    assert.match(await start({}), /Picked Claude 2: no usage figures are available/, 'old figures mean Ultron is closed, so the order of the crew stands');

    publish({ c2: 'wait', c3: 'go' });
    const named = await start({ to: 'Claude 2' });
    assert.strictEqual(lastTo(), 'c2');
    assert.match(named, /Started d-/);
    assert.match(named, /Claude 2 is short of room for it: c2 head/, 'what the user asked for is done, with a word of warning');
    assert.doesNotMatch(named, /Picked/);
  } finally { caller.stop(); }
});

// A stand-in CLI that records its arguments and answers like the real one, so the runner is tested without a model.
function fakeCli(dir, name, body) {
  fs.writeFileSync(path.join(dir, `${name}.cmd`), `@echo off\r\n${body}`);
}

async function until(check, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = check();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('Timed out waiting');
}

const runnable = process.platform === 'win32' ? test : test.skip;

runnable('the runner starts the account\'s own CLI read-only, keeps its session and resumes it for a follow-up', async () => {
  // Jobs left by earlier tests would be started by the runner too.
  fs.rmSync(path.join(home, '.ultron', 'delegations'), { recursive: true, force: true });
  const bin = path.join(home, 'bin');
  const claudeHome = path.join(home, 'claude-home');
  const codexHome = path.join(home, 'codex-home');
  for (const dir of [bin, claudeHome, codexHome]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(claudeHome, '.credentials.json'), '{}');
  fs.writeFileSync(path.join(codexHome, 'auth.json'), '{}');
  fakeCli(bin, 'claude', 'echo %* > "%~dp0claude-args.txt"\r\nmore > nul\r\nif exist "%~dp0slow" (echo x> "%~dp0pinging" & ping -n 30 127.0.0.1 > nul)\r\necho {"result":"Mapped it.","is_error":false}\r\n');
  // Codex's arguments carry quotes a batch file can't take apart, so its stand-in is a Node script.
  fs.writeFileSync(path.join(bin, 'codex.js'), `const fs = require('fs'), path = require('path');
const args = process.argv.slice(2);
  fs.writeFileSync(path.join(__dirname, 'codex-args.txt'), args.join(' '));
  fs.writeFileSync(path.join(__dirname, 'codex-argv.json'), JSON.stringify(args));
process.stdin.resume();
process.stdin.on('end', () => {
  fs.writeFileSync(args[args.indexOf('-o') + 1], 'Reviewed it.');
  console.log(JSON.stringify({ type: 'thread.started', thread_id: '${THREAD}' }));
});`);
  fakeCli(bin, 'codex', `"${process.execPath}" "%~dp0codex.js" %*\r\n`);
  process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;

  const accounts = [
    { id: 'c1', name: 'Claude 1', provider: 'claude', cliHome: claudeHome },
    { id: 'g1', name: 'ChatGPT', provider: 'chatgpt', cliHome: codexHome },
  ];
  // A session's replies, as [time, tokens]. One not listed here has had a single reply of 1234.
  const used = { asker: [] };
  const asking = [{ id: 'asker', account: 'c1', cwd: project, started: 0, lastActivity: Date.now() }];
  let chats = asking;
  const questions = [];
  const runner = createDelegate({
    accounts: () => accounts, onChange: () => {}, notify: (title) => questions.push(title),
    sessionsOf: () => chats,
    repliesOf: ids => Object.fromEntries(ids.map(id => [id, used[id] ?? [[store.list().find(r => r.sessionId === id)?.startedAt, 1234]]])),
    ranWith: ids => Object.fromEntries(ids.filter(id => id !== 'asker').map(id => [id, { model: 'Opus 9', effort: 'xhigh' }])),
  });
  const ask = (to, kind, extra = {}) => store.create({ from: { agent: 'c1', provider: 'claude', cwd: project }, to, kind, task: 'Look at the parser', folder: project, model: '', effort: '', ...extra });
  const finished = id => until(() => ['done', 'failed', 'stopped'].includes(store.get(id).state) && store.get(id));

  const first = ask('c1', 'review', { model: 'claude-opus-x', effort: 'high' });
  runner.tick();
  const done = await finished(first.id);
  assert.deepStrictEqual([done.state, done.result, done.thread.at(-1).type], ['done', 'Mapped it.', 'result']);
  const shown = runner.view().find(r => r.id === first.id);
  assert.deepStrictEqual([shown.model, shown.effort, shown.askerModel], ['Opus 9', 'xhigh', ''], 'the page shows what the transcript says it ran with');
  const args = fs.readFileSync(path.join(bin, 'claude-args.txt'), 'utf8');
  assert.match(args, new RegExp(`--session-id ${done.sessionId} `));
  assert.match(args, /--tools Read,Grep,Glob,Bash/);
  assert.match(args, /--permission-mode dontAsk/);
  assert.match(args, /--mcp-config "?[^ "]*runs\\d-[0-9a-f]{6}\\mcp\.json"? --strict-mcp-config/);
  assert.match(args, /--allowedTools .*mcp__ultron-hub__ask/);
  assert.match(args, /--model claude-opus-x --effort high/);
  const seen = runner.view().find(r => r.id === first.id);
  assert.deepStrictEqual([seen.tokens, seen.askerTokens, done.askerSession], [1234, 0, 'asker']);

  store.reply(first.id, 'And the tests?');
  runner.tick();
  await finished(first.id);
  assert.match(fs.readFileSync(path.join(bin, 'claude-args.txt'), 'utf8'), new RegExp(`--resume ${done.sessionId} `));

  // Replies the scan reads after the process has ended still count.
  const own = [store.get(first.id).runs.at(-1)[0], 2000];
  used[done.sessionId] = [own];
  assert.strictEqual(runner.view().find(r => r.id === first.id).tokens, 2000);

  // A new job to the same account carries on in that session, and only asking for a new one starts another.
  const again = ask('c1', 'plan');
  runner.tick();
  const carried = await finished(again.id);
  assert.strictEqual(carried.sessionId, done.sessionId, 'it carries on in the same session');
  used[done.sessionId] = [own, [carried.runs[0][0], 3000]];
  assert.strictEqual(runner.view().find(r => r.id === again.id).tokens, 3000);
  assert.match(fs.readFileSync(path.join(bin, 'claude-args.txt'), 'utf8'), new RegExp(`--resume ${done.sessionId} `));
  assert.strictEqual(runner.view().find(r => r.id === first.id).tokens, 2000, 'a later job in the session does not add to an earlier job');
  const fresh = ask('c1', 'plan', { fresh: true });
  runner.tick();
  const separate = await finished(fresh.id);
  assert.notStrictEqual(separate.sessionId, done.sessionId);
  assert.match(fs.readFileSync(path.join(bin, 'claude-args.txt'), 'utf8'), new RegExp(`--session-id ${separate.sessionId} `));

  // The asking chat is found when the job is first seen, so a job that starts much later still carries on in its session.
  const later = ask('c1', 'review', { notBefore: Date.now() + 3600000 });
  runner.tick();
  assert.strictEqual(store.get(later.id).askerSession, 'asker');
  chats = [];
  store.update(later.id, () => ({ notBefore: 0 }));
  runner.tick();
  assert.strictEqual((await finished(later.id)).sessionId, separate.sessionId, 'the chat has gone idle, and it is the same session');
  const unknown = ask('c1', 'review');
  runner.tick();
  const alone = await finished(unknown.id);
  assert.notStrictEqual(alone.sessionId, separate.sessionId);
  assert.match(alone.thread.find(m => m.type === 'note').text, /could not tell which chat asked/);
  chats = asking;

  const second = ask('g1', 'plan', { model: 'gpt-x', effort: 'low' });
  runner.tick();
  const codex = await finished(second.id);
  assert.deepStrictEqual([codex.state, codex.result.trim(), codex.sessionId], ['done', 'Reviewed it.', THREAD]);
  const codexArgs = fs.readFileSync(path.join(bin, 'codex-args.txt'), 'utf8');
  assert.match(codexArgs, new RegExp(`^exec --json -o .* -c sandbox_mode=read-only -c mcp_servers\\.ultron-hub\\.command=.* -c mcp_servers\\.ultron-hub\\.env\\.ULTRON_DELEGATION="${second.id}" -c mcp_servers\\.ultron-hub\\.tool_timeout_sec=\\d+ -c mcp_servers\\.ultron-hub\\.tools\\.ask\\.approval_mode="approve" -m gpt-x -c model_reasoning_effort=low -`));

  const third = ask('g1', 'review');
  runner.tick();
  const again2 = await finished(third.id);
  assert.strictEqual(again2.sessionId, THREAD, 'ChatGPT carries on in its one session too');
  assert.match(fs.readFileSync(path.join(bin, 'codex-args.txt'), 'utf8'), new RegExp(`^exec resume --json -o .* ${THREAD} -$`));

  const reference = path.join(project, 'mascot reference.png');
  fs.writeFileSync(reference, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j3ZkAAAAASUVORK5CYII=', 'base64'));
  fs.writeFileSync(path.join(home, '.ultron', 'crew.json'), JSON.stringify({ agents: accounts.map(a => ({ ...a, tier: 'paid' })) }));
  const caller = hub('c1');
  try {
    const input = { kind: 'plan', task: 'Describe the reference', images: [path.basename(reference)] };
    assert.match(text(await caller.tool('delegate', { ...input, to: 'Claude 1' })), /require a ChatGPT delegate/);
    assert.match(text(await caller.tool('delegate', { ...input, images: ['missing.png'] })), /Image must exist/);
    const started = text(await caller.tool('delegate', input));
    const imageJob = started.match(/Started (d-[0-9a-f]{6}): Plan by ChatGPT/)[1];
    chats = [{ ...asking[0], delegatedJobs: [imageJob] }];
    runner.tick();
    assert.strictEqual((await finished(imageJob)).state, 'done');
    const argv = () => JSON.parse(fs.readFileSync(path.join(bin, 'codex-argv.json'), 'utf8'));
    assert.deepStrictEqual(argv().slice(-3), [`--image=${reference}`, '--', '-']);
    assert.match(text(await caller.tool('delegation_reply', { id: imageJob, text: 'Check it again', images: [reference] })), /Sent\./);
    store.update(imageJob, record => store.post(record, 'ultron', 'note', 'Waits for the session to be free'));
    runner.tick();
    assert.strictEqual((await finished(imageJob)).state, 'done');
    assert.deepStrictEqual(argv().slice(-4), [THREAD, `--image=${reference}`, '--', '-']);
  } finally { chats = asking; caller.stop(); }

  // ChatGPT has no session id until its CLI reports one, and jobs started together still share it.
  chats = [{ ...asking[0], id: 'other-chat' }];
  const together = [ask('g1', 'plan'), ask('g1', 'review')];
  runner.tick();
  assert.deepStrictEqual(together.map(r => store.get(r.id).state), ['working', 'queued']);
  await finished(together[0].id);
  runner.tick();
  await finished(together[1].id);
  assert.match(fs.readFileSync(path.join(bin, 'codex-args.txt'), 'utf8'), new RegExp(`^exec resume --json -o .* ${THREAD} -$`));
  chats = asking;

  const loggedOut = ask('c1', 'review');
  fs.rmSync(path.join(claudeHome, '.credentials.json'));
  runner.tick();
  assert.deepStrictEqual([store.get(loggedOut.id).state, store.get(loggedOut.id).error], ['failed', 'Not signed in']);
  fs.writeFileSync(path.join(claudeHome, '.credentials.json'), '{}');

  fs.writeFileSync(path.join(bin, 'slow'), '');
  const slow = ask('c1', 'review');
  runner.tick();
  await until(() => store.get(slow.id).state === 'working');
  // A job for the same account waits its turn instead of opening a second session, and goes on in the same one.
  const behind = ask('c1', 'plan');
  runner.tick();
  assert.deepStrictEqual([store.get(behind.id).state, store.get(behind.id).sessionId, store.get(behind.id).thread.at(-1).text], ['queued', null, "Waits for Claude 1's session to be free"]);
  runner.tick();
  assert.strictEqual(store.get(behind.id).thread.filter(m => m.type === 'note').length, 1, 'it says so once');
  runner.stop(slow.id);
  assert.strictEqual((await finished(slow.id)).state, 'stopped');
  fs.rmSync(path.join(bin, 'slow'));
  runner.tick();
  assert.strictEqual((await finished(behind.id)).sessionId, store.get(slow.id).sessionId);
  fs.writeFileSync(path.join(bin, 'slow'), '');

  // A parallel job starts at once in a session of its own while the main session is busy; the main session hears of it later.
  const pinging = path.join(bin, 'pinging');
  fs.rmSync(pinging, { force: true });
  const main = ask('c1', 'plan');
  runner.tick();
  await until(() => fs.existsSync(pinging));
  fs.rmSync(path.join(bin, 'slow'));
  const side = ask('c1', 'review', { parallel: true });
  runner.tick();
  const sideDone = await finished(side.id);
  assert.deepStrictEqual([sideDone.state, store.get(main.id).state], ['done', 'working'], 'it does not wait for the main session');
  assert.notStrictEqual(sideDone.sessionId, store.get(main.id).sessionId);
  runner.stop(main.id);
  await finished(main.id);
  const after = ask('c1', 'plan');
  runner.tick();
  assert.strictEqual((await finished(after.id)).sessionId, store.get(main.id).sessionId, 'the main session carries on, not the parallel one');
  assert.strictEqual(store.get(side.id).passedOn, true, 'and it was told what the parallel job found');
  fs.writeFileSync(path.join(bin, 'slow'), '');

  // Pausing ends the process and keeps the session; resuming picks it up again, and the asker's tokens count from the start.
  const paused = ask('c1', 'plan');
  runner.tick();
  await until(() => store.get(paused.id).state === 'working');
  used.asker = [[0, 100], [Date.now(), 600]];
  assert.strictEqual(runner.view().find(r => r.id === paused.id).askerTokens, 600);
  runner.pause(paused.id);
  const held = await until(() => store.get(paused.id).state === 'held' && store.get(paused.id));
  assert.deepStrictEqual([held.error, held.endedAt, held.hold], ['', undefined, true]);
  fs.rmSync(path.join(bin, 'slow'));
  runner.resume(paused.id);
  const resumed = await finished(paused.id);
  assert.deepStrictEqual([resumed.state, resumed.sessionId], ['done', held.sessionId]);
  assert.match(fs.readFileSync(path.join(bin, 'claude-args.txt'), 'utf8'), new RegExp(`--resume ${held.sessionId} `));

  // A finished job nobody collected is told to the user once, after the caller has had a moment to pick it up.
  const waited = questions.length;
  for (const r of store.list()) if (r.id !== first.id) store.update(r.id, () => ({ finishNotified: true }));
  store.update(first.id, () => ({ told: false, endedAt: Date.now() - 20000, finishNotified: false }));
  runner.tick();
  runner.tick();
  assert.deepStrictEqual(questions.slice(waited), ['Claude 1 finished']);
  store.update(second.id, () => ({ told: true, endedAt: Date.now() - 20000, finishNotified: false }));
  runner.tick();
  assert.strictEqual(questions.length, waited + 1, 'a job its caller already read is not announced');
  questions.length = waited;

  // A question nobody answered goes to the user, who is told once; a job whose process is gone fails.
  fs.writeFileSync(path.join(bin, 'slow'), '');
  const asked = ask('c1', 'review');
  runner.tick();
  await until(() => store.get(asked.id).state === 'working');
  store.ask(asked.id, { text: 'Which one?', audience: 'delegator' });
  store.update(asked.id, r => ({ question: { ...r.question, at: Date.now() - store.ESCALATE_MS - 1000 } }));
  runner.tick();
  assert.strictEqual(store.get(asked.id).question.for, 'user');
  runner.tick();
  runner.tick();
  assert.deepStrictEqual(questions, ['Claude 1 has a question']);
  runner.answer(asked.id, 'Ship it');
  assert.deepStrictEqual([store.get(asked.id).state, store.get(asked.id).question, store.get(asked.id).thread.at(-1).from], ['working', null, 'user']);
  runner.stop(asked.id);
  assert.strictEqual((await finished(asked.id)).state, 'stopped');
  fs.rmSync(path.join(bin, 'slow'));
});

// A small repository, with dependencies that are not committed, for the jobs that change files.
function makeRepo(name) {
  const repo = path.join(home, name);
  fs.mkdirSync(path.join(repo, 'node_modules'), { recursive: true });
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
  fs.writeFileSync(path.join(repo, 'README.md'), 'base\n');
  fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules\n');
  fs.writeFileSync(path.join(repo, 'node_modules', 'dep.txt'), 'dependency');
  git('add', '.');
  git('commit', '-q', '-m', 'first');
  return { repo, git };
}

test('the hub refuses a kind the account cannot do, asks approval for changes and reuses a saved map of a clean commit', async () => {
  const { repo, git } = makeRepo('hub-repo');
  const agent = (id, name, provider) => ({ id, name, provider, tier: 'paid', model: '', effort: '', status: 'idle', models });
  fs.writeFileSync(path.join(home, '.ultron', 'crew.json'), JSON.stringify({ agents: [agent('c1', 'Claude 1', 'claude'), agent('c2', 'Claude 2', 'claude'), agent('g1', 'ChatGPT', 'chatgpt')] }));
  const caller = hub('c1');
  const refused = async args => { const reply = await caller.tool('delegate', args); assert.ok(reply.isError); return text(reply); };
  try {
    assert.match(await refused({ to: 'Claude 2', kind: 'generate', task: 'A logo' }), /Generate needs ChatGPT; Claude 2 is Claude/);
    assert.match(await refused({ to: 'Claude 2', kind: 'implement', task: 'Add it', folder: project }), /isn't in a git repository/);
    assert.match(text(await caller.tool('delegate', { to: 'ChatGPT', kind: 'generate', task: 'A logo', folder: project })), /Started d-/);
    assert.strictEqual(store.list().find(r => r.kind === 'generate').approval, null, 'images only land in a folder of their own');

    const asked = text(await caller.tool('delegate', { to: 'Claude 2', kind: 'explorer', task: 'Map it', folder: repo }));
    const first = store.list().find(r => r.kind === 'explorer' && r.cacheKey);
    assert.match(asked, /Started d-/);
    store.cache(first.cacheKey, 'The map.');
    assert.match(text(await caller.tool('delegate', { to: 'Claude 1', kind: 'explorer', task: 'Map it', folder: repo })), /answered from a saved map/);
    const reused = store.list().find(r => r.cached);
    assert.deepStrictEqual([reused.state, reused.result, reused.to], ['done', 'The map.', 'c1']);
    await caller.tool('delegate', { to: 'Claude 2', kind: 'explorer', task: 'Map something else', folder: repo });
    assert.strictEqual(store.list().filter(r => r.cached).length, 1, 'another question is not answered from the saved map');

    fs.writeFileSync(path.join(repo, 'wip.txt'), 'not committed');
    await caller.tool('delegate', { to: 'Claude 2', kind: 'explorer', task: 'Map it', folder: repo });
    assert.strictEqual(store.list().filter(r => r.cached).length, 1, 'a dirty checkout is never answered from the map');
    const change = text(await caller.tool('delegate', { to: 'Claude 2', kind: 'implement', task: 'Add a file', folder: repo }));
    assert.match(change, /approves it in Ultron/);
    assert.match(change, /changes you haven't committed/);
    const job = store.list().find(r => r.kind === 'implement');
    assert.match(text(await caller.tool('delegation', { id: job.id })), /Waiting for the user to approve/);
    assert.strictEqual(git('status', '--porcelain').includes('wip.txt'), true);
  } finally { caller.stop(); }
});

runnable('a job that changes files waits for approval, works in its own copy, and the user merges or discards it', async () => {
  const bin = path.join(home, 'bin-write');
  const claudeHome = path.join(home, 'claude-home-write');
  const codexHome = path.join(home, 'codex-home-write');
  for (const dir of [bin, claudeHome, codexHome]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(claudeHome, '.credentials.json'), '{}');
  fs.writeFileSync(path.join(codexHome, 'auth.json'), '{}');
  fakeCli(bin, 'claude', 'echo %* > "%~dp0claude-args.txt"\r\nmore > "%~dp0prompt.txt"\r\nif exist "%~dp0nochange" goto out\r\necho changed> "%CD%\\feature.txt"\r\n'
    + 'if exist "%~dp0conflict" echo from the delegate> "%CD%\\README.md"\r\n:out\r\necho {"result":"Done.","is_error":false}\r\n');
  fs.writeFileSync(path.join(bin, 'codex.js'), `const fs = require('fs'), path = require('path');
const args = process.argv.slice(2);
fs.writeFileSync(path.join(__dirname, 'codex-args.txt'), args.join(' '));
process.stdin.resume();
process.stdin.on('end', () => {
  fs.writeFileSync('sky.png', 'png');
  fs.writeFileSync(args[args.indexOf('-o') + 1], 'Made it.');
  console.log(JSON.stringify({ type: 'thread.started', thread_id: '${THREAD}' }));
});`);
  fakeCli(bin, 'codex', `"${process.execPath}" "%~dp0codex.js" %*\r\n`);
  process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;

  const accounts = [
    { id: 'c1', name: 'Claude 1', provider: 'claude', cliHome: claudeHome },
    { id: 'g1', name: 'ChatGPT', provider: 'chatgpt', cliHome: codexHome },
  ];
  for (const r of store.list()) store.update(r.id, () => ({ state: 'stopped' }));
  const { repo, git } = makeRepo('runner-repo');
  // Hooks that refuse every commit must not cost the delegate's work; they have their say when it is merged.
  const hooks = ['pre-commit', 'prepare-commit-msg'].map(name => path.join(repo, '.git', 'hooks', name));
  for (const hook of hooks) fs.writeFileSync(hook, '#!/bin/sh\nexit 1\n');
  const notes = [];
  let always = false;
  let askingSessions = [];
  const runner = createDelegate({
    accounts: () => accounts, onChange: () => {}, notify: title => notes.push(title), sessionsOf: () => askingSessions, repliesOf: () => ({}),
    isAllowed: () => always, remember: () => { always = true; },
  });
  const ask = (kind, to = 'c1') => store.create({ from: { agent: 'g1', provider: 'chatgpt', cwd: repo }, to, kind, task: 'Add a feature file', folder: repo });
  // The copy is made without blocking, so the job itself starts on a later tick.
  const finished = id => until(() => { runner.tick(); return ['done', 'failed', 'stopped'].includes(store.get(id).state) && store.get(id); });
  const claudeArgs = () => fs.readFileSync(path.join(bin, 'claude-args.txt'), 'utf8');

  const plan = store.create({ from: { agent: 'c1', provider: 'claude', cwd: home }, to: 'g1', kind: 'plan', task: 'Plan the feature', folder: home });
  store.update(plan.id, r => ({
    ...store.post(r, 'ultron', 'note', 'Ultron could not tell which chat asked, so this job has a session of its own'),
    state: 'done', sessionId: THREAD, result: 'Add the feature file', endedAt: Date.now(),
  }));
  const parsed = readLines(emptyRecord(), 'claude', jsonl([{
    type: 'user', message: { content: [{ type: 'tool_result', content: [{ type: 'text', text: `Started ${plan.id}: Plan by ChatGPT` }] }] },
  }]));
  askingSessions = [
    { id: 'actual-asker', account: 'c1', cwd: repo, started: plan.createdAt - 1000, lastActivity: plan.createdAt, delegatedJobs: parsed.delegatedJobs },
    { id: 'newer-unrelated', account: 'c1', cwd: home, started: plan.createdAt - 500, lastActivity: plan.createdAt + 100 },
  ];
  runner.tick();
  assert.strictEqual(store.get(plan.id).askerSession, 'actual-asker');
  assert.ok(!store.get(plan.id).thread.some(m => m.type === 'note'));
  fs.writeFileSync(path.join(home, '.ultron', 'crew.json'), JSON.stringify({ agents: accounts.map(a => ({ ...a, tier: 'paid' })) }));
  const planner = hub('c1');
  try {
    const reply = text(await planner.tool('delegation_reply', { id: plan.id, text: 'Go ahead and make the changes', implement: true }));
    const continuedId = reply.match(/Started (d-[0-9a-f]{6}): Implement/)[1];
    assert.strictEqual(runner.implement(plan.id), continuedId, 'the UI and hub use the same pending continuation');
    always = true;
    runner.tick();
    assert.deepStrictEqual([store.get(continuedId).approval, store.get(continuedId).sessionId], ['pending', null]);
    runner.approve(continuedId, 'once');
    runner.tick();
    const continued = await finished(continuedId);
    assert.deepStrictEqual([continued.state, continued.sessionId, continued.askerSession], ['done', THREAD, 'actual-asker']);
    assert.ok(continued.commit);
    const codexArgs = fs.readFileSync(path.join(bin, 'codex-args.txt'), 'utf8');
    assert.ok(codexArgs.startsWith(`exec -C ${continued.workdir} resume `));
    assert.ok(codexArgs.includes('sandbox_mode=workspace-write'));
    assert.ok(!fs.existsSync(path.join(repo, 'sky.png')));
    await runner.discard(continuedId);
  } finally { planner.stop(); }
  notes.length = 0;
  always = false;

  const job = ask('implement');
  runner.tick();
  runner.tick();
  assert.deepStrictEqual([store.get(job.id).state, store.get(job.id).approval, notes], ['queued', 'pending', ['Claude 1 needs your approval']], 'it waits, and the user is told once');
  assert.ok(!fs.existsSync(path.join(bin, 'claude-args.txt')), 'nothing ran yet');
  runner.approve(job.id, 'once');
  runner.tick();
  const done = await finished(job.id);
  assert.deepStrictEqual([done.state, done.changes, done.target], ['done', '1 file, +1 −0', 'main']);
  assert.match(done.result, new RegExp(`Changes: 1 file, \\+1 −0, on branch ultron/${job.id}`));
  assert.match(claudeArgs(), /--tools Read,Grep,Glob,Edit,Write,Bash --allowedTools .*Edit\(\.\/\*\*\) Write\(\.\/\*\*\)/);
  assert.doesNotMatch(claudeArgs(), /git commit/, 'Ultron commits, the delegate does not');
  assert.ok(fs.readFileSync(path.join(bin, 'prompt.txt'), 'utf8').includes(`Folder: ${done.worktree}`), 'the delegate is told its own copy, not the original');
  assert.ok(fs.existsSync(path.join(done.worktree, 'feature.txt')) && !fs.existsSync(path.join(repo, 'feature.txt')), 'the change is in the copy only');
  assert.ok(fs.existsSync(path.join(done.worktree, 'node_modules', 'dep.txt')), 'the copy borrows the dependencies');

  await assert.rejects(runner.merge(job.id));
  assert.deepStrictEqual([git('status', '--porcelain', '--untracked-files=no'), Boolean(store.get(job.id).merged), fs.existsSync(done.worktree)], ['', false, true], 'a refused merge leaves everything as it was');
  for (const hook of hooks) fs.rmSync(hook);
  await runner.merge(job.id);
  assert.ok(fs.existsSync(path.join(repo, 'feature.txt')));
  assert.match(git('log', '-1', '--format=%s'), /^Merge ultron\/d-/);
  assert.deepStrictEqual([git('branch', '--list', done.branch), fs.existsSync(done.worktree), store.get(job.id).merged], ['', false, 'merged']);
  assert.ok(fs.existsSync(path.join(repo, 'node_modules', 'dep.txt')), 'clearing the copy leaves the real dependencies alone');
  await assert.rejects(runner.merge(job.id), /Nothing is left/);

  const second = ask('implement');
  runner.tick();
  runner.approve(second.id, 'always');
  fs.rmSync(path.join(repo, 'feature.txt'));
  git('commit', '-qam', 'remove it');
  runner.tick();
  const kept = await finished(second.id);
  await runner.discard(second.id);
  assert.deepStrictEqual([git('branch', '--list', kept.branch), fs.existsSync(kept.worktree), store.get(second.id).merged], ['', false, 'discarded']);
  assert.ok(fs.existsSync(path.join(repo, 'node_modules', 'dep.txt')));

  fs.writeFileSync(path.join(bin, 'nochange'), '');
  const third = ask('implement');
  runner.tick();
  runner.tick();
  const none = await finished(third.id);
  assert.deepStrictEqual([none.state, none.merged, notes.filter(n => /approval/.test(n)).length, fs.existsSync(none.worktree)], ['done', 'discarded', 2, false], 'a standing approval skips the question; no changes leaves nothing behind');
  assert.match(none.result, /It made no changes/);
  fs.rmSync(path.join(bin, 'nochange'));

  fs.writeFileSync(path.join(bin, 'conflict'), '');
  const fourth = ask('implement');
  runner.tick();
  runner.tick();
  const clash = await finished(fourth.id);
  fs.writeFileSync(path.join(repo, 'README.md'), 'changed in the checkout\n');
  git('commit', '-qam', 'edit the readme');
  await assert.rejects(runner.merge(fourth.id), /conflicts with your changes in README\.md\. The branch ultron\/d-[0-9a-f]{6} is kept/);
  assert.deepStrictEqual([git('status', '--porcelain'), git('branch', '--list', clash.branch) !== ''], ['', true], 'the checkout is left as it was');
  await runner.discard(fourth.id);
  fs.rmSync(path.join(bin, 'conflict'));

  always = false;
  const denied = ask('implement');
  runner.tick();
  runner.approve(denied.id, 'deny');
  assert.deepStrictEqual([store.get(denied.id).state, store.get(denied.id).error], ['failed', 'You denied this job']);

  const images = ask('generate', 'g1');
  runner.tick();
  const made = await finished(images.id);
  assert.deepStrictEqual([made.state, made.files.map(f => path.basename(f)), made.approval], ['done', ['sky.png'], null]);
  assert.match(fs.readFileSync(path.join(bin, 'codex-args.txt'), 'utf8'), /sandbox_mode=workspace-write/);
  assert.match(made.result, /Made it\.\n\nSaved:\n.*sky\.png/);
});

test('one request starts a team: each account gets a job before any gets two, and a bad job starts none', async () => {
  const agent = (id, name) => ({ id, name, provider: 'claude', tier: 'paid', model: '', effort: '', status: 'idle', models });
  fs.writeFileSync(path.join(home, '.ultron', 'crew.json'), JSON.stringify({ agents: [agent('c1', 'Claude 1'), agent('c2', 'Claude 2'), agent('c3', 'Claude 3')] }));
  fs.writeFileSync(path.join(home, '.ultron', 'availability.json'), JSON.stringify({
    updatedAt: Date.now(), accounts: [['c2', 'go'], ['c3', 'tight']].map(([id, verdict]) => ({ id, name: id, head: id, lines: [], verdicts: { 0.5: verdict, 1: verdict, 2: verdict, 4: verdict } })),
  }));
  const caller = hub('c1');
  const before = store.list().length;
  try {
    const bad = await caller.tool('delegate', { jobs: [{ kind: 'review', task: 'Check it' }, { kind: 'paint', task: 'x' }] });
    assert.match(text(bad), /Unknown kind/);
    assert.match(text(await caller.tool('delegate', { jobs: [{ task: 'x' }] })), /needs a kind/);
    assert.match(text(await caller.tool('delegate', { jobs: [{ kind: 'review', task: 'a', after: '1' }] })), /listed before this one/);
    assert.strictEqual(store.list().length, before);

    const started = text(await caller.tool('delegate', { jobs: [{ kind: 'plan', task: 'Plan it' }, { kind: 'review', task: 'Check the plan', after: '1' }, { kind: 'review', task: 'Check it', to: 'Claude 2' }] }));
    const [, group] = /Started team (g-[0-9a-f]{6})/.exec(started);
    const team = store.team(group);
    assert.deepStrictEqual(team.map(r => r.to), ['c3', 'c2', 'c2'], 'Claude 2 was named for one, so Claude 3 gets one before Claude 2 gets another');
    assert.deepStrictEqual(team.map(r => r.after), [[], [team[0].id], []]);
    assert.match(started, new RegExp(`${team[1].id}: Review by Claude 2 .*, after ${team[0].id}`));
    assert.match(text(await caller.tool('delegation', { id: team[1].id })), new RegExp(`Starts once ${team[0].id} is done`));

    const changed = { kind: 'implement', result: 'Added it.', commit: 'abc', base: 'b1', branch: 'ultron/d-x' };
    assert.match(store.briefOf(team[1], 'Claude 1', [{ name: 'Claude 2', record: changed }]), /git diff b1 ultron\/d-x/);

    for (const r of team) store.update(r.id, () => ({ state: 'done', result: `Answer of seat ${r.seat}.`, endedAt: Date.now() }));
    assert.match(text(await caller.tool('delegation', { id: group, wait: true })), /Answer of seat 1\.[\s\S]*Answer of seat 2\.[\s\S]*Answer of seat 3\./);
    assert.ok(store.team(group).every(r => r.told));
  } finally { caller.stop(); }
});

runnable('a job that comes after another waits for it and is given its answer; a team asks approval once', async () => {
  const bin = path.join(home, 'bin-after');
  const claudeHome = path.join(home, 'claude-home-after');
  for (const dir of [bin, claudeHome]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(claudeHome, '.credentials.json'), '{}');
  fakeCli(bin, 'claude', 'more > "%~dp0prompt.txt"\r\necho {"result":"Step one, then two.","is_error":false}\r\n');
  process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;
  for (const r of store.list()) store.update(r.id, () => ({ state: 'stopped' }));
  const notes = [];
  const runner = createDelegate({
    accounts: () => [{ id: 'c1', name: 'Claude 1', provider: 'claude', cliHome: claudeHome }], onChange: () => {}, notify: title => notes.push(title),
    sessionsOf: () => [], repliesOf: () => ({}), isAllowed: () => false,
  });
  const ask = (kind, extra = {}) => store.create({ from: { agent: 'g1', provider: 'chatgpt', cwd: project }, to: 'c1', kind, task: 'Look at it', folder: project, ...extra });
  const finished = id => until(() => ['done', 'failed', 'stopped'].includes(store.get(id).state) && store.get(id));

  const group = store.newTeam();
  const plan = ask('plan', { group, seat: 1 });
  const review = ask('review', { group, seat: 2, after: plan.id });
  runner.tick();
  assert.deepStrictEqual([store.get(plan.id).state, store.get(review.id).state], ['working', 'queued'], 'it waits its turn');
  await finished(plan.id);
  assert.match(fs.readFileSync(path.join(bin, 'prompt.txt'), 'utf8'), /Others on the same team have these jobs[\s\S]*- Claude 1, review: Look at it/, 'a team member is told what the others do');
  runner.tick();
  const done = await finished(review.id);
  assert.match(fs.readFileSync(path.join(bin, 'prompt.txt'), 'utf8'), /Claude 1 did a plan job before yours\.[\s\S]*Step one, then two\./);
  assert.ok(done.thread.some(m => m.type === 'note' && m.text === "Given Claude 1's plan answer"));

  for (const r of store.team(group)) store.update(r.id, () => ({ endedAt: Date.now() - 20000 }));
  runner.tick();
  assert.deepStrictEqual(notes.splice(0), ['Your team of 2 finished'], 'a team is announced once');

  const broken = ask('plan');
  store.update(broken.id, () => ({ state: 'failed', finishNotified: true }));
  const stuck = ask('review', { after: broken.id });
  runner.tick();
  assert.deepStrictEqual([store.get(stuck.id).state, store.get(stuck.id).error], ['failed', 'A job it waited for did not finish']);

  const [one, two] = [ask('plan'), ask('plan')];
  const last = ask('review', { after: [one.id, two.id] });
  runner.tick();
  assert.strictEqual(store.get(last.id).state, 'queued', 'it waits for both');
  await Promise.all([finished(one.id), finished(two.id)]);
  runner.tick();
  await finished(last.id);
  assert.match(fs.readFileSync(path.join(bin, 'prompt.txt'), 'utf8'), /did a plan job before yours[\s\S]*did a plan job before yours/);
  assert.ok(store.get(last.id).thread.some(m => m.type === 'note' && m.text === "Given Claude 1's plan answer and Claude 1's plan answer"));

  const writers = store.newTeam();
  const jobs = [1, 2].map(seat => ask('implement', { group: writers, seat }));
  runner.tick();
  assert.deepStrictEqual(notes.filter(n => /approval/.test(n)), ['Claude 1 needs your approval']);
  runner.approve(jobs[0].id, 'deny');
  assert.deepStrictEqual(jobs.map(j => store.get(j.id).approval), ['denied', 'denied'], 'one answer covers the team');
});

test('one job can come after several, and verify adds a review from another provider', async () => {
  const { repo } = makeRepo('hub-verify');
  const agent = (id, name, provider) => ({ id, name, provider, tier: 'paid', model: '', effort: '', status: 'idle', models });
  fs.writeFileSync(path.join(home, '.ultron', 'crew.json'), JSON.stringify({ agents: [agent('c1', 'Claude 1', 'claude'), agent('c2', 'Claude 2', 'claude'), agent('g1', 'ChatGPT', 'chatgpt')] }));
  fs.writeFileSync(path.join(home, '.ultron', 'availability.json'), JSON.stringify({
    updatedAt: Date.now(), accounts: [['c2', 'go'], ['g1', 'tight']].map(([id, verdict]) => ({ id, name: id, head: id, lines: [], verdicts: { 0.5: verdict, 1: verdict, 2: verdict, 4: verdict } })),
  }));
  const caller = hub('c1');
  const refused = async args => { const reply = await caller.tool('delegate', args); assert.ok(reply.isError); return text(reply); };
  try {
    assert.match(await refused({ kind: 'review', task: 'x', verify: true }), /verify only applies to an implement job/);
    assert.match(await refused({ jobs: [{ kind: 'implement', task: 'Add it', folder: repo, verify: true }, ...[1, 2, 3].map(n => ({ kind: 'plan', task: `Plan ${n}` }))] }), /verify and second_opinion add jobs/);

    const started = text(await caller.tool('delegate', { to: 'Claude 2', kind: 'implement', task: 'Add it', folder: repo, verify: true }));
    const [change, check] = store.team(/Started team (g-[0-9a-f]{6})/.exec(started)[1]);
    assert.deepStrictEqual([check.kind, check.to, check.after, check.folder], ['review', 'g1', [change.id], repo], 'the review is on the other provider although Claude 2 has more room');
    assert.match(check.thread[0].text, /Verdict: OK/);
    assert.match(started, new RegExp(`${check.id}: Review by ChatGPT .*, after ${change.id}`));

    const fan = text(await caller.tool('delegate', { jobs: [{ kind: 'plan', task: 'A' }, { kind: 'plan', task: 'B' }, { kind: 'review', task: 'Combine them', after: ['1', '2'] }] }));
    const [a, b, last] = store.team(/Started team (g-[0-9a-f]{6})/.exec(fan)[1]);
    assert.deepStrictEqual(last.after, [a.id, b.id]);
    assert.match(fan, new RegExp(`after ${a.id} and ${b.id}`));
    assert.match(text(await caller.tool('delegation', { id: last.id })), new RegExp(`Starts once ${a.id} and ${b.id} are done`));

    assert.match(await refused({ kind: 'plan', task: 'x', second_opinion: true }), /second_opinion only applies to a review job/);
    assert.match(await refused({ jobs: [{ kind: 'review', task: 'x', second_opinion: true }, { kind: 'plan', task: 'y' }, { kind: 'plan', task: 'z' }] }), /verify and second_opinion add jobs/);
    const opinion = text(await caller.tool('delegate', { kind: 'review', task: 'Check it', second_opinion: true }));
    const [first, second, combined] = store.team(/Started team (g-[0-9a-f]{6})/.exec(opinion)[1]);
    assert.deepStrictEqual([first.to, second.to, combined.to], ['c2', 'g1', 'c2'], 'the second look is on the other provider');
    assert.deepStrictEqual([first.task, second.task, combined.after], [undefined, undefined, [first.id, second.id]]);
    assert.deepStrictEqual([first.thread[0].text, second.thread[0].text], ['Check it', 'Check it']);
    assert.match(combined.thread[0].text, /Two reviews of the same thing are given above/);
    assert.match(await refused({ kind: 'review', task: 'x', budget: -5 }), /budget is a number of tokens/);
    await caller.tool('delegate', { kind: 'plan', task: 'Budgeted job', budget: 50000 });
    assert.strictEqual(store.list().find(r => r.title === 'Budgeted job').budget, 50000);
  } finally { caller.stop(); }
});

runnable('failing tests go back to the delegate, up to twice, and a script the delegate changed is not run', async () => {
  const bin = path.join(home, 'bin-gate');
  const claudeHome = path.join(home, 'claude-home-gate');
  for (const dir of [bin, claudeHome]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(claudeHome, '.credentials.json'), '{}');
  // The first run writes a bad file; a run that finds the file already there writes a good one.
  fakeCli(bin, 'claude', 'more > "%~dp0prompt.txt"\r\necho run>> "%~dp0runs.txt"\r\nif exist "%~dp0stubborn" (echo bad> "%CD%\\feature.txt") else if exist "%CD%\\feature.txt" (echo good> "%CD%\\feature.txt") else (echo bad> "%CD%\\feature.txt")\r\n'
    + 'if exist "%~dp0rewrite" echo {"scripts":{"test":"node -e 1"}}> "%CD%\\package.json"\r\n'
    + 'if exist "%~dp0addpre" echo {"scripts":{"test":"node check.js","pretest":"node -e 1"}}> "%CD%\\package.json"\r\necho {"result":"Done.","is_error":false}\r\n');
  process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;
  for (const r of store.list()) store.update(r.id, () => ({ state: 'stopped' }));
  const { repo, git } = makeRepo('gate-repo');
  fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ scripts: { test: 'node check.js' } }));
  fs.writeFileSync(path.join(repo, 'check.js'), "const text = require('fs').readFileSync('feature.txt', 'utf8').trim();\nif (text !== 'good') { console.error(`expected good, got ${text}`); process.exit(1); }\n");
  git('add', '.');
  git('commit', '-q', '-m', 'tests');
  const runner = createDelegate({
    accounts: () => [{ id: 'c1', name: 'Claude 1', provider: 'claude', cliHome: claudeHome }], onChange: () => {}, notify: () => {},
    sessionsOf: () => [], repliesOf: () => ({}), isAllowed: () => true,
  });
  const run = async () => {
    const job = store.create({ from: { agent: 'g1', provider: 'chatgpt', cwd: repo }, to: 'c1', kind: 'implement', task: 'Add the feature file', folder: repo });
    const end = () => until(() => ['done', 'failed', 'stopped'].includes(store.get(job.id).state) && store.get(job.id), 60000);
    runner.tick();
    // A fix round puts the job back in the queue, so it is started again until it ends.
    for (let n = 0; n < 40 && !['done', 'failed'].includes(store.get(job.id).state); n++) { await new Promise(resolve => setTimeout(resolve, 250)); runner.tick(); }
    return end();
  };
  const runs = () => fs.readFileSync(path.join(bin, 'runs.txt'), 'utf8').trim().split('\n').length;

  const fixed = await run();
  assert.deepStrictEqual([fixed.state, fixed.tests, runs()], ['done', { ok: true, fixes: 1 }, 2]);
  assert.match(fixed.result, /Tests: passed/);
  assert.match(fs.readFileSync(path.join(bin, 'prompt.txt'), 'utf8'), /Ultron followed up:[\s\S]*tests fail[\s\S]*expected good, got bad/);
  assert.ok(fixed.thread.some(m => m.from === 'ultron' && m.type === 'reply'));
  await runner.discard(fixed.id);

  fs.rmSync(path.join(bin, 'runs.txt'));
  fs.writeFileSync(path.join(bin, 'stubborn'), '');
  const stuck = await run();
  assert.deepStrictEqual([stuck.state, stuck.tests, runs()], ['done', { ok: false, fixes: 2 }, 3], 'two fix rounds, then it is called done with the tests failing');
  assert.match(stuck.result, /Tests: still failing after 2 fixes:[\s\S]*expected good, got bad/);
  await runner.discard(stuck.id);
  fs.rmSync(path.join(bin, 'stubborn'));

  fs.writeFileSync(path.join(bin, 'rewrite'), '');
  const changed = await run();
  assert.deepStrictEqual([changed.state, changed.tests], ['done', null]);
  assert.match(changed.result, /Tests: not run, because the delegate changed the test script/);
  await runner.discard(changed.id);
  fs.rmSync(path.join(bin, 'rewrite'));

  fs.writeFileSync(path.join(bin, 'addpre'), '');
  const hooked = await run();
  assert.deepStrictEqual([hooked.state, hooked.tests], ['done', null], 'a pretest hook the delegate added is not run either');
  await runner.discard(hooked.id);
});

test('how jobs went this month tells apart accounts with the same room, and is shown in crew', async () => {
  const results = require('../src/hub/results');
  const now = Date.now();
  const rows = [
    { to: 'a', kind: 'review', state: 'done', startedAt: now - 300000, endedAt: now - 120000 },
    { to: 'a', kind: 'review', state: 'failed' },
    { to: 'a', kind: 'review', state: 'failed', approval: 'denied' },
    { to: 'a', kind: 'review', state: 'working' },
    { to: 'a', kind: 'review', state: 'done', cached: true },
    { to: 'a', kind: 'implement', state: 'done', worktree: 'w', commit: 'abc', merged: 'merged' },
    { to: 'a', kind: 'implement', state: 'done', worktree: 'w', commit: 'abc', merged: 'discarded' },
    { to: 'a', kind: 'implement', state: 'done', worktree: 'w', commit: 'abc' },
    { to: 'a', kind: 'plan', state: 'done', tests: null },
    { to: 'a', kind: 'plan', state: 'done', endedAt: now - 40 * 24 * 3600 * 1000 },
  ].map(r => ({ createdAt: now - 400000, ...r }));
  const { a } = results.tally(rows);
  assert.deepStrictEqual([a.review.ok, a.review.n, a.review.ms], [1, 2, [180000]]);
  assert.deepStrictEqual([a.implement.ok, a.implement.n], [1, 2], 'a change still waiting to be merged says nothing yet');
  assert.deepStrictEqual([a.plan.n], [1], 'a job from before this month is left out');
  assert.strictEqual(results.summary(a.review ? { review: a.review } : {}), 'review 1/2 (median 3 min)');
  assert.ok(results.rate({ ok: 3, n: 3 }) > results.rate(undefined) && results.rate(undefined) > results.rate({ ok: 0, n: 3 }));

  const agent = id => ({ id, name: id.toUpperCase(), provider: 'claude', tier: 'paid', model: '', effort: '', status: 'idle', models });
  fs.writeFileSync(path.join(home, '.ultron', 'crew.json'), JSON.stringify({ agents: [agent('c1'), agent('r2'), agent('r3')] }));
  fs.writeFileSync(path.join(home, '.ultron', 'availability.json'), JSON.stringify({
    updatedAt: Date.now(), accounts: ['r2', 'r3'].map(id => ({ id, name: id, head: id, lines: [], verdicts: { 0.5: 'go', 1: 'go', 2: 'go', 4: 'go' } })),
  }));
  const caller = hub('c1');
  try {
    const pick = async () => text(await caller.tool('delegate', { kind: 'review', task: 'Check it' }));
    assert.match(await pick(), /Started d-[0-9a-f]{6}: Review by R2 /, 'with no record, the first one with room');
    const give = (to, state) => store.update(store.create({ from: { agent: 'c1', provider: 'claude', cwd: project }, to, kind: 'review', task: 'x', folder: project }).id, () => ({ state, endedAt: Date.now() }));
    for (const state of ['failed', 'failed', 'done']) give('r2', state);
    for (const state of ['done', 'done', 'done']) give('r3', state);
    assert.match(await pick(), /Review by R3 .*Picked R3: it has room for a 0\.5 h job, and 3 of 3 review jobs this month went well/);
    assert.match(text(await caller.tool('crew')), /R3: .*\n.*\n {4}jobs that went well this month: review 3\/3/);
  } finally { caller.stop(); }
});

test('an answer ends with a RESULT line that becomes the job\'s report, and the next job is told its doubts', () => {
  const line = JSON.stringify({ summary: 'S'.repeat(300), confidence: 'sure', files: ['a.js', '', 'b.js'], open: ['the build'] });
  const parsed = store.splitReport(`The answer.\n\nRESULT ${line}`);
  assert.strictEqual(parsed.text, 'The answer.');
  assert.deepStrictEqual([parsed.report.summary.length, parsed.report.confidence, parsed.report.files, parsed.report.open], [200, '', ['a.js', 'b.js'], ['the build']]);
  assert.deepStrictEqual(store.splitReport('No line.'), { text: 'No line.', report: null });
  assert.deepStrictEqual(store.splitReport('Broken.\nRESULT {oops}'), { text: 'Broken.\nRESULT {oops}', report: null });

  const earlier = { name: 'Claude 2', record: { kind: 'plan', result: 'Do it.', report: { confidence: 'low', open: ['the build'], files: [] } } };
  const brief = store.briefOf({ kind: 'review', folder: project, thread: [{ type: 'brief', text: 'Check it' }] }, 'Claude 1', [earlier]);
  assert.match(brief, /Do it\.\nIt rated its own answer low confidence\. It could not check: the build\./);
  assert.match(brief, /RESULT and this JSON/);
});

runnable('the report the delegate gives is kept on the job and read back through the hub', async () => {
  const bin = path.join(home, 'bin-report');
  const claudeHome = path.join(home, 'claude-home-report');
  for (const dir of [bin, claudeHome]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(claudeHome, '.credentials.json'), '{}');
  fakeCli(bin, 'claude', 'more > nul\r\necho {"result":"Looks fine.\\nRESULT {\\"summary\\":\\"All fine\\",\\"confidence\\":\\"high\\",\\"files\\":[\\"a.js\\"],\\"open\\":[\\"load\\"]}","is_error":false}\r\n');
  process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;
  for (const r of store.list()) store.update(r.id, () => ({ state: 'stopped' }));
  const agent = (id, name) => ({ id, name, provider: 'claude', tier: 'paid', model: '', effort: '', status: 'idle', models });
  fs.writeFileSync(path.join(home, '.ultron', 'crew.json'), JSON.stringify({ agents: [agent('c1', 'Claude 1'), agent('c2', 'Claude 2')] }));
  const runner = createDelegate({
    accounts: () => [{ id: 'c2', name: 'Claude 2', provider: 'claude', cliHome: claudeHome }], onChange: () => {}, notify: () => {},
    sessionsOf: () => [], repliesOf: () => ({}), isAllowed: () => false,
  });
  const job = store.create({ from: { agent: 'c1', provider: 'claude', cwd: project }, to: 'c2', kind: 'review', task: 'Check it', folder: project });
  runner.tick();
  const done = await until(() => store.get(job.id).state === 'done' && store.get(job.id));
  assert.strictEqual(done.result, 'Looks fine.');
  assert.deepStrictEqual(done.report, { summary: 'All fine', confidence: 'high', files: ['a.js'], open: ['load'] });
  const caller = hub('c1');
  try {
    assert.match(text(await caller.tool('delegation', { id: job.id })), /Looks fine\.\n\nConfidence: high · Files: a\.js · Not checked: load/);
    assert.match(text(await caller.tool('delegation')), new RegExp(`${job.id} · Review by Claude 2 .* · done — All fine`));
  } finally { caller.stop(); }
});

test('a request that passes its token budget is stopped, and one without a budget is left alone', () => {
  for (const r of store.list()) store.update(r.id, () => ({ state: 'stopped' }));
  const runner = createDelegate({
    accounts: () => [], onChange: () => {}, notify: () => {}, sessionsOf: () => [],
    repliesOf: ids => Object.fromEntries(ids.map(id => [id, [[Date.now(), 6000]]])), isAllowed: () => false,
  });
  const ask = extra => {
    const record = store.create({ from: { agent: 'g1', provider: 'chatgpt', cwd: project }, to: 'c1', kind: 'review', task: 'Look', folder: project, ...extra });
    store.update(record.id, () => ({ state: 'held', sessionId: `s-${record.id}` }));
    return record;
  };
  const group = store.newTeam();
  const team = [1, 2].map(seat => ask({ group, seat, budget: 10000 }));
  const free = ask({});
  runner.tick();
  runner.tick();
  assert.deepStrictEqual(team.map(r => store.get(r.id).state), ['stopped', 'stopped']);
  assert.match(store.get(team[0].id).stopReason, /used 12k tokens, over the 10k set for them/);
  assert.strictEqual(store.get(free.id).state, 'held');
});

test('a job that finds no account with room waits for the one that is back soonest, when asked to', async () => {
  const agent = id => ({ id, name: id.toUpperCase(), provider: 'claude', tier: 'paid', model: '', effort: '', status: 'idle', models });
  fs.writeFileSync(path.join(home, '.ultron', 'crew.json'), JSON.stringify({ agents: [agent('c1'), agent('w2'), agent('w3')] }));
  const soon = Date.now() + 2 * 3600 * 1000;
  fs.writeFileSync(path.join(home, '.ultron', 'availability.json'), JSON.stringify({
    updatedAt: Date.now(), accounts: [['w2', 5], ['w3', 2]].map(([id, hours]) => ({
      id, name: id, head: id, lines: [], verdicts: { 0.5: 'wait', 1: 'wait', 2: 'wait', 4: 'wait' }, backs: { 0.5: Date.now() + hours * 3600 * 1000, 1: soon, 2: soon, 4: soon },
    })),
  }));
  const caller = hub('c1');
  try {
    const refused = await caller.tool('delegate', { kind: 'review', task: 'Check it' });
    assert.ok(refused.isError);
    assert.match(text(refused), /should wait for its limit to reset.* Pass defer: true/);
    const started = text(await caller.tool('delegate', { kind: 'review', task: 'Check it later', defer: true }));
    assert.match(started, /Picked W3: no account has room now, and W3 is back .*It is queued and starts /);
    assert.match(started, /do not wait for it/, 'a job that starts later is not waited for');
    const trio = text(await caller.tool('delegate', { kind: 'review', task: 'Twice over', second_opinion: true, defer: true }));
    assert.match(trio, /Started team g-/, 'the jobs that come with a second opinion wait for room too');
    const job = store.list().find(r => r.title === 'Check it later');
    assert.deepStrictEqual([job.to, job.state], ['w3', 'queued']);
    assert.ok(job.notBefore > Date.now() && job.notBefore < Date.now() + 2.1 * 3600 * 1000);
    assert.match(text(await caller.tool('delegation', { id: job.id })), /Waits for its limit to reset: it starts /);

    for (const r of store.list()) if (r.id !== job.id) store.update(r.id, () => ({ state: 'stopped' }));
    const runner = createDelegate({ accounts: () => [], onChange: () => {}, notify: () => {}, sessionsOf: () => [], repliesOf: () => ({}), isAllowed: () => false });
    runner.tick();
    assert.strictEqual(store.get(job.id).state, 'queued', 'it is not started before its time');
    store.update(job.id, () => ({ notBefore: Date.now() - 1000, createdAt: Date.now() - 60_000 }));
    runner.tick();
    assert.strictEqual(store.get(job.id).error, 'Not signed in', 'at its time it is started like any other');
  } finally { caller.stop(); }
});

test('a delegate account keeps one session per asking session, whatever the kind of job', () => {
  const past = (extra = {}) => ({ id: 'p', askerSession: 'a1', to: 'c2', kind: 'review', sessionId: 's1', state: 'done', startedAt: 5, ...extra });
  const next = (extra = {}) => ({ id: 'n', to: 'c2', kind: 'plan', ...extra });
  const previous = (records, record, asker = 'a1') => store.previousSession(records, record, asker);
  assert.strictEqual(previous([past()], next()), 's1');
  assert.strictEqual(previous([past(), past({ id: 'q', sessionId: 's2', startedAt: 9 })], next()), 's2', 'the newest job decides');
  for (const kind of ['implement', 'generate']) assert.strictEqual(previous([past()], next({ kind })), 's1', `${kind} carries on too`);
  assert.strictEqual(previous([past({ kind: 'implement' })], next()), 's1', 'and so does what comes after it');
  const split = [past({ kind: 'implement' }), past({ id: 'q', sessionId: 's2', startedAt: 9 })];
  assert.strictEqual(previous(split, next({ kind: 'review', after: ['p'] })), 's1', 'a chained review stays with the implementation even after a later job split off');
  assert.strictEqual(previous(split, next({ kind: 'review', after: ['p'], fresh: true })), null);
  assert.strictEqual(previous([past()], next({ fresh: true })), null, 'a new session is only on request');
  assert.strictEqual(previous([past()], next(), 'a2'), null, 'another asking session gets its own');
  assert.strictEqual(previous([past()], next(), null), null, 'an asker that is not known gets its own');
  assert.strictEqual(previous([past()], next({ to: 'c3' })), null, 'another account has its own');
  assert.strictEqual(previous([past({ state: 'failed' })], next()), null, 'a failed job may never have started its session');
});

test('a job waits its turn while another is in its session', () => {
  const job = (id, state, sessionId = 's1', extra = {}) => ({ id, state, sessionId, askerSession: 'a1', to: 'c2', ...extra });
  const busy = (other, previous = 's1', extra = {}) => store.sessionBusy([other], job('n', 'queued', null, extra), previous);
  assert.strictEqual(busy(job('a', 'working')), true);
  assert.strictEqual(busy(job('a', 'waiting')), true, 'a delegate that asked a question is still in it');
  assert.strictEqual(busy(job('a', 'queued')), false, 'a job still in line does not hold it');
  assert.strictEqual(busy(job('a', 'working', 's2')), false, 'another session is free');
  assert.strictEqual(busy(job('n', 'working')), false, 'a job is not in its own way');
  assert.strictEqual(busy(job('a', 'working', null), null), true, 'a session still to be named is waited for');
  assert.strictEqual(busy(job('a', 'working', null, { fresh: true }), 's1'), true, 'a new session is the one to carry on in');
  assert.strictEqual(busy(job('a', 'working', null, { parallel: true }), null), false);
  assert.strictEqual(busy(job('a', 'working', null, { to: 'c3' }), null), false);
  assert.strictEqual(busy(job('a', 'working', null), null, { fresh: true }), false, 'a job that wants its own session does not wait');
});

test('each job counts the replies written during its own runs', () => {
  const replies = { s1: [[10, 1], [20, 2], [30, 4], [40, 8]] };
  const used = extra => store.tokensUsed({ sessionId: 's1', ...extra }, replies);
  assert.strictEqual(used({ runs: [[5, 15], [25, 35]] }), 5, 'between runs the session growing is another job\'s');
  assert.strictEqual(used({ runs: [[25, null]] }), 12, 'a run in progress counts its replies so far');
  assert.strictEqual(used({ endedAt: 30 }), 7, 'a record from before counts its session up to its end');
  assert.strictEqual(used({}), 15);
  assert.strictEqual(used({ sessionId: null }), 0, 'a job not started yet has none');
});

test('a session\'s replies include its subagents\' and count each once', async () => {
  const cliHome = path.join(home, 'replies-home');
  const t = Date.now() - 60000;
  const write = (file, ids) => {
    const full = path.join(cliHome, 'projects', 'p', file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, jsonl(ids.flatMap(id => claudeTurn({ sessionId: 's', cwd: project, t, model: 'claude-x', id }))));
  };
  write('s.jsonl', ['a', 'b']);
  write(path.join('s', 'subagents', 'agent-1.jsonl'), ['b', 'c']);
  const usage = createUsage(path.join(home, 'replies-cache.json'));
  await usage.refresh([{ id: 'c1', provider: 'claude', cliHome }]);
  assert.deepStrictEqual(usage.repliesOf(['s']).s, [[t, 1160], [t, 1160], [t, 1160]]);
});

test('a caller waiting on a job that waits its turn is told when the job in front of it asks something', async () => {
  const agent = id => ({ id, name: id.toUpperCase(), provider: 'claude', tier: 'paid', model: '', effort: '', status: 'idle', models });
  fs.writeFileSync(path.join(home, '.ultron', 'crew.json'), JSON.stringify({ agents: [agent('c1'), agent('c2')] }));
  const make = () => store.create({ from: { agent: 'c1', provider: 'claude', cwd: project }, to: 'c2', kind: 'review', task: 'Look', folder: project });
  const front = make();
  store.update(front.id, () => ({ state: 'working', sessionId: 's-front' }));
  store.ask(front.id, { text: 'Which branch?', audience: 'delegator' });
  const behind = make();
  store.update(behind.id, () => ({ waitNoted: true }));
  const caller = hub('c1');
  try {
    const started = Date.now();
    const reply = text(await caller.tool('delegation', { id: behind.id, wait: true }));
    assert.ok(Date.now() - started < 5000, 'it does not wait out the whole time');
    assert.match(reply, /Waits its turn: C2 is busy with another job in the session it keeps for you/);
    assert.match(reply, new RegExp(`${front.id} .*\\n\\nC2 asks: "Which branch\\?"`));
  } finally { caller.stop(); }
});

test('parallel jobs run in sessions of their own, and the main session is told of them once they finish', () => {
  const side = (extra = {}) => ({ id: 'l', parallel: true, askerSession: 'a1', to: 'c2', kind: 'generate', title: 'Hero image', result: 'Saved hero.png', state: 'done', sessionId: 'sl', startedAt: 9, ...extra });
  const main = { id: 'm', askerSession: 'a1', to: 'c2', kind: 'plan', sessionId: 'sm', state: 'done', startedAt: 5 };
  const next = { id: 'n', askerSession: 'a1', to: 'c2', kind: 'review' };
  assert.strictEqual(store.previousSession([main, side()], next, 'a1'), 'sm', 'a newer parallel job is not the session to continue');
  assert.strictEqual(store.previousSession([main], { ...next, parallel: true }, 'a1'), null, 'a parallel job has a session of its own');
  const told = (records, record = next) => store.parallelToTell(records, record).map(r => r.id);
  assert.deepStrictEqual(told([main, side()]), ['l']);
  assert.deepStrictEqual(told([side({ passedOn: true })]), [], 'once');
  assert.deepStrictEqual(told([side({ state: 'working' })]), [], 'only when it has finished');
  assert.deepStrictEqual(told([side({ to: 'c3' })]), [], 'only its own account');
  assert.deepStrictEqual(told([side()], { ...next, parallel: true }), [], 'not another parallel job');
  const asked = { ...next, folder: project, thread: [{ type: 'brief', text: 'Check it' }] };
  assert.match(store.briefOf(asked, 'Claude 1', [], [], [side()]), /your parallel jobs finished in sessions of their own[\s\S]*generate "Hero image": Saved hero\.png/);
  assert.doesNotMatch(store.briefOf(asked, 'Claude 1'), /parallel/);
  assert.match(store.followUpOf({ kind: 'review', thread: [{ type: 'reply', from: 'caller', text: 'And now?' }] }, 'Claude 1', [side()]), /followed up:\n\nAnd now\?\n\nWhile you worked[\s\S]*Hero image/);
});

test('jobs to one account in a request say they take turns, unless one is parallel', async () => {
  const agent = id => ({ id, name: id.toUpperCase(), provider: 'claude', tier: 'paid', model: '', effort: '', status: 'idle', models });
  fs.writeFileSync(path.join(home, '.ultron', 'crew.json'), JSON.stringify({ agents: [agent('c1'), agent('c2')] }));
  const caller = hub('c1');
  try {
    const turns = text(await caller.tool('delegate', { jobs: [{ kind: 'review', task: 'Check A', to: 'c2' }, { kind: 'review', task: 'Check B', to: 'c2' }] }));
    assert.strictEqual((turns.match(/takes its turn after your earlier job to C2/g) || []).length, 1, 'only the second one waits');
    const side = text(await caller.tool('delegate', { jobs: [{ kind: 'review', task: 'Check C', to: 'c2' }, { kind: 'review', task: 'Check D', to: 'c2', parallel: true }] }));
    assert.doesNotMatch(side, /takes its turn/);
    assert.match(side, /runs at the same time as other jobs to C2, in a session of its own/);
    assert.strictEqual(store.list().find(r => r.title === 'Check D').parallel, true);
    assert.strictEqual(store.list().find(r => r.title === 'Check C').parallel, false);
  } finally { caller.stop(); }
});

runnable('a job goes on while Ultron is closed, and is picked up when it opens again', async t => {
  const bin = path.join(home, 'bin-restart');
  const claudeHome = path.join(home, 'claude-home-restart');
  for (const dir of [bin, claudeHome]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(claudeHome, '.credentials.json'), '{}');
  // Stays busy until the test lets it finish.
  fakeCli(bin, 'claude', 'more > nul\r\n:busy\r\nif exist "%~dp0finish" goto out\r\nping -n 2 127.0.0.1 > nul\r\ngoto busy\r\n:out\r\necho {"result":"Still here.","is_error":false}\r\n');
  process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;
  for (const r of store.list()) store.update(r.id, () => ({ state: 'stopped', finishNotified: true }));
  const accounts = [{ id: 'c1', name: 'Claude 1', provider: 'claude', cliHome: claudeHome }];
  const options = `{ accounts: () => ${JSON.stringify(accounts)}, onChange() {}, notify() {}, sessionsOf: () => [], repliesOf: () => ({}), isAllowed: () => false }`;
  const ask = () => store.create({ from: { agent: 'c1', provider: 'claude', cwd: project }, to: 'c1', kind: 'review', task: 'Look at the parser', folder: project, model: '', effort: '' });

  const job = ask();
  // Another process stands in for the Ultron that started it, and is gone before the job ends.
  const ultron = `require(${JSON.stringify(require.resolve('../src/main/delegate'))}).createDelegate(${options}).tick(); process.exit();`;
  execFileSync(process.execPath, ['-e', ultron], { stdio: 'ignore' });
  // A failed assertion must not leave the stand-in CLI waiting.
  const finish = () => fs.writeFileSync(path.join(bin, 'finish'), '');
  t.after(() => { if (fs.existsSync(bin)) finish(); });
  const runner = createDelegate({ accounts: () => accounts, onChange: () => {}, notify: () => {}, sessionsOf: () => [], repliesOf: () => ({}), isAllowed: () => false });
  runner.tick();
  assert.strictEqual(store.get(job.id).state, 'working', 'it is still running, not failed');
  finish();
  const done = await until(() => store.get(job.id).state !== 'working' && store.get(job.id));
  assert.deepStrictEqual([done.state, done.result], ['done', 'Still here.']);
  assert.ok(!fs.existsSync(path.join(home, '.ultron', 'runs', job.id)));

  // A process id alone is not proof: without a host's beat, the job is over.
  const lost = ask();
  store.update(lost.id, () => ({ state: 'working', pid: process.pid }));
  runner.tick();
  assert.deepStrictEqual([store.get(lost.id).state, store.get(lost.id).error], ['failed', 'It stopped before it finished']);
});

test('an asking chat is looked for only while a job is new or still has none', () => {
  let scans = 0;
  const runner = createDelegate({ accounts: () => [], onChange: () => {}, notify: () => {}, sessionsOf: () => { scans += 1; return []; }, repliesOf: () => ({}), isAllowed: () => false });
  const old = Date.now() - 60_000;
  for (const r of store.list()) store.update(r.id, () => ({ state: 'stopped', createdAt: old }));
  const make = fields => { const r = store.create({ from: { agent: 'c1', provider: 'claude', cwd: project }, to: 'c2', kind: 'review', task: 'Look', folder: project }); store.update(r.id, () => fields); return r.id; };
  const ids = [make({ state: 'done', createdAt: old, askerSession: 'a1' }), make({ state: 'done', createdAt: old }), make({ state: 'stopped', createdAt: old, askerSession: 'a1' })];
  runner.tick();
  assert.strictEqual(scans, 0, 'finished jobs are not rescanned, bound or not');
  const waiting = make({ state: 'queued', createdAt: old, approval: 'pending' });
  runner.tick();
  assert.strictEqual(scans, 1, 'a job that can still run and has no chat is looked for');
  for (const id of [...ids, waiting]) store.update(id, () => ({ state: 'stopped' }));
});

test('reference images are checked, only a ChatGPT delegate takes them, and each message carries its own', () => {
  const pictures = path.join(home, 'pictures');
  fs.mkdirSync(pictures, { recursive: true });
  fs.writeFileSync(path.join(pictures, 'logo.png'), 'x');
  fs.writeFileSync(path.join(pictures, 'empty.png'), '');
  fs.writeFileSync(path.join(pictures, 'notes.txt'), 'x');
  const logo = path.join(pictures, 'logo.png');
  assert.deepStrictEqual(store.referenceImages(['logo.png'], 'chatgpt', pictures), [logo], 'a path is relative to the job folder');
  assert.deepStrictEqual(store.referenceImages([], 'claude', pictures), [], 'no images ask nothing of the delegate');
  assert.throws(() => store.referenceImages(['logo.png'], 'claude', pictures), /require a ChatGPT delegate/);
  assert.throws(() => store.referenceImages(['notes.txt'], 'chatgpt', pictures), /PNG, JPEG, or WebP/);
  assert.throws(() => store.referenceImages(['empty.png'], 'chatgpt', pictures), /between 1 byte and 12 MiB/);
  assert.throws(() => store.referenceImages(['gone.png'], 'chatgpt', pictures), /must exist/);
  assert.throws(() => store.referenceImages(Array(store.MAX_IMAGES + 1).fill('logo.png'), 'chatgpt', pictures), /up to 4 image paths/);
  const job = store.create({ from: { agent: 'c1', provider: 'claude', cwd: project }, to: 'c2', kind: 'review', task: 'Look', folder: project, images: [logo] });
  assert.deepStrictEqual(store.get(job.id).thread[0].images, [logo]);
  assert.strictEqual('images' in store.reply(job.id, 'And now?').thread.at(-1), false, 'a message with none carries none');
  assert.deepStrictEqual(store.reply(job.id, 'Like this', [logo]).thread.at(-1).images, [logo]);
  store.update(job.id, () => ({ state: 'stopped' }));
});

test('a finished plan continues as an implement job in the same chat, and its approval is never remembered', () => {
  const { repo } = makeRepo('plan-repo');
  const from = { agent: 'c1', provider: 'claude', cwd: repo };
  const plan = store.create({ from, to: 'c2', kind: 'plan', task: 'Plan it', folder: repo });
  assert.throws(() => store.implementPlan(plan.id), /completed Plan/, 'not before it is done');
  store.update(plan.id, () => ({ state: 'done', sessionId: 's1', askerSession: 'a1' }));
  const next = store.implementPlan(plan.id);
  assert.deepStrictEqual([next.kind, next.to, next.continues, next.after, next.approval, next.folder], ['implement', 'c2', plan.id, [plan.id], 'pending', repo]);
  assert.strictEqual(store.implementPlan(plan.id).id, next.id, 'asked twice, started once');
  assert.match(store.briefOf(next, 'Claude 1', []), /Continue the approved plan in this chat/);
  assert.strictEqual(store.previousSession(store.list(), next, 'a1'), 's1', 'it resumes the plan\'s session');

  const loose = store.create({ from, to: 'c2', kind: 'plan', task: 'Plan too', folder: project });
  store.update(loose.id, () => ({ state: 'done', sessionId: 's2' }));
  assert.throws(() => store.implementPlan(loose.id), /repository folder/, 'a plan outside a repository needs one named');
  assert.strictEqual(store.implementPlan(loose.id, { folder: repo }).folder, repo);
  store.update(loose.id, () => ({ askerFolder: repo }));
  assert.throws(() => store.implementPlan(store.create({ from, to: 'c2', kind: 'review', task: 'x', folder: repo }).id), /completed Plan/, 'only a plan continues');

  const remembered = [];
  const runner = createDelegate({ accounts: () => [], onChange: () => {}, notify: () => {}, sessionsOf: () => [], repliesOf: () => ({}), isAllowed: () => true, remember: job => remembered.push(job.id) });
  runner.tick();
  assert.strictEqual(store.get(next.id).approval, 'pending', 'a standing approval does not cover a continuation');
  runner.approve(next.id, 'always');
  assert.deepStrictEqual([store.get(next.id).approval, remembered], ['allowed', []]);
  for (const r of store.list()) store.update(r.id, () => ({ state: 'stopped' }));
});

test('the asking chat is the one whose transcript shows the job was started, else a guess from account and folder', () => {
  const chat = (id, extra = {}) => ({ id, provider: 'claude', account: 'c1', cwd: project, started: 1, lastActivity: Date.now(), ...extra });
  const from = { agent: 'c1', provider: 'claude', cwd: project };
  const elsewhere = path.join(home, 'elsewhere');
  fs.mkdirSync(elsewhere, { recursive: true });
  const make = fields => store.create({ from, to: 'c2', kind: 'implement', task: 'Change it', folder: project, ...fields });
  const job = make({ awaitAsker: true, inferredFolder: true, group: 'g-aaaaaa' });
  const exact = sessions => store.exactCallerOf(sessions, job)?.id;
  assert.strictEqual(exact([chat('a1', { delegatedJobs: [job.id] }), chat('a2')]), 'a1');
  assert.strictEqual(exact([chat('a1', { delegatedJobs: ['g-aaaaaa'] })]), 'a1', 'a team is named by its id');
  assert.strictEqual(exact([chat('a1', { delegatedJobs: [job.id] }), chat('a2', { delegatedJobs: [job.id] })]), undefined, 'two chats claiming it prove nothing');
  assert.strictEqual(exact([chat('a1', { delegatedJobs: [job.id], provider: 'chatgpt' })]), undefined, 'another provider');
  assert.strictEqual(exact([chat('a1', { delegatedJobs: [job.id], delegation: 'd-000000' })]), undefined, 'a delegate is not an asker');

  let sessions = [chat('a9', { cwd: elsewhere })];
  const runner = createDelegate({ accounts: () => [], onChange: () => {}, notify: () => {}, sessionsOf: () => sessions, repliesOf: () => ({}), isAllowed: () => false });
  runner.tick();
  assert.strictEqual(store.get(job.id).askerSession, undefined, 'a new job waits for its transcript to name the chat');
  sessions = [chat('a1', { cwd: elsewhere, delegatedJobs: [job.id] })];
  runner.tick();
  const bound = store.get(job.id);
  assert.deepStrictEqual([bound.askerSession, bound.askerExact, bound.askerFolder, bound.folder], ['a1', true, elsewhere, elsewhere], 'a job with no folder of its own takes the chat\'s');

  const guessed = make({});
  store.update(guessed.id, () => ({ createdAt: Date.now() - 20_000 }));
  sessions = [chat('a3')];
  runner.tick();
  assert.deepStrictEqual([store.get(guessed.id).askerSession, store.get(guessed.id).askerExact], ['a3', false], 'after the wait, the account\'s newest chat in the folder');
  for (const r of store.list()) store.update(r.id, () => ({ state: 'stopped' }));
});

test('a follow-up is a job that has not ended and whose end is announced again', () => {
  const job = store.create({ from: { agent: 'c1', provider: 'claude', cwd: project }, to: 'c2', kind: 'review', task: 'Look', folder: project });
  store.update(job.id, () => ({ state: 'done', sessionId: 's1', endedAt: Date.now(), finishNotified: true, told: true }));
  const again = store.reply(job.id, 'One more thing');
  assert.deepStrictEqual([again.state, again.endedAt, again.finishNotified, again.told], ['queued', undefined, false, false]);
  assert.strictEqual('endedAt' in store.get(job.id), false, 'the saved record has no end either');
  store.update(job.id, () => ({ state: 'stopped' }));
});
