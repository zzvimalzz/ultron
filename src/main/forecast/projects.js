'use strict';

// Fewer past runs than this is too little to call a project's size.
const MIN_RUNS = 3;
const MAX_PROJECTS = 12;
// Folders that are not one project.
const NOT_PROJECTS = new Set(['Unknown', 'Scratch sessions']);
// How big a light, typical and heavy run is, as a share of the project's past runs.
const SIZE_QUANTILES = { light: 0.25, typical: 0.5, heavy: 0.9 };

function sizesOf(stretches) {
  if (stretches.length < MIN_RUNS) return null;
  const sorted = stretches.map(s => s.tokens).sort((a, b) => a - b);
  return Object.fromEntries(Object.entries(SIZE_QUANTILES).map(([name, q]) => [name, sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]]));
}

// What each project normally costs, from the stretches of work on every account: { accountId: { project: stretches } }.
// `accounts[id]` keeps the account's own sizes once it has enough runs, since one project can work differently on each.
function projectProfiles(stretches) {
  const byProject = {};
  for (const [account, projects] of Object.entries(stretches)) {
    for (const [name, list] of Object.entries(projects)) {
      if (NOT_PROJECTS.has(name) || !list.length) continue;
      const entry = (byProject[name] ||= { name, all: [], accounts: {} });
      entry.all.push(...list);
      entry.accounts[account] = { runs: list.length, sizes: sizesOf(list) };
    }
  }
  return Object.values(byProject)
    .map(({ name, all, accounts }) => ({ name, runs: all.length, lastActive: Math.max(...all.map(s => s.end)), sizes: sizesOf(all), accounts }))
    .filter(p => p.sizes)
    .sort((a, b) => b.lastActive - a.lastActive)
    .slice(0, MAX_PROJECTS);
}

module.exports = { projectProfiles, SIZE_QUANTILES };
