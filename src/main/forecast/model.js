'use strict';
const { startOfBucket, startOfDay, HOUR, DAY } = require('../usage/aggregate');

const WEEK = 7 * DAY;
const STEP = 15 * 60 * 1000;
const PROFILE_DAYS = 28;
// Below this much used, tokens-per-percent is too noisy to trust.
const MIN_PACE_PERCENT = 3;
// With less than this used, running out is only where the usual pace points, not a warning yet.
const EARLY_PERCENT = 25;
const MAX_POINTS = 90;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const startOfHour = t => startOfBucket(t, 'hour');
const weekSlot = t => { const d = new Date(t); return ((d.getDay() + 6) % 7) * 24 + d.getHours(); };

// Expected tokens in each hour of the week, from the last four weeks with recent ones counting more.
// A slot seen fewer than twice borrows the average of its hour of day.
function buildProfile(load, now) {
  const end = startOfHour(now);
  const first = load.size ? Math.min(...load.keys()) : end;
  const begin = Math.max(end - PROFILE_DAYS * DAY, first);
  const sum = new Array(168).fill(0);
  const weight = new Array(168).fill(0);
  const daySum = new Array(24).fill(0);
  const dayWeight = new Array(24).fill(0);
  for (let h = begin; h < end; h += HOUR) {
    const w = 0.75 ** Math.floor((end - h) / WEEK);
    const tokens = (load.get(h) || 0) * w;
    const slot = weekSlot(h);
    sum[slot] += tokens; weight[slot] += w;
    daySum[slot % 24] += tokens; dayWeight[slot % 24] += w;
  }
  const raw = sum.map((s, i) => (weight[i] >= 1.7 ? s / weight[i] : dayWeight[i % 24] ? daySum[i % 24] / dayWeight[i % 24] : 0));
  const slots = raw.map((v, i) => 0.25 * raw[(i + 167) % 168] + 0.5 * v + 0.25 * raw[(i + 1) % 168]);
  return { slots, days: (end - begin) / DAY };
}

// Tokens used between two times, with the hours at either end counted by the part inside. Nothing exists past `now`.
function usedBetween(load, from, to, now) {
  let sum = 0;
  for (let h = startOfHour(from); h < to; h += HOUR) {
    const tokens = load.get(h);
    if (!tokens) continue;
    const bucketEnd = Math.min(h + HOUR, now);
    const length = bucketEnd - h;
    if (length > 0) sum += tokens * Math.max(0, Math.min(bucketEnd, to) - Math.max(h, from)) / length;
  }
  return sum;
}

function expectedBetween(profile, from, to) {
  let sum = 0;
  for (let h = startOfHour(from); h < to; h += HOUR) sum += profile.slots[weekSlot(h)] * (Math.min(h + HOUR, to) - Math.max(h, from)) / HOUR;
  return sum;
}

// Walks the percent forward to the reset; `factor` scales the future use for the optimistic and pessimistic cases.
function simulate(percentPerHour, now, end, percent, factor) {
  const points = [[now, percent]];
  let value = percent;
  let hit = null;
  for (let t = now; t < end; t += STEP) {
    const dt = Math.min(STEP, end - t);
    const add = percentPerHour(t + dt / 2) * factor * dt / HOUR;
    if (hit === null && add > 0 && value + add >= 100) hit = t + dt * (100 - value) / add;
    value += add;
    points.push([t + dt, value]);
  }
  return { points, projected: value, hit };
}

function thin(points) {
  const every = Math.ceil(points.length / MAX_POINTS);
  return points.filter((_, i) => i % every === 0 || i === points.length - 1);
}

// The percent reached so far, rebuilt from token use so the curve is smooth and ends exactly at the reported figure.
function actualCurve(load, start, now, percent, tokensPerPercent) {
  const at = t => (tokensPerPercent ? Math.min(percent, usedBetween(load, start, t, now) / tokensPerPercent) : percent * (t - start) / (now - start));
  const points = [[start, 0]];
  for (let t = startOfHour(start) + HOUR; t < now; t += HOUR) points.push([t, at(t)]);
  points.push([now, percent]);
  return points;
}

function confidence({ profile, calib, error, elapsed }) {
  const score = (profile.days >= 21 ? 2 : profile.days >= 7 ? 1 : 0) + (calib?.n >= 3 ? 2 : calib?.n >= 1 ? 1 : 0)
    + (error?.n >= 2 && error.value < 10 ? 1 : 0) + (elapsed >= 0.3 ? 1 : 0);
  return score >= 5 ? 'high' : score >= 3 ? 'medium' : 'low';
}

