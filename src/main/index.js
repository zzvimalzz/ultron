'use strict';
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { app, BrowserWindow, ipcMain, nativeTheme, safeStorage, shell, dialog, Notification } = require('electron');
const { createStore, blankAccount } = require('./config');
const { resolveDataDir, isRunning, profileReady, lastActivityAt, obsidianVaults } = require('./profiles');
const { installs, availableTargets, openAccount, openSession, signIn, isLaunchOnly } = require('./targets');
const { appRows, runInstall } = require('./setup');
const { createUpdater } = require('./updater');
const { signedIn } = require('../hub/cli');
const { createUsage } = require('./usage');
const { SERVER, connectAgents } = require('./agents');
const crew = require('./crew');
const { createDetection } = require('./detect');
const { limitsView, limitsNote } = require('./limits');
const memory = require('../hub/memory');
const obsidian = require('../hub/obsidian');
const { MEMORY_DIR, recentEvents } = require('../hub/files');
const { createCurator } = require('./curator');
const { createSync } = require('./sync');
const { createForecast } = require('./forecast');
const { createHandoff } = require('./handoff');
const { FOLDER_MS, isFolder, startFolders } = require('./folders');

const LIVE_INTERVAL_MS = 4000;
const ALERT_CHECK_MS = 60 * 1000;
const NOTES_SHOWN = 200;
const MICA = process.platform === 'win32' && Number(os.release().split('.')[2]) >= 22000;
const CLEAR = '#00000000';
const windowBg = c => (MICA ? CLEAR : c.bg);
const THEME = { dark: { bg: '#111110', fg: '#c9c8c2' }, light: { bg: '#f6f5f2', fg: '#3b3a37' } };

// A client that drops the hub entry's env (ChatGPT's remote exec-server does) starts the server as the app.
// Run it in Node mode on the same pipes instead of opening a window.
const hubArg = process.argv.findIndex(arg => path.resolve(arg).toLowerCase() === SERVER.toLowerCase());
if (hubArg > 0) {
  const { status } = spawnSync(process.execPath, process.argv.slice(hubArg), { stdio: 'inherit', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
  app.exit(status ?? 1);
  return;
}

app.setAppUserModelId('app.ultron.launcher');
if (!app.requestSingleInstanceLock()) app.exit(0);

let win;
let store;
let usage;
let detection;
let curator;
let updater;
let sync;
let forecast;
const notifications = new Set();

const vaultDir = () => store.get().memory.dir || MEMORY_DIR;
const obsidianRoot = () => obsidian.vaultRoot(store.get().memory.obsidianDir);
const usageAccounts = () => store.get().accounts.map(a => ({ ...a, realDataDir: resolveDataDir(a.dataDir) }));

function themeColors() {
  const { theme } = store.get();
  const dark = theme === 'dark' || (theme !== 'light' && nativeTheme.shouldUseDarkColors);
  return THEME[dark ? 'dark' : 'light'];
}

function applyTheme() {
  nativeTheme.themeSource = store.get().theme || 'system';
  if (!win) return;
  const c = themeColors();
  win.setBackgroundColor(windowBg(c));
  win.setTitleBarOverlay({ color: windowBg(c), symbolColor: c.fg, height: 44 });
}

function createWindow() {
  const c = themeColors();
  win = new BrowserWindow({
    width: 1180, height: 780, minWidth: 940, minHeight: 640,
    title: 'Ultron',
    backgroundColor: windowBg(c),
    ...(MICA ? { backgroundMaterial: 'mica' } : {}),
    show: false,
    icon: path.join(__dirname, '..', '..', 'build', 'ultron.ico'),
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: windowBg(c), symbolColor: c.fg, height: 44 },
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'), contextIsolation: true, sandbox: true,
      additionalArguments: MICA ? ['--mica'] : [],
    },
  });
  win.removeMenu();
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
}

