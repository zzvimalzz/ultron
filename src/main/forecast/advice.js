'use strict';
const { DAY } = require('../usage/aggregate');

// Hours of work for a job in a project Ultron has no history of.
const JOB_HOURS = [0.5, 1, 2, 4];
// A window should stay under this once the job is counted.
const COMFORT = 90;
const BURN_DAYS = 14;
const ORDER = ['go', 'tight', 'wait', 'paused'];

// What an hour of real work costs this account: tokens per hour, over the hours it was used at all.
function burnPerHour(load, now) {
  let tokens = 0;
  let hours = 0;
  for (const [hour, used] of load) {
    if (used > 0 && hour >= now - BURN_DAYS * DAY) { tokens += used; hours++; }
  }
  return hours ? tokens / hours : 0;
}

// Whether a job of `tokens` fits an account's windows now. A window's projection already holds the rest of its use, so
// the job counts on top of where the window is heading. `after` is the percent each window would reach; `until` is when a
// window that would run out frees up again.
function advise(windows, tokens) {
  const cost = {};
  const after = {};
  const unknown = [];
  let status = null;
  let until = 0;
  const worsen = next => { if (!status || ORDER.indexOf(next) > ORDER.indexOf(status)) status = next; };
  for (const w of windows) {
    if (w.status === 'limited') { worsen('paused'); until = Math.max(until, w.resetsAt); continue; }
    if (!tokens) continue;
    const k = w.k || w.learned?.k;
    if (!k) { unknown.push(w.minutes); continue; }
    cost[w.minutes] = tokens / k;
    after[w.minutes] = (w.projected ?? w.percent) + cost[w.minutes];
    if (after[w.minutes] >= 100) { worsen('wait'); until = Math.max(until, w.resetsAt); } else worsen(after[w.minutes] > COMFORT ? 'tight' : 'go');
  }
  if (unknown.length && (status === 'go' || status === 'tight')) status = 'unknown';
  return { status: status || 'unknown', cost, after, until, unknown };
}

module.exports = { JOB_HOURS, burnPerHour, advise };
