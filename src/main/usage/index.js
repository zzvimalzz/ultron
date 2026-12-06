'use strict';
const path = require('path');
const { CLIS } = require('../../hub/cli');
const { createScanner } = require('./scan');
const { buildContext, attribute } = require('./attribution');
const { aggregate } = require('./aggregate');
const { snapshotUsage } = require('./buckets');
const { hourlyLoad, workStretches } = require('./load');

const WORKING_MS = 60 * 1000;
// A turn that hasn't ended is still working through long tool calls, unless it went quiet this long.
const MID_TURN_MS = 5 * 60 * 1000;
const ACTIVE_MS = 15 * 60 * 1000;
// How long after a `codex exec` command its session may first appear; a permission prompt can sit in between.
const RUN_START_MS = 2 * 60 * 1000;
const CLOCK_SLACK_MS = 5000;
// A reply this long after a limit hit shows the account is working again; closer ones were already in flight.
const RECOVERED_MS = 60 * 1000;

// Gives each Codex session the id of the Claude session that ran or resumed it, the latest one if several fit.
function linkCallers(sessions) {
  const calls = sessions.flatMap(s => s.codexCalls.map(([t, thread]) => ({ t, thread, id: s.id }))).sort((a, b) => b.t - a.t);
  return sessions.map(({ codexCalls, ...s }) => {
    if (s.provider !== 'chatgpt') return s;
    const call = calls.find(c => (c.thread
      ? c.thread === s.sessionId
      : s.entrypoint === 'codex_exec' && s.started >= c.t - CLOCK_SLACK_MS && s.started - c.t <= RUN_START_MS));
    return { ...s, caller: call?.id || null };
  });
}

// Shared homes hold every account's sessions; an account with its own CLI home owns everything in it.
function transcriptSources(accounts) {
  const shared = Object.entries(CLIS).map(([provider, cli]) => ({ provider, root: path.join(cli.defaultHome, cli.transcripts), account: null }));
  const own = accounts.filter(a => a.cliHome)
    .map(a => ({ provider: a.provider, root: path.join(a.cliHome, CLIS[a.provider].transcripts), account: a.id }));
  return [...own, ...shared.filter(s => !own.some(o => path.resolve(o.root) === path.resolve(s.root)))];
}

function createUsage(cacheFile) {
  const scanner = createScanner(cacheFile);
  let ctx = null;
  let busy = null;

  async function refresh(accounts) {
    if (busy) return busy;
    busy = (async () => {
      const changed = await scanner.refresh(transcriptSources(accounts));
      if (changed || !ctx) ctx = await buildContext(accounts);
      return changed;
    })();
    try { return await busy; } finally { busy = null; }
  }

  async function query(accounts, options, now) {
    if (!ctx) await refresh(accounts);
    return aggregate(scanner.records(), ctx, accounts, options, now);
  }

  async function snapshot(accounts, keyOf, now) {
    if (!ctx) await refresh(accounts);
    return snapshotUsage(scanner.records(), ctx, accounts, keyOf, now);
  }

  // Null until the first scan has finished, so nobody mistakes "not read yet" for "no usage".
  const hourly = (accounts, since) => (ctx ? hourlyLoad(scanner.records(), ctx, accounts, since) : null);
  const stretches = (accounts, since) => (ctx ? workStretches(scanner.records(), ctx, accounts, since) : null);

  // Sessions (and Claude subagents) active within `within` ms, each with its owning account.
  function sessions(accounts, within = ACTIVE_MS) {
    if (!ctx) return [];
    const now = Date.now();
    return linkCallers(Object.entries(scanner.records()).flatMap(([file, rec]) => {
      const last = rec.blocks[rec.blocks.length - 1];
      const lastActivity = last ? last[0] + last[1] : 0;
      if (now - lastActivity > within) return [];
      const parts = file.split(path.sep);
      const sub = parts.lastIndexOf('subagents');
      return [{
        id: path.basename(file).replace(/\.jsonl(\.zst)?$/, ''), sessionId: rec.sessionId, entrypoint: rec.entrypoint, parent: sub > 0 ? parts[sub - 1] : null, file,
        provider: rec.provider, account: attribute(file, rec, ctx, accounts), cwd: rec.cwd, started: rec.blocks[0]?.[0] || 0, lastActivity,
        working: now - lastActivity < (rec.ended ? WORKING_MS : MID_TURN_MS),
        title: rec.title, model: rec.msgs.length ? rec.msgs[rec.msgs.length - 1][1] : rec.model, acts: rec.acts, codexCalls: rec.codexCalls,
      }];
    }));
  }

  // The latest plan limit each account ran into, unless it has had a reply since.
  function limitHits(accounts) {
    if (!ctx) return {};
    const hits = {};
    const replied = {};
    for (const [file, rec] of Object.entries(scanner.records())) {
      if (rec.provider !== 'claude') continue;
      const id = attribute(file, rec, ctx, accounts);
      if (rec.limitHit && !(hits[id]?.t >= rec.limitHit.t)) hits[id] = rec.limitHit;
      replied[id] = Math.max(replied[id] || 0, rec.msgs[rec.msgs.length - 1]?.[0] || 0);
    }
    return Object.fromEntries(Object.entries(hits).filter(([id, hit]) => replied[id] <= hit.t + RECOVERED_MS));
  }

  return { refresh, query, snapshot, hourly, stretches, sessions, limitHits, ready: () => Boolean(ctx) };
}

module.exports = { createUsage, linkCallers };