async function overview() {
  const accounts = usageAccounts();
  const day = usage.lastDay(accounts);
  const sessions = usage.sessions(accounts);
  const hits = usage.limitHits(accounts);
  return Object.fromEntries(accounts.map(a => {
    const running = isRunning(a.dataDir);
    const used = day && (day.perAccount[a.id] || { total: 0, activeMs: 0 });
    const working = sessions.some(s => s.account === a.id && s.working);
    const lastOpened = running ? Date.now() : Math.max(a.lastOpened || 0, lastActivityAt(a.dataDir), day ? day.lastActivity[a.id] || 0 : 0);
    const detected = detection.tierOf(a);
    const answered = detected === 'unknown' && Boolean(a.planAnswer);
    const reported = detection.limitsOf(a.id);
    const limits = limitsView(reported, hits[a.id]);
    const authed = signedIn(a);
    return [a.id, {
      limits, limitsNote: limits ? '' : limitsNote(authed ? detection.stateOf(a.id) : 'signed-out', reported),
      running, working, lastOpened, signedIn: authed, launchOnly: isLaunchOnly(a.provider), tokens: used?.total, activeMs: used?.activeMs,
      plan: answered ? a.planAnswer : detection.planOf(a), tier: crew.effectiveTier(a, detected), eligible: crew.eligible(a, detected),
      answered, detectState: detection.stateOf(a.id), detecting: detection.detecting(a.id), checkedAt: detection.checkedAt(a),
    }];
  }));
}

// In the app a toast is enough; otherwise a system notification that opens the Forecast page.
function announce(alerts) {
  for (const { title, body } of alerts) {
    if (win?.isFocused()) { win.webContents.send('toast', `${title}. ${body}`); continue; }
    const note = new Notification({ title, body });
    notifications.add(note);
    note.on('click', () => { win.show(); win.focus(); win.webContents.send('navigate', 'forecast'); });
    note.on('close', () => notifications.delete(note));
    note.show();
  }
}

// Short polling: lockfile checks are cheap and transcript reads are incremental, so a fixed tick
// is simpler and more dependable than recursive file watchers on Windows.
function startLiveUpdates() {
  let lastStatus = '';
  let lastAlertCheck = 0;
  const tick = async () => {
    const accounts = usageAccounts();
    detection.watchSignIn(accounts);
    const changed = await usage.refresh(accounts);
    const view = await overview();
    if (store.get().crew.connected) crew.publish(store.get(), view, usage.sessions(accounts));
    if (store.get().limitAlerts !== false && usage.ready() && Date.now() - lastAlertCheck > ALERT_CHECK_MS) {
      lastAlertCheck = Date.now();
      try { announce(forecast.alerts(accounts, view)); } catch (err) { console.error('Forecast alerts failed:', err.message); }
    }
    const status = `${Object.values(view).map(o => `${o.running}${o.working}${o.tier}${o.detecting}${o.limits?.paused?.resetsAt}`).join()}|${crew.eventsSize()}`;
    if ((changed || status !== lastStatus) && win && !win.isDestroyed()) win.webContents.send('live');
    lastStatus = status;
    setTimeout(tick, LIVE_INTERVAL_MS);
  };
  tick();
}

