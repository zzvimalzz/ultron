'use strict';
// Opens every screen in the real app on a synthetic home and fails if any of them throws or stays empty.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, execFileSync } = require('child_process');
const { claudeTurn, jsonl, writeDelegationFixture, writeFixtureHome } = require('./fixtures');

const ROOT = path.join(__dirname, '..');
// In plain Node the electron package is just the path to its executable.
const ELECTRON = require('electron');

const click = selector => `document.querySelector(${JSON.stringify(selector)}).click();`;
const count = selector => `document.querySelectorAll(${JSON.stringify(selector)}).length`;
const step = (name, js) => ({ name, js, wait: 700, shot: false });

const STEPS = [
  step('accounts', count('#page-accounts .acct')),
  step('drawer', `${click('#page-accounts .acct:has(.mascot-chatgpt) [data-edit]')} 1`),
  step('mascot-accessories-fit', `(() => {
    const picks = [...document.querySelectorAll('#drawer [data-accessory]')];
    return picks.length > 1 && picks.every(pick => {
      const frame = pick.getBoundingClientRect();
      const art = pick.querySelector('.m-all').getBoundingClientRect();
      return art.height > 0 && art.height <= 32 && art.top >= frame.top + 2 && art.bottom < frame.bottom;
    });
  })()`),
  // A name still being typed is saved when Escape closes the drawer.
  step('drawerClosed', `(() => {
    const field = document.querySelector('#drawer [data-field="name"]');
    field.focus();
    document.execCommand('selectAll');
    document.execCommand('insertText', false, 'Renamed');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    return 1;
  })()`),
  step('typed-name-saved', "document.querySelector('#page-accounts').textContent.includes('Renamed')"),
  ...['usage', 'forecast', 'settings', 'ultron', 'delegation'].flatMap(page => [
    step(`open-${page}`, `${click(`[data-page="${page}"]`)} 1`),
    step(page, count(`#page-${page} *:not(.skeleton)`)),
  ]),
  ...['memory', 'health', 'map'].flatMap(tab => [
    step(`open-${tab}`, `${click(`#page-ultron [data-seg="tab"] [data-value="${tab}"]`)} 1`),
    step(tab, count('#page-ultron *:not(.skeleton)')),
  ]),
  step('skill', `${click('[data-page="settings"]')} ${click('[data-skill-new]')} ${count('#modal textarea')}`),
  step('skill-keeps-text', `(() => {
    document.querySelector('#modal textarea').value = 'Half a skill';
    document.querySelector('#modal').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return document.querySelector('#modal textarea')?.value === 'Half a skill';
  })()`),
  step('skill-closed', "document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); 1"),
  step('help', `${click('[data-page="delegation"]')} ${click('#page-delegation [data-help]')} ${count('#drawer .dg-help-item')}`),
  // One card for the plan, implementation and review of a session, another for the parallel job.
  step('delegation-session-cards', `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    ${count('#page-delegation .dg-job')} === 2 && ${count('#page-delegation .dg-job:is([data-open="d-100001"], [data-open="d-100004"])')} === 2`),
  step('delegation-shared-thread', `${click('#page-delegation .dg-job[data-open="d-100001"]')}
    ${count('#page-delegation .dg-relay.big .dg-m .mascot')} === 2 && ${count('#page-delegation .dg-facts .dg-split i')} === 2
    && !document.querySelector('#page-delegation .dg-legend').textContent.includes('–')
    && ${count('#page-delegation .dg-thread .dg-msg')} === 8
    && [...new Set([...document.querySelectorAll('#page-delegation .dg-thread .dg-tag')].map(tag => tag.textContent))].join() === 'Plan,Implement,Review'
    && !!document.querySelector('#page-delegation [data-merge="d-100002"]') && !document.querySelector('#page-delegation [data-open]')`),
  step('discard-asks', `${click('#page-delegation [data-discard="d-100002"]')} ${count('#modal.open .btn.danger, #modal .btn.danger')}`),
  step('discard-cancelled', `${click('#modal [data-close]')} !!document.querySelector('#page-delegation [data-discard="d-100002"]')`),
  step('delegation-folder-fits', `(() => {
    const folder = document.querySelector('.dg-facts [data-folder]');
    const name = folder.querySelector('span');
    const session = document.querySelector('.dg-facts [data-copy]');
    return name.scrollWidth > name.clientWidth && getComputedStyle(name).textOverflow === 'ellipsis' &&
      folder.getBoundingClientRect().right <= session.getBoundingClientRect().left;
  })()`),
  step('open-conversations', `${click('#page-delegation [data-back]')} ${click('#page-delegation [data-seg="dgview"] [data-value="chats"]')} ${count('#page-delegation .dg-chat-row')}`),
  step('conversation', `${click('#page-delegation .dg-chat-row')} ${count('#page-delegation .dg-msg')}`),
  step('delegation-parallel-session', `${click('#page-delegation [data-back]')} ${click('#page-delegation [data-seg="dgview"] [data-value="active"]')}
    ${click('#page-delegation .dg-job[data-open="d-100004"]')}
    ${count('#page-delegation .dg-relay.big .dg-m .mascot')} === 2 && ${count('#page-delegation .dg-facts .dg-split i')} === 2
    && ${count('#page-delegation .dg-thread .dg-msg')} === 30 && !document.querySelector('#page-delegation .dg-tag')`),
  // The timeline follows the page shown, and its dots jump within it.
  step('delegation-older-page', `${click('#page-delegation [data-page-of="chat"][data-step="-1"]')} ${click('#page-delegation .dg-dot')}
    ${count('#page-delegation .dg-dot')} === 2 && ${count('#page-delegation .dg-thread .dg-msg')} === 2 && !!document.querySelector('#page-delegation .dg-msg.flash')`),
  step('implement-plan', `${click('#page-delegation [data-implement]')} 1`),
  step('implement-approval', `!!document.querySelector('#page-delegation .dg-thread [data-approve="once"]') &&
    !document.querySelector('#page-delegation .dg-thread [data-approve="always"]')`),
  step('approval-in-parent-session', `${click('#page-delegation [data-back]')}
    ${count('#page-delegation .dg-job')} === 2 && !!document.querySelector('#page-delegation .dg-job.ask[data-open="d-100004"]')`),
  // A marker in the sidebar is gone as soon as the page re-renders: not while the window is hidden, though updates keep coming.
  { ...step('hide', `Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    document.querySelector('#sidebarFoot').append(Object.assign(document.createElement('i'), { id: 'marker' })); 1`), wait: 5000 },
  step('hidden-stays-still', `${count('#marker')} === 1`),
  step('show', "delete document.hidden; document.dispatchEvent(new Event('visibilitychange')); 1"),
  step('shown-catches-up', `${count('#marker')} === 0`),
];

test('every screen opens without an error', async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ultron-screens-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const home = path.join(temp, 'home');
  writeFixtureHome(home, { days: 10 });
  const folder = path.join(temp, 'a-project-folder-with-a-long-name-that-must-fit-before-the-session-column');
  fs.mkdirSync(folder);
  execFileSync('git', ['init', '-q'], { cwd: folder });
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-qm', 'Fixture'], { cwd: folder });
  writeDelegationFixture(home, { from: 'one', to: 'two', folder });
  const userData = path.join(temp, 'data');
  const out = path.join(temp, 'out');
  fs.mkdirSync(userData, { recursive: true });
  const account = (id, provider, name) => ({ id, provider, name, dataDir: path.join(temp, id), cliHome: '', openWith: 'web', color: 0, mascot: { accessory: 'sprout' } });
  fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({ setupDone: true, accounts: [account('one', 'claude', 'Claude'), account('two', 'chatgpt', 'ChatGPT')] }));
  fs.writeFileSync(path.join(temp, 'steps.json'), JSON.stringify(STEPS));

  const env = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'Roaming'), LOCALAPPDATA: path.join(home, 'Local') };
  delete env.ELECTRON_RUN_AS_NODE;
  // A session that keeps working, so live updates reach the window all along.
  const working = path.join(home, '.claude', 'projects', 'delegation', 'working.jsonl');
  const work = setInterval(() => fs.appendFileSync(working, jsonl(claudeTurn({ sessionId: 'working', cwd: folder, t: Date.now(), model: 'claude-opus-5-5', id: `working-${Date.now()}` }))), 1000);
  t.after(() => clearInterval(work));
  await new Promise((resolve, reject) => execFile(ELECTRON, [path.join(ROOT, 'tools', 'snapshot.js'), out, path.join(temp, 'steps.json'), userData],
    { env, timeout: 45000 }, err => (err ? reject(err) : resolve())));

  const results = JSON.parse(fs.readFileSync(path.join(out, 'results.json'), 'utf8'));
  for (const { name } of STEPS) assert.ok(results[name] > 0, `${name}: ${results[name]}`);
  const logged = fs.readFileSync(path.join(home, '.ultron', 'logs', 'activity.log'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  // A CLI's plan check depends on what the machine has installed, not on the screens.
  assert.deepStrictEqual(logged.filter(e => e.ok === false && e.event !== 'plan.check'), []);
});
