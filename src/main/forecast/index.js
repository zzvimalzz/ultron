'use strict';
const fs = require('fs');
const { buildProfile, forecastWindow, trendOf, usedBetween, mergeLoads } = require('./model');
const { pendingAlerts } = require('./alerts');
const { JOB_HOURS, burnPerHour, newJob, advise, expiring } = require('./advice');
const { projectProfiles } = require('./projects');
const { HOUR, DAY, startOfBucket } = require('../usage/aggregate');
const { writeJson } = require('../../hub/files');
const { log } = require('../../hub/log');

const LOAD_DAYS = 60;
// Past projects count from this far back.
const PROJECT_DAYS = 90;
const LOAD_TTL_MS = 60 * 1000;
// The CLI's reset time wobbles a little; a bigger move means a new window began.
const SAME_WINDOW_MS = 15 * 60 * 1000;
const KEEP_WINDOWS = 40;
// Windows that ended below this teach little about tokens per percent.
const MIN_FINAL_PERCENT = 8;
const BLEND = 0.35;

const blend = (old, value) => (old ? old * (1 - BLEND) + value * BLEND : value);
// How far a forecast was from where the window ended, in points.
const missOf = (predicted, final) => Math.abs(Math.min(100, predicted) - Math.min(100, final));

// The middle miss of the finished windows: one unusual window doesn't move it the way it moves a recent average.
function typicalMiss(history) {
  const misses = history.filter(h => h.predicted !== null).map(h => missOf(h.predicted, h.final)).sort((a, b) => a - b);
  return misses.length ? (misses[(misses.length - 1) >> 1] + misses[misses.length >> 1]) / 2 : null;
}

