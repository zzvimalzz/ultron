'use strict';
// How each account has done on each kind of job this month, read from the delegation records themselves.
const MONTH_MS = 30 * 24 * 3600 * 1000;
// Fewer settled jobs than this say too little to put in words.
const MIN_JOBS = 3;

// 'ok' or 'bad' once a job has settled; null while it hasn't, or when it says nothing about the account.
function outcomeOf(r) {
  if (r.cached || r.approval === 'denied') return null;
  if (r.state === 'failed') return 'bad';
  if (r.state !== 'done') return null;
  if (r.merged) return r.merged === 'merged' ? 'ok' : 'bad';
  if (r.worktree && r.commit) return null;
  return r.tests && !r.tests.ok ? 'bad' : 'ok';
}

// { account: { kind: { ok, n, ms } } }: settled jobs, how many went well, and how long those took.
function tally(records) {
  const result = {};
  for (const r of records) {
    const outcome = Date.now() - (r.endedAt || r.createdAt) < MONTH_MS && outcomeOf(r);
    if (!outcome) continue;
    const slot = ((result[r.to] ||= {})[r.kind] ||= { ok: 0, n: 0, ms: [] });
    slot.n += 1;
    if (outcome === 'ok') {
      slot.ok += 1;
      if (r.startedAt && r.endedAt) slot.ms.push(r.endedAt - r.startedAt);
    }
  }
  return result;
}

// What a record is worth when choosing: a smoothed success rate, so an account with no jobs yet stands level with the rest.
const rate = slot => ((slot?.ok || 0) + 1) / ((slot?.n || 0) + 2);

const said = (slot, kind) => (slot?.n >= MIN_JOBS ? `${slot.ok} of ${slot.n} ${kind} jobs this month went well` : '');

const median = list => [...list].sort((a, b) => a - b)[list.length >> 1];
const took = ms => (ms < 60000 ? 'under a minute' : `${Math.round(ms / 60000)} min`);

// One account's record as a line: "review 5/6 (median 2 min), plan 2/2".
const summary = kinds => Object.entries(kinds || {}).map(([kind, slot]) => `${kind} ${slot.ok}/${slot.n}${slot.ms.length ? ` (median ${took(median(slot.ms))})` : ''}`).join(', ');

module.exports = { tally, rate, said, summary };
