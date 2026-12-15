'use strict';
// Opens every screen in the real app on a synthetic home and fails if any of them throws or stays empty.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { writeDelegationFixture, writeFixtureHome } = require('./fixtures');

const ROOT = path.join(__dirname, '..');
// In plain Node the electron package is just the path to its executable.
const ELECTRON = require('electron');

const click = selector => `document.querySelector(${JSON.stringify(selector)}).click();`;
const count = selector => `document.querySelectorAll(${JSON.stringify(selector)}).length`;
const step = (name, js) => ({ name, js, wait: 700, shot: false });

const STEPS = [
  step('accounts', count('#page-accounts .acct')),
  step('drawer', `${click('#page-accounts [data-edit]')} 1`),
  step('drawerClosed', "document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); 1"),
  ...['usage', 'forecast', 'settings', 'ultron', 'delegation'].flatMap(page => [
    step(`open-${page}`, `${click(`[data-page="${page}"]`)} 1`),
    step(page, count(`#page-${page} *:not(.skeleton)`)),
  ]),
  ...['memory', 'health', 'map'].flatMap(tab => [
    step(`open-${tab}`, `${click(`#page-ultron [data-seg="tab"] [data-value="${tab}"]`)} 1`),
    step(tab, count('#page-ultron *:not(.skeleton)')),
  ]),
  step('skill', `${click('[data-page="settings"]')} ${click('[data-skill-new]')} ${count('#modal textarea')}`),
  step('help', `${click('[data-page="delegation"]')} ${click('#page-delegation [data-help]')} ${count('#drawer .dg-help-item')}`),
  step('open-conversations', `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); ${click('#page-delegation [data-seg="dgview"] [data-value="chats"]')} ${count('#page-delegation .dg-chat-row')}`),
  step('conversation', `${click('#page-delegation .dg-chat-row')} ${count('#page-delegation .dg-msg')}`),
  step('conversation-job', `${click('#page-delegation .dg-tag')} ${count('#page-delegation .dg-thread .dg-msg')}`),
];

test('every screen opens without an error', async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ultron-screens-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const home = path.join(temp, 'home');
  writeFixtureHome(home, { days: 10 });
  writeDelegationFixture(home, { from: 'one', to: 'two' });
  const userData = path.join(temp, 'data');
  const out = path.join(temp, 'out');
  fs.mkdirSync(userData, { recursive: true });
  const account = (id, provider, name) => ({ id, provider, name, dataDir: path.join(temp, id), cliHome: '', openWith: 'web', color: 0, mascot: {} });
  fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({ setupDone: true, accounts: [account('one', 'claude', 'Claude'), account('two', 'chatgpt', 'ChatGPT')] }));
  fs.writeFileSync(path.join(temp, 'steps.json'), JSON.stringify(STEPS));

  const env = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'Roaming'), LOCALAPPDATA: path.join(home, 'Local') };
  delete env.ELECTRON_RUN_AS_NODE;
  await new Promise((resolve, reject) => execFile(ELECTRON, [path.join(ROOT, 'tools', 'snapshot.js'), out, path.join(temp, 'steps.json'), userData],
    { env, timeout: 45000 }, err => (err ? reject(err) : resolve())));

  const results = JSON.parse(fs.readFileSync(path.join(out, 'results.json'), 'utf8'));
  for (const { name } of STEPS) assert.ok(results[name] > 0, `${name}: ${results[name]}`);
  const logged = fs.readFileSync(path.join(home, '.ultron', 'logs', 'activity.log'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  // A CLI's plan check depends on what the machine has installed, not on the screens.
  assert.deepStrictEqual(logged.filter(e => e.ok === false && e.event !== 'plan.check'), []);
});
