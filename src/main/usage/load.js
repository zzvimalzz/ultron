'use strict';
const { attribute } = require('./attribution');
const { projectName, startOfBucket } = require('./aggregate');

// A plan limit counts cached reads for far less than fresh tokens.
const CACHE_READ_WEIGHT = 0.1;
// A break this long ends one stretch of work and the next begins.
const STRETCH_GAP_MS = 30 * 60 * 1000;
// Fewer replies than this is a quick question, not a stretch of work.
const MIN_STRETCH_MSGS = 5;

// Calls `visit(account, record, time, weighted tokens)` once for every reply since `since`, however many files repeat it.
function eachReply(records, ctx, accounts, since, visit) {
  const seen = new Set();
  for (const [file, rec] of Object.entries(records)) {
    let account = null;
    for (const [t, , input, cacheWrite, cacheRead, output, id] of rec.msgs) {
      if (t < since || seen.has(id)) continue;
      seen.add(id);
      account ??= attribute(file, rec, ctx, accounts);
      visit(account, rec, t, input + cacheWrite + output + cacheRead * CACHE_READ_WEIGHT);
    }
  }
}

// How hard each account worked, hour by hour: { accountId: Map<hourStart, weighted tokens> }.
function hourlyLoad(records, ctx, accounts, since) {
  const load = {};
  eachReply(records, ctx, accounts, since, (account, _rec, t, tokens) => {
    const hours = (load[account] ||= new Map());
    const hour = startOfBucket(t, 'hour');
    hours.set(hour, (hours.get(hour) || 0) + tokens);
  });
  return load;
}

// Stretches of work, { accountId: { project: [{ start, end, tokens }] } }: one account's replies in one project, cut
// wherever it went quiet for a while, so parallel sessions and subagents add up to the one job they were.
function workStretches(records, ctx, accounts, since) {
  const replies = {};
  eachReply(records, ctx, accounts, since, (account, rec, t, tokens) => {
    ((replies[account] ||= {})[projectName(rec.cwd)] ||= []).push([t, tokens]);
  });
  return Object.fromEntries(Object.entries(replies).map(([account, projects]) => [account, Object.fromEntries(Object.entries(projects).map(([project, list]) => {
    const stretches = [];
    let current = null;
    for (const [t, tokens] of list.sort((a, b) => a[0] - b[0])) {
      if (!current || t - current.end > STRETCH_GAP_MS) stretches.push(current = { start: t, end: t, tokens: 0, msgs: 0 });
      current.end = t;
      current.tokens += tokens;
      current.msgs++;
    }
    return [project, stretches.filter(s => s.msgs >= MIN_STRETCH_MSGS).map(({ start, end, tokens }) => ({ start, end, tokens }))];
  }))]));
}

module.exports = { hourlyLoad, workStretches };
