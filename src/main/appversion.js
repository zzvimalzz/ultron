'use strict';
const { powershell } = require('./profiles');
const { newer } = require('./cliversion');
const { log } = require('../hub/log');

// The installed version of each provider's desktop app (the package version Windows reports) and the newest one published.
// The newest comes from a public feed every 6 hours; nothing about the user is sent. A newest version can't be read
// through winget for Store apps, so each provider names the page that lists it and the pattern to find it with.
const LATEST_MS = 6 * 3600 * 1000;
const LATEST_RETRY_MS = 30 * 60 * 1000;
const TIMEOUT_MS = 10000;
const APPS = {
  claude: { package: 'Claude', feed: 'https://downloads.claude.ai/releases/win32/x64/RELEASES', pattern: /AnthropicClaude-(\d+(?:\.\d+){2})-full\.nupkg/g },
  chatgpt: {
    package: 'OpenAI.Codex', pattern: /OpenAI\.Codex_(\d+(?:\.\d+){3})_x64/g,
    feed: 'https://displaycatalog.mp.microsoft.com/v7.0/products/9PLM9XGG6VKS?market=US&languages=en-US&fieldsTemplate=Details',
  },
};

// The highest version a feed's text mentions.
const newestIn = (text, pattern) => [...String(text).matchAll(pattern)].map(m => m[1]).reduce((best, v) => (!best || newer(v, best) ? v : best), '');

async function installedVersion(provider) {
  return (await powershell(`(Get-AppxPackage -Name '${APPS[provider].package}' | Select-Object -First 1).Version`)).trim();
}

async function latestVersion(provider) {
  const res = await fetch(APPS[provider].feed, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`Feed answered ${res.status}`);
  return newestIn(await res.text(), APPS[provider].pattern);
}

const isOutdated = entry => Boolean(entry.installed && entry.latest) && newer(entry.latest, entry.installed);

// `providers()` lists the providers worth checking; `onChange` tells the window. The installed version is read again every
// minute while an update is waiting, so the tag clears soon after it is installed.
function createAppVersions({ providers, onChange }) {
  const known = new Map();

  async function check() {
    for (const provider of providers().filter(p => APPS[p])) {
      const entry = known.get(provider) || { installed: '', latest: '', latestAt: 0 };
      const dueLatest = Date.now() - entry.latestAt > LATEST_MS;
      try {
        let next = entry;
        if (dueLatest || !entry.installed || isOutdated(entry)) next = { ...next, installed: await installedVersion(provider) };
        if (dueLatest) {
          const latest = await latestVersion(provider).catch(err => { log('app.latest', { provider, ok: false }, err); return ''; });
          next = { ...next, latest: latest || entry.latest, latestAt: latest ? Date.now() : Date.now() - LATEST_MS + LATEST_RETRY_MS };
        }
        known.set(provider, next);
      } catch (err) {
        log('app.version', { provider, ok: false }, err);
      }
    }
    onChange();
  }

  return {
    start() { check(); setInterval(check, 60 * 1000); },
    // The app's version and whether a newer one is out; null when it isn't installed as a package.
    of(provider) {
      const entry = known.get(provider);
      return entry?.installed ? { installed: entry.installed, latest: entry.latest, outdated: isOutdated(entry) } : null;
    },
  };
}

module.exports = { createAppVersions, newestIn };
