'use strict';
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { app, BrowserWindow, ipcMain, nativeTheme, safeStorage, shell, dialog, Notification, Tray, Menu } = require('electron');
const { createStore, blankAccount } = require('./config');
const { resolveDataDir, isRunning, profileReady, lastActivityAt } = require('./profiles');
const { installs, availableTargets, openAccount, openSession, signIn, updateCli, updateApp, isLaunchOnly } = require('./targets');
const { appRows, runInstall } = require('./setup');
const { createUpdater } = require('./updater');
const { CLIS, isAgent, signedIn } = require('../hub/cli');
const { createUsage } = require('./usage');
const { SERVER, agentHomes, connectAgents, disconnectAgents, saveSkill, removeSkill } = require('./agents');
const skills = require('./skills');
const crew = require('./crew');
const { createDetection } = require('./detect');
const { createCliVersions } = require('./cliversion');
const { createAppVersions } = require('./appversion');
const { limitsView, limitsNote } = require('./limits');
const memory = require('../hub/memory');
const { LOG_DIR, log, timed } = require('../hub/log');
const { MEMORY_DIR, readJson, recentEvents } = require('../hub/files');
const { createCurator } = require('./curator');
const { createSync } = require('./sync');
const { createForecast } = require('./forecast');
const { createHandoff } = require('./handoff');
const { createDelegate } = require('./delegate');
const { health } = require('./health');
const { FOLDER_MS, isFolder, startFolders } = require('./folders');

const LIVE_INTERVAL_MS = 4000;
const ALERT_CHECK_MS = 60 * 1000;
const ICON = path.join(__dirname, '..', '..', 'build', 'ultron.ico');
const MICA = process.platform === 'win32' && Number(os.release().split('.')[2]) >= 22000;
const CLEAR = '#00000000';
const windowBg = c => (MICA ? CLEAR : c.bg);
// Reads repeat on every refresh, so they are only logged when they fail; these are logged every time.
const LOGGED_ACTIONS = new Set(['accounts:open', 'accounts:signIn', 'accounts:updateCli', 'accounts:updateApp', 'accounts:detect', 'sessions:open', 'handoff:continue', 'handoff:job', 'delegations:stop', 'delegations:pause', 'delegations:resume', 'delegations:answer', 'delegations:approve', 'delegations:implement', 'delegations:merge', 'delegations:discard', 'delegations:open',
  'memory:setDir', 'memory:confirm', 'memory:reject', 'memory:keep', 'memory:drop', 'skills:save', 'skills:remove', 'sync:save', 'sync:forget', 'setup:run', 'update:install']);
const THEME = { dark: { bg: '#111110', fg: '#c9c8c2' }, light: { bg: '#f6f5f2', fg: '#3b3a37' } };

// A client that drops the hub entry's env (ChatGPT's remote exec-server does) starts the server as the app.
// Run it in Node mode on the same pipes instead of opening a window.
const hubArg = process.argv.findIndex(arg => path.resolve(arg).toLowerCase() === SERVER.toLowerCase());
if (hubArg > 0) {
  const { status } = spawnSync(process.execPath, process.argv.slice(hubArg), { stdio: 'inherit', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
  app.exit(status ?? 1);
  return;
}

// The uninstaller starts Ultron with this to take its entries out of the agents' config.
if (process.argv.includes('--remove-agent-setup')) {
  disconnectAgents(readJson(path.join(app.getPath('userData'), 'config.json'), {}).accounts || []);
  app.exit(0);
  return;
}

process.on('uncaughtExceptionMonitor', err => log('app.crash', { ok: false }, err));
process.on('unhandledRejection', err => log('app.rejection', { ok: false }, err));

app.setAppUserModelId('app.ultron.launcher');
if (!app.requestSingleInstanceLock()) app.exit(0);

let win;
let tray;
let quitting = false;
let store;
let usage;
let detection;
let cliVersions;
let appVersions;
let curator;
let updater;
let sync;
let forecast;
let delegate;
const notifications = new Set();

const vaultDir = () => store.get().memory.dir || MEMORY_DIR;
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
    icon: ICON,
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
  // Closing only hides: limit warnings and the agents' hub data keep coming until Quit in the tray menu.
  win.on('close', e => {
    if (quitting) return;
    e.preventDefault();
    win.hide();
  });
  win.webContents.on('console-message', ({ level, message }) => { if (level === 'error') log('window.error', { ok: false }, message); });
  win.webContents.on('render-process-gone', (_e, { reason }) => log('window.crash', { ok: false, reason }));
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
}

function showWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function createTray() {
  tray = new Tray(ICON);
  tray.setToolTip('Ultron');
  tray.setContextMenu(Menu.buildFromTemplate([{ label: 'Open Ultron', click: showWindow }, { label: 'Quit', click: () => app.quit() }]));
  tray.on('click', showWindow);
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
      running, working, lastOpened, signedIn: authed, launchOnly: isLaunchOnly(a.provider), agent: isAgent(a.provider), tokens: used?.total, activeMs: used?.activeMs,
      plan: answered ? a.planAnswer : detection.planOf(a), tier: crew.effectiveTier(a, detected), eligible: crew.eligible(a, detected),
      answered, detectState: detection.stateOf(a.id), detecting: detection.detecting(a.id), checkedAt: detection.checkedAt(a), cli: cliVersions.of(a.provider), app: appVersions.of(a.provider),
    }];
  }));
}

