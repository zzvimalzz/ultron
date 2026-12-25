import { $, esc, on } from '../lib/dom.js';
import { ACCESSORIES, SHARED_ACCESSORIES, COLORS, EYES, MONO, colorHex, mascotSVG } from '../lib/mascots.js';
import { DRAWN } from '../lib/drawn.js';
import { ICONS, button, closeDrawer, onSelect, openDrawer, openModal, select, skeleton, tip, toast, updateDrawer, withSpinner } from '../lib/ui.js';
import { appUpdateBadge, cliUpdateBadge, detectNote, planBadge, planChoices } from '../lib/plan.js';
import { ago } from '../lib/format.js';
import { api, state, accountById, loadModels, loadTargets, saveAccounts, signIn, toastError } from '../lib/state.js';

let onSaved = () => {};
export const setEditorListener = fn => { onSaved = fn; };

const field = (name, label, value, extra = '') =>
  `<div class="field"><label>${label}</label><input class="input" data-field="${name}" value="${esc(value)}" spellcheck="false" aria-label="${label}" ${extra}></div>`;

const folderField = (name, label, value) =>
  `<div class="field"><label>${label}</label><div class="input-row"><input class="input" data-field="${name}" value="${esc(value)}" spellcheck="false" aria-label="${label}">`
  + `${button('Browse', { icon: ICONS.folder, attrs: `data-pick="${name}"` })}</div></div>`;

// The look is the preview and colours; the fields are the text and mascot choices.
function appearance(draft) {
  const picks = (list, key, preview) => `<div class="picks">${list.map(x => `<button class="pick ${draft.mascot[key] === x.id ? 'on' : ''}" data-${key}="${x.id}">`
    + `${mascotSVG(preview(x.id), 30)}${x.label}</button>`).join('')}</div>`;
  const drawn = DRAWN[draft.provider];
  const swatches = [...(drawn?.mono ? [[0, MONO]] : []), ...COLORS.map((c, i) => [i + 1, c])];
  const used = new Set(state.config.accounts.filter(a => a.id !== draft.id).map(a => a.color));
  return {
    look: `<div class="preview" style="--account:${colorHex(draft.color)}">${mascotSVG(draft, 104)}</div>`
      + `<div class="swatches">${swatches.map(([slot, c]) => {
        const label = used.has(slot) ? `${c.name} (in use)` : c.name;
        return `<button class="swatch ${draft.color === slot ? 'on' : ''}" data-color="${slot}" aria-label="${label}" aria-pressed="${draft.color === slot}" title="${label}" style="background:${c.hex}">${used.has(slot) ? '•' : ''}</button>`;
      }).join('')}</div>`,
    fields: `${field('name', 'Name', draft.name, 'maxlength="32"')}${field('subtitle', 'Label', draft.subtitle, 'maxlength="40" placeholder="Optional"')}`
      + `<div class="field"><label>Accessory</label>${picks(drawn ? SHARED_ACCESSORIES : ACCESSORIES, 'accessory', id => ({ ...draft, mascot: { ...draft.mascot, accessory: id } }))}</div>`
      + (drawn ? '' : `<div class="field"><label>Eyes</label>${picks(EYES, 'eyes', id => ({ ...draft, mascot: { accessory: 'none', eyes: id } }))}</div>`),
  };
}

const HOME_LABELS = { claude: 'CLI config folder', chatgpt: 'Codex home folder', opencode: 'OpenCode home folder' };

const advanced = draft => `<details class="adv"><summary class="cap">Advanced</summary>`
  + `${draft.provider === 'claude' ? field('args', 'Desktop app arguments', draft.args, 'placeholder="--user-data-dir=&quot;…&quot;"') : ''}`
  + `${folderField('dataDir', 'Profile folder', draft.dataDir)}`
  + `${folderField('cliHome', HOME_LABELS[draft.provider], draft.cliHome)}</details>`;

const withProfileFolder = account => {
  const custom = /--user-data-dir=("?)([^"]+)\1/.exec(account.args || '');
  return custom && !account.dataDir ? { ...account, dataDir: custom[2] } : account;
};

let editingId = null;

function planSection(account) {
  const live = state.overview[account.id] || {};
  if (live.signedIn === false) return '';
  const asking = live.tier === 'unknown' || live.answered;
  const note = detectNote(live);
  return `<div class="dsec"><span class="cap">Plan</span><div class="plan-row">${planBadge(live)}`
    + `<span class="when">${live.checkedAt ? `Checked ${ago(live.checkedAt)}` : ''}</span>`
    + `${button('Check again', { kind: 'sm', busy: live.detecting, attrs: 'data-detect' })}</div>`
    + `${note ? `<div class="plan-note">${esc(note)}</div>` : ''}`
    + `${asking ? `<div class="picks plans">${planChoices(account.provider).map(([plan, label]) => `<button class="pick ${account.planAnswer === plan ? 'on' : ''}" data-plan-answer="${plan}">${label}</button>`).join('')}</div>` : ''}</div>`;
}

