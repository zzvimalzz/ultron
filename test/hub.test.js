'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const SERVER = path.join(__dirname, '..', 'src', 'hub', 'server.js');

function startHub(home, provider, cwd, extraEnv = {}) {
  const child = spawn(process.execPath, [SERVER], { cwd, env: { ...process.env, USERPROFILE: home, HOME: home, ULTRON_PROVIDER: provider, ...extraEnv } });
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
    const init = await claude.call('initialize', { protocolVersion: '2025-06-18' });
    assert.match(init.result.instructions, /Claude 1, Claude 2, ChatGPT/);
    assert.doesNotMatch(init.result.instructions, /leader/i);
    const { tools } = (await claude.call('tools/list')).result;
    assert.deepStrictEqual(tools.map(t => t.name), ['crew', 'context', 'recall', 'remember', 'update', 'forget', 'obsidian_search', 'obsidian_read', 'obsidian_save', 'send_message', 'check_inbox']);

    const crewText = (await claude.tool('crew')).content[0].text;
    assert.match(crewText, /Claude 2 \(you\): paid · default · idle/);
    assert.match(crewText, /ChatGPT: free · gpt-x\/high · idle/);
    assert.match(init.result.instructions, /Use the crew tool/);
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
  } finally {
    claude.stop();
    chatgpt.stop();
  }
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

test('connected agents see Obsidian notes and a stale revision cannot replace a newer save', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ultron-obsidian-'));
  const hub = path.join(home, '.ultron');
  const vault = path.join(home, 'notes');
  fs.mkdirSync(hub);
  fs.mkdirSync(path.join(vault, '.obsidian'), { recursive: true });
  const file = 'Study/Methods.md';
  fs.mkdirSync(path.join(vault, 'Study'));
  fs.writeFileSync(path.join(vault, file), '# Methods\nInitial research note.\n');
  const configure = obsidianDir => fs.writeFileSync(path.join(hub, 'crew.json'), JSON.stringify({ agents: [], obsidianDir }));
  configure(vault);
  const claude = startHub(home, 'claude', home);
  const codex = startHub(home, 'chatgpt', home);
  const content = result => result.content[0].text;
  try {
    const init = await claude.call('initialize');
    assert.ok(init.result.instructions.includes(vault));
    assert.match(content(await codex.tool('context')), /Use obsidian_search and obsidian_read/);
    assert.strictEqual(content(await claude.tool('obsidian_search', { query: 'research' })), file);
    const { revision } = JSON.parse(content(await claude.tool('obsidian_read', { file })));

    const newText = '# Methods\nRevised research note.\n';
    const edits = await Promise.all([
      claude.tool('obsidian_save', { file, revision, text: newText }),
      codex.tool('obsidian_save', { file, revision, text: newText }),
    ]);
    assert.strictEqual(edits.filter(result => !result.isError).length, 1);
    assert.strictEqual(fs.readFileSync(path.join(vault, file), 'utf8'), newText);
    assert.ok((await codex.tool('obsidian_save', { file, revision, text: 'Stale text' })).isError);
    const finding = { file: 'Study/Finding.md', text: '# Finding\nA reusable result.\n' };
    assert.ok(!(await codex.tool('obsidian_save', finding)).isError);
    assert.ok((await claude.tool('obsidian_save', finding)).isError);
    assert.strictEqual(JSON.parse(content(await claude.tool('obsidian_read', { file: finding.file }))).text, finding.text);
    assert.ok((await claude.tool('obsidian_save', { file: '../outside.md', text: 'Outside' })).isError);
    assert.ok((await claude.tool('obsidian_save', { file: '.obsidian/settings.md', text: 'Hidden' })).isError);
    assert.ok(!fs.existsSync(path.join(hub, 'memory', finding.file)));
    assert.deepStrictEqual(fs.readdirSync(path.join(vault, 'Study')).sort(), ['Finding.md', 'Methods.md']);

    const nested = { file: 'New/Folder/Idea.md', text: '# Idea\n' };
    assert.ok(!(await codex.tool('obsidian_save', nested)).isError);
    assert.strictEqual(content(await claude.tool('obsidian_search')).split('\n')[0], nested.file);

    const history = path.join(hub, 'obsidian-history', 'notes', 'Study');
    assert.strictEqual(fs.readFileSync(path.join(history, fs.readdirSync(history)[0]), 'utf8'), '# Methods\nInitial research note.\n');

    const lock = path.join(vault, 'Study', '.Methods.md.ultron-write');
    fs.writeFileSync(lock, 'left by a crash');
    const retry = { file, text: newText, revision: JSON.parse(content(await claude.tool('obsidian_read', { file }))).revision };
    assert.match(content(await claude.tool('obsidian_save', retry)), /Another save is in progress/);
    const old = new Date(Date.now() - 5 * 60 * 1000);
    fs.utimesSync(lock, old, old);
    assert.ok(!(await claude.tool('obsidian_save', retry)).isError);

    const events = fs.readFileSync(path.join(hub, 'events.jsonl'), 'utf8').trim().split('\n').map(JSON.parse).filter(e => e.type === 'obsidian');
    for (const [action, title] of [['searched', 'research'], ['read', file], ['updated', file], ['created', finding.file]]) {
      assert.ok(events.some(e => e.action === action && e.title === title), `${action} ${title}`);
    }

    configure('');
    assert.match(content(await codex.tool('obsidian_read', { file })), /Choose an Obsidian vault/);
  } finally {
    claude.stop();
    codex.stop();
  }
});