function registerIpc() {
  ipcMain.handle('config:get', () => store.get());
  ipcMain.handle('config:update', (_e, patch) => {
    const config = store.update(patch);
    applyTheme();
    return config;
  });
  ipcMain.handle('accounts:overview', overview);
  ipcMain.handle('forecast:get', async () => forecast.evaluate(usageAccounts(), await overview()));
  const accountOf = id => store.get().accounts.find(a => a.id === id);
  ipcMain.handle('accounts:targets', (_e, id) => availableTargets(accountOf(id), store.get().accounts));
  ipcMain.handle('accounts:blank', (_e, provider, ownProfile) => blankAccount(provider, store.get().accounts, ownProfile));
  ipcMain.handle('accounts:update', (_e, id, patch) => store.updateAccount(id, patch));
  ipcMain.handle('accounts:reorder', (_e, ids) => store.reorder(ids));
  ipcMain.handle('accounts:detect', async id => { await detection.refreshOne(id); return overview(); });
  ipcMain.handle('accounts:models', (_e, id) => detection.models(id));
  ipcMain.handle('accounts:installs', installs);
  ipcMain.handle('accounts:signIn', (_e, id, part) => {
    if (part === 'cli' && store.separateHome(id) && store.get().crew.connected) connectAgents(store.get().accounts, true, vaultDir());
    return signIn(accountOf(id), part, store.get().accounts);
  });
  ipcMain.handle('accounts:status', (_e, id) => {
    const account = accountOf(id);
    return { cli: signedIn(account), desktop: profileReady(account.dataDir) };
  });
  ipcMain.handle('accounts:folders', (_e, id) => startFolders(usage.sessions(usageAccounts(), FOLDER_MS), accountOf(id).folder));
  ipcMain.handle('accounts:open', async (_e, id, targetId, folder) => {
    const account = accountOf(id);
    if (folder && !isFolder(folder)) throw new Error("That folder isn't there any more");
    const used = await openAccount(account, targetId || account.openWith, store.get().accounts, { cwd: folder });
    store.updateAccount(id, { openWith: used, lastOpened: Date.now(), ...(folder && { folder }) });
    if (store.get().closeOnLaunch) setTimeout(() => win.minimize(), 400);
    return used;
  });
  ipcMain.handle('live:map', () => crew.liveMap(store.get(), usage.sessions(usageAccounts())));
  ipcMain.handle('sessions:open', (_e, id) => {
    const session = usage.sessions(usageAccounts()).find(s => s.id === id);
    if (!session) throw new Error('That session has ended');
    return openSession(session, accountOf(session.account), store.get().accounts);
  });
  const handoff = createHandoff({ usage, accounts: usageAccounts });
  ipcMain.handle('handoff:sessions', (_e, from) => handoff.sessions(from));
  ipcMain.handle('handoff:continue', (_e, from, session, to) => handoff.continueOn(from, session, to));
  ipcMain.handle('handoff:job', (_e, account, project, task) => handoff.startJob(account, project, task));
  ipcMain.handle('window:fullscreen', (_e, on) => win.setFullScreen(Boolean(on)));
  ipcMain.handle('crew:connect', (_e, connected) => {
    if (connected) memory.ensureVault(vaultDir());
    connectAgents(store.get().accounts, connected, vaultDir());
    const config = store.update({ crew: { ...store.get().crew, connected } });
    if (!connected) crew.publish(config, {}, []);
    return config;
  });
  ipcMain.handle('memory:setDir', (_e, dir) => {
    const config = store.update({ memory: { ...store.get().memory, dir } });
    const created = memory.ensureVault(vaultDir());
    if (config.crew.connected) connectAgents(config.accounts, true, vaultDir());
    return created;
  });
  ipcMain.handle('memory:search', (_e, query) => memory.recall(vaultDir(), query, ''));
  ipcMain.handle('memory:pending', () => ({ ...memory.pending(vaultDir()), reviewed: memory.lastReviewed(vaultDir()) }));
  ipcMain.handle('memory:confirm', (_e, item) => memory.confirm(vaultDir(), item));
  ipcMain.handle('memory:reject', (_e, item) => memory.reject(vaultDir(), item));
  ipcMain.handle('memory:keep', (_e, item, section) => memory.keep(vaultDir(), item, section));
  ipcMain.handle('memory:drop', (_e, item) => memory.drop(vaultDir(), item));
  ipcMain.handle('memory:recent', () => recentEvents(Date.now() - 7 * 24 * 3600 * 1000).filter(e => e.type === 'memory').slice(-40).reverse());
  ipcMain.handle('obsidian:vaults', obsidianVaults);
  ipcMain.handle('obsidian:setDir', (_e, dir) => {
    const obsidianDir = dir ? obsidian.vaultRoot(dir) : '';
    return store.update({ memory: { ...store.get().memory, obsidianDir } });
  });
  ipcMain.handle('obsidian:notes', (_e, query) => obsidian.search(obsidianRoot(), query, NOTES_SHOWN));
  ipcMain.handle('obsidian:read', (_e, file) => obsidian.read(obsidianRoot(), file));
  ipcMain.handle('obsidian:open', (_e, file) => shell.openExternal(obsidian.uri(obsidianRoot(), file)));
  ipcMain.handle('usage:query', (_e, options) => (options?.scope === 'all' ? sync.merged(options) : usage.query(usageAccounts(), options)));
  ipcMain.handle('sync:status', () => sync.view());
  ipcMain.handle('sync:save', (_e, patch) => sync.save(patch));
  ipcMain.handle('sync:now', async () => { await sync.syncNow(); return sync.view(); });
  ipcMain.handle('sync:forget', (_e, id) => sync.forget(id));
  ipcMain.handle('sync:showForgotten', () => sync.showForgotten());
  ipcMain.handle('dialog:pickFolder', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle('app:info', () => ({ version: app.getVersion(), userData: app.getPath('userData'), sections: memory.MEMORY_SECTIONS, update: updater.status() }));
  ipcMain.handle('app:openPath', (_e, p) => shell.openPath(p));
  ipcMain.handle('setup:apps', appRows);
  ipcMain.handle('setup:run', (_e, id) => runInstall(id));
  ipcMain.handle('update:check', () => updater.check());
  ipcMain.handle('update:install', () => updater.install());
}

app.on('second-instance', () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
});

