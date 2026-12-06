'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { buildProfile, forecastWindow, usedBetween } = require('../src/main/forecast/model');
const { pendingAlerts } = require('../src/main/forecast/alerts');
const { createForecast } = require('../src/main/forecast');
const { HOUR, DAY } = require('./fixtures');

const WEEK = 7 * DAY;
const WEEKLY = 10080;
// A Wednesday at noon, local time.
const NOW = new Date(2026, 5, 10, 12).getTime();
const weekStart = new Date(2026, 5, 8).getTime();

// The same number of tokens every hour in [from, to).
function steady(from, to, perHour) {
  const load = new Map();
  for (let h = from; h < to; h += HOUR) load.set(h, perHour);
  return load;
}

const weekly = (percent, resetsAt = weekStart + WEEK) => ({ minutes: WEEKLY, percent, resetsAt });

test('the profile learns when the week is busy and smooths over single hours', () => {
  const load = new Map();
  for (let h = NOW - 4 * WEEK; h < NOW; h += HOUR) {
    const d = new Date(h);
    if (d.getDay() >= 1 && d.getDay() <= 5 && d.getHours() >= 9 && d.getHours() < 17) load.set(h, 1000);
  }
  const { slots, days } = buildProfile(load, NOW);
  assert.strictEqual(slots.length, 168);
  assert.ok(days >= 27);
  const slot = (day, hour) => slots[day * 24 + hour];
  assert.ok(slot(2, 12) > 900, 'a Wednesday at noon is busy');
  assert.ok(slot(2, 3) < 1, 'a Wednesday night is quiet');
  assert.ok(slot(5, 12) < 1, 'a Saturday is quiet');
  assert.ok(slot(2, 8) > 100 && slot(2, 8) < 400, 'the edge of the workday is blended');
});

test('usedBetween counts the part of an hour inside the range and nothing past now', () => {
  const load = new Map([[NOW - 2 * HOUR, 1000], [NOW - HOUR, 1000], [NOW, 600]]);
  assert.strictEqual(usedBetween(load, NOW - 2 * HOUR, NOW, NOW), 2000);
  assert.strictEqual(usedBetween(load, NOW - 90 * 60000, NOW, NOW), 1500);
  assert.strictEqual(usedBetween(load, NOW - HOUR, NOW + 30 * 60000, NOW + 30 * 60000), 1000 + 600 * 1);
});

test('a steady pace that will not last the week is flagged, with the time it runs out', () => {
  const load = steady(NOW - 4 * WEEK, NOW, 1000);
  const profile = buildProfile(load, NOW);
  // 60 hours into the week at 1000 tokens an hour is 50%, so 1% is 1200 tokens; the next 108 hours add about 90 points.
  const f = forecastWindow({ window: weekly(50), load, profile, now: NOW });
  assert.strictEqual(f.status, 'over');
  assert.ok(f.projected > 130 && f.projected < 150, `projected ${f.projected}`);
  const expected = NOW + 60 * HOUR;
  assert.ok(Math.abs(f.hitAt - expected) < 6 * HOUR, 'runs out about 60 hours from now');
  assert.ok(f.hitAt < f.resetsAt, 'a run-out never lands after the reset');
  assert.ok(f.hitEarly < f.hitAt && (f.hitLate === null || f.hitLate > f.hitAt), 'the band brackets the estimate');
  assert.ok(f.ease > 0.25 && f.ease < 0.45, `ease ${f.ease}`);
  assert.deepStrictEqual(f.curve.actual.at(-1), [NOW, 50]);
});

test('a light pace is fine, and a used-up or unstarted window says so', () => {
  const load = steady(NOW - 4 * WEEK, NOW, 1000);
  const profile = buildProfile(load, NOW);
  assert.strictEqual(forecastWindow({ window: weekly(20), load, profile, now: NOW }).status, 'ok');
  assert.strictEqual(forecastWindow({ window: weekly(100), load, profile, now: NOW }).status, 'limited');
  assert.strictEqual(forecastWindow({ window: weekly(0, 0), load, profile, now: NOW }).status, 'idle');
  assert.strictEqual(forecastWindow({ window: weekly(0), load: new Map(), profile: buildProfile(new Map(), NOW), now: NOW }).status, 'learning');
});

test('recent work pulls the next few hours up, then the usual rhythm takes over', () => {
  const background = steady(NOW - 4 * WEEK, NOW - 3 * HOUR, 100);
  const profile = buildProfile(background, NOW);
  // The same 15000 tokens in the window: early on, or in the last hour.
  const early = new Map(background).set(NOW - 3 * HOUR, 15000);
  const recent = new Map(background).set(NOW - HOUR, 15000);
  const window = { minutes: 300, percent: 30, resetsAt: NOW + 2 * HOUR };
  const calm = forecastWindow({ window, load: early, profile, now: NOW });
  const busy = forecastWindow({ window, load: recent, profile, now: NOW });
  assert.ok(busy.projected > calm.projected + 10, `busy ${busy.projected}, calm ${calm.projected}`);
});

