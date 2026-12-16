'use strict';
const path = require('path');
const { CLIS } = require('../../hub/cli');
const { createScanner } = require('./scan');
const { createHistory } = require('./history');
const { buildContext, attribute } = require('./attribution');
const { aggregate, prettyModel } = require('./aggregate');
const { snapshotUsage } = require('./buckets');
const { hourlyLoad, workStretches } = require('./load');
const delegations = require('../../hub/delegations');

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

// Gives each session another session started, through the desktop app, the id of the session that started it.
// The parent's transcript names the child's desktop id; the desktop record says which transcript that is.
function linkSpawned(sessions, transcriptsOf) {
  const parentOf = new Map();
  for (const s of sessions) {
    for (const localId of s.spawned) for (const id of transcriptsOf.get(localId) || []) parentOf.set(id, s.id);
  }
  return sessions.map(({ spawned, ...s }) => ({ ...s, spawnedBy: parentOf.get(s.id) || null }));
}

// Shared homes hold every account's sessions; an account with its own CLI home owns everything in it.
function transcriptSources(accounts) {
  const shared = Object.entries(CLIS).filter(([, cli]) => cli.transcripts).map(([provider, cli]) => ({ provider, root: path.join(cli.defaultHome, cli.transcripts), account: null }));
  const own = accounts.filter(a => a.cliHome && CLIS[a.provider]?.transcripts)
    .map(a => ({ provider: a.provider, root: path.join(a.cliHome, CLIS[a.provider].transcripts), account: a.id }));
  return [...own, ...shared.filter(s => !own.some(o => path.resolve(o.root) === path.resolve(s.root)))];
}

function createUsage(cacheFile) {
  const history = createHistory(path.join(path.dirname(cacheFile), 'usage-history.json'));
  let ctx = null;
  let busy = null;
  let current = [];
  const scanner = createScanner(cacheFile, async (lost, present) => {
    if (lost.length && !ctx) ctx = await buildContext(current);
    history.settle(lost, present, (file, rec) => attribute(file, rec, ctx, current));
  });
  // Everything ever counted: what is still on disk and what has since been deleted.
  const everything = () => ({ ...history.records(), ...scanner.records() });

  async function refresh(accounts) {
    if (busy) return busy;
    current = accounts;
    busy = (async () => {
      const changed = await scanner.refresh(transcriptSources(accounts));
      if (changed || !ctx) ctx = await buildContext(accounts);
      return changed;
    })();
    try { return await busy; } finally { busy = null; }
  }

  async function query(accounts, options, now) {
    if (!ctx) await refresh(accounts);
    return aggregate(everything(), ctx, accounts, options, now);
  }

  // The last day only needs what is on disk, and the live ticker asks for it every few seconds.
  const lastDay = accounts => (ctx ? aggregate(scanner.records(), ctx, accounts, { range: '24h' }) : null);

  async function snapshot(accounts, keyOf, now) {
    if (!ctx) await refresh(accounts);
    return snapshotUsage(everything(), ctx, accounts, keyOf, now);
  }

  // Null until the first scan has finished, so nobody mistakes "not read yet" for "no usage".
  const hourly = (accounts, since) => (ctx ? hourlyLoad(everything(), ctx, accounts, since) : null);
  const stretches = (accounts, since) => (ctx ? workStretches(everything(), ctx, accounts, since) : null);

  // Sessions (and Claude subagents) active within `within` ms, each with its owning account.
  function sessions(accounts, within = ACTIVE_MS) {
    if (!ctx) return [];
    const now = Date.now();
    // Several jobs can share a session; the newest names it.
    const jobs = new Map(delegations.list().filter(d => d.sessionId).sort((a, b) => a.createdAt - b.createdAt).map(d => [d.sessionId, d.id]));
    return linkSpawned(linkCallers(Object.entries(scanner.records()).flatMap(([file, rec]) => {
      const last = rec.blocks[rec.blocks.length - 1];
      const lastActivity = last ? last[0] + last[1] : 0;
      if (now - lastActivity > within) return [];
      const parts = file.split(path.sep);
      const sub = parts.lastIndexOf('subagents');
      return [{
        id: path.basename(file).replace(/\.jsonl(\.zst)?$/, ''), sessionId: rec.sessionId, entrypoint: rec.entrypoint, parent: sub > 0 ? parts[sub - 1] : null, file,
        provider: rec.provider, account: attribute(file, rec, ctx, accounts), cwd: rec.cwd, started: rec.blocks[0]?.[0] || 0, lastActivity,
        working: now - lastActivity < (rec.ended ? WORKING_MS : MID_TURN_MS), delegatedJobs: rec.delegatedJobs,
        title: rec.title, model: rec.msgs.length ? rec.msgs[rec.msgs.length - 1][1] : rec.model, acts: rec.acts, codexCalls: rec.codexCalls, spawned: rec.spawned, delegation: jobs.get(rec.sessionId) || null,
      }];
    })), ctx.transcriptsOf);
  }

  // The replies each of these sessions has had, as [time, tokens], by session id. A session's subagents write files of their own.
  function repliesOf(ids) {
    const wanted = new Set(ids);
    const sessions = new Map();
    for (const rec of Object.values(scanner.records())) {
      if (!wanted.has(rec.sessionId)) continue;
      const replies = sessions.get(rec.sessionId) || sessions.set(rec.sessionId, new Map()).get(rec.sessionId);
      for (const m of rec.msgs) if (!replies.has(m[6])) replies.set(m[6], [m[0], m[2] + m[3] + m[4] + m[5]]);
    }
    return Object.fromEntries([...sessions].map(([id, replies]) => [id, [...replies.values()]]));
  }

  // The model (and, where the transcript says, effort) each of these sessions last ran with, by session id.
  function ranWith(ids) {
    const wanted = new Set(ids);
    const ran = {};
    for (const rec of Object.values(scanner.records())) {
      const model = rec.msgs.length ? rec.msgs[rec.msgs.length - 1][1] : rec.model;
      if (wanted.has(rec.sessionId) && model) ran[rec.sessionId] = { model: prettyModel(model), effort: rec.effort || '' };
    }
    return ran;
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

  // When each account last opened each skill, as far as the transcripts on disk show.
  function skillUse(accounts) {
    const used = {};
    if (!ctx) return used;
    for (const [file, rec] of Object.entries(scanner.records())) {
      if (!Object.keys(rec.skills).length) continue;
      const mine = used[attribute(file, rec, ctx, accounts)] ||= {};
      for (const [name, t] of Object.entries(rec.skills)) mine[name] = Math.max(mine[name] || 0, t);
    }
    return used;
  }

  return { refresh, query, lastDay, snapshot, hourly, stretches, sessions, repliesOf, ranWith, limitHits, skillUse, ready: () => Boolean(ctx) };
}

module.exports = { createUsage, linkCallers, linkSpawned };
