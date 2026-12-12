'use strict';
const { CLIS, exeStamp, which, spawnCli, killTree } = require('../hub/cli');
const { log } = require('../hub/log');

// Which version of each provider's CLI is installed, and the newest one published. The installed version is read again
// whenever the executable changes (an update just ran); the newest is asked of the npm registry every 6 hours. Nothing about
// the user is sent: it is a plain GET of a public package.
const CHECK_MS = 60 * 1000;
const LATEST_MS = 6 * 3600 * 1000;
const LATEST_RETRY_MS = 30 * 60 * 1000;
const TIMEOUT_MS = 10000;

// Three parts for a CLI, four for a Windows package.
const versionIn = text => String(text).match(/\d+(?:\.\d+){2,3}/)?.[0] || '';

// True when `a` is a later version than `b`; a missing part counts as 0.
function newer(a, b) {
  const [x, y] = [a, b].map(v => v.split('.').map(Number));
  const at = x.concat(y).findIndex((_, i) => (x[i] || 0) !== (y[i] || 0));
  return at >= 0 && (x[at] || 0) > (y[at] || 0);
}

function installedVersion(provider) {
  return new Promise(resolve => {
    const child = spawnCli(which(CLIS[provider].command), ['--version'], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    let out = '';
    const done = () => { clearTimeout(timer); resolve(versionIn(out)); };
    const timer = setTimeout(() => { if (child.pid) killTree(child.pid); done(); }, TIMEOUT_MS);
    child.stdout.on('data', chunk => { out += chunk; });
    child.once('error', done);
    child.once('close', done);
  });
}

async function latestVersion(provider) {
  const res = await fetch(`https://registry.npmjs.org/${CLIS[provider].npmPackage}/latest`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`Registry answered ${res.status}`);
  return versionIn((await res.json()).version);
}

// `providers()` lists the providers worth checking; `onChange` tells the window.
function createCliVersions({ providers, onChange }) {
  const known = new Map();

  async function check() {
    for (const provider of providers()) {
      const entry = known.get(provider) || { installed: '', exe: -1, latest: '', latestAt: 0 };
      try {
        const exe = exeStamp(provider);
        if (!exe) known.set(provider, { ...entry, installed: '', exe });
        else if (entry.exe !== exe || !entry.installed) {
          known.set(provider, { ...entry, installed: await installedVersion(provider), exe });
          log('cli.version', { provider, ok: true });
        }
        if (Date.now() - entry.latestAt > LATEST_MS) {
          const latest = await latestVersion(provider).catch(err => { log('cli.latest', { provider, ok: false }, err); return ''; });
          known.set(provider, { ...known.get(provider), latest: latest || entry.latest, latestAt: latest ? Date.now() : Date.now() - LATEST_MS + LATEST_RETRY_MS });
        }
      } catch (err) {
        log('cli.version', { provider, ok: false }, err);
      }
    }
    onChange();
  }

  return {
    start() { check(); setInterval(check, CHECK_MS); },
    // The CLI's version and whether a newer one is out; null until the first check has read it.
    of(provider) {
      const entry = known.get(provider);
      if (!entry?.installed) return null;
      return { installed: entry.installed, latest: entry.latest, outdated: Boolean(entry.latest) && newer(entry.latest, entry.installed), command: CLIS[provider].updateCommand };
    },
  };
}

module.exports = { createCliVersions, newer, versionIn };
