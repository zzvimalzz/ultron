'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

// The modules resolve the home folder at load time, so it points at a temp one first.
const TEMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ultron-agents-'));
Object.assign(process.env, { HOME: TEMP, USERPROFILE: TEMP, LOCALAPPDATA: path.join(TEMP, 'Local'), APPDATA: path.join(TEMP, 'Roaming') });

const { agentHomes, connectAgents, disconnectAgents, setupOf } = require('../src/main/agents');

const at = (...parts) => path.join(TEMP, ...parts);
const read = file => fs.readFileSync(file, 'utf8');
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };

const accounts = [
  { id: 'one', provider: 'claude', cliHome: '', dataDir: at('profile') },
  { id: 'two', provider: 'claude', cliHome: at('second') },
  { id: 'chat', provider: 'chatgpt', cliHome: '' },
];
const mine = {
  [at('.claude', 'CLAUDE.md')]: '# My rules\n\nBe brief.\n',
  [at('.claude', 'settings.json')]: JSON.stringify({ theme: 'dark', hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'echo mine' }] }] } }, null, 2),
  [at('.claude.json')]: JSON.stringify({ mcpServers: { other: { command: 'x' } } }, null, 2),
  [at('.claude', 'skills', 'deploy', 'SKILL.md')]: 'my own',
  [at('.codex', 'config.toml')]: "model = 'x'\n\n[mcp_servers.other]\ncommand = 'a'\n",
  [at('profile', 'claude_desktop_config.json')]: JSON.stringify({ mcpServers: {} }, null, 2),
};

test.after(() => fs.rmSync(TEMP, { recursive: true, force: true }));

test('connecting sets every agent up, and uninstalling leaves only what was there before', () => {
  for (const [file, text] of Object.entries(mine)) write(file, text);
  fs.mkdirSync(at('second'));
  assert.deepStrictEqual(agentHomes(accounts).map(h => h.account), [undefined, undefined, 'two']);

  connectAgents(accounts, at('vault'));
  for (const account of accounts) assert.deepStrictEqual(setupOf(account), { hub: true, instruction: true, skills: 2, total: 2 });
  assert.match(read(at('.claude', 'CLAUDE.md')), /use the `kiss` and `repo-structure` skills/);
  const args = file => JSON.parse(read(file)).mcpServers['ultron-hub'].args.slice(1);
  assert.deepStrictEqual(args(at('.claude.json')), ['claude']);
  assert.deepStrictEqual(args(at('second', '.claude.json')), ['claude', 'two']);
  assert.deepStrictEqual(args(at('profile', 'claude_desktop_config.json')), ['claude', 'one']);

  disconnectAgents(accounts);
  assert.strictEqual(read(at('.claude', 'CLAUDE.md')), mine[at('.claude', 'CLAUDE.md')]);
  assert.strictEqual(read(at('.claude', 'skills', 'deploy', 'SKILL.md')), 'my own');
  assert.strictEqual(read(at('.codex', 'config.toml')), mine[at('.codex', 'config.toml')]);
  for (const file of [at('.claude.json'), at('.claude', 'settings.json'), at('profile', 'claude_desktop_config.json')]) {
    assert.deepStrictEqual(JSON.parse(read(file)), JSON.parse(mine[file]));
  }
  assert.ok(!fs.existsSync(at('.codex', 'AGENTS.md')));
  assert.ok(!fs.existsSync(at('.claude', 'skills', 'kiss')) && !fs.existsSync(at('second', 'CLAUDE.md')));
  assert.strictEqual(setupOf(accounts[2]).hub, false);
});

test('one agent folder with an unreadable config does not stop the others being connected', () => {
  write(at('.claude.json'), '{ not json');
  connectAgents(accounts, at('vault'));
  assert.strictEqual(read(at('.claude.json')), '{ not json', 'what it could not read is left as it was');
  assert.deepStrictEqual([setupOf(accounts[1]).hub, setupOf(accounts[2]).hub], [true, true]);
  assert.match(read(at('.claude', 'CLAUDE.md')), /use the `kiss` and `repo-structure` skills/);
  disconnectAgents(accounts);
});
