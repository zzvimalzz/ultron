'use strict';
const { HOUR, DAY } = require('../usage/aggregate');

// Hours of work for a job in a project Ultron has no history of.
const JOB_HOURS = [0.5, 1, 2, 4];
// How far over its estimate a job with no history may run.
const OVERRUN = 1.5;
// A limit can finish a job while the job leaves it at or under this.
const FIT = 95;
// With no cost to go on, a job is judged by what a limit has used: free up to ROOMY, tight up to LOW, else wait.
const ROOMY = 50;
const LOW = 80;
const BURN_DAYS = 14;
// Room in a long window is about to be lost when it resets this soon with at least this much unused.
const EXPIRY_MS = 2 * DAY;
const MIN_UNUSED = 10;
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

const newJob = (hours, burn) => ({ hours, typical: hours * burn, heavy: hours * burn * OVERRUN });

// Whether a job, { hours, typical, heavy } in tokens, can finish on an account: `go` if even the heavy size fits every
// window, `tight` if only the typical one does. Only what lands before a window's reset adds to what it has used, and
// `running` (tokens an hour) is what the account is already burning. `until` is the reset that makes room. Windows in
// `unsized` have no cost yet (too little history), so their room alone decides.
function advise(windows, job, { running = 0, now }) {
  const cost = {};
  const after = {};
  const unsized = [];
  const full = [];
  const tooBig = [];
  let status = null;
  let until = 0;
  const worsen = next => { if (!status || ORDER.indexOf(next) > ORDER.indexOf(status)) status = next; };
  for (const w of windows) {
    if (w.status === 'limited') { worsen('paused'); until = Math.max(until, w.resetsAt); continue; }
    const k = w.k || w.learned?.k;
    if (!k || !job.typical) {
      unsized.push(w.minutes);
      after[w.minutes] = w.percent;
      if (w.percent <= LOW) { worsen(w.percent > ROOMY ? 'tight' : 'go'); continue; }
      worsen('wait');
      full.push(w.minutes);
      until = Math.max(until, w.resetsAt);
      continue;
    }
    const length = w.minutes / 60;
    // An unstarted window starts along with the job.
    const left = w.resetsAt > now ? (w.resetsAt - now) / HOUR : length;
    const before = job.hours > left ? left / job.hours : 1;
    const later = Math.min(1 - before, length / job.hours);
    const others = running * Math.min(job.hours, left) / k;
    const peak = tokens => Math.max(w.percent + others + tokens / k * before, tokens / k * later);
    cost[w.minutes] = job.typical / k;
    after[w.minutes] = peak(job.typical);
    if (after[w.minutes] <= FIT) { worsen(peak(job.heavy) > FIT ? 'tight' : 'go'); continue; }
    worsen('wait');
    full.push(w.minutes);
    // Waiting only helps if the job fits an empty window.
    if (cost[w.minutes] * Math.min(1, length / job.hours) > FIT) tooBig.push(w.minutes);
    else until = Math.max(until, w.resetsAt);
  }
  return { status, cost, after, until: tooBig.length && status !== 'paused' ? 0 : until, full, tooBig, unsized };
}

// The long window whose spare room will be lost at a reset coming up soon, or null.
function expiring(windows, now) {
  const w = windows.find(x => x.minutes >= 1440 && x.resetsAt > now && x.resetsAt - now <= EXPIRY_MS);
  if (!w) return null;
  const unused = 100 - (w.projected ?? w.percent);
  return unused >= MIN_UNUSED ? { minutes: w.minutes, unused, resetsAt: w.resetsAt } : null;
}

module.exports = { JOB_HOURS, burnPerHour, newJob, advise, expiring };
