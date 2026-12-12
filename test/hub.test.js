'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { identityOf } = require('../src/hub/who');

const SERVER = path.join(__dirname, '..', 'src', 'hub', 'server.js');

function startHub(home, provider, cwd, extraEnv = {}, account = []) {
  const child = spawn(process.execPath, [SERVER, provider, ...account], { cwd, env: { ...process.env, USERPROFILE: home, HOME: home, CLAUDE_CODE_ACCOUNT_UUID: '', CLAUDE_CONFIG_DIR: '', ...extraEnv } });
  const pending = new Map();
  let buffer = '';
  let nextId = 1;
  child.stdout.on('data', chunk => {
    buffer += chunk;
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const msg = JSON.parse(buffer.slice(0, nl));
      buffer = buffer.slice(nl + 1);
      pending.get(msg.id)(msg);
    }
  });
  child.on('exit', code => pending.forEach(resolve => resolve({ error: { message: `hub exited with ${code}` } })));
  const call = (method, params) => new Promise(resolve => {
    const id = nextId++;
    pending.set(id, resolve);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
  const tool = async (name, args = {}) => (await call('tools/call', { name, arguments: args })).result;
  return { call, tool, stop: () => child.kill() };
}

test('hub shares memory and routes messages between agents', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ultron-hub-'));
  const project = path.join(home, 'project');
  fs.mkdirSync(path.join(home, '.ultron'), { recursive: true });
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(home, '.ultron', 'crew.json'), JSON.stringify({
    agents: [
      { id: 'c1', name: 'Claude 1', provider: 'claude', model: '', effort: '', tier: 'paid', status: 'working' },
      { id: 'c2', name: 'Claude 2', provider: 'claude', model: '', effort: '', tier: 'paid', status: 'idle' },
      { id: 'g1', name: 'ChatGPT', provider: 'chatgpt', model: 'gpt-x', effort: 'high', tier: 'free', status: 'idle' },
    ],
  }));
  fs.writeFileSync(path.join(home, '.ultron', 'sessions.json'), JSON.stringify([{ agent: 'c2', provider: 'claude', cwd: project, last: Date.now() }]));

  const claude = startHub(home, 'claude', project);
  const chatgpt = startHub(home, 'chatgpt', home);
  try {
    const init = await claude.call('initialize', { protocolVersion: '2025-06-18', clientInfo: { name: 'claude-code' } });
    assert.match(init.result.instructions, /Claude 1, Claude 2, ChatGPT/);
    assert.doesNotMatch(init.result.instructions, /leader/i);
    const { tools } = (await claude.call('tools/list')).result;
    assert.deepStrictEqual(tools.map(t => t.name), ['crew', 'availability', 'delegate', 'delegation', 'delegation_reply', 'delegation_answer', 'delegation_control', 'context', 'recall', 'remember', 'update', 'forget', 'send_message', 'check_inbox']);

    const crewText = (await claude.tool('crew')).content[0].text;
    assert.match(crewText, /Claude 2 \(you\): paid · default · idle/);
    assert.match(crewText, /ChatGPT: free · gpt-x\/high · idle/);
    assert.match(init.result.instructions, /Use the crew tool/);
    assert.match((await claude.tool('availability')).content[0].text, /No usage figures yet/);
    fs.writeFileSync(path.join(home, '.ultron', 'availability.json'), JSON.stringify({ updatedAt: Date.now(), accounts: [
      { id: 'c1', name: 'Claude 1', head: 'paid, idle. For a 1-hour job it has room.', lines: ['weekly limit: 20% used.'] },
      { id: 'c2', name: 'Claude 2', head: 'paid, idle. For a 1-hour job it is paused.', lines: [] },
    ] }));
    const available = (await claude.tool('availability')).content[0].text;
    assert.match(available, /Checked just now/);
    assert.match(available, /- Claude 1: paid, idle\. For a 1-hour job it has room\.\n {4}weekly limit: 20% used\./);
    assert.match(available, /- Claude 2 \(you\): .*paused/);
    assert.ok(init.result.instructions.includes(path.join(home, '.ultron', 'memory')));
    const noteText = 'Tag v* to publish the installer.';
    assert.match((await claude.tool('remember', { kind: 'session', title: 'Release process', text: noteText })).content[0].text, /Saved to sessions\//);
    assert.match((await chatgpt.tool('recall', { query: 'installer tag' })).content[0].text, /Release process/);
    assert.match((await claude.tool('context')).content[0].text, /# Memory/);
    assert.ok((await claude.tool('remember', { kind: 'fact', text: 'password: hunter2' })).isError);
    await claude.tool('remember', { kind: 'area', title: 'Garden', text: 'Water the beds.' });
    await claude.tool('update', { file: 'areas/garden.md', text: '# Garden\n\nWater daily.\n' });
    await claude.tool('forget', { file: 'areas/garden.md' });

    assert.ok((await claude.tool('send_message', { to: 'nobody', text: 'hi' })).isError);
    await claude.tool('send_message', { to: 'ChatGPT', text: 'Please draw a GIF of the mascot.' });
    assert.match((await chatgpt.tool('check_inbox')).content[0].text, /From Claude 2 .*\n.*GIF of the mascot/);
    assert.match((await chatgpt.tool('check_inbox')).content[0].text, /No new messages/);

    const events = fs.readFileSync(path.join(home, '.ultron', 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.deepStrictEqual(events.map(e => `${e.type}:${e.action || ''}`), [
      'memory:saved', 'memory:recalled', 'memory:context', 'memory:saved', 'memory:updated', 'memory:archived', 'message:',
    ]);
    assert.deepStrictEqual(events.filter(e => e.type === 'memory').map(e => e.title), ['session: Release process', 'installer tag', 'memory', 'area: Garden', 'Garden', 'Garden']);
    assert.ok(!JSON.stringify(events).includes(noteText));
    assert.strictEqual(events[6].from.agent, 'c2');

    assert.ok((await claude.tool('send_message', { to: 'ChatGPT', text: 'password: hunter2' })).isError);
    await claude.tool('recall', { query: 'password: hunter2' });
    const stored = fs.readFileSync(path.join(home, '.ultron', 'events.jsonl'), 'utf8');
    const logged = fs.readFileSync(path.join(home, '.ultron', 'logs', 'activity.log'), 'utf8');
    assert.ok(!stored.includes('hunter2') && !logged.includes('hunter2'));
    assert.ok(!logged.includes('mascot') && !logged.includes(noteText) && !logged.includes('installer tag'));
    const calls = logged.trim().split('\n').map(l => JSON.parse(l)).filter(e => e.event === 'hub.tool');
    assert.ok(calls.some(c => c.tool === 'remember' && c.ok && c.account === 'c2' && c.client === 'claude-code'));
    assert.ok(calls.some(c => c.tool === 'send_message' && !c.ok && c.error));
  } finally {
    claude.stop();
    chatgpt.stop();
  }
});

test('the hub names the account from its entry, then its sign-in, then its folder', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ultron-who-'));
  const agent = (id, name, extra) => ({ id, name, provider: 'claude', tier: 'paid', status: 'idle', ...extra });
  fs.mkdirSync(path.join(home, '.ultron'), { recursive: true });
  fs.writeFileSync(path.join(home, '.ultron', 'crew.json'), JSON.stringify({ agents: [agent('a', 'First', { identity: identityOf('uuid-a') }), agent('b', 'Second')] }));
  fs.writeFileSync(path.join(home, '.ultron', 'sessions.json'), JSON.stringify([{ agent: 'b', provider: 'claude', cwd: home, last: 1 }]));
  const you = async (env, account) => {
    const hub = startHub(home, 'claude', home, env, account);
    try { return /- (\w+) \(you\)/.exec((await hub.tool('crew')).content[0].text)?.[1]; } finally { hub.stop(); }
  };
  assert.strictEqual(await you({}), 'Second');
  assert.strictEqual(await you({ CLAUDE_CODE_ACCOUNT_UUID: 'uuid-a' }), 'First');
  assert.strictEqual(await you({ CLAUDE_CODE_ACCOUNT_UUID: 'uuid-a' }, ['b']), 'Second');
});

test('Codex config keeps other tables when the hub entry is removed', () => {
  const { withoutHubTables } = require('../src/main/agents');
  const toml = [
    'model = "x"', '', '[mcp_servers.other]', "command = 'a'", '',
    '[mcp_servers.ultron-hub]', "command = 'b'", '', '[mcp_servers.ultron-hub.env]', "K = '1'", '',
    '[profiles.p]', 'k = 1',
  ].join('\n');
  const out = withoutHubTables(toml);
  assert.doesNotMatch(out, /ultron-hub|command = 'b'|K = '1'/);
  assert.match(out, /\[mcp_servers\.other\]\ncommand = 'a'/);
  assert.match(out, /\[profiles\.p\]\nk = 1/);
});