// Where one usage window is heading. `window` is { minutes, percent, resetsAt }; `calib` the learned tokens per percent
// and `error` how far earlier forecasts missed, both from finished windows.
function forecastWindow({ window, load, profile, calib, error, now }) {
  const length = window.minutes * 60000;
  const end = window.resetsAt;
  const start = end - length;
  if (!end || end <= now) return { status: 'idle', percent: 0 };
  const base = { percent: window.percent, start, resetsAt: end };
  if (window.percent >= 100) return { ...base, status: 'limited' };

  const used = usedBetween(load, start, now, now);
  const measured = window.percent >= MIN_PACE_PERCENT && used > 0 ? used / window.percent : 0;
  const learned = calib?.k || 0;
  const trust = Math.min(1, window.percent / 25);
  const k = measured && learned ? measured * trust + learned * (1 - trust) : measured || learned;
  const elapsed = (now - start) / length;
  const elapsedHours = Math.max(0.25, (now - start) / HOUR);
  if (!k && window.percent < 1) return { ...base, status: 'learning', curve: { actual: actualCurve(load, start, now, window.percent, 0) } };

  // Soon after now the recent pace carries on; further out the usual rhythm of the week takes over.
  const lookback = clamp(length / 6, HOUR, 6 * HOUR);
  const recentRate = usedBetween(load, now - lookback, now, now) / (lookback / HOUR);
  const expectedSoFar = expectedBetween(profile, start, now);
  const trend = expectedSoFar > 0 && used > 0 ? clamp(used / expectedSoFar, 0.5, 2) : 1;
  const long = 1 + (trend - 1) * Math.min(1, elapsed * 3) * 0.5;
  const halfLifeHours = lookback * 2 / HOUR;
  const tokensPerHour = t => {
    const near = 0.7 * 0.5 ** ((t - now) / HOUR / halfLifeHours);
    return (1 - near) * long * profile.slots[weekSlot(t)] + near * recentRate;
  };
  const linear = window.percent / elapsedHours;
  const rawRate = k ? t => tokensPerHour(t) / k : () => linear;
  // Use that never shows up in the transcripts (chat, other devices) makes tokens per percent unreliable, so the
  // tokens-based forecast may not stray far from simply carrying on at the pace so far.
  const hoursLeft = (end - now) / HOUR;
  const added = simulate(rawRate, now, end, window.percent, 1).projected - window.percent;
  const trusted = window.percent >= MIN_PACE_PERCENT && elapsed >= 0.05 && added > 0;
  const guard = trusted ? clamp(added, linear * hoursLeft * 0.3, linear * hoursLeft * 3) / added : 1;
  const percentPerHour = t => rawRate(t) * guard;

  const spread = clamp(0.2 + (error?.value ?? 15) / 60 + (profile.days < 7 ? 0.15 : 0), 0.2, 0.8);
  const mid = simulate(percentPerHour, now, end, window.percent, 1);
  const high = simulate(percentPerHour, now, end, window.percent, 1 + spread);
  const low = simulate(percentPerHour, now, end, window.percent, 1 - spread);

  const remaining = 100 - window.percent;
  const ahead = mid.projected - window.percent;
  return {
    ...base,
    status: mid.projected >= 100 ? (window.percent < EARLY_PERCENT ? 'early' : 'over') : mid.projected >= 80 ? 'tight' : 'ok',
    projected: mid.projected,
    hitAt: mid.hit,
    hitEarly: high.hit,
    hitLate: low.hit,
    // How much lighter the rest of the window has to be to just reach the reset.
    ease: ahead > remaining ? 1 - remaining / ahead : 0,
    pace: { safe: remaining / hoursLeft, expected: ahead / hoursLeft },
    spread,
    confidence: confidence({ profile, calib, error, elapsed }),
    k,
    curve: { actual: actualCurve(load, start, now, window.percent, used > 0 && window.percent > 0 ? used / window.percent : k), mid: thin(mid.points), low: thin(low.points), high: thin(high.points) },
  };
}

// This week and today against the usual, and the last few weeks, as a share of a typical week.
function trendOf(load, profile, now) {
  const weekStart = startOfBucket(now, 'week');
  const totals = Array.from({ length: 6 }, (_, i) => {
    const from = weekStart - (5 - i) * WEEK;
    return { start: from, total: usedBetween(load, from, Math.min(from + WEEK, now), now) };
  });
  const past = totals.slice(0, -1).filter(w => w.total > 0).slice(-4);
  const typical = past.length ? past.reduce((a, w) => a + w.total, 0) / past.length : 0;
  const ratio = (used, expected) => (expected > 0 && used > 0 ? used / expected : null);
  const thisWeek = totals[totals.length - 1].total;
  return {
    weeks: totals,
    typical,
    projected: thisWeek + expectedBetween(profile, now, weekStart + WEEK),
    weekRatio: ratio(thisWeek, expectedBetween(profile, weekStart, now)),
    todayRatio: ratio(usedBetween(load, startOfDay(now), now, now), expectedBetween(profile, startOfDay(now), now)),
  };
}

function mergeLoads(loads) {
  const merged = new Map();
  for (const load of loads) for (const [h, tokens] of load) merged.set(h, (merged.get(h) || 0) + tokens);
  return merged;
}

module.exports = { buildProfile, forecastWindow, trendOf, usedBetween, mergeLoads };
