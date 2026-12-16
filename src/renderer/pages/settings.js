import { $, esc, on } from '../lib/dom.js';
import { ago } from '../lib/format.js';
import { brandSVG } from '../lib/mascots.js';
import { ICONS, button, errorText, onSegment, onSelect, onToggle, openModal, options, segmented, select, toast, toggle, withSpinner } from '../lib/ui.js';
import { api, state, loadModels, saveConfig } from '../lib/state.js';
import * as setup from './setup.js';
import * as skills from './skills.js';

const THEMES = options([['system', 'System'], ['light', 'Light'], ['dark', 'Dark']]);
const CLOUDFLARE_PROMPT = `Set up Ultron device sync in my Cloudflare account. Carry out the setup and verify it.

1. In a separate local project, set up Cloudflare Wrangler and run npx wrangler whoami. If needed, run npx wrangler login and wait for me to authorize the browser session. Use a dedicated Worker and KV namespace (npx wrangler kv namespace create DEVICES). Bind it as DEVICES in the Wrangler config. Keep an existing working deployment if I already have one.
2. Use an available Ultron sync Worker or create one with this contract. Authorize both routes using a Bearer token from the Worker secret TOKEN. PUT /v1/devices/<uuid> replaces that device's snapshot. Require snapshot.v to be 1, deviceId to match the route, name to be a string, accounts to be an object, and rows to be an array. Preserve the full valid snapshot, including optional work and hourlySince. DELETE on the same route deletes that UUID's snapshot. Return a JSON object with the devices array after each operation. Reject missing or wrong credentials with 401, limit snapshots to 1 MB and cap the group at 20 devices. Test the Worker locally with synthetic snapshots.
3. Generate a random 32-byte token locally and deploy it as the TOKEN secret using Wrangler. Keep it in protected local storage and out of chat, logs, command arguments and source control. Set the Worker HTTPS URL and the saved token in Ultron under Settings > Devices on each PC you can access, enable sharing, then click Sync now.
4. Verify that the endpoint rejects an unauthenticated request, each configured PC shows a successful sync and Usage > All devices lists both PCs. If you can access only one PC, verify it and give me the remaining steps for the other PC. Report the endpoint and what passed.`;

let root;
let info = { version: '', userData: '' };
let syncInfo = { enabled: false, devices: [] };
let syncBusy = false;
let aboutTaps = 0;
let lastAboutTap = 0;
const WORLD_KEY = 'ultron.world';

export function worldEnabled() { return localStorage.getItem(WORLD_KEY) === 'unlocked'; }

function setWorldEnabled(enabled) {
  if (enabled) localStorage.setItem(WORLD_KEY, 'unlocked');
  else localStorage.removeItem(WORLD_KEY);
  resetAboutTaps();
  document.dispatchEvent(new Event('worldchange'));
  render();
  $('[data-about-icon]', root).focus({ preventScroll: true });
}

export function resetAboutTaps() {
  aboutTaps = 0;
  lastAboutTap = 0;
}

const UPDATE_TEXT = {
  dev: 'Updates only run in the installed app',
  current: "You're up to date",
  private: "Couldn't read the releases: the GitHub repository is private",
  error: "Couldn't check for updates",
};

const row = (title, control) => `<div class="set-row"><div class="t">${title}</div>${control}</div>`;

function updateButton() {
  const { state: stage, percent } = state.update;
  if (stage === 'downloading') return button(`Downloading update…${percent ? ` ${percent}%` : ''}`, { kind: 'progress', busy: true, attrs: `style="--done:${percent}%"` });
  if (stage === 'ready') return button('Restart to update', { kind: 'primary', attrs: 'data-install-update' });
  return button(stage === 'failed' ? 'Download failed · Try again' : 'Check for updates', { attrs: 'data-check-update' });
}

export function refreshUpdate() {
  const slot = $('[data-update]', root);
  if (slot) slot.innerHTML = updateButton();
}

const memoryFolderRow = dir => row('Memory folder',
  `<div class="input-row"><input class="input" style="width:260px" readonly value="${esc(dir || '')}" placeholder="Default (.ultron\\memory)" aria-label="Memory folder">`
  + `${dir ? button('Reset', { kind: 'ghost', attrs: 'data-memory-folder data-clear' }) : ''}`
  + `${button('Browse', { icon: ICONS.folder, attrs: 'data-memory-folder' })}</div>`);

// The curator needs an account that can run models, and that account's own model list.
function memoryRows(memory) {
  const eligible = state.config.accounts.filter(a => state.overview[a.id]?.eligible);
  const models = state.models[memory.curator.account];
  const choices = models?.length ? models.map(m => ({ value: m.id, label: m.label, hint: m.description })) : [{ value: '', label: models ? 'Default' : 'Loading…' }];
  return [
    memoryFolderRow(memory.dir),
    row('Keep memory tidy', toggle('tidy', memory.tidy, 'Keep memory tidy')),
    ...(memory.tidy ? [
      row('Tidy with', select('curatorAccount', eligible.map(a => ({ value: a.id, label: a.name })), memory.curator.account)),
      row('Model', select('curatorModel', choices, memory.curator.model)),
    ] : []),
  ];
}