// In the app a toast is enough; otherwise a system notification that opens a page (Forecast unless told otherwise).
function announce(alerts, page = 'forecast') {
  for (const { title, body } of alerts) {
    if (win?.isFocused()) { win.webContents.send('toast', `${title}. ${body}`); continue; }
    const note = new Notification({ title, body });
    notifications.add(note);
    note.on('click', () => { showWindow(); win.webContents.send('navigate', page); });
    note.on('close', () => notifications.delete(note));
    note.show();
  }
}

// Gives every agent the hub, the memory and the skills, and keeps the hub's path right after Ultron moves or updates.
// Not before setup closes: the user may still choose a memory folder.
function reconnectAgents() {
  const { accounts, setupDone } = store.get();
  if (!setupDone) return;
  timed('agents.connect', { accounts: accounts.length }, () => {
    memory.ensureVault(vaultDir());
    connectAgents(accounts, vaultDir());
  }).catch(() => {});
}

// Short polling: lockfile checks are cheap and transcript reads are incremental, so a fixed tick
// is simpler and more dependable than recursive file watchers on Windows.
function startLiveUpdates() {
  let lastStatus = '';
  let lastAlertCheck = 0;
  let lastHomes;
  let failure = '';
  const update = async () => {
    const accounts = usageAccounts();
    detection.watchSignIn(accounts);
    // A CLI installed or first signed in later only has a folder from then on. The first tick connects at start.
    const homes = agentHomes(accounts).map(h => h.home).join();
    if (homes !== lastHomes) reconnectAgents();
    lastHomes = homes;
    const changed = await usage.refresh(accounts);
    const view = await overview();
    crew.publish(store.get(), view, usage.sessions(accounts), detection.modelsOf);
    if (usage.ready() && Date.now() - lastAlertCheck > ALERT_CHECK_MS) {
      lastAlertCheck = Date.now();
      try {
        crew.publishAvailability(accounts, view, forecast.evaluate(accounts, view).accounts);
        if (store.get().limitAlerts !== false) announce(forecast.alerts(accounts, view));
      } catch (err) { log('forecast.alerts', { ok: false }, err); }
    }
    const status = `${Object.values(view).map(o => `${o.running}${o.working}${o.tier}${o.detecting}${o.limits?.paused?.resetsAt}${o.cli?.installed}${o.cli?.outdated}${o.app?.installed}${o.app?.outdated}`).join()}|${crew.eventsSize()}`;
    if ((changed || status !== lastStatus) && win && !win.isDestroyed()) win.webContents.send('live');
    lastStatus = status;
  };
  // One failed update must not end the loop; a repeating failure is logged once.
  const tick = () => update()
    .then(() => { failure = ''; }, err => {
      if (err.message !== failure) log('live.update', { ok: false }, err);
      failure = err.message;
    })
    .finally(() => setTimeout(tick, LIVE_INTERVAL_MS));
  tick();
}

