'use strict';
const test = require('node:test');
const assert = require('node:assert');
const childProcess = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

// Every path the modules resolve at load time points at a temp folder, never the real user data.
const TEMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ultron-accounts-'));
Object.assign(process.env, { HOME: TEMP, USERPROFILE: TEMP, LOCALAPPDATA: path.join(TEMP, 'Local'), APPDATA: path.join(TEMP, 'Roaming') });

const { CLIS, cliEnv, modelArgs, signedIn, signInStamp, spawnCli } = require('../src/hub/cli');
const { blankAccount, createStore, migrate } = require('../src/main/config');
const { availableTargets, openAccount } = require('../src/main/targets');

const acct = (provider, cliHome = '') => ({ id: `${provider}-1`, provider, cliHome });

test('an account from a newer version stays in config without offering a launch target', async () => {
  const account = acct('future-provider');
  const config = migrate({ accounts: [account] });
  assert.ok(config.accounts.includes(account));
  assert.deepStrictEqual(availableTargets(account, config.accounts), []);
  await assert.rejects(openAccount(account, '', config.accounts), /requires a newer version/);
});

test('cliEnv sets the home variable only for an account with its own home', () => {
  const base = { PATH: 'x', ELECTRON_RUN_AS_NODE: '1' };
  assert.deepStrictEqual(cliEnv(acct('claude'), base), { PATH: 'x' });
  assert.deepStrictEqual(cliEnv(acct('claude', 'C:\\homes\\one'), base), { PATH: 'x', CLAUDE_CONFIG_DIR: 'C:\\homes\\one' });
  assert.strictEqual(cliEnv(acct('chatgpt', 'C:\\homes\\two'), base).CODEX_HOME, 'C:\\homes\\two');
  const { XDG_DATA_HOME, XDG_CONFIG_HOME, XDG_STATE_HOME } = cliEnv(acct('opencode', TEMP), base);
  assert.deepStrictEqual([XDG_DATA_HOME, XDG_CONFIG_HOME, XDG_STATE_HOME], [['.local', 'share'], ['.config'], ['.local', 'state']].map(parts => path.join(TEMP, ...parts)));
  assert.strictEqual(base.ELECTRON_RUN_AS_NODE, '1');
});

test('signedIn only checks that the credentials file exists', () => {
  const home = fs.mkdtempSync(path.join(TEMP, 'home-'));
  assert.strictEqual(signedIn(acct('claude', home)), false);
  fs.writeFileSync(path.join(home, CLIS.claude.credentials), '');
  assert.strictEqual(signedIn(acct('claude', home)), true);
  assert.strictEqual(signedIn(acct('chatgpt', home)), false);
});

test('OpenCode is signed in once its database holds a sign-in', () => {
  const home = fs.mkdtempSync(path.join(TEMP, 'opencode-'));
  const account = acct('opencode', home);
  assert.strictEqual(signedIn(account), false);
  const dir = path.join(home, '.local', 'share', 'opencode');
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, 'opencode.db'));
  db.exec('CREATE TABLE credential (integration_id TEXT, time_updated INTEGER)');
  assert.strictEqual(signedIn(account), false);
  db.prepare('INSERT INTO credential VALUES (?, ?)').run('opencode', 1000);
  db.close();
  assert.deepStrictEqual([signedIn(account), signInStamp(account)], [true, 1000]);
});

test('the first OpenCode account is the installed one and later ones are CLI only; none joins the crew yet', () => {
  const { publish } = require('../src/main/crew');
  const first = blankAccount('opencode', []);
  const second = blankAccount('opencode', [first]);
  assert.deepStrictEqual([first.cliHome, first.openWith, first.dataDir], ['', 'opencode-desktop', path.join(TEMP, 'Roaming', 'ai.opencode.desktop')]);
  assert.deepStrictEqual([second.cliHome, second.openWith, second.dataDir], [path.join(TEMP, '.ultron', 'homes', second.id), 'opencode-cli', '']);
  assert.ok(!availableTargets(first, [first]).some(t => t.id === 'vscode'));

  publish({ accounts: [first], memory: { dir: TEMP } }, {}, []);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(TEMP, '.ultron', 'crew.json'), 'utf8')).agents, []);
});