function syncStatus() {
  if (syncInfo.error) return syncInfo.error;
  if (!syncInfo.url || !syncInfo.hasToken) return 'Add the server URL and token';
  return syncInfo.lastSyncAt ? `Synced ${ago(syncInfo.lastSyncAt).replace(/^Just now$/, 'just now')}` : 'Not synced yet';
}

function deviceRows() {
  return syncInfo.devices.map(d => row(esc(d.name), `<div class="input-row sync-actions"><span class="muted">${ago(d.updatedAt)}</span>${button('Forget', { kind: 'ghost', attrs: `data-sync-forget="${esc(d.id)}" aria-label="Forget ${esc(d.name)}"` })}</div>`)).join('')
    + (syncInfo.hasForgotten ? row('Forgotten devices', button('Show again', { kind: 'ghost', attrs: 'data-sync-restore' })) : '');
}

function syncRows() {
  const rows = [
    row('Share usage between devices', toggle('sync', syncInfo.enabled, 'Share usage between devices')),
    row('Cloudflare setup', button('Copy agent prompt', { attrs: 'data-sync-guide' })),
  ];
  if (!syncInfo.enabled) return rows;
  const input = (name, attrs) => `<input class="input" name="${name}" autocomplete="off" spellcheck="false" ${attrs}>`;
  return [...rows, `<form class="sync-form" data-sync-form>
    ${row('Device name', input('deviceName', `value="${esc(syncInfo.deviceName || '')}" placeholder="This PC" maxlength="24" aria-label="Device name"`))}
    ${row('Server URL', input('url', `value="${esc(syncInfo.url || '')}" placeholder="https://" aria-label="Sync server URL"`))}
    ${row('Token', input('token', `type="password" placeholder="${syncInfo.hasToken ? 'Saved' : ''}" aria-label="Sync server token"`))}
    ${row('Status', `<div class="input-row sync-actions"><span class="muted" role="status" data-sync-status>${esc(syncStatus())}</span>${button('Sync now', { attrs: 'type="submit" data-sync-now' })}</div>`)}
    </form><div data-sync-devices>${deviceRows()}</div>`];
}

function updateSyncRows() {
  const status = $('[data-sync-status]', root);
  if (!status) return;
  const text = syncStatus();
  if (status.textContent !== text) status.textContent = text;
  const list = $('[data-sync-devices]', root);
  const html = deviceRows();
  if (list.rendered !== html) { list.innerHTML = html; list.rendered = html; }
}

export async function refreshSync() {
  if (syncBusy || !$('[data-sync-status]', root)) return;
  const latest = await api.sync.status();
  if (syncBusy || latest.enabled !== syncInfo.enabled) return;
  syncInfo = latest;
  updateSyncRows();
}

const saveMemory = patch => saveConfig({ memory: { ...state.config.memory, ...patch } });

export function render() {
  const cfg = state.config;
  const group = (title, rows) => `<div class="card"><div class="cap">${title}</div>${rows.join('')}</div>`;
  root.innerHTML = `
    <div class="page-head"><h1>Settings</h1></div>
    <div class="settings stack">
      ${group('General', [
        row('Your name', `<input class="input" id="sName" style="width:220px" value="${esc(cfg.userName || '')}" placeholder="Name" maxlength="24" aria-label="Your name">`),
        row('Appearance', segmented('theme', THEMES, cfg.theme)),
        row('Minimize after opening an account', toggle('minimize', cfg.closeOnLaunch, 'Minimize after opening an account')),
        row('Warn me before a limit runs out', toggle('alerts', cfg.limitAlerts !== false, 'Warn me before a limit runs out')),
        row('Setup', button('Run setup again', { attrs: 'data-run-setup' })),
      ])}
      ${group('Memory', memoryRows(cfg.memory))}
      ${group(skills.heading(), skills.rows())}
      ${group('Devices', syncRows())}
      ${group('Data', [
        row('Ultron data', button('Open folder', { icon: ICONS.folder, attrs: 'data-open-data' })),
        row('Activity log', button('Open folder', { icon: ICONS.folder, attrs: 'data-open-log' })),
      ])}
      ${group('About', [`<div class="about"><button type="button" class="brand-mark lg" data-about-icon aria-label="Ultron About icon">${brandSVG(30)}</button><span>Ultron ${esc(info.version)}</span></div>`,
        ...(worldEnabled() ? [row('World', toggle('world', true, 'World'))] : []),
        row('Updates', `<span data-update>${updateButton()}</span>`)])}
    </div>`;
}

export async function load() {
  [info, syncInfo] = await Promise.all([api.info(), api.sync.status(), skills.load()]);
  render();
  // The list comes from the account's CLI, which can take a few seconds, so the page shows first.
  const { tidy, curator } = state.config.memory;
  if (tidy && curator.account && !state.models[curator.account]) {
    await loadModels(curator.account);
    render();
  }
}