test('use the transcripts never see cannot send the forecast far past the pace so far', () => {
  // 44% used two days in, but almost none of it shows up locally, while the usual week is heavy.
  const load = steady(NOW - 4 * WEEK, NOW - 2 * DAY, 5000);
  for (let h = NOW - 2 * DAY; h < NOW; h += HOUR) load.set(h, 10);
  const profile = buildProfile(load, NOW);
  const f = forecastWindow({ window: { minutes: WEEKLY, percent: 44, resetsAt: NOW + 5 * DAY }, load, profile, now: NOW });
  // Carrying on at the same pace would add 110 points over the 5 days left.
  assert.ok(f.projected <= 44 + 3 * 110 + 1, `projected ${f.projected}`);
});

test('finished windows teach tokens per percent and how far off the forecast was', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultron-forecast-'));
  const file = path.join(dir, 'forecast.json');
  const start = weekStart;
  const end = start + WEEK;
  const load = steady(start - 3 * WEEK, end, 1000);
  const accounts = [{ id: 'a', name: 'Alpha' }];
  const forecast = createForecast({ file, hourly: () => ({ a: load }), stretches: () => ({}) });
  const view = (percent, t) => ({ a: { limits: { windows: [weekly(percent, end)], checkedAt: t } } });

  forecast.evaluate(accounts, view(10, start + 20 * HOUR), start + 20 * HOUR);
  const mid = start + 3.5 * DAY;
  const halfway = forecast.evaluate(accounts, view(50, mid), mid);
  assert.ok(halfway.accounts[0].windows[0].projected > 90, 'the forecast at the halfway point is written down');
  assert.strictEqual(halfway.accounts[0].recent.tokens.length, 24);
  assert.ok(halfway.accounts[0].windows[0].used > 0, 'tokens used in the window are reported');
  forecast.evaluate(accounts, view(98, end - 10 * 60000), end - 10 * 60000);

  const after = end + HOUR;
  const next = forecast.evaluate(accounts, { a: { limits: { windows: [weekly(0, 0)], checkedAt: after } } }, after);
  assert.strictEqual(next.accounts[0].windows[0].status, 'idle');

  const saved = JSON.parse(fs.readFileSync(file, 'utf8')).windows[`a:${WEEKLY}`];
  assert.strictEqual(saved.history.length, 1);
  assert.strictEqual(saved.calib.n, 1);
  assert.ok(Math.abs(saved.calib.k - 168 * 1000 / 98) < 30, `k ${saved.calib.k}`);
  assert.ok(saved.error.value >= 0 && saved.error.n === 1);
});

test('a window the app missed the end of is not learned from', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ultron-forecast-'));
  const file = path.join(dir, 'forecast.json');
  const end = weekStart + WEEK;
  const accounts = [{ id: 'a', name: 'Alpha' }];
  const forecast = createForecast({ file, hourly: () => ({ a: steady(weekStart, end, 1000) }), stretches: () => ({}) });
  const t = weekStart + DAY;
  forecast.evaluate(accounts, { a: { limits: { windows: [weekly(40, end)], checkedAt: t } } }, t);
  forecast.evaluate(accounts, { a: { limits: { windows: [weekly(0, 0)], checkedAt: end + DAY } } }, end + DAY);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8')).windows[`a:${WEEKLY}`];
  assert.strictEqual(saved.history.length, 0);
  assert.strictEqual(saved.calib, null);
});

test('alerts fire once per window, only when the warning is solid, and say when an account is back', () => {
  const over = { minutes: WEEKLY, status: 'over', percent: 55, hitAt: NOW + 20 * HOUR, resetsAt: NOW + 40 * HOUR, ease: 0.3, confidence: 'medium' };
  const account = windows => ({ id: 'a', windows });
  const names = { a: 'Alpha' };
  const seen = {};
  const first = pendingAlerts([account([over])], names, seen, NOW);
  assert.strictEqual(first.length, 1);
  assert.match(first[0].title, /Alpha may run out of weekly usage/);
  assert.match(first[0].body, /20h before it resets/);
  assert.strictEqual(pendingAlerts([account([over])], names, seen, NOW + HOUR).length, 0);

  assert.strictEqual(pendingAlerts([account([{ ...over, percent: 10 }])], names, {}, NOW).length, 0, 'too early to say');
  assert.strictEqual(pendingAlerts([account([{ ...over, confidence: 'low', percent: 30 }])], names, {}, NOW).length, 0, 'not sure enough');

  const limited = { minutes: 300, status: 'limited', percent: 100, resetsAt: NOW + 2 * HOUR };
  const paused = pendingAlerts([account([limited])], names, seen, NOW);
  assert.match(paused[0].title, /hit its 5-hour limit/);
  assert.strictEqual(pendingAlerts([account([limited])], names, seen, NOW + HOUR).length, 0);
  const back = pendingAlerts([account([{ minutes: 300, status: 'ok', percent: 0, resetsAt: NOW + 5 * HOUR }])], names, seen, NOW + 3 * HOUR);
  assert.match(back[0].title, /Alpha is back/);
  assert.strictEqual(pendingAlerts([account([{ minutes: 300, status: 'ok', percent: 1, resetsAt: NOW + 5 * HOUR }])], names, seen, NOW + 4 * HOUR).length, 0);
});

