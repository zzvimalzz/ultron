'use strict';

const { HOUR } = require('../usage/aggregate');

// Fewer past runs than this is too little to call a project's size.
const MIN_RUNS = 3;
const MAX_PROJECTS = 12;
// Folders that are not one project.
const NOT_PROJECTS = new Set(['Unknown', 'Scratch sessions']);
const quantile = (values, q) => values.sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(q * values.length))];

// What a run of this work takes: the usual length and tokens, and the tokens of a heavy one (bigger than nine in ten).
function jobOf(stretches) {
  if (stretches.length < MIN_RUNS) return null;
  const tokens = stretches.map(s => s.tokens);
  return { hours: quantile(stretches.map(s => (s.end - s.start) / HOUR), 0.5), typical: quantile(tokens, 0.5), heavy: quantile(tokens, 0.9) };
}

// What each project normally costs, from the stretches of work on every account: { accountId: { project: stretches } }.
// `accounts[id]` keeps the account's own job size once it has enough runs, since one project can work differently on each.
function projectProfiles(stretches) {
  const byProject = {};
  for (const [account, projects] of Object.entries(stretches)) {
    for (const [name, list] of Object.entries(projects)) {
      if (NOT_PROJECTS.has(name) || !list.length) continue;
      const entry = (byProject[name] ||= { name, all: [], accounts: {} });
      entry.all.push(...list);
      entry.accounts[account] = { runs: list.length, job: jobOf(list) };
    }
  }
  return Object.values(byProject)
    .map(({ name, all, accounts }) => ({ name, runs: all.length, lastActive: Math.max(...all.map(s => s.end)), job: jobOf(all), accounts }))
    .filter(p => p.job)
    .sort((a, b) => b.lastActive - a.lastActive)
    .slice(0, MAX_PROJECTS);
}

module.exports = { projectProfiles };