test('a new account gets its own CLI home under the hub folder, created when the account is saved', async () => {
  const fresh = blankAccount('chatgpt', []);
  assert.strictEqual(fresh.cliHome, path.join(TEMP, '.ultron', 'homes', fresh.id));
  assert.strictEqual(fs.existsSync(fresh.cliHome), false);
  const store = createStore(path.join(TEMP, 'config.json'));
  await store.load();
  store.update({ accounts: [fresh] });
  assert.strictEqual(fs.existsSync(fresh.cliHome), true);
});

test('reorder follows the given ids, ignores unknown ones and keeps accounts it was not told about', async () => {
  const file = path.join(TEMP, 'order.json');
  const store = createStore(file);
  await store.load();
  store.update({ accounts: ['a', 'b', 'c'].map(id => ({ id, provider: 'claude', cliHome: '' })) });
  assert.deepStrictEqual(store.reorder(['c', 'x', 'a']).accounts.map(a => a.id), ['c', 'a', 'b']);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).accounts.map(a => a.id), ['c', 'a', 'b']);
});

test('a second ChatGPT account opens in the CLI because the desktop app holds one account', async () => {
  const first = blankAccount('chatgpt', []);
  const second = blankAccount('chatgpt', [first]);
  assert.strictEqual(first.openWith, 'chatgpt-desktop');
  assert.strictEqual(second.openWith, 'codex-cli');
  const lockOf = (account, id) => availableTargets(account, [first, second]).find(t => t.id === id)?.locked ?? null;
  assert.ok([null, 'ChatGPT Desktop holds one account'].includes(lockOf(second, 'chatgpt-desktop')));
  assert.strictEqual(lockOf(first, 'chatgpt-desktop'), null);
  await assert.rejects(openAccount(second, 'chatgpt-desktop', [first, second]), /isn't installed|holds one account/);
});

test('spawnCli runs npm shims through cmd.exe and everything else directly', () => {
  const calls = [];
  const real = childProcess.spawn;
  childProcess.spawn = (...args) => { calls.push(args); return {}; };
  try {
    spawnCli('C:\\bin\\codex.cmd', ['exec', 'a b'], { cwd: 'x' });
    spawnCli('C:\\bin\\claude.exe', ['-p'], { cwd: 'y' });
  } finally {
    childProcess.spawn = real;
  }
  assert.strictEqual(calls[0][0], 'cmd.exe');
  assert.deepStrictEqual(calls[0][1], ['/d', '/s', '/c', '"C:\\bin\\codex.cmd exec "a b""']);
  assert.strictEqual(calls[0][2].windowsVerbatimArguments, true);
  assert.strictEqual(calls[0][2].cwd, 'x');
  assert.deepStrictEqual(calls[1], ['C:\\bin\\claude.exe', ['-p'], { cwd: 'y' }]);
});

test('arguments with quotes reach an npm shim whole and cannot start another command', { skip: process.platform !== 'win32' }, async () => {
  const bin = fs.mkdtempSync(path.join(TEMP, 'shim '));
  fs.writeFileSync(path.join(bin, 'echo.js'), "require('fs').writeFileSync(require('path').join(__dirname, 'args.json'), JSON.stringify(process.argv.slice(2)));");
  fs.writeFileSync(path.join(bin, 'tool.cmd'), `@echo off\r\n"${process.execPath}" "%~dp0echo.js" %*\r\n`);
  const args = ['a "quoted" word', 'x" & echo pwned> "pwned.txt', 'trailing\\', 'C:\\a b\\', '{"env":{"A":"1 & 2"}}'];
  await new Promise((resolve, reject) => spawnCli(path.join(bin, 'tool.cmd'), args, { cwd: bin, stdio: 'ignore' }).once('error', reject).once('close', resolve));
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(bin, 'args.json'), 'utf8')), args);
  assert.ok(!fs.existsSync(path.join(bin, 'pwned.txt')));
});

test('an unreadable config is kept, and the last good one is used', async () => {
  const folder = fs.mkdtempSync(path.join(TEMP, 'config-'));
  const file = path.join(folder, 'config.json');
  const names = store => store.get().accounts.map(x => x.name);
  const open = async () => { const store = createStore(file); await store.load(); return store; };
  fs.writeFileSync(file, JSON.stringify({ accounts: [{ id: 'a', provider: 'claude', name: 'Work', cliHome: '' }] }));
  assert.deepStrictEqual(names(await open()), ['Work']);

  fs.writeFileSync(file, '{"accounts": [');
  assert.deepStrictEqual(names(await open()), ['Work']);
  const kept = fs.readdirSync(folder).find(name => name.includes('.unreadable-'));
  assert.strictEqual(fs.readFileSync(path.join(folder, kept), 'utf8'), '{"accounts": [');
});