// The installed version of the CLI or desktop app, and its update tag when a newer one is out.
function versionSection(title, info, tag, extra = '') {
  if (!info) return '';
  const line = info.outdated ? `Version ${info.installed}, ${info.latest} is out` : `Version ${info.installed}${info.latest ? ', up to date' : ''}`;
  return `<div class="dsec"><span class="cap">${title}</span><div class="plan-row">${tag}<span class="when">${esc(line)}</span>${info.outdated ? extra : ''}</div></div>`;
}
const versionSections = live => versionSection('Desktop app', live.app, appUpdateBadge(live))
  + versionSection('CLI', live.cli, cliUpdateBadge(live), button('Copy update command', { kind: 'sm', attrs: `data-copy-update="${esc(live.cli?.command)}"` }));

const section = (title, html) => `<div class="dsec"><span class="cap">${title}</span>${html}</div>`;

// Model and effort come from the account's own CLI; until the list arrives a skeleton stands in.
function modelSections(account) {
  if (state.overview[account.id]?.signedIn === false) return section('Model', button('Sign in', { kind: 'primary', attrs: 'data-sign-in' }));
  const models = state.models[account.id];
  if (!models) return section('Model', skeleton('100%', '34px'));
  if (!models.length) return '';
  const efforts = models.find(m => m.id === account.model)?.efforts || [];
  const note = account.openWith.endsWith('-cli') ? '' : '<span class="muted">Used when this account opens in a terminal.</span>';
  return section('Model', select('model', models.map(m => ({ value: m.id, label: m.label, hint: m.description })), account.model) + note)
    + (efforts.length ? section('Effort', select('effort', [{ value: '', label: 'Default' }, ...efforts.map(e => ({ value: e, label: e }))], account.effort)) : '');
}

const openWithSection = account => section('Open with', `<div class="radios" role="radiogroup">${(state.targets[account.id] || []).map(t =>
  `<button class="radio" role="radio" aria-checked="${t.id === account.openWith}" data-target="${t.id}"${t.locked ? ` disabled data-tip="${tip(t.locked)}"` : ''}><i></i>${esc(t.label)}</button>`).join('')}</div>`);

function drawerBody(account) {
  const look = appearance(account);
  const launchOnly = state.overview[account.id]?.launchOnly;
  return (launchOnly ? '' : planSection(account) + versionSections(state.overview[account.id] || {}) + modelSections(account))
    + openWithSection(account)
    + `<div class="dsec"><span class="cap">Appearance</span>${look.look}${look.fields}</div>`
    + (launchOnly ? '' : `<div class="dsec">${advanced(account)}</div>`)
    + (state.config.accounts.length > 1 ? `<div class="dsec">${button('Remove account', { kind: 'ghost danger', attrs: 'data-remove' })}</div>` : '');
}

const drawerLead = account => `<span class="mini" style="--account:${colorHex(account.color)}">${mascotSVG(account, 24)}</span>`;

let savedShown = false;
const saved = () => { if (!savedShown) { savedShown = true; toast('Saved'); } };

async function commit(patch) {
  const id = editingId;
  const { dataDir } = withProfileFolder({ ...accountById(id), ...patch });
  state.config = await api.updateAccount(id, { ...patch, dataDir });
  const account = accountById(id);
  if (editingId === id) updateDrawer(drawerBody(account), { title: account.name, lead: drawerLead(account) });
  saved();
  onSaved();
}

async function editAccount(id) {
  const account = accountById(id);
  await loadTargets([account]);
  editingId = id;
  savedShown = false;
  openDrawer(drawerBody(account), { title: account.name, lead: drawerLead(account), onClose: () => { editingId = null; } });
  if (!state.models[id] && state.overview[id]?.signedIn !== false) {
    await loadModels(id);
    if (editingId === id) updateDrawer(drawerBody(accountById(id)));
  }
}