function registerIpc() {
  const handle = (channel, fn) => ipcMain.handle(channel, (...args) => {
    if (LOGGED_ACTIONS.has(channel)) return timed(channel, {}, () => fn(...args));
    return Promise.resolve().then(() => fn(...args)).catch(err => { log(channel, { ok: false }, err); throw err; });
  });
  handle('config:get', () => store.get());
  handle('config:update', (_e, patch) => {
    const config = store.update(patch);
    applyTheme();
    if (patch.accounts || patch.setupDone) reconnectAgents();
    return config;
  });
  handle('accounts:overview', overview);
  handle('forecast:get', async () => forecast.evaluate(usageAccounts(), await overview()));
  const accountOf = id => store.get().accounts.find(a => a.id === id);
  handle('accounts:targets', (_e, id) => availableTargets(accountOf(id), store.get().accounts));
  handle('accounts:blank', (_e, provider, ownProfile) => blankAccount(provider, store.get().accounts, ownProfile));
  handle('accounts:update', (_e, id, patch) => {
    const before = accountOf(id);
    const config = store.updateAccount(id, patch);
    // Only its folders say where the hub, the memory note and the skills go.
    if (['dataDir', 'cliHome'].some(folder => accountOf(id)?.[folder] !== before?.[folder])) reconnectAgents();
    return config;
  });
  handle('accounts:reorder', (_e, ids) => store.reorder(ids));
  handle('accounts:detect', async (_e, id) => { await detection.refreshOne(id); return overview(); });
  handle('accounts:models', (_e, id) => detection.models(id));
  handle('accounts:installs', installs);
  handle('accounts:signIn', (_e, id, part) => {
    if (part === 'cli' && store.separateHome(id) && store.get().setupDone) connectAgents(store.get().accounts, vaultDir());
    return signIn(accountOf(id), part, store.get().accounts);
  });
  handle('accounts:updateCli', (_e, id) => updateCli(accountOf(id)));
  handle('accounts:updateApp', (_e, id) => updateApp(accountOf(id), store.get().accounts));
  handle('accounts:status', (_e, id) => {
    const account = accountOf(id);
    return { cli: signedIn(account), desktop: profileReady(account.dataDir) };
  });
  handle('accounts:folders', (_e, id) => startFolders(usage.sessions(usageAccounts(), FOLDER_MS), accountOf(id).folder));
  handle('accounts:open', async (_e, id, targetId, folder) => {
    const account = accountOf(id);
    if (folder && !isFolder(folder)) throw new Error("That folder isn't there any more");
    const used = await openAccount(account, targetId || account.openWith, store.get().accounts, { cwd: folder });
    store.updateAccount(id, { openWith: used, lastOpened: Date.now(), ...(folder && { folder }) });
    if (store.get().closeOnLaunch) setTimeout(() => win.minimize(), 400);
    return used;
  });
  handle('live:map', () => crew.liveMap(store.get(), usage.sessions(usageAccounts())));
  handle('delegations:list', () => delegate.view());
  handle('delegations:implement', (_e, id) => delegate.implement(id));
  for (const action of ['stop', 'pause', 'resume', 'merge', 'discard']) handle(`delegations:${action}`, (_e, id) => delegate[action](id));
  for (const action of ['answer', 'approve']) handle(`delegations:${action}`, (_e, id, value) => delegate[action](id, value));
  handle('delegations:image', (_e, file) => delegate.image(file));
  // A job's account opened where its session runs: the asker's or the delegate's. Null when it is still running in a terminal window.
  handle('delegations:open', (_e, id, side) => {
    const job = delegate.view().find(r => r.id === id);
    if (!job) throw new Error('That job is gone');
    const session = usage.sessions(usageAccounts(), Infinity).find(s => (side === 'from' ? s.id === job.askerSession : s.sessionId === job.sessionId));
    if (!session) throw new Error("That session isn't on this PC any more");
    return openSession(session, accountOf(side === 'from' ? job.from.agent : job.to), store.get().accounts);
  });
  handle('health:get', () => health(store.get().accounts, usage.skillUse(usageAccounts())));
  handle('sessions:open', (_e, id) => {
    const session = usage.sessions(usageAccounts()).find(s => s.id === id);
    if (!session) throw new Error('That session has ended');
    return openSession(session, accountOf(session.account), store.get().accounts);
  });
  const handoff = createHandoff({ usage, accounts: usageAccounts });
  handle('handoff:sessions', (_e, from) => handoff.sessions(from));
  handle('handoff:continue', (_e, from, session, to) => handoff.continueOn(from, session, to));
  handle('handoff:job', (_e, account, project, task) => handoff.startJob(account, project, task));
  handle('window:fullscreen', (_e, on) => win.setFullScreen(Boolean(on)));
  handle('memory:setDir', (_e, dir) => {
    const config = store.update({ memory: { ...store.get().memory, dir } });
    const created = memory.ensureVault(vaultDir());
    if (config.setupDone) connectAgents(config.accounts, vaultDir());
    return created;
  });
  handle('memory:search', (_e, query) => memory.recall(vaultDir(), query, ''));
  handle('memory:pending', () => ({ ...memory.pending(vaultDir()), reviewed: memory.lastReviewed(vaultDir()) }));
  handle('memory:confirm', (_e, item) => memory.confirm(vaultDir(), item));
  handle('memory:reject', (_e, item) => memory.reject(vaultDir(), item));
  handle('memory:keep', (_e, item, section) => memory.keep(vaultDir(), item, section));
  handle('memory:drop', (_e, item) => memory.drop(vaultDir(), item));
  handle('memory:recent', () => recentEvents(Date.now() - 7 * 24 * 3600 * 1000).filter(e => e.type === 'memory').slice(-40).reverse());
  handle('skills:list', () => skills.list());
  handle('skills:save', (_e, skill, isNew) => saveSkill(store.get().accounts, skill, isNew));
  handle('skills:remove', (_e, name) => removeSkill(store.get().accounts, name));
  handle('usage:query', (_e, options) => (options?.scope === 'all' ? sync.merged(options) : usage.query(usageAccounts(), options)));
  handle('sync:status', () => sync.view());
  handle('sync:save', (_e, patch) => sync.save(patch));
  handle('sync:now', async () => { await sync.syncNow(); return sync.view(); });
  handle('sync:forget', (_e, id) => sync.forget(id));
  handle('sync:showForgotten', () => sync.showForgotten());
  // Without a path the dialog always opens in Downloads.
  let lastPicked;
  handle('dialog:pickFolder', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'], defaultPath: lastPicked });
    if (r.canceled) return null;
    [lastPicked] = r.filePaths;
    return lastPicked;
  });
  handle('app:info', () => ({ version: app.getVersion(), userData: app.getPath('userData'), logDir: LOG_DIR, sections: memory.MEMORY_SECTIONS, update: updater.status() }));
  handle('app:openPath', (_e, p) => shell.openPath(p));
  handle('setup:apps', appRows);
  handle('setup:run', (_e, id) => runInstall(id));
  handle('update:check', () => updater.check());
  handle('update:install', () => updater.install());
}

