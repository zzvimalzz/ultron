'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ultron-limits-'));
Object.assign(process.env, { HOME: TEMP, USERPROFILE: TEMP, LOCALAPPDATA: path.join(TEMP, 'Local'), APPDATA: path.join(TEMP, 'Roaming') });

const { parseClaudeUsage } = require('../src/hub/cli');
const { limitsView, limitsNote, ownsSignIn, attributeLimits } = require('../src/main/limits');
const { merge } = require('../src/main/detect');
const { createStore } = require('../src/main/config');
const { createUsage } = require('../src/main/usage');
const { claudeTurn, jsonl, HOUR } = require('./fixtures');

const NOW = Date.parse('2026-06-10T12:00:00Z');
const five = (percent, resetsAt = NOW + HOUR) => ({ minutes: 300, percent, resetsAt });
const week = (percent, resetsAt = NOW + 50 * HOUR) => ({ minutes: 10080, percent, resetsAt });

test('parseClaudeUsage reads the two plan windows, and tells "no plan limits" from "not fetched"', () => {
  const reply = rate_limits => ({ type: 'control_response', response: { subtype: 'success', response: { rate_limits_available: true, rate_limits } } });
  assert.deepStrictEqual(parseClaudeUsage(reply({
    five_hour: { utilization: 55, resets_at: '2026-06-10T13:00:00.000+00:00' }, seven_day: { utilization: 0, resets_at: null }, seven_day_opus: null,
  })), { windows: [five(55), week(0, 0)] });
  assert.deepStrictEqual(parseClaudeUsage(reply(null)), { windows: [] });
  assert.strictEqual(parseClaudeUsage({ response: { response: { rate_limits_available: false, rate_limits: null } } }), null);
  assert.strictEqual(parseClaudeUsage({ response: { subtype: 'error' } }), null);
});

test('a used-up window pauses the account until the last such window resets', () => {
  assert.strictEqual(limitsView({ windows: [five(99), week(20)], checkedAt: NOW }, undefined, NOW).paused, null);
  assert.deepStrictEqual(limitsView({ windows: [five(100), week(20)], checkedAt: NOW }, undefined, NOW).paused, five(100));
  assert.deepStrictEqual(limitsView({ windows: [five(100), week(101)], checkedAt: NOW }, undefined, NOW).paused, week(101));
  assert.strictEqual(limitsView(null, undefined, NOW), null);
});

test('a window past its reset reads as empty', () => {
  const view = limitsView({ windows: [five(100, NOW - 1)], checkedAt: NOW - HOUR }, undefined, NOW);
  assert.deepStrictEqual(view.windows, [five(0, 0)]);
  assert.strictEqual(view.paused, null);
});

test('a limit hit in the transcripts counts until it resets or the CLI reports something newer', () => {
  const hit = { t: NOW - 60000, minutes: 300, resetsAt: NOW + HOUR };
  assert.deepStrictEqual(limitsView(null, hit, NOW), { windows: [five(100)], paused: five(100), checkedAt: hit.t });
  assert.deepStrictEqual(limitsView({ windows: [five(70), week(20)], checkedAt: NOW - HOUR }, hit, NOW).windows, [five(100), week(20)]);
  assert.strictEqual(limitsView({ windows: [five(70)], checkedAt: NOW }, hit, NOW).paused, null);
  assert.strictEqual(limitsView(null, { ...hit, resetsAt: NOW - 1 }, NOW), null);
});

test('limitsNote says why there is nothing to show', () => {
  assert.strictEqual(limitsNote('', null), 'checking');
  assert.strictEqual(limitsNote('cli-missing', null), 'missing');
  assert.strictEqual(limitsNote('error', null), 'failed');
  assert.strictEqual(limitsNote('ok', { windows: [] }), 'failed');
  assert.strictEqual(limitsNote('ok', null), 'signin');
  assert.strictEqual(limitsNote('ok', { windows: [], unmetered: true }), 'unmetered');
  assert.strictEqual(limitsNote('signed-out', null), 'signin');
});

test('a failed check keeps the last good result', () => {
  const good = { state: 'ok', plan: 'pro', models: [1], limits: { windows: [five(10)] }, checkedAt: 1 };
  assert.deepStrictEqual(merge(good, { state: 'error', plan: null, models: [], limits: null, checkedAt: 2 }), { ...good, state: 'error', checkedAt: 2 });
  assert.deepStrictEqual(merge(good, { state: 'cli-missing', plan: null, models: [], limits: null, checkedAt: 2 }), { ...good, state: 'cli-missing', checkedAt: 2 });
  assert.deepStrictEqual(merge(good, { ...good, limits: { windows: [] }, checkedAt: 3 }).limits, good.limits);
  assert.strictEqual(merge(good, { ...good, limits: null }).limits, null);
  // A plan that dropped to one without windows must not keep the old meters.
  assert.deepStrictEqual(merge(good, { ...good, limits: { windows: [], unmetered: true } }).limits, { windows: [], unmetered: true });
});