app.whenReady().then(async () => {
  store = createStore(path.join(app.getPath('userData'), 'config.json'));
  await store.load();
  usage = createUsage(path.join(app.getPath('userData'), 'usage-cache.json'));
  forecast = createForecast({ file: path.join(app.getPath('userData'), 'forecast.json'), hourly: (accounts, since) => usage.hourly(accounts, since), stretches: (accounts, since) => usage.stretches(accounts, since) });
  sync = createSync({
    store, usage, accounts: usageAccounts, onChange: () => { if (win && !win.isDestroyed()) win.webContents.send('live'); },
    tokenFile: path.join(app.getPath('userData'), 'sync-token.bin'), cacheFile: path.join(app.getPath('userData'), 'sync-devices.json'),
    secrets: {
      encrypt: text => {
        if (!safeStorage.isEncryptionAvailable()) throw new Error("Secure storage isn't available on this PC");
        return safeStorage.encryptString(text);
      },
      decrypt: bytes => safeStorage.decryptString(bytes),
    },
  });
  detection = createDetection({ store, version: app.getVersion(), onReset: account => win?.webContents.send('toast', `${account.name}: model reset to default`), onChange: () => { if (win && !win.isDestroyed()) win.webContents.send('live'); } });
  nativeTheme.themeSource = store.get().theme || 'system';
  nativeTheme.on('updated', applyTheme);
  // Re-registering keeps the hub's path right after Ultron moves or updates.
  if (store.get().crew.connected) {
    try { connectAgents(store.get().accounts, true, vaultDir()); } catch (err) { console.error('Connecting agents failed:', err.message); }
  }
  // Not before setup: the user may be about to choose their own folder, and then the default one is never used.
  if (store.get().setupDone) memory.ensureVault(vaultDir());
  curator = createCurator({
    store, usage, vault: vaultDir, accounts: usageAccounts, eligible: id => { const a = store.get().accounts.find(x => x.id === id); return crew.eligible(a, detection.tierOf(a)); },
    onChange: () => { if (win && !win.isDestroyed()) win.webContents.send('live'); },
  });
  curator.start();
  sync.start();
  updater = createUpdater({ onChange: status => { if (win && !win.isDestroyed()) win.webContents.send('update', status); } });
  registerIpc();
  createWindow();
  win.once('ready-to-show', () => { detection.start(); updater.start(); });
  startLiveUpdates();
});

app.on('window-all-closed', () => app.quit());