app.on('second-instance', showWindow);
// Also emitted when an update restarts Ultron, so the window is allowed to close then.
app.on('before-quit', () => { quitting = true; });

app.whenReady().then(async () => {
  log('app.start', { version: app.getVersion(), packaged: app.isPackaged });
  store = createStore(path.join(app.getPath('userData'), 'config.json'));
  await store.load();
  usage = createUsage(path.join(app.getPath('userData'), 'usage-cache.json'));
  forecast = createForecast({ file: path.join(app.getPath('userData'), 'forecast.json'), hourly: (accounts, since) => usage.hourly(accounts, since), stretches: (accounts, since) => usage.stretches(accounts, since) });
  sync = await createSync({
    store, usage, accounts: usageAccounts, onChange: () => { if (win && !win.isDestroyed()) win.webContents.send('live'); },
    tokenFile: path.join(app.getPath('userData'), 'sync-token.bin'), cacheFile: path.join(app.getPath('userData'), 'sync-devices.json'),
    secrets: {
      encrypt: async text => {
        if (!await safeStorage.isAsyncEncryptionAvailable()) throw new Error("Secure storage isn't available on this PC");
        return safeStorage.encryptStringAsync(text);
      },
      decrypt: async bytes => (await safeStorage.decryptStringAsync(bytes)).result,
    },
  });
  cliVersions = createCliVersions({ providers: () => [...new Set(store.get().accounts.map(a => a.provider).filter(p => CLIS[p]))], onChange: () => { if (win && !win.isDestroyed()) win.webContents.send('live'); } });
  appVersions = createAppVersions({ providers: () => [...new Set(store.get().accounts.map(a => a.provider))], onChange: () => { if (win && !win.isDestroyed()) win.webContents.send('live'); } });
  detection = createDetection({ store, version: app.getVersion(), onReset: account => win?.webContents.send('toast', `${account.name}: model reset to default`), onChange: () => { if (win && !win.isDestroyed()) win.webContents.send('live'); } });
  nativeTheme.themeSource = store.get().theme || 'system';
  nativeTheme.on('updated', applyTheme);
  // Not before setup: the user may be about to choose their own folder, and then the default one is never used.
  if (store.get().setupDone) memory.ensureVault(vaultDir());
  curator = createCurator({
    store, usage, vault: vaultDir, accounts: usageAccounts,
    eligible: id => {
      const a = store.get().accounts.find(x => x.id === id);
      return crew.eligible(a, detection.tierOf(a)) && !limitsView(detection.limitsOf(id), usage.limitHits(usageAccounts())[id])?.paused;
    },
    onChange: () => { if (win && !win.isDestroyed()) win.webContents.send('live'); },
  });
  curator.start();
  delegate = createDelegate({
    accounts: () => store.get().accounts,
    sessionsOf: () => usage.sessions(usageAccounts(), FOLDER_MS),
    repliesOf: ids => usage.repliesOf(ids),
    ranWith: ids => usage.ranWith(ids),
    onChange: () => { if (win && !win.isDestroyed()) win.webContents.send('live'); },
    notify: (title, body) => announce([{ title, body }], 'delegation'),
    isAllowed: r => (store.get().delegateAllow || []).includes(`${r.from.agent}:${r.kind}`),
    remember: r => store.update({ delegateAllow: [...new Set([...(store.get().delegateAllow || []), `${r.from.agent}:${r.kind}`])] }),
  });
  delegate.start();
  sync.start();
  updater = createUpdater({ onChange: status => { if (win && !win.isDestroyed()) win.webContents.send('update', status); } });
  registerIpc();
  createWindow();
  createTray();
  win.once('ready-to-show', () => { detection.start(); cliVersions.start(); appVersions.start(); updater.start(); });
  startLiveUpdates();
});