const claude = (id, fields = {}) => ({ id, provider: 'claude', dataDir: '', cliHome: '', ...fields });
const writeJson = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value)); };

test('one CLI folder gives its limits to one account: the matching Claude id, else the first', () => {
  const accounts = [claude('a'), claude('b'), claude('c', { cliHome: path.join(TEMP, 'own') })];
  assert.deepStrictEqual(accounts.map(a => ownsSignIn(a, accounts)), [true, false, true]);
  writeJson(path.join(TEMP, '.claude.json'), { oauthAccount: { accountUuid: 'second' } });
  const profiles = ['first', 'second'].map((uuid, i) => {
    const dataDir = path.join(TEMP, `profile-${i}`);
    writeJson(path.join(dataDir, 'config.json'), { lastKnownAccountUuid: uuid });
    return claude(uuid, { dataDir });
  });
  assert.deepStrictEqual(profiles.map(a => ownsSignIn(a, profiles)), [false, true]);

  const reported = { windows: [five(10)], checkedAt: NOW };
  assert.strictEqual(attributeLimits(reported, profiles[1], profiles), reported);
  assert.strictEqual(attributeLimits(reported, profiles[0], profiles), null);
  const alone = attributeLimits(reported, profiles[0], [profiles[0]]);
  assert.deepStrictEqual(alone, { windows: [], otherLogin: true, checkedAt: NOW });
  assert.strictEqual(limitsNote('ok', alone), 'other');
  assert.deepStrictEqual(merge({ state: 'ok', limits: reported }, { state: 'ok', limits: alone }).limits, alone);
});

test('signing in gives an account its own CLI folder unless the shared one is already its own', async () => {
  const file = path.join(TEMP, 'config.json');
  writeJson(file, { version: 10, setupDone: true, accounts: [claude('a'), claude('b')] });
  const store = createStore(file);
  await store.load();
  assert.strictEqual(store.separateHome('a'), false);
  assert.strictEqual(store.separateHome('b'), true);
  const home = store.get().accounts[1].cliHome;
  assert.strictEqual(home, path.join(TEMP, '.ultron', 'homes', 'b'));
  assert.ok(fs.existsSync(home));
  assert.strictEqual(store.separateHome('b'), false);

  const dataDir = uuid => path.join(TEMP, uuid === 'first' ? 'profile-0' : 'profile-1');
  store.update({ accounts: [claude('c', { dataDir: dataDir('first') }), claude('d', { dataDir: dataDir('second') })] });
  assert.strictEqual(store.separateHome('d'), false);
  assert.strictEqual(store.separateHome('c'), true);
});

test('a config from an older version keeps the signed-in account in place and moves the other once, for good', async () => {
  const file = path.join(TEMP, 'old-config.json');
  const old = (id, profile) => ({ id, name: id, dataDir: path.join(TEMP, profile), args: '' });
  writeJson(file, { version: 3, accounts: [old('one', 'profile-0'), old('two', 'profile-1')] });
  const store = createStore(file);
  await store.load();
  assert.strictEqual(store.separateHome('two'), false);
  assert.strictEqual(store.separateHome('one'), true);

  const reopened = createStore(file);
  await reopened.load();
  const [one, two] = reopened.get().accounts;
  assert.strictEqual(one.cliHome, path.join(TEMP, '.ultron', 'homes', 'one'));
  assert.strictEqual(two.cliHome, '');
  assert.strictEqual(reopened.separateHome('one'), false);
  assert.strictEqual(reopened.separateHome('two'), false);
});

test('limit hits come from refused replies and clear once the account answers again', async () => {
  const home = path.join(TEMP, 'hits');
  const file = path.join(home, 'projects', 'p', 's.jsonl');
  const t = Date.now() - HOUR;
  const resetsAt = Math.floor(Date.now() / 1000) + 3600;
  const refused = { type: 'assistant', sessionId: 's', timestamp: new Date(t).toISOString(), quotaLimits: { status: 'rejected', rateLimitType: 'five_hour', resetsAt } };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, jsonl([refused]));
  const accounts = [claude('a', { cliHome: home })];
  const usage = createUsage(path.join(TEMP, 'cache.json'));
  await usage.refresh(accounts);
  assert.deepStrictEqual(usage.limitHits(accounts), { a: { t, minutes: 300, resetsAt: resetsAt * 1000 } });
  fs.appendFileSync(file, jsonl(claudeTurn({ sessionId: 's', cwd: home, t: t + 10 * 60000, model: 'claude-sonnet-5-5', id: 'm' })));
  await usage.refresh(accounts);
  assert.deepStrictEqual(usage.limitHits(accounts), {});
});
