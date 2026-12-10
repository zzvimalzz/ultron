'use strict';
const { app } = require('electron');
const { autoUpdater } = require('electron-updater');
const { log, timed } = require('../hub/log');

const CHECK_MS = 6 * 3600 * 1000;

// While the repository is private the check fails; that is logged and otherwise ignored.
function createUpdater({ onChange }) {
  // `state` is '', 'downloading', 'failed' or 'ready'.
  let status = { state: '', percent: 0 };
  const set = (state, percent = 0) => {
    if (state === status.state && percent === status.percent) return;
    if (state !== status.state) log('update.state', { state });
    status = { state, percent };
    onChange(status);
  };
  autoUpdater.logger = null;
  autoUpdater.on('update-available', () => set('downloading'));
  autoUpdater.on('download-progress', progress => set('downloading', Math.floor(progress.percent)));
  autoUpdater.on('update-downloaded', () => set('ready'));
  autoUpdater.on('error', err => {
    log('update.error', { ok: false }, err);
    if (status.state === 'downloading') set('failed');
  });

  async function check() {
    if (!app.isPackaged) return 'dev';
    if (status.state === 'ready') return 'ready';
    if (status.state === 'downloading') return 'available';
    try {
      const result = await timed('update.check', {}, () => autoUpdater.checkForUpdatesAndNotify());
      return result?.isUpdateAvailable ? 'available' : 'current';
    } catch (err) {
      // GitHub answers 404 for a private repository's releases when the request carries no token.
      return /\b(401|403|404)\b/.test(err.message) ? 'private' : 'error';
    }
  }

  return {
    start() { check(); setInterval(check, CHECK_MS); },
    check,
    status: () => status,
    install: () => autoUpdater.quitAndInstall(),
  };
}

module.exports = { createUpdater };
