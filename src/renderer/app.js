import { $, $$, esc } from './lib/dom.js';
import { brandSVG, colorHex, mascotSVG } from './lib/mascots.js';
import { drawerOpen, installUi, modalOpen, phase, placeThumbs, toast } from './lib/ui.js';
import { api, loadModels, loadTargets, state } from './lib/state.js';
import * as accounts from './pages/accounts.js';
import * as usage from './pages/usage.js';
import * as forecast from './pages/forecast.js';
import * as ultron from './pages/ultron.js';
import * as delegation from './pages/delegation.js';
import * as settings from './pages/settings.js';
import * as world from './pages/world.js';
import * as editor from './pages/editor.js';
import * as setup from './pages/setup.js';
import { mountHandoff } from './pages/handoff.js';

const PAGES = { accounts, usage, forecast, ultron, delegation, settings, world };
const SHORTCUTS = { 1: 'accounts', 2: 'usage', 3: 'forecast', 4: 'ultron', 5: 'delegation', ',': 'settings' };
// The forecast is cheap but not free, and only moves with the clock between events.
const FORECAST_REFRESH_MS = 30000;
let forecastAt = 0;
let current = 'accounts';

function applyTheme() {
  const theme = state.config.theme || 'system';
  if (theme === 'system') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', theme);
}

function moveNav() {
  const ind = $('#navInd');
  ind.style.transform = `translateY(${$('.nav-item.active').offsetTop}px)`;
  requestAnimationFrame(() => ind.classList.add('ready'));
}

function show(page) {
  if (page === 'world' && $('[data-page="world"]').hidden) return;
  if (current === 'settings' && page !== 'settings') settings.resetAboutTaps();
  if (current === 'world' && page !== 'world') world.leave();
  current = page;
  $$('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.page === page));
  $$('.page').forEach(p => p.classList.toggle('active', p.id === `page-${page}`));
  $('.main').classList.toggle('immersive', page === 'ultron');
  if (page !== 'ultron') ultron.leave();
  moveNav();
  $('#scroller').scrollTop = 0;
  if (page === 'usage') usage.load();
  else if (page === 'settings') settings.load();
  else if (page === 'forecast') loadForecast();
  else if (page === 'ultron') ultron.load();
  else if (page === 'delegation') delegation.load();
  else PAGES[page].render();
  placeThumbs($('.page.active'));
}

async function loadForecast() {
  forecastAt = Date.now();
  await forecast.load();
  const warning = state.forecast.accounts.some(a => a.windows.some(w => w.status === 'over' || w.status === 'limited'));
  $('.nav-item[data-page="forecast"]').classList.toggle('alert', warning);
  if (current === 'accounts' && !modalOpen()) accounts.render();
}

function renderSidebar() {
  $('#sidebarFoot').innerHTML = state.config.accounts.map((a, i) => {
    const live = state.overview[a.id] || {};
    return `
    <div class="foot-row" title="${esc(a.name)}" style="${phase(i)}">
      <span class="mini" style="--account:${colorHex(a.color)}">${mascotSVG(a, 18)}</span>
      <span class="name">${esc(a.name)}</span>
      <span class="dot ${live.limits?.paused ? 'paused' : live.working ? 'busy' : live.running ? 'on' : ''}"></span>
    </div>`;
  }).join('');
}

async function refreshLive() {
  state.overview = await api.overview();
  renderSidebar();
  if (current === 'accounts' && !modalOpen()) accounts.render();
  if (current === 'usage' && !modalOpen()) await usage.load();
  if (current === 'settings') settings.refreshSync();
  if (current === 'forecast' || Date.now() - forecastAt > FORECAST_REFRESH_MS) await loadForecast();
  if (current === 'ultron' && !modalOpen()) await ultron.load();
  if (!modalOpen()) await delegation.load();
  $('.nav-item[data-page="delegation"]').classList.toggle('alert', delegation.waiting());
  setup.refresh();
}

function onKey(e) {
  if (setup.isOpen() && !modalOpen()) return;
  if (modalOpen()) {
    if (e.key === 'Escape') $('#modal [data-close]')?.click();
    return;
  }
  if (drawerOpen()) return;
  if (e.ctrlKey && SHORTCUTS[e.key]) { e.preventDefault(); show(SHORTCUTS[e.key]); return; }
  if (e.ctrlKey || e.altKey || /input|textarea/i.test(document.activeElement?.tagName)) return;
  if (current === 'accounts' && /^[1-9]$/.test(e.key)) {
    const account = state.config.accounts[Number(e.key) - 1];
    if (account) accounts.launch(account.id);
  }
}

async function boot() {
  state.config = await api.getConfig();
  state.info = await api.info();
  document.documentElement.classList.toggle('mica', api.mica);
  applyTheme();
  $('#brandMark').innerHTML = brandSVG(26);
  for (const [name, page] of Object.entries(PAGES)) page.mount($(`#page-${name}`));
  const worldTab = $('[data-page="world"]');
  const showWorldTab = () => {
    worldTab.hidden = !settings.worldEnabled();
    if (worldTab.hidden && current === 'world') show('settings');
  };
  showWorldTab();
  document.addEventListener('worldchange', showWorldTab);
  const showUpdate = update => {
    state.update = update;
    $('#updatePill').hidden = update.state !== 'ready';
    settings.refreshUpdate();
  };
  $('#updatePill').addEventListener('click', api.installUpdate);
  api.onUpdate(showUpdate);
  showUpdate(state.info.update);
  $$('.nav-item').forEach(b => b.addEventListener('click', () => show(b.dataset.page)));
  document.addEventListener('keydown', onKey);
  document.addEventListener('themechange', applyTheme);
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (current === 'usage') usage.render(); });
  editor.mount();
  mountHandoff();
  editor.setEditorListener(async () => { renderSidebar(); await loadTargets(); PAGES[current].render(); setup.refresh(); });
  setup.mount($('#setup'));
  setup.setSetupListener(async () => { renderSidebar(); await loadTargets(); show(current); });
  installUi();
  accounts.render();
  moveNav();
  await loadTargets();
  await refreshLive();
  api.onLive(refreshLive);
  api.onToast(text => toast(text));
  api.onNavigate(show);
  document.addEventListener('opensetup', setup.open);
  document.addEventListener('accountsreordered', renderSidebar);
  if (!state.config.setupDone) setup.open();
  Promise.all(state.config.accounts.filter(a => a.model).map(a => loadModels(a.id))).then(() => accounts.render());
  // Relative times ("5m ago") drift between live events, so the cards re-render each minute.
  setInterval(() => { if (current === 'accounts' && !modalOpen()) accounts.render(); }, 60000);
}

boot();