export function mount() {
  const drawer = $('#drawer');
  on(drawer, 'change', '[data-field]', input => {
    const value = input.value.trim();
    if (input.dataset.field === 'name' && !value) { input.value = accountById(editingId).name; return; }
    input.value = value;
    commit({ [input.dataset.field]: value });
  });
  on(drawer, 'click', '[data-color]', btn => commit({ color: Number(btn.dataset.color) }));
  on(drawer, 'click', '[data-accessory]', btn => commit({ mascot: { ...accountById(editingId).mascot, accessory: btn.dataset.accessory } }));
  on(drawer, 'click', '[data-eyes]', btn => commit({ mascot: { ...accountById(editingId).mascot, eyes: btn.dataset.eyes } }));
  on(drawer, 'click', '[data-pick]', async btn => {
    const folder = await api.pickFolder();
    if (folder) commit({ [btn.dataset.pick]: folder });
  });
  for (const [attr, run] of [['update-cli', api.updateCli], ['update-app', api.updateApp]]) {
    on(drawer, 'click', `[data-${attr}]`, async () => { try { await run(editingId); } catch (err) { toastError(err); } });
  }
  on(drawer, 'click', '[data-copy-update]', btn => navigator.clipboard.writeText(btn.dataset.copyUpdate).then(() => toast('Update command copied')));
  on(drawer, 'click', '[data-detect]', btn => withSpinner(btn, async () => {
    state.overview = await api.detect(editingId);
    await loadModels(editingId);
    state.config = await api.getConfig();
    updateDrawer(drawerBody(accountById(editingId)));
    onSaved();
  }));
  on(drawer, 'click', '[data-plan-answer]', async btn => {
    await commit({ planAnswer: btn.dataset.planAnswer });
    state.overview = await api.overview();
    updateDrawer(drawerBody(accountById(editingId)));
  });
  on(drawer, 'click', '[data-sign-in]', async () => {
    try { await signIn(editingId, 'cli'); } catch (err) { toastError(err); }
  });
  onSelect(drawer, 'model', model => {
    const efforts = state.models[editingId].find(m => m.id === model).efforts;
    commit({ model, effort: efforts.includes(accountById(editingId).effort) ? accountById(editingId).effort : '' });
  });
  onSelect(drawer, 'effort', effort => commit({ effort }));
  on(drawer, 'click', '[data-target]', btn => commit({ openWith: btn.dataset.target }));
  on(drawer, 'click', '[data-remove]', async btn => {
    if (btn.dataset.confirm !== '1') { btn.dataset.confirm = '1'; btn.textContent = 'Click again to remove'; return; }
    const { id, name } = accountById(editingId);
    closeDrawer();
    await saveAccounts(accounts => accounts.filter(a => a.id !== id));
    toast(`${name} removed`);
    onSaved();
  });
}

const STEPS = ['Add account', 'Sign in', 'Make it yours'];
const POLL_MS = 3000;
const frame = html => `<div class="modal" role="dialog" aria-modal="true" aria-label="Add account">${html}</div>`;

function stepView(s) {
  const head = `<div class="modal-head"><h2>${STEPS[s.step]}</h2><span class="steps">${STEPS.map((_, i) => `<i class="${i <= s.step ? 'on' : ''}"></i>`).join('')}</span>`
    + `<button class="icon-btn" data-close aria-label="Close">${ICONS.close}</button></div>`;
  const nav = (back, next) => `<div class="modal-foot">${back ? button('Back', { kind: 'ghost', attrs: 'data-back' }) : ''}<span class="spacer"></span>`
    + `${button('Cancel', { attrs: 'data-close' })}${button(next, { kind: 'primary', attrs: 'data-next' })}</div>`;
  if (s.step === 0) {
    const tiles = Object.entries(s.installs).map(([provider, info]) => `<div class="tile-wrap"><button class="tile ${s.provider === provider ? 'on' : ''}" data-provider="${provider}">`
      + `${mascotSVG({ provider, color: info.color ?? 2 }, 56)}<span>${esc(info.label)}</span></button>`
      + `${info.launchOnly || info.desktop || info.cli ? '' : `<a class="tile-link" href="${esc(info.download)}" target="_blank">Download</a>`}</div>`).join('');
    return frame(`${head}<div class="modal-body"><div class="tiles">${tiles}</div></div>${nav(false, 'Next')}`);
  }
  if (s.step === 1) {
    const info = s.installs[s.draft.provider];
    if (info.launchOnly) {
      return frame(`${head}<div class="modal-body"><div class="lrow"><span class="logo">${ICONS.desktop}</span><span class="t">Web</span>`
        + `${button('Open', { kind: 'primary sm', attrs: 'data-sign-in="desktop"' })}</div></div>${nav(true, 'Next')}`);
    }
    const locked = !info.multiDesktop && state.config.accounts.some(a => a.provider === s.draft.provider && a.id !== s.draft.id);
    const row = (part, icon, label, { installed, signed, lockedReason }) => `<div class="lrow ${lockedReason ? 'locked' : ''}"${lockedReason ? ` data-tip="${tip(lockedReason)}"` : ''}>`
      + `<span class="logo">${icon}</span><span class="t">${label}</span>`
      + `${signed ? `<span class="check">${ICONS.check}</span>` : installed ? button('Sign in', { kind: 'primary sm', attrs: `data-sign-in="${part}" ${lockedReason ? 'disabled' : ''}` })
        : `<a class="btn sm" href="${esc(info.download)}" target="_blank">Install</a>`}</div>`;
    return frame(`${head}<div class="modal-body">`
      + `${row('desktop', ICONS.desktop, 'Desktop app', { installed: info.desktop, signed: s.status.desktop && !locked, lockedReason: locked ? `${info.label} Desktop holds one account` : null })}`
      + `${row('cli', ICONS.terminal, 'Terminal & VS Code', { installed: info.cli, signed: s.status.cli })}</div>${nav(true, 'Next')}`);
  }
  const look = appearance(s.draft);
  return frame(`${head}<div class="modal-body"><div class="add-look"><div class="stack">${look.look}</div><div class="stack">${look.fields}</div></div></div>${nav(true, 'Done')}`);
}

