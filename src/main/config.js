'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { LOCAL, ROAMING, findShortcuts, resolveDataDir } = require('./profiles');
const { PROVIDERS, isInstalled, isLaunchOnly } = require('./targets');
const { HUB_DIR, writeJson } = require('../hub/files');
const { log } = require('../hub/log');
const { needsOwnHome } = require('./limits');

const VERSION = 10;
const HOMES_DIR = path.join(HUB_DIR, 'homes');

function defaultClaudeDataDir() {
  const base = path.join(LOCAL, 'Claude-Data');
  try {
    const dir = fs.readdirSync(base).find(n => /^claude_/i.test(n));
    if (dir) return path.join(base, dir);
  } catch { /* not the MSIX build */ }
  return path.join(ROAMING, 'Claude');
}

function account(provider, index, fields) {
  return {
    id: `${provider}-${Date.now().toString(36)}-${index}`,
    provider,
    name: provider === 'chatgpt' ? 'ChatGPT' : `${PROVIDERS[provider].label} ${index + 1}`,
    subtitle: '',
    color: PROVIDERS[provider].color ?? [2, 1, 7, 5, 4, 8][index % 6],
    mascot: { accessory: 'none', eyes: 'normal' },
    args: '',
    dataDir: '',
    cliHome: '',
    openWith: PROVIDERS[provider].defaultTarget,
    lastOpened: 0,
    planAnswer: null,
    model: '',
    effort: '',
    ...fields,
  };
}

const chatgptDataDir = () => path.join(ROAMING, 'Codex', 'web', 'Codex');
const opencodeDataDir = () => path.join(ROAMING, 'ai.opencode.desktop');
const usesOwnProfile = a => /--user-data-dir=/.test(a.args || '');

function freeClaudeProfile(accounts) {
  const taken = new Set(accounts.map(a => (a.dataDir || '').toLowerCase()));
  for (let n = 2; ; n++) {
    const dir = path.join(LOCAL, 'Claude-Profiles', `Claude${n}`);
    if (!taken.has(dir.toLowerCase()) && !fs.existsSync(resolveDataDir(dir))) return dir;
  }
}

// A new account gets its own CLI home. A new Claude account also gets its own desktop profile (and so its own
// sign-in) once the default one is taken; a second ChatGPT account has no desktop app of its own and opens in the CLI.
// The first OpenCode account is the one OpenCode already has, shared by its desktop app and CLI; later ones are CLI only.
function blankAccount(provider, accounts, ownProfile) {
  const index = accounts.filter(a => a.provider === provider).length;
  const fields = { mascot: { accessory: 'none', eyes: 'happy' } };
  if (isLaunchOnly(provider)) return account(provider, index, fields);
  let created;
  const cliOnly = index ? { openWith: PROVIDERS[provider].cliTarget } : {};
  if (provider === 'opencode' && !index) return account(provider, index, { ...fields, dataDir: opencodeDataDir() });
  if (provider === 'chatgpt') {
    created = account(provider, index, { ...fields, dataDir: index ? '' : chatgptDataDir(), ...cliOnly });
  } else if (provider === 'opencode') {
    created = account(provider, index, { ...fields, ...cliOnly });
  } else {
    ownProfile ??= accounts.some(a => a.provider === 'claude' && !usesOwnProfile(a));
    const dataDir = ownProfile ? freeClaudeProfile(accounts) : defaultClaudeDataDir();
    created = account(provider, index, { ...fields, dataDir, args: ownProfile ? `--user-data-dir="${dataDir}"` : '' });
  }
  return { ...created, cliHome: path.join(HOMES_DIR, created.id) };
}

// Homes Ultron created are made when the account is saved, so the login has somewhere to write.
function ensureHomes(accounts) {
  for (const a of accounts) {
    if (a.cliHome && path.dirname(path.resolve(a.cliHome)).toLowerCase() === HOMES_DIR.toLowerCase()) fs.mkdirSync(a.cliHome, { recursive: true });
  }
}