test('a job is judged against where each window is heading, and waits for the reset that frees it', () => {
  const { advise, burnPerHour } = require('../src/main/forecast/advice');
  const load = new Map([[NOW - 3 * HOUR, 3000], [NOW - 2 * HOUR, 1000], [NOW - 40 * DAY, 99999]]);
  assert.strictEqual(burnPerHour(load, NOW), 2000, 'only recent hours that were used count');
  const win = (minutes, percent, projected, resetsAt, extra = {}) => ({ minutes, percent, projected, resetsAt, status: 'ok', k: 1000, ...extra });
  const roomy = [win(300, 10, 30, NOW + 3 * HOUR), win(WEEKLY, 20, 50, NOW + 3 * DAY)];
  assert.strictEqual(advise(roomy, 2000).status, 'go');
  assert.strictEqual(advise(roomy, 2000).cost[300], 2, 'two thousand tokens at a thousand a percent is two percent');
  const snug = [win(300, 10, 30, NOW + 3 * HOUR), win(WEEKLY, 70, 85, NOW + 3 * DAY)];
  assert.strictEqual(advise(snug, 8000).status, 'tight');
  const full = [win(300, 10, 30, NOW + 3 * HOUR), win(WEEKLY, 70, 95, NOW + 3 * DAY)];
  const wait = advise(full, 8000);
  assert.strictEqual(wait.status, 'wait');
  assert.strictEqual(wait.until, NOW + 3 * DAY, 'it waits for the weekly reset, not the 5-hour one');
  const paused = advise([win(300, 100, undefined, NOW + HOUR, { status: 'limited' }), ...roomy.slice(1)], 2000);
  assert.deepStrictEqual([paused.status, paused.until], ['paused', NOW + HOUR]);
  assert.strictEqual(advise(roomy, 0).status, 'unknown', 'no size, no estimate');

  const uncalibrated = win(WEEKLY, 97, undefined, NOW + 3 * DAY, { k: 0 });
  const partial = advise([roomy[0], uncalibrated], 2000);
  assert.strictEqual(partial.status, 'unknown');
  assert.deepStrictEqual(partial.unknown, [WEEKLY]);
  assert.strictEqual(advise([win(300, 95, 99, NOW + HOUR), uncalibrated], 2000).status, 'wait');
});

test('work is cut into stretches per account and project, and sized from how past runs went', () => {
  const { workStretches } = require('../src/main/usage/load');
  const { projectProfiles } = require('../src/main/forecast/projects');
  const reply = (t, id) => [t, 'm', 100, 0, 1000, 100, id];
  // Each run: six replies a minute apart (300 weighted tokens each), then a long quiet gap.
  const run = (start, n, tag) => Array.from({ length: n }, (_, i) => reply(start + i * 60000, `${tag}-${i}`));
  const records = {
    'one.jsonl': { account: 'a', cwd: '/work/Pomelo', msgs: [...run(NOW, 6, 'r1'), ...run(NOW + 2 * HOUR, 6, 'r2'), ...run(NOW + 4 * HOUR, 10, 'r3'), ...run(NOW + 6 * HOUR, 2, 'quick')] },
    'twin.jsonl': { account: 'a', cwd: '/work/Pomelo', msgs: run(NOW, 6, 'r1') },
    'other.jsonl': { account: 'b', cwd: '/work/Labyrinth', msgs: run(NOW, 6, 'l1') },
  };
  const found = workStretches(records, {}, [], 0);
  assert.deepStrictEqual(found.a.Pomelo.map(s => s.tokens), [1800, 1800, 3000], 'replies seen in two files count once and a quick question is no stretch');
  assert.strictEqual(found.b.Labyrinth.length, 1);
  const projects = projectProfiles(found);
  assert.deepStrictEqual(projects.map(p => p.name), ['Pomelo'], 'a project with too few runs is left out');
  assert.strictEqual(projects[0].runs, 3);
  assert.deepStrictEqual(projects[0].sizes, { light: 1800, typical: 1800, heavy: 3000 });
  assert.strictEqual(projects[0].accounts.a.runs, 3);
});
