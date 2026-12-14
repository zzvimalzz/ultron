'use strict';
const { JOB_HOURS } = require('./advice');
const { windowName, when, span } = require('./alerts');

// Best first. A job's verdict comes from advise(): go, tight, wait (for a reset) or paused.
const VERDICTS = { go: 'has room', tight: 'has little room', wait: 'is better left until its limit resets', paused: 'is paused' };
const ORDER = Object.keys(VERDICTS);
const JOB_NAMES = { 0.5: '30 min', 1: '1 h', 2: '2 h', 4: '4 h' };

const tokens = n => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n));

function windowLine(w, now) {
  const name = windowName(w.minutes);
  if (w.status === 'limited') return `${name} limit: used up, back ${when(w.resetsAt, now)}.`;
  if (!w.resetsAt) return `${name} limit: not started.`;
  const pace = w.hitAt ? `, on pace to hit it ${when(w.hitAt, now)}` : w.projected !== undefined ? `, on pace for ${Math.round(w.projected)}%` : '';
  return `${name} limit: ${Math.round(w.percent)}% used, resets ${when(w.resetsAt, now)}${pace}.`;
}

// What an agent can tell the user about one account: a verdict for a one-hour job, each limit, the last day's use.
function describe(entry, result, now) {
  const state = entry.working ? 'working now' : entry.running ? 'open' : 'idle';
  const head = `${entry.tier}, ${state}`;
  const day = entry.tokens ? `Last 24 h: ${tokens(entry.tokens)} tokens, ${span(entry.activeMs || 0)} active.` : '';
  if (!result) return { rank: ORDER.length, head: `${head}. No usage-limit data (${entry.limitsNote || 'not reported yet'}).`, lines: day ? [day] : [] };
  const hour = result.advice.lengths[1];
  const verdicts = Object.fromEntries(JOB_HOURS.map(h => [h, result.advice.lengths[h].status]));
  const backs = Object.fromEntries(JOB_HOURS.filter(h => ['wait', 'paused'].includes(result.advice.lengths[h].status) && result.advice.lengths[h].until).map(h => [h, result.advice.lengths[h].until]));
  const lines = result.windows.map(w => windowLine(w, now));
  if (result.expiring) lines.push(`${Math.round(result.expiring.unused)}% of its ${windowName(result.expiring.minutes)} limit will go unused if it isn't used before ${when(result.expiring.resetsAt, now)}.`);
  lines.push(`Jobs by length: ${JOB_HOURS.map(h => `${JOB_NAMES[h]} ${result.advice.lengths[h].status}`).join(', ')}.`);
  if (day) lines.push(day);
  const until = ['wait', 'paused'].includes(hour.status) && hour.until ? `, back ${when(hour.until, now)}` : '';
  const spare = 100 - Math.max(0, ...result.windows.map(w => w.percent || 0));
  return { rank: ORDER.indexOf(hour.status), verdicts, backs, lapsing: Boolean(result.expiring), spare, head: `${head}. For a 1-hour job it ${VERDICTS[hour.status]}${until}.`, lines };
}

// The file the hub's `availability` tool reads and `delegate` picks from: every account, the one most worth giving work first,
// with the forecast's verdict (go, tight, wait, paused) for each job length, and when a waiting one has room again (`backs`).
function availability(accounts, view, results, now) {
  const rows = accounts.filter(a => view[a.id] && !view[a.id].launchOnly).map(a => ({
    id: a.id, name: a.name, ...describe(view[a.id], results.find(r => r.id === a.id), now),
  }));
  rows.sort((a, b) => a.rank - b.rank || Number(b.lapsing || 0) - Number(a.lapsing || 0) || (b.spare || 0) - (a.spare || 0));
  return { updatedAt: now, accounts: rows.map(({ id, name, head, lines, verdicts = {}, backs = {} }) => ({ id, name, head, lines, verdicts, backs })) };
}

module.exports = { availability };