export function mount(el) {
  root = el;
  root.addEventListener('click', event => {
    if (!event.target.closest('[data-about-icon]')) { resetAboutTaps(); return; }
    if (worldEnabled()) return;
    const now = performance.now();
    if (now - lastAboutTap > 1600) resetAboutTaps();
    lastAboutTap = now;
    aboutTaps += 1;
    if (aboutTaps === 8) toast('3 taps more unlocks world');
    if (aboutTaps === 10) {
      setWorldEnabled(true);
      toast('World unlocked');
    }
  });
  onToggle(root, 'world', () => setWorldEnabled(false));
  on(root, 'change', '#sName', input => saveConfig({ userName: input.value.trim() }));
  onSegment(root, 'theme', async v => { await saveConfig({ theme: v }); document.dispatchEvent(new Event('themechange')); render(); });
  onToggle(root, 'minimize', async value => { await saveConfig({ closeOnLaunch: value }); render(); });
  onToggle(root, 'alerts', async value => { await saveConfig({ limitAlerts: value }); render(); });
  skills.mount(root, render);
  on(root, 'click', '[data-open-data]', () => api.openPath(info.userData));
  on(root, 'click', '[data-open-log]', () => api.openPath(info.logDir));
  on(root, 'click', '[data-run-setup]', () => setup.open());
  // A download or a finished update shows on the button itself, so only the other outcomes need a toast.
  on(root, 'click', '[data-check-update]', btn => withSpinner(btn, async () => {
    const text = UPDATE_TEXT[await api.checkForUpdates()];
    if (text) toast(text);
  }));
  on(root, 'click', '[data-install-update]', () => api.installUpdate());
  on(root, 'click', '[data-memory-folder]', async btn => {
    const dir = btn.hasAttribute('data-clear') ? '' : await api.pickFolder();
    if (dir === null) return;
    try {
      const created = await api.memory.setDir(dir);
      state.config = await api.getConfig();
      toast(created ? 'Vault ready' : 'Using existing vault');
    } catch (err) {
      toast(errorText(err), { kind: 'error' });
    }
    render();
  });
  onToggle(root, 'sync', async enabled => {
    if (syncBusy) return;
    try { syncInfo = await api.sync.save({ enabled }); render(); } catch (err) { toast(errorText(err), { kind: 'error' }); }
  });
  on(root, 'click', '[data-sync-guide]', async () => {
    try { await navigator.clipboard.writeText(CLOUDFLARE_PROMPT); toast('Agent prompt copied'); }
    catch { toast('Could not copy the agent prompt', { kind: 'error' }); }
  });
  on(root, 'submit', '[data-sync-form]', async (form, event) => {
    event.preventDefault();
    if (syncBusy) return;
    const { deviceName, url, token } = form.elements;
    const secret = token.value.trim();
    const patch = { deviceName: deviceName.value.trim(), url: url.value.trim(), ...(secret ? { token: secret } : {}) };
    syncBusy = true;
    try {
      await withSpinner($('[data-sync-now]', form), async () => {
        syncInfo = await api.sync.save(patch);
        if (secret && token.value.trim() === secret) token.value = '';
        token.placeholder = syncInfo.hasToken ? 'Saved' : '';
        syncInfo = await api.sync.now();
      });
    } catch (err) { toast(errorText(err), { kind: 'error' }); }
    finally { syncBusy = false; updateSyncRows(); }
  });
  on(root, 'click', '[data-sync-forget]', btn => {
    const device = syncInfo.devices.find(d => d.id === btn.dataset.syncForget);
    if (!device) return;
    const close = openModal(`<div class="modal" role="dialog" aria-modal="true" aria-labelledby="forget-device-title">
      <div class="modal-head"><h2 id="forget-device-title">Forget ${esc(device.name)}?</h2></div>
      <div class="modal-body confirm">This deletes its saved usage from the server and hides its future uploads on this PC. Turn off sync on that device to stop uploads.</div>
      <div class="modal-foot"><span class="spacer"></span>${button('Cancel', { kind: 'ghost', attrs: 'data-close' })}${button('Forget device', { attrs: 'data-confirm-forget' })}</div></div>`);
    $('#modal [data-close]').focus();
    $('#modal [data-confirm-forget]').addEventListener('click', async () => {
      close();
      try { syncInfo = await api.sync.forget(device.id); updateSyncRows(); }
      catch (err) { toast(errorText(err), { kind: 'error' }); }
    }, { once: true });
  });
  on(root, 'click', '[data-sync-restore]', async () => {
    syncInfo = await api.sync.showForgotten();
    updateSyncRows();
  });
  onToggle(root, 'tidy', async tidy => {
    const first = state.config.accounts.find(a => state.overview[a.id]?.eligible);
    const account = state.config.memory.curator.account || first?.id || '';
    if (account) await loadModels(account);
    await saveMemory({ tidy, curator: { ...state.config.memory.curator, account } });
    render();
  });
  onSelect(root, 'curatorAccount', async account => {
    await loadModels(account);
    await saveMemory({ curator: { account, model: '' } });
    render();
  });
  onSelect(root, 'curatorModel', async model => {
    await saveMemory({ curator: { ...state.config.memory.curator, model } });
  });
}