// Learns from every finished window: how many tokens one percent is worth, and how far its forecast was off.
// `hourly(since)` gives each account's hourly load; the state file keeps what was learned between runs.
function createForecast({ file, hourly, stretches }) {
  let state = { v: 1, windows: {}, alerts: {} };
  try { state = { ...state, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch { /* first run */ }
  // Versions up to 1.0.5 could record a window twice when its reset time moved; the later copy is dropped.
  for (const slot of Object.values(state.windows)) slot.history = slot.history.filter((h, i, all) => !i || h.end - all[i - 1].end > SAME_WINDOW_MS);
  let dirty = false;
  let cache = null;

  function loads(accounts, now) {
    if (cache && now - cache.at <= LOAD_TTL_MS) return cache;
    const raw = hourly(accounts, now - LOAD_DAYS * DAY);
    if (!raw) return { raw: {}, profiles: {}, projects: [] };
    cache = { at: now, raw, profiles: {}, projects: projectProfiles(stretches(accounts, now - PROJECT_DAYS * DAY) || {}) };
    return cache;
  }

  const slotOf = (id, minutes) => (state.windows[`${id}:${minutes}`] ||= { cycle: null, calib: null, error: null, history: [] });

  function finish(slot, load, now) {
    const c = slot.cycle;
    slot.cycle = null;
    dirty = true;
    // The app was closed around the end, so the last figure seen isn't the final one.
    if (c.end - c.lastAt > Math.max(2 * HOUR, (c.end - c.start) * 0.15) || c.last < MIN_FINAL_PERCENT) return;
    const tokens = usedBetween(load, c.start, c.end, now);
    if (tokens <= 0) return;
    slot.calib = { k: blend(slot.calib?.k, tokens / c.last), n: (slot.calib?.n || 0) + 1 };
    if (c.predicted !== null) {
      slot.error = { value: blend(slot.error?.value, missOf(c.predicted, c.last)), n: (slot.error?.n || 0) + 1 };
    }
    slot.history = [...slot.history, { end: c.end, final: c.last, predicted: c.predicted, tokens }].slice(-KEEP_WINDOWS);
  }

  function track(slot, w, checkedAt, load, now) {
    // A window is only over once a later reset could no longer be the same one, or it would be counted again.
    if (slot.cycle && (slot.cycle.end + SAME_WINDOW_MS <= now || (w.resetsAt && Math.abs(w.resetsAt - slot.cycle.end) > SAME_WINDOW_MS))) finish(slot, load, now);
    if (!slot.cycle && w.resetsAt > now) {
      slot.cycle = { start: w.resetsAt - w.minutes * 60000, end: w.resetsAt, last: w.percent, lastAt: checkedAt, predicted: null };
      dirty = true;
    } else if (slot.cycle && checkedAt > slot.cycle.lastAt && w.percent >= slot.cycle.last) {
      Object.assign(slot.cycle, { last: w.percent, lastAt: checkedAt });
      dirty = true;
    }
  }

  // Halfway through a window the forecast is written down, to be marked against the real result at the end.
  function checkpoint(slot, f, now) {
    const c = slot.cycle;
    if (!c || c.predicted !== null || f.projected === undefined || now - c.start < (c.end - c.start) * 0.4) return;
    c.predicted = f.projected;
    dirty = true;
  }

  // `view` is the accounts overview, whose `limits` already include limits found in transcripts.
  function evaluate(accounts, view, now = Date.now()) {
    const { raw, profiles, projects } = loads(accounts, now);
    const results = [];
    for (const account of accounts) {
      const limits = view[account.id]?.limits;
      if (!limits?.windows.length) continue;
      const load = raw[account.id] || new Map();
      const profile = (profiles[account.id] ||= buildProfile(load, now));
      const windows = limits.windows.map(w => {
        const slot = slotOf(account.id, w.minutes);
        track(slot, w, limits.checkedAt || now, load, now);
        const f = forecastWindow({ window: w, load, profile, calib: slot.calib, error: slot.error, now });
        checkpoint(slot, f, now);
        const used = w.resetsAt > now ? usedBetween(load, w.resetsAt - w.minutes * 60000, now, now) : 0;
        return { minutes: w.minutes, ...f, used, learned: { cycles: slot.history.length, miss: typicalMiss(slot.history), k: slot.calib?.k || 0 } };
      });
      const lastHour = startOfBucket(now, 'hour');
      const recent = Array.from({ length: 24 }, (_, i) => load.get(lastHour - (23 - i) * HOUR) || 0);
      const burn = burnPerHour(load, now);
      const running = view[account.id].working ? usedBetween(load, now - HOUR, now, now) : 0;
      const judge = job => advise(windows, job, { running, now });
      const advice = {
        lengths: Object.fromEntries(JOB_HOURS.map(hours => [hours, judge(newJob(hours, burn))])),
        projects: Object.fromEntries(projects.map(p => [p.name, judge(p.accounts[account.id]?.job || p.job)])),
      };
      results.push({ id: account.id, days: profile.days, recent: { from: lastHour - 23 * HOUR, tokens: recent }, advice, expiring: expiring(windows, now), windows });
    }
    const all = mergeLoads(results.map(r => raw[r.id] || new Map()));
    const usual = (profiles.all ||= buildProfile(all, now));
    if (dirty) save();
    const known = projects.map(({ name, runs, lastActive, accounts: byAccount }) => ({
      name, runs, lastActive, accounts: Object.fromEntries(Object.entries(byAccount).map(([id, a]) => [id, a.runs])),
    }));
    return { generatedAt: now, accounts: results, projects: known, week: usual.slots, trend: trendOf(all, usual, now) };
  }

  // Announcements not yet made, for the accounts whose windows are known.
  function alerts(accounts, view, now = Date.now()) {
    const { accounts: results } = evaluate(accounts, view, now);
    const found = pendingAlerts(results, Object.fromEntries(accounts.map(a => [a.id, a.name])), state.alerts, now);
    if (found.length) { dirty = true; save(); }
    return found;
  }

  function save() {
    dirty = false;
    try { writeJson(file, state, 0); } catch (err) { log('forecast.save', { ok: false }, err); }
  }

  return { evaluate, alerts };
}

module.exports = { createForecast };
