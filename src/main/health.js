'use strict';
// The Health tab: for each account, whether Ultron's setup is in its CLI folder, when it last used it, and what failed.
const { recentEvents } = require('../hub/files');
const { recentLog, clean } = require('../hub/log');
const { isAgent, signedIn } = require('../hub/cli');
const { setupOf } = require('./agents');

const WEEK_MS = 7 * 24 * 3600 * 1000;
const SHOWN = 5;

function setup(account) {
  try { return setupOf(account); } catch (err) { return { error: clean(err) }; }
}

// The same failure repeating is one line with a count, newest first.
function grouped(failures) {
  const groups = new Map();
  for (const { event, error = '', at } of failures) {
    const key = `${event}:${error}`;
    groups.set(key, { event, error, count: (groups.get(key)?.count || 0) + 1, t: Date.parse(at) });
  }
  return [...groups.values()].sort((a, b) => b.t - a.t).slice(0, SHOWN);
}

function health(accounts, skillUse) {
  const since = Date.now() - WEEK_MS;
  const logged = recentLog(since);
  // An account used the memory when it called a memory tool, or was handed the memory as a session started.
  const memoryUses = [
    ...recentEvents(since).filter(e => e.type === 'memory').map(e => [e.from.agent, e.t]),
    ...logged.filter(e => e.event === 'hook.context' && e.ok).map(e => [e.account, Date.parse(e.at)]),
  ];
  const failures = logged.filter(e => e.ok === false);
  const listed = accounts.filter(a => isAgent(a.provider));
  return {
    accounts: listed.map(a => ({
      id: a.id,
      signedIn: signedIn(a),
      setup: setup(a),
      memoryAt: Math.max(0, ...memoryUses.filter(([id]) => id === a.id).map(([, t]) => t)),
      skills: skillUse[a.id] || {},
      problems: grouped(failures.filter(e => e.account === a.id)),
    })),
    problems: grouped(failures.filter(e => !listed.some(a => a.id === e.account))),
  };
}

module.exports = { health };
