import { count } from './format.js';
import { confirmFirst, errorText, toast } from './ui.js';

export const api = window.ultron;

export const state = {
  config: null,
  overview: {},
  targets: {},
  models: {},
  info: { sections: [] },
  update: { state: '', percent: 0 },
  usageData: null,
  forecast: null,
  sync: null,
  usage: { scope: 'device', account: 'all', range: '30d', metric: 'total', rhythm: 'week', projectPage: 0 },
};

// Open-with targets depend on the account (a single-instance desktop app is locked for later accounts).
export async function loadTargets(accounts = state.config.accounts) {
  await Promise.allSettled(accounts.map(async a => { state.targets[a.id] = await api.targets(a.id); }));
}

// The live model list from an account's own CLI, with efforts. The Default entry has id ''.
export async function loadModels(id) {
  state.models[id] = (await api.models(id)).models;
}

export const accountById = id => state.config.accounts.find(a => a.id === id);

export async function saveConfig(patch) {
  state.config = await api.updateConfig(patch);
  return state.config;
}

// Adds or removes accounts. The main process writes to them too (plan, limits), so the change starts from its current list.
export async function saveAccounts(change) {
  return saveConfig({ accounts: change((await api.getConfig()).accounts) });
}

// The first sign-in of an account sharing a CLI folder moves it to its own, so the config is read again.
export async function signIn(id, part) {
  await api.signIn(id, part);
  state.config = await api.getConfig();
}

// Restarting for an update also ends the delegated jobs that are running, so that is asked first.
export async function installUpdate() {
  const running = (await api.delegations.list()).filter(r => ['working', 'waiting'].includes(r.state)).length;
  if (!running) return api.installUpdate();
  confirmFirst('Restart to update?', `${count(running, 'delegated job')} still running will be stopped.`, 'Restart', api.installUpdate);
}

// Plain words plus the one action that fixes it: a missing app opens setup, a signed-out account starts its sign-in.
export function toastError(err, accountId) {
  const text = errorText(err);
  const action = /isn't installed$/.test(text) ? { label: 'Install', run: () => document.dispatchEvent(new Event('opensetup')) }
    : text === 'Not signed in' && accountId ? { label: 'Sign in', run: () => signIn(accountId, 'cli').catch(toastError) } : null;
  toast(text, { kind: 'error', action });
}