async function addAccount() {
  const s = { step: 0, provider: 'claude', draft: null, installs: await api.installs(), status: { cli: false, desktop: false } };
  const modal = $('#modal');
  let poll = null;
  const draw = () => { modal.innerHTML = stepView(s); };
  const readFields = () => {
    for (const input of modal.querySelectorAll('[data-field]')) {
      const value = input.value.trim();
      if (value || input.dataset.field !== 'name') s.draft[input.dataset.field] = value;
    }
  };
  const refreshStatus = async () => {
    const status = await api.accountStatus(s.draft.id);
    if (s.step === 1 && (status.cli !== s.status.cli || status.desktop !== s.status.desktop)) { s.status = status; draw(); }
  };
  const goTo = step => {
    clearInterval(poll);
    s.step = step;
    draw();
    if (step === 1) { refreshStatus(); poll = setInterval(refreshStatus, POLL_MS); }
  };
  // The account is saved when the sign-in step opens, so its CLI home exists for the login; cancelling takes it out again.
  const saveDraft = async () => {
    const old = s.draft;
    if (!old || old.provider !== s.provider) {
      s.draft = await api.blankAccount(s.provider);
      const used = new Set(state.config.accounts.filter(a => a.id !== old?.id).map(a => a.color));
      if (used.has(s.draft.color)) {
        const free = COLORS.findIndex((_, index) => !used.has(index + 1));
        if (free >= 0) s.draft.color = free + 1;
      }
      s.status = { cli: false, desktop: false };
    }
    await saveAccounts(accounts => [...accounts.filter(a => a.id !== old?.id), s.draft]);
    onSaved();
  };

  const closeModal = openModal(stepView(s));
  const close = () => { clearInterval(poll); closeModal(); };
  const cancel = async () => {
    close();
    if (!s.draft) return;
    await saveAccounts(accounts => accounts.filter(a => a.id !== s.draft.id));
    onSaved();
  };
  // Only Cancel takes the new account out again: a click beside the dialog would lose a sign-in that already worked.
  modal.onclick = async e => {
    const t = e.target.closest('button, a') || e.target;
    if (t.closest('[data-close]')) return cancel();
    if (t.dataset.provider) { s.provider = t.dataset.provider; return draw(); }
    if (t.matches('[data-back]')) { if (s.step === 2) readFields(); return goTo(s.step - 1); }
    if (t.dataset.signIn) {
      try { await api.signIn(s.draft.id, t.dataset.signIn); } catch (err) { toastError(err); }
      return;
    }
    if (t.dataset.color) { readFields(); s.draft.color = Number(t.dataset.color); return draw(); }
    if (t.dataset.accessory) { readFields(); s.draft.mascot = { ...s.draft.mascot, accessory: t.dataset.accessory }; return draw(); }
    if (t.dataset.eyes) { readFields(); s.draft.mascot = { ...s.draft.mascot, eyes: t.dataset.eyes }; return draw(); }
    if (!t.matches('[data-next]')) return;
    if (s.step === 0) { await saveDraft(); return goTo(1); }
    if (s.step === 1) return goTo(2);
    readFields();
    const { name, subtitle, color, mascot } = s.draft;
    state.config = await api.updateAccount(s.draft.id, { name, subtitle, color, mascot });
    close();
    toast(`${s.draft.name} added`, { icon: mascotSVG(s.draft, 22) });
    onSaved();
  };
}

export const openEditor = id => (id ? editAccount(id) : addAccount());
