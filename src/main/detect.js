'use strict';
const crypto = require('crypto');
const { detect, exeStamp, signedIn, signInStamp } = require('../hub/cli');
const { attributeLimits } = require('./limits');
const { log } = require('../hub/log');

// Usage limits move while an account works, so checks are frequent; none of them calls a model.
const REFRESH_MS = 5 * 60 * 1000;
const CHECK_MS = 60 * 1000;
const STARTUP_DELAY_MS = 5000;

// A saved model or effort the account's CLI no longer offers goes back to the CLI default.
function healAccount(account, models) {
  if (!models.length) return null;
  const known = models.some(m => m.id === account.model);
  const model = known ? account.model : '';
  const efforts = models.find(m => m.id === model).efforts;
  const effort = efforts.includes(account.effort) ? account.effort : '';
  return model === account.model && effort === account.effort ? null : { model, effort, modelReset: !known };
}

// A failed check keeps what the last good one found: while a CLI updates it is briefly missing or won't answer.
const FAILED = ['error', 'cli-missing'];

function merge(previous, found) {
  if (!previous) return found;
  if (FAILED.includes(found.state)) return { ...previous, state: found.state, checkedAt: found.checkedAt };
  const lost = found.limits && !found.limits.otherLogin && !found.limits.unmetered && !found.limits.windows.length && previous.limits?.windows.length;
  return lost ? { ...found, limits: previous.limits } : found;
}

// Plans, model lists and usage limits come from each account's own CLI. Results live in memory; the config keeps only the
// last plan label and tier so badges show at once on the next start.
function createDetection({ store, version, onChange, onReset }) {
  const results = new Map();
  const inflight = new Map();
  let started = false;
  let chain = Promise.resolve();

  function persist(account, found) {
    const healed = healAccount(account, found.models);
    if (healed) {
      const { modelReset, ...patch } = healed;
      store.updateAccount(account.id, patch);
      if (modelReset) onReset(account);
    }
    if (found.email) store.updateAccount(account.id, { emailHash: crypto.createHash('sha256').update(found.email.trim().toLowerCase()).digest('hex') });
    // Kept so a failed check at the next start still has limits to show.
    if (found.limits?.windows.length && !found.limits.otherLogin) store.updateAccount(account.id, { limitsSeen: { windows: found.limits.windows, checkedAt: found.checkedAt } });
    if (found.tier !== 'unknown') store.updateAccount(account.id, { plan: { label: found.plan, tier: found.tier, checkedAt: found.checkedAt } });
  }

  // One account at a time, so detections never overlap and never start in the live tick.
  function refreshOne(id) {
    if (inflight.has(id)) return inflight.get(id);
    const job = chain.then(async () => {
      const account = store.get().accounts.find(a => a.id === id);
      if (!account) return null;
      const start = Date.now();
      const found = await detect(account, { version });
      log('plan.check', { account: id, provider: account.provider, state: found.state, ok: found.state !== 'error', windows: found.limits?.windows.length || 0, ms: Date.now() - start }, found.error);
      if (found.limits) found.limits = attributeLimits({ ...found.limits, checkedAt: found.checkedAt }, account, store.get().accounts);
      const earlier = account.limitsSeen && { state: 'ok', limits: account.limitsSeen, checkedAt: account.limitsSeen.checkedAt };
      const result = { ...merge(results.get(id) || earlier, found), stamp: signInStamp(account), exe: exeStamp(account.provider) };
      results.set(id, result);
      persist(account, found);
      return result;
    }).finally(() => { inflight.delete(id); onChange(); });
    inflight.set(id, job);
    chain = job.catch(() => {});
    onChange();
    return job;
  }

  // A failed check is tried again at the next minute check, and a replaced executable means the CLI was updated.
  function stale(account) {
    const found = results.get(account.id);
    if (!found || FAILED.includes(found.state) || found.exe !== exeStamp(account.provider) || Date.now() - found.checkedAt > REFRESH_MS) return true;
    return Boolean(found.limits?.windows.some(w => w.resetsAt > found.checkedAt && w.resetsAt <= Date.now()));
  }

  const refresh = () => Promise.all(store.get().accounts.filter(a => signedIn(a) && stale(a)).map(a => refreshOne(a.id)));

  // Runs on every tick, so a login that has just finished (or a new account) is picked up within seconds.
  function watchSignIn(accounts) {
    for (const account of accounts) {
      if (!signedIn(account)) results.delete(account.id);
      else if (started && results.get(account.id)?.stamp !== signInStamp(account)) refreshOne(account.id);
    }
  }

  function start() {
    setTimeout(() => { started = true; refresh(); }, STARTUP_DELAY_MS);
    setInterval(refresh, CHECK_MS);
  }

  const tierOf = account => {
    const found = results.get(account.id);
    return found?.tier && found.tier !== 'unknown' ? found.tier : account.plan?.tier || 'unknown';
  };

  return {
    start, refreshOne, watchSignIn, tierOf,
    planOf: account => results.get(account.id)?.plan || account.plan?.label || null,
    checkedAt: account => results.get(account.id)?.checkedAt || account.plan?.checkedAt || 0,
    detecting: id => inflight.has(id),
    stateOf: id => results.get(id)?.state || '',
    modelsOf: id => results.get(id)?.models || [],
    limitsOf: id => results.get(id)?.limits || null,
    models: async id => {
      const found = results.get(id) || await refreshOne(id);
      return { models: found?.models || [], checkedAt: found?.checkedAt || 0 };
    },
  };
}

module.exports = { createDetection, healAccount, merge };