test('a config that reads fine is used even when its backup cannot be written', async () => {
  const folder = fs.mkdtempSync(path.join(TEMP, 'config-'));
  const file = path.join(folder, 'config.json');
  fs.writeFileSync(file, JSON.stringify({ accounts: [{ id: 'a', provider: 'claude', name: 'Work', cliHome: '' }] }));
  fs.mkdirSync(`${file}.bak`);
  const store = createStore(file);
  await store.load();
  assert.strictEqual(store.get().accounts[0].name, 'Work');
  assert.deepStrictEqual(fs.readdirSync(folder).sort(), ['config.json', 'config.json.bak']);
});

test('modelArgs builds the arguments for each CLI from the chosen model and effort', () => {
  const both = { model: 'sonnet', effort: 'low' };
  assert.deepStrictEqual(modelArgs({ provider: 'claude', ...both }), ['--model', 'sonnet', '--effort', 'low']);
  assert.deepStrictEqual(modelArgs({ provider: 'claude', model: '', effort: 'low' }), ['--effort', 'low']);
  assert.deepStrictEqual(modelArgs({ provider: 'chatgpt', ...both }), ['-m', 'sonnet', '-c', 'model_reasoning_effort=low']);
  assert.deepStrictEqual(modelArgs({ provider: 'chatgpt', model: 'm', effort: '' }), ['-m', 'm']);
  assert.deepStrictEqual(modelArgs({ provider: 'chatgpt', model: '', effort: '' }), []);
});

test('migrate keeps the model, drops the old leader, roles and crew fields, and the connect switch', () => {
  const config = migrate({
    accounts: [{ provider: 'claude', model: 'opus', roles: ['qa'], inCrew: true, maxRuns: 3 }, { provider: 'chatgpt' }],
    crew: { connected: true, leader: 'claude-1', memoryDir: 'D:\vault' }, ultron: { lastFolder: 'x' },
  });
  const [claude, chatgpt] = config.accounts;
  assert.deepStrictEqual([claude.model, claude.effort, chatgpt.model], ['opus', '', '']);
  assert.deepStrictEqual(['roles', 'inCrew', 'maxRuns'].filter(key => key in claude || key in chatgpt), []);
  assert.strictEqual(config.crew, undefined);
  assert.strictEqual(config.memory.dir, 'D:\vault');
  assert.strictEqual('ultron' in config, false);
});

test('Gemini and Grok are launch-only: web target only, no CLI home, never in the roster', () => {
  const { installs, isLaunchOnly } = require('../src/main/targets');
  const { publish, liveMap } = require('../src/main/crew');
  const gemini = blankAccount('gemini', []);
  const grok = blankAccount('grok', [gemini]);
  const claude = { ...blankAccount('claude', []), id: 'claude-1' };
  assert.deepStrictEqual([isLaunchOnly('gemini'), isLaunchOnly('grok'), isLaunchOnly('claude')], [true, true, false]);
  assert.deepStrictEqual([gemini.name, grok.name, gemini.openWith, gemini.cliHome], ['Gemini 1', 'Grok 1', 'web', '']);
  assert.strictEqual(grok.color, 0, 'Grok starts black and white');
  assert.deepStrictEqual(availableTargets(gemini, [gemini, grok]).map(t => t.id), ['web']);
  assert.strictEqual(signedIn(gemini), false);
  assert.deepStrictEqual(installs().gemini, { label: 'Gemini', color: 9, launchOnly: true });
  assert.strictEqual(gemini.color, 9, 'Gemini starts in periwinkle');

  const config = { accounts: [gemini, grok, claude], memory: { dir: TEMP } };
  publish(config, {}, []);
  const published = JSON.parse(fs.readFileSync(path.join(TEMP, '.ultron', 'crew.json'), 'utf8'));
  assert.deepStrictEqual(published.agents.map(a => a.id), ['claude-1']);
  assert.deepStrictEqual(liveMap(config, []), { memoryDir: TEMP, sessions: [], delegations: [], memoryEvents: [] });
});

test('migrate gives a launch-only account the web target', () => {
  const [gemini] = migrate({ accounts: [{ provider: 'gemini' }] }).accounts;
  assert.strictEqual(gemini.openWith, 'web');
});
