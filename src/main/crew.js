'use strict';
const fs = require('fs');
const path = require('path');
const { projectName, prettyModel } = require('./usage/aggregate');
const { isAgent, homeOf, tierOf } = require('../hub/cli');
const { claudeAccountId } = require('./profiles');
const { identityOf } = require('../hub/who');
const { availability } = require('./forecast/summary');
const delegations = require('../hub/delegations');
const { MEMORY_DIR, CREW_FILE, SESSIONS_FILE, AVAILABILITY_FILE, EVENTS_FILE, readJson, writeJson, recentEvents } = require('../hub/files');

const DAY_MS = 24 * 3600 * 1000;
// A finished delegation stays on the map this long.
const JOB_SHOWN_MS = 2 * 60 * 1000;

// A detected plan wins; the user's answer only fills in while detection can't tell.
const effectiveTier = (account, detected = 'unknown') => (detected !== 'unknown' ? detected : tierOf(account.provider, account.planAnswer));
// Only paid and team plans can run a model for the memory curator.
const eligible = (account, detected) => isAgent(account.provider) && ['paid', 'team'].includes(effectiveTier(account, detected));

const statusOf = live => (live?.working ? 'working' : live?.running ? 'open' : 'idle');

const identity = account => {
  const id = account.provider === 'claude' && claudeAccountId(account);
  return id ? identityOf(id) : undefined;
};

// crew.json and sessions.json let the hub server list the agents, route messages and tell
// which account started it.
let published = '';
function publish(config, overview, sessions, modelsOf = () => []) {
  const crew = {
    memoryDir: config.memory.dir || MEMORY_DIR,
    agents: config.accounts.filter(a => isAgent(a.provider)).map(a => ({
      id: a.id, name: a.name, provider: a.provider, tier: overview[a.id]?.tier, model: a.model, effort: a.effort, status: statusOf(overview[a.id]), home: homeOf(a), identity: identity(a),
      models: modelsOf(a.id).map(({ id, efforts }) => ({ id, efforts })),
    })),
  };
  const active = sessions.filter(s => !s.parent).map(s => ({ agent: s.account, provider: s.provider, cwd: s.cwd, last: s.lastActivity }));
  const text = JSON.stringify([crew, active]);
  if (text === published) return;
  published = text;
  writeJson(CREW_FILE, crew);
  writeJson(SESSIONS_FILE, active);
}

// What the hub's availability tool reads: which account has room, from the forecast's latest evaluation.
const publishAvailability = (accounts, view, results, now = Date.now()) => writeJson(AVAILABILITY_FILE, availability(accounts.filter(a => isAgent(a.provider)), view, results, now));

const eventsSize = () => { try { return fs.statSync(EVENTS_FILE).size; } catch { return 0; } };

const subagentType = file => readJson(file.replace(/\.jsonl$/, '.meta.json'), {}).agentType || 'Subagent';

// What the Ultron page draws: every recent session with its last actions, and the latest memory use.
function liveMap(config, sessions) {
  const norm = p => (p ? path.resolve(p).toLowerCase() : '');
  const sessionAgent = (provider, cwd) => sessions.find(s => s.provider === provider && norm(s.cwd) === norm(cwd))?.account;
  const fallback = provider => config.accounts.find(a => a.provider === provider)?.id || 'other';
  const memoryEvents = recentEvents(Date.now() - DAY_MS).filter(e => e.type === 'memory').slice(-20).map(e => ({
    t: e.t, action: e.action, title: e.title, from: e.from.agent || sessionAgent(e.from.provider, e.from.cwd) || fallback(e.from.provider),
  }));
  const jobs = delegations.list().filter(d => delegations.ACTIVE.includes(d.state) || Date.now() - (d.endedAt || 0) < JOB_SHOWN_MS);
  const jobOf = new Map(jobs.map(d => [d.id, d]));
  return {
    memoryDir: config.memory.dir || MEMORY_DIR,
    sessions: sessions.map(s => ({
      id: s.id, agent: s.account, parent: s.parent, caller: s.caller, spawnedBy: s.spawnedBy, working: s.working, lastActivity: s.lastActivity, cwd: s.cwd,
      delegated: jobOf.get(s.delegation)?.state || '', label: s.parent ? subagentType(s.file) : projectName(s.cwd), model: s.model ? prettyModel(s.model) : '', acts: s.acts,
      title: jobOf.has(s.delegation) ? `${delegations.KINDS[jobOf.get(s.delegation).kind].label}: ${jobOf.get(s.delegation).title}` : s.title,
    })),
    delegations: jobs.map(d => ({
      id: d.id, kind: d.kind, state: d.state, fromAgent: d.from.agent, from: delegations.callerOf(sessions, d)?.id || null, toAgent: d.to,
      to: sessions.find(s => s.delegation === d.id && !s.parent)?.id || null,
    })),
    memoryEvents,
  };
}

module.exports = { publish, publishAvailability, eventsSize, liveMap, effectiveTier, eligible };