async function discoverClaudeAccounts() {
  const shortcuts = (await findShortcuts('claude-desktop.exe')).sort((a, b) => a.name.localeCompare(b.name));
  if (!shortcuts.length) return isInstalled('claude') ? [account('claude', 0, { name: 'Claude', dataDir: defaultClaudeDataDir() })] : [];
  return shortcuts.map((s, i) => {
    const custom = /--user-data-dir=("?)([^"]+)\1/.exec(s.args || '');
    return account('claude', i, { name: s.name, args: s.args || '', dataDir: custom ? custom[2] : defaultClaudeDataDir() });
  });
}

function migrate(config) {
  for (const a of config.accounts) {
    a.provider ||= 'claude';
    a.openWith ||= Object.hasOwn(PROVIDERS, a.provider) ? PROVIDERS[a.provider].defaultTarget : '';
    a.cliHome ??= '';
    a.planAnswer ??= null;
    a.model ??= '';
    a.effort ??= '';
    delete a.roles;
    delete a.inCrew;
    delete a.maxRuns;
    delete a.launches;
    delete a.target;
    delete a.pathHints;
  }
  config.memory ||= { dir: config.crew?.memoryDir || '', tidy: false, curator: { account: '', model: '' } };
  delete config.crew;
  delete config.ultron;
  config.setupDone ??= config.accounts.length > 0;
  if (!config.accounts.some(a => a.provider === 'chatgpt') && isInstalled('chatgpt')) {
    config.accounts.push(account('chatgpt', 0, { dataDir: chatgptDataDir() }));
  }
  config.version = VERSION;
  return config;
}

const parseConfig = file => {
  const config = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(config?.accounts)) throw new Error('The settings file has no accounts');
  return config;
};

// The saved settings, or null on a first run. A file that can't be read is set aside and the copy from the last good start is used.
function readConfig(file) {
  const backup = `${file}.bak`;
  let config;
  try { config = parseConfig(file); } catch (err) {
    if (err.code === 'ENOENT') return null;
    log('config.read', { ok: false }, err);
    fs.renameSync(file, `${file}.unreadable-${Date.now()}`);
    try { return parseConfig(backup); } catch { return null; }
  }
  try { fs.copyFileSync(file, backup); } catch (err) { log('config.backup', { ok: false }, err); }
  return config;
}

function createStore(file) {
  let config;
  const save = () => writeJson(file, config);
  return {
    async load() {
      config = readConfig(file);
      if (!config) {
        config = { theme: 'system', closeOnLaunch: false, userName: '', setupDone: false, accounts: await discoverClaudeAccounts() };
      }
      if (config.version !== VERSION) { migrate(config); save(); }
      if (!config.deviceId || !config.sync) {
        config.deviceId ||= crypto.randomUUID();
        config.sync ||= { enabled: false, url: '', deviceName: '' };
        save();
      }
      return config;
    },
    get: () => config,
    update(patch) {
      config = { ...config, ...patch };
      if (patch.accounts) ensureHomes(config.accounts);
      save();
      return config;
    },
    // Unknown ids are ignored and accounts missing from `ids` keep their place at the end.
    reorder(ids) {
      const byId = new Map(config.accounts.map(a => [a.id, a]));
      const ordered = [...new Set(ids)].filter(id => byId.has(id)).map(id => byId.get(id));
      config.accounts = [...ordered, ...config.accounts.filter(a => !ordered.includes(a))];
      save();
      return config;
    },
    // Moves an account that needs its own CLI folder before it signs in. Returns whether it moved.
    separateHome(id) {
      const account = config.accounts.find(a => a.id === id);
      if (isLaunchOnly(account.provider) || !needsOwnHome(account, config.accounts)) return false;
      this.update({ accounts: config.accounts.map(a => (a.id === id ? { ...a, cliHome: path.join(HOMES_DIR, id) } : a)) });
      return true;
    },
    updateAccount(id, patch) {
      config.accounts = config.accounts.map(a => (a.id === id ? { ...a, ...patch } : a));
      if (patch.cliHome) ensureHomes(config.accounts);
      save();
      return config;
    },
  };
}

module.exports = { createStore, blankAccount, migrate };
