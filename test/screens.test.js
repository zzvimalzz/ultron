'use strict';
// Opens every screen in the real app on a synthetic home and fails if any of them throws or stays empty.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, execFileSync } = require('child_process');
const { writeDelegationFixture, writeFixtureHome } = require('./fixtures');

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
  // One card for the plan, implementation and review of a session, another for the parallel job.
  step('delegation-session-cards', `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    ${count('#page-delegation .dg-job')} === 2 && ${count('#page-delegation .dg-job:is([data-open="d-100001"], [data-open="d-100004"])')} === 2`),
  step('delegation-shared-thread', `${click('#page-delegation .dg-job[data-open="d-100001"]')}
    ${count('#page-delegation .dg-relay.big .dg-m .mascot')} === 2 && ${count('#page-delegation .dg-facts .dg-split i')} === 2
    && !document.querySelector('#page-delegation .dg-legend').textContent.includes('–')
    && ${count('#page-delegation .dg-thread .dg-msg')} === 8
    && [...new Set([...document.querySelectorAll('#page-delegation .dg-thread .dg-tag')].map(tag => tag.textContent))].join() === 'Plan,Implement,Review'
    && !!document.querySelector('#page-delegation [data-merge="d-100002"]') && !document.querySelector('#page-delegation [data-open]')`),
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
  step('open-world-settings', `${click('[data-page="settings"]')} 1`),
  step('world-locked', `(() => {
    const tab = document.querySelector('[data-page="world"]');
    tab.click();
    return tab.hidden && getComputedStyle(tab).display === 'none' && !document.querySelector('#page-world.active');
  })()`),
  step('world-tap-count', `(() => {
    const icon = document.querySelector('[data-about-icon]');
    const tab = document.querySelector('[data-page="world"]');
    for (let i = 0; i < 7; i++) icon.click();
    document.querySelector('#page-settings h1').click();
    for (let i = 0; i < 7; i++) icon.click();
    if (!tab.hidden || document.querySelector('#toasts').textContent.includes('3 taps more unlocks world')) return false;
    icon.click();
    if (!tab.hidden || !document.querySelector('#toasts').textContent.includes('3 taps more unlocks world')) return false;
    icon.click();
    if (!tab.hidden) return false;
    icon.click();
    return !tab.hidden;
  })()`),
  step('world-residents', `(() => {
    ${click('[data-page="world"]')}
    ${click('[data-world-pause]')}
    const residents = [...document.querySelectorAll('.world-resident')];
    const robot = residents[1];
    robot.click();
    return residents.length === 2 && robot.dataset.face === 'front' && robot.dataset.action === 'talk'
      && robot.querySelector('.m-accessory rect') && robot.querySelector('.world-bubble:not([hidden])') !== null
      && document.querySelector('.world-stage').classList.contains('paused');
  })()`),
  step('world-turn-reveals-profile', `(() => {
    const robot = document.querySelector('.world-resident:has(.mascot-chatgpt)');
    const claude = document.querySelector('.world-resident:has(.mascot-claude)');
    const matrix = (actor, part) => new DOMMatrix(getComputedStyle(actor.querySelector(part)).transform);
    for (const actor of [robot, claude]) {
      actor.querySelector('.m-turn').style.transition = 'none';
      actor.dataset.face = 'left';
    }
    const left = matrix(robot, '.m-screen-plane');
    const leftScreen = getComputedStyle(robot.querySelector('.m-terminal-side-left')).opacity;
    const eyes = claude.querySelector('.m-face-plane');
    const leftGaze = parseFloat(getComputedStyle(eyes).translate);
    robot.dataset.face = 'right';
    claude.dataset.face = 'right';
    const right = matrix(robot, '.m-screen-plane');
    return left.e < right.e && leftScreen === '1' && getComputedStyle(robot.querySelector('.m-terminal-side-right')).opacity === '1'
      && !claude.querySelector('.m-box-side')
      && leftGaze < parseFloat(getComputedStyle(eyes).translate);
  })()`),
  step('world-leave', `${click('[data-page="accounts"]')} !document.querySelector('.world-stage')`),
  step('open-world-controls', `${click('[data-page="settings"]')} 1`),
  step('world-disable-and-unlock-again', `(() => {
    const toggle = document.querySelector('[data-toggle="world"][aria-checked="true"]');
    const tab = document.querySelector('[data-page="world"]');
    toggle.click();
    if (!tab.hidden || document.querySelector('[data-toggle="world"]')) return false;
    const icon = document.querySelector('[data-about-icon]');
    for (let i = 0; i < 9; i++) icon.click();
    if (!tab.hidden || document.querySelector('[data-toggle="world"]')) return false;
    icon.click();
    return !tab.hidden && !!document.querySelector('[data-toggle="world"][aria-checked="true"]');
  })()`),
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
  await new Promise((resolve, reject) => execFile(ELECTRON, [path.join(ROOT, 'tools', 'snapshot.js'), out, path.join(temp, 'steps.json'), userData],
    { env, timeout: 45000 }, err => (err ? reject(err) : resolve())));

  const results = JSON.parse(fs.readFileSync(path.join(out, 'results.json'), 'utf8'));
  for (const { name } of STEPS) assert.ok(results[name] > 0, `${name}: ${results[name]}`);
  const logged = fs.readFileSync(path.join(home, '.ultron', 'logs', 'activity.log'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  // A CLI's plan check depends on what the machine has installed, not on the screens.
  assert.deepStrictEqual(logged.filter(e => e.ok === false && e.event !== 'plan.check'), []);
});
