import { $, $$, esc, on } from './dom.js';

const DUR = { 1: 120, 2: 200, 3: 320 };
// An error, or a toast with a button, stays long enough to be read and used.
const LONG_TOAST_MS = 8000;
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const ms = step => (reducedMotion() ? 1 : DUR[step]);

// `action` is one button, { label, run }, for the fix a plain-words error points at.
export function toast(text, { kind, icon = '', ms: shown = 2600, action } = {}) {
  const el = document.createElement('div');
  el.className = `toast${kind === 'error' ? ' error' : ''}`;
  el.innerHTML = `${icon ? `<span class="toast-icon">${icon}</span>` : ''}<span>${esc(text)}</span>${action ? `<button class="toast-action">${esc(action.label)}</button>` : ''}`;
  $('#toasts').appendChild(el);
  const dismiss = () => { el.classList.add('out'); setTimeout(() => el.remove(), ms(2)); };
  if (action) el.querySelector('.toast-action').onclick = () => { dismiss(); action.run(); };
  setTimeout(dismiss, action || kind === 'error' ? LONG_TOAST_MS : shown);
}

export const options = pairs => pairs.map(([value, label]) => ({ value, label }));

// Components return markup. `attrs` is raw HTML, so callers escape any values they put in it.
export const button = (label, { kind = '', icon = '', attrs = '', busy = false } = {}) =>
  `<button class="btn ${kind}${busy ? ' busy' : ''}" ${busy ? 'disabled aria-busy="true"' : ''} ${attrs}>${icon}${esc(label)}</button>`;

// A spinner on a button while its action runs, shown for at least a moment so a quick check still reads as done.
const MIN_BUSY_MS = 700;
export async function withSpinner(btn, action) {
  const started = Date.now();
  btn.classList.add('busy');
  btn.disabled = true;
  try {
    return await action();
  } finally {
    await new Promise(resolve => setTimeout(resolve, Math.max(0, MIN_BUSY_MS - (Date.now() - started))));
    btn.classList.remove('busy');
    btn.disabled = false;
  }
}

export const iconButton = (attrs, icon, label) => `<button class="icon-btn" ${attrs} aria-label="${label}" data-tip="${tip(label)}">${icon}</button>`;

export const badge = (text, { tone = '', attrs = '' } = {}) => `<span class="badge ${tone}" ${attrs}>${esc(text)}</span>`;

export const toggle = (name, active, label) =>
  `<button class="switch ${active ? 'on' : ''}" data-toggle="${name}" role="switch" aria-checked="${!!active}" aria-label="${esc(label)}"></button>`;

export const onToggle = (root, name, handler) => on(root, 'click', `[data-toggle="${name}"]`, btn => handler(btn.getAttribute('aria-checked') !== 'true'));

export const skeleton = (width, height) => `<span class="skeleton" style="width:${width};height:${height}"></span>`;

export function segmented(name, items, current) {
  return `<div class="seg" data-seg="${name}"><span class="thumb"></span>${items.map(o => `<button class="${String(o.value) === String(current) ? 'on' : ''}" aria-pressed="${String(o.value) === String(current)}" data-value="${esc(o.value)}">`
    + `${o.dot ? `<span class="dot" style="background:${o.dot}"></span>` : ''}${esc(o.label)}</button>`).join('')}</div>`;
}

export function onSegment(root, name, handler) {
  on(root, 'click', `[data-seg="${name}"] button`, btn => handler(btn.dataset.value));
}

// The thumb slides from where the same control last sat, so it still glides after a page re-render.
const thumbX = new Map();
export function placeThumbs(root = document) {
  for (const seg of $$('.seg', root)) {
    const thumb = $('.thumb', seg);
    const active = $('button.on', seg);
    if (!thumb || !active || !active.offsetWidth) continue;
    const name = seg.dataset.seg;
    const x = active.offsetLeft;
    const from = thumbX.get(name);
    thumb.style.width = `${active.offsetWidth}px`;
    thumbX.set(name, x);
    if (from !== undefined && from !== x && !reducedMotion()) {
      thumb.style.transform = `translateX(${from}px)`;
      void thumb.offsetWidth;
      thumb.classList.add('ready');
    } else {
      requestAnimationFrame(() => thumb.classList.add('ready'));
    }
    thumb.style.transform = `translateX(${x}px)`;
  }
}

// A custom list in place of a native <select>. The menu is built on open, so nothing re-renders.
export function select(name, items, value) {
  const current = items.find(o => String(o.value) === String(value));
  return `<div class="select" data-select="${name}" data-items="${esc(JSON.stringify(items))}" data-value="${esc(value ?? '')}">`
    + `<button class="select-btn" aria-haspopup="listbox" aria-expanded="false"><span class="label">${esc(current ? current.label : '')}</span>${ICONS.chevron}</button></div>`;
}

// Not named `select`: browsers fire that one when text in a field is selected.
export const onSelect = (root, name, handler) => root.addEventListener('optionpick', e => {
  if (e.detail.name === name) handler(e.detail.value);
});

function closeSelects() {
  for (const el of $$('.select')) {
    const menu = $('.menu', el);
    if (!menu) continue;
    if (menu.contains(document.activeElement)) $('.select-btn', el).focus();
    menu.remove();
    $('.select-btn', el).setAttribute('aria-expanded', 'false');
  }
}

function toggleSelect(el) {
  const open = $('.menu', el);
  closeSelects();
  if (open) return;
  const items = JSON.parse(el.dataset.items);
  const menu = document.createElement('div');
  menu.className = 'menu';
  menu.setAttribute('role', 'listbox');
  menu.innerHTML = items.map(o => `<button role="option" data-value="${esc(o.value)}" aria-selected="${String(o.value) === el.dataset.value}"${o.disabled ? ` disabled data-tip="${tip(o.disabled)}"` : ''}>`
    + `<span class="menu-check">${String(o.value) === el.dataset.value ? ICONS.check : ''}</span>${esc(o.label)}${o.hint ? `<span class="hint">${esc(o.hint)}</span>` : ''}</button>`).join('');
  el.appendChild(menu);
  $('.select-btn', el).setAttribute('aria-expanded', 'true');
  ($('[aria-selected="true"]:enabled', menu) || $('button:enabled', menu))?.focus();
}

// The arrow keys open a list and move through it; Home and End go to its ends.
function moveInSelect(btn, e) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
  e.preventDefault();
  const el = btn.closest('.select');
  if (!$('.menu', el)) { toggleSelect(el); return; }
  const items = $$('.menu button:enabled', el);
  const at = items.indexOf(document.activeElement);
  const to = { ArrowDown: at + 1, ArrowUp: Math.max(0, at - 1), Home: 0, End: items.length - 1 }[e.key];
  items[Math.min(to, items.length - 1)]?.focus();
}

function pickSelect(btn) {
  const el = btn.closest('.select');
  const items = JSON.parse(el.dataset.items);
  el.dataset.value = btn.dataset.value;
  $('.label', el).textContent = items.find(o => String(o.value) === btn.dataset.value)?.label || '';
  closeSelects();
  el.dispatchEvent(new CustomEvent('optionpick', { bubbles: true, detail: { name: el.dataset.select, value: btn.dataset.value } }));
}

export function paginate(items, page, size) {
  const pages = Math.max(1, Math.ceil(items.length / size));
  const current = Math.min(Math.max(0, page), pages - 1);
  const from = current * size;
  const rows = items.slice(from, from + size);
  return { rows, page: current, pages, from, to: from + rows.length, total: items.length };
}

// `from` and `to` are the shown stretch of `total` items: from a `paginate` result, or any other window.
export function pager(name, { from, to, total }) {
  if (from === 0 && to >= total) return '<div class="pager"></div>';
  return `<div class="pager"><span>${from + 1}–${to} of ${total}</span>`
    + `<button class="icon-btn" data-page-of="${name}" data-step="-1" ${from === 0 ? 'disabled' : ''} aria-label="Previous page"><svg viewBox="0 0 16 16"><path d="M10 4L6 8l4 4"/></svg></button>`
    + `<button class="icon-btn" data-page-of="${name}" data-step="1" ${to >= total ? 'disabled' : ''} aria-label="Next page"><svg viewBox="0 0 16 16"><path d="M6 4l4 4-4 4"/></svg></button></div>`;
}

export function onPage(root, handler) {
  on(root, 'click', '[data-page-of]', btn => handler(btn.dataset.pageOf, Number(btn.dataset.step)));
}

// FLIP: elements marked data-flip="<key>" glide from their old position after `render` rebuilds the markup.
export function flip(container, render) {
  const visible = Boolean(container.offsetParent);
  const before = new Map(visible ? $$('[data-flip]', container).map(el => [el.dataset.flip, el.getBoundingClientRect()]) : []);
  render();
  if (!visible || reducedMotion()) return;
  for (const el of $$('[data-flip]', container)) {
    const old = before.get(el.dataset.flip);
    const now = el.getBoundingClientRect();
    if (!old) {
      if (before.size) el.animate([{ opacity: 0, transform: 'scale(.94) translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: DUR[3], easing: 'cubic-bezier(.34,1.3,.64,1)' });
    } else if (old.left !== now.left || old.top !== now.top) {
      el.animate([{ transform: `translate(${old.left - now.left}px, ${old.top - now.top}px)` }, { transform: 'none' }], { duration: DUR[3], easing: 'cubic-bezier(.2,.8,.2,1)' });
    }
  }
}

// Any element with data-tip="<html>" shows a tooltip on hover, and when the keyboard reaches it.
function installTooltips() {
  const tip = $('#tooltip');
  const hide = () => tip.classList.remove('show');
  const show = (host, x, y) => {
    tip.innerHTML = host.dataset.tip;
    tip.classList.add('show');
    const r = tip.getBoundingClientRect();
    tip.style.left = `${x + 14 + r.width > innerWidth - 8 ? x - r.width - 14 : x + 14}px`;
    tip.style.top = `${y - r.height - 10 < 8 ? y + 16 : y - r.height - 10}px`;
  };
  document.addEventListener('mousemove', e => {
    const host = e.target.closest('[data-tip]');
    if (host) show(host, e.clientX, e.clientY); else hide();
  });
  document.addEventListener('mouseleave', hide);
  document.addEventListener('focusin', e => {
    const host = e.target.closest('[data-tip]');
    if (!host || !e.target.matches(':focus-visible')) return;
    const { left, top } = host.getBoundingClientRect();
    show(host, left, top);
  });
  document.addEventListener('focusout', hide);
}

export const tipRows = (title, rows) => esc(`<div class="t">${esc(title)}</div>${rows.map(([label, value, color]) =>
  `<div class="r"><span>${color ? `<i style="background:${color}"></i>` : ''}${esc(label)}</span><b>${esc(value)}</b></div>`).join('')}`);

// Plain text for a data-tip attribute.
export const tip = text => esc(esc(text));

// An information icon whose tooltip explains the heading beside it.
export const infoTip = (text, label) => `<span class="info-tip" tabindex="0" role="note" data-tip="${tip(text)}" aria-label="${label}: ${esc(text)}">${ICONS.info}</span>`;

const FOCUSABLE = 'button:enabled, a[href], input:enabled, textarea:enabled, summary, [tabindex="0"]';

// Returns a function that puts the focus back, on the same spot if the markup was rebuilt in the meantime.
function rememberFocus(root = document) {
  const el = document.activeElement;
  const at = $$(FOCUSABLE, root).indexOf(el);
  return () => (el.isConnected ? el : $$(FOCUSABLE, root)[at])?.focus({ preventScroll: true });
}

// Rebuilds a form's markup with `render`, keeping the focus, an open section and whatever was typed but not saved yet.
export function keepTyped(root, render) {
  const refocus = rememberFocus(root);
  const open = $('details', root)?.open;
  const typed = $$('input, textarea', root).filter(el => el.value !== el.defaultValue).map(el => [el.getAttribute('aria-label'), el.value]);
  render();
  if (open) $('details', root)?.setAttribute('open', '');
  for (const [label, value] of typed) {
    const el = $(`[aria-label="${label}"]`, root);
    if (!el) continue;
    el.value = value;
    // The browser only reports a change made since the field got the focus, which this text no longer is.
    el.addEventListener('blur', () => { if (el.value === value) el.dispatchEvent(new Event('change', { bubbles: true })); }, { once: true });
  }
  refocus();
}

let returnFocus = null;

export function openModal(html) {
  const modal = $('#modal');
  if (!modalOpen()) returnFocus = rememberFocus();
  clearTimeout(modal.settle);
  modal.classList.remove('closing', 'settled');
  modal.innerHTML = html;
  modal.hidden = false;
  modal.focus();
  modal.settle = setTimeout(() => modal.classList.add('settled'), DUR[3]);
  const close = () => {
    modal.classList.add('closing');
    returnFocus();
    setTimeout(() => { if (modal.classList.contains('closing')) { modal.hidden = true; modal.innerHTML = ''; modal.classList.remove('closing'); } }, ms(2));
  };
  // A click beside a dialog closes it, unless there is text in it to lose.
  modal.onclick = e => { if (e.target.closest('[data-close]') || (e.target === modal && !$('input, textarea', modal))) close(); };
  return close;
}

// Asks before `run` does something that can't be taken back.
export function confirmFirst(title, text, label, run) {
  const close = openModal(`<div class="modal" role="alertdialog" aria-modal="true" aria-label="${esc(title)}"><div class="modal-head"><h2>${esc(title)}</h2></div>`
    + `<div class="modal-body confirm">${esc(text)}</div><div class="modal-foot"><span class="spacer"></span>`
    + `${button('Cancel', { kind: 'ghost', attrs: 'data-close' })}${button(label, { kind: 'danger', attrs: 'data-confirm' })}</div></div>`);
  $('#modal [data-close]').focus();
  $('#modal [data-confirm]').onclick = () => { close(); run(); };
}

export const modalOpen = () => !$('#modal').hidden && !$('#modal').classList.contains('closing');

let drawerReturnFocus = null;
let drawerClose = null;
let drawerOnClose = null;

const drawerHead = (title, lead) => `${lead || ''}<span class="t">${esc(title)}</span><button class="icon-btn" data-drawer-close aria-label="Close">${ICONS.close}</button>`;

// A right sheet with a title and a scrollable body; `lead` is optional markup before the title.
export function openDrawer(html, { title = '', lead = '', onClose } = {}) {
  const root = $('#drawer');
  if (!drawerOpen()) drawerReturnFocus = rememberFocus();
  drawerOnClose?.();
  drawerOnClose = onClose || null;
  root.hidden = false;
  root.classList.remove('open');
  root.innerHTML = `<div class="drawer-scrim" data-drawer-close></div>`
    + `<aside class="drawer" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="drawer-head">${drawerHead(title, lead)}</div><div class="drawer-body">${html}</div></aside>`;
  root.focus();
  requestAnimationFrame(() => requestAnimationFrame(() => { root.classList.add('open'); placeThumbs(root); }));
  drawerClose = () => {
    if (!root.classList.contains('open')) return;
    // A field saves when it loses the focus, which has to happen while the drawer still knows what it edits.
    if (root.contains(document.activeElement)) document.activeElement.blur();
    root.classList.remove('open');
    drawerReturnFocus();
    const done = () => { if (!root.classList.contains('open')) { root.hidden = true; root.innerHTML = ''; } };
    $('.drawer', root).addEventListener('transitionend', done, { once: true });
    setTimeout(done, ms(3) + 60);
    drawerClose = null;
    drawerOnClose?.();
    drawerOnClose = null;
  };
  return drawerClose;
}

// Redraws the open drawer in place, keeping its scroll position and what is being typed.
export function updateDrawer(html, { title, lead } = {}) {
  const body = $('#drawer .drawer-body');
  if (!body) return;
  const top = body.scrollTop;
  keepTyped(body, () => { body.innerHTML = html; });
  body.scrollTop = top;
  if (title !== undefined) $('#drawer .drawer-head').innerHTML = drawerHead(title, lead);
  placeThumbs($('#drawer'));
}

export const drawerOpen = () => !$('#drawer').hidden && $('#drawer').classList.contains('open');
export const closeDrawer = () => drawerClose?.();

// Tab stays inside whatever covers the page.
function keepTabInside(e) {
  const layer = modalOpen() ? $('#modal') : !$('#setup').hidden ? $('#setup') : drawerOpen() ? $('#drawer') : null;
  if (!layer) return;
  const items = $$(FOCUSABLE, layer).filter(el => el.offsetWidth);
  const at = items.indexOf(document.activeElement);
  if (at > 0 && at < items.length - 1) return;
  if (at === (e.shiftKey ? items.length - 1 : 0) && items.length > 1) return;
  e.preventDefault();
  items.at(e.shiftKey ? -1 : 0)?.focus();
}

export const errorText = err => err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

// Re-rendered markup restarts CSS animations; a delay tied to the clock keeps each loop continuous.
export const phase = (offset = 0) => `--phase:-${Math.round(performance.now() + offset * 700)}ms`;

export function installUi() {
  installTooltips();
  const drawer = $('#drawer');
  on(drawer, 'click', '[data-drawer-close]', () => closeDrawer());
  on(document, 'click', '.select-btn', btn => toggleSelect(btn.closest('.select')));
  on(document, 'click', '.select .menu button', pickSelect);
  on(document.body, 'keydown', '.select button', moveInSelect);
  for (const event of ['click', 'focusin']) document.addEventListener(event, e => { if (!e.target.closest('.select')) closeSelects(); });
  document.addEventListener('keydown', e => {
    if (e.key === 'Tab') keepTabInside(e);
    if (e.key !== 'Escape') return;
    if ($('.select .menu')) closeSelects();
    else if (drawerOpen() && !modalOpen()) closeDrawer();
  });
  // Controls rendered after boot get their thumb as soon as they reach the page.
  new MutationObserver(records => {
    for (const r of records) for (const node of r.addedNodes) if (node.nodeType === 1 && node.isConnected && (node.matches('.seg') || node.querySelector('.seg'))) { placeThumbs(node.parentElement); return; }
  }).observe(document.body, { childList: true, subtree: true });
}

export const ICONS = {
  arrow: '<svg viewBox="0 0 16 16"><path d="M3 8h10M9 4l4 4-4 4"/></svg>',
  chevron: '<svg viewBox="0 0 16 16"><path d="M4 6l4 4 4-4"/></svg>',
  check: '<svg viewBox="0 0 16 16"><path d="M3.5 8.5l3 3 6-7"/></svg>',
  edit: '<svg viewBox="0 0 16 16"><path d="M10.5 2.5l3 3L6 13H3v-3z"/></svg>',
  plus: '<svg viewBox="0 0 16 16"><path d="M8 3v10M3 8h10"/></svg>',
  token: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="5.5"/><path d="M5.5 8h5M8 5.5v5"/></svg>',
  model: '<svg viewBox="0 0 16 16"><path d="M8 1.8l5.4 3.1v6.2L8 14.2l-5.4-3.1V4.9z"/><path d="M8 8l5.4-3.1M8 8v6.2M8 8L2.6 4.9"/></svg>',
  clock: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="5.5"/><path d="M8 5v3.2l2 1.3"/></svg>',
  chat: '<svg viewBox="0 0 16 16"><path d="M2.5 4.5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v4.5a2 2 0 0 1-2 2H7l-3 2.5v-2.5h0a1.5 1.5 0 0 1-1.5-1.5z"/></svg>',
  info: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/><path d="M8 7.2v3.6M8 5.2v.1"/></svg>',
  help: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/><path d="M6.2 6.2a1.8 1.8 0 1 1 2.5 1.7c-.5.2-.7.6-.7 1.1v.2M8 11.3v.1"/></svg>',
  folder: '<svg viewBox="0 0 16 16"><path d="M2 4.5a1 1 0 0 1 1-1h3l1.5 1.5H13a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z"/></svg>',
  close: '<svg viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8"/></svg>',
  pause: '<svg viewBox="0 0 16 16"><path d="M5.8 4v8M10.2 4v8"/></svg>',
  play: '<svg viewBox="0 0 16 16"><path d="M5.5 3.8v8.4l6.7-4.2z"/></svg>',
  stop: '<svg viewBox="0 0 16 16"><rect x="4.5" y="4.5" width="7" height="7" rx="1.5"/></svg>',
  desktop: '<svg viewBox="0 0 16 16"><rect x="2" y="3" width="12" height="8" rx="1.5"/><path d="M6 14h4M8 11v3"/></svg>',
  book: '<svg viewBox="0 0 16 16"><path d="M2 3h4a2 2 0 0 1 2 2v8a1.5 1.5 0 0 0-1.5-1.5H2zM14 3h-4a2 2 0 0 0-2 2v8a1.5 1.5 0 0 1 1.5-1.5H14z"/></svg>',
  chevronRight: '<svg viewBox="0 0 16 16"><path d="M6 4l4 4-4 4"/></svg>',
  terminal: '<svg viewBox="0 0 16 16"><rect x="2" y="3" width="12" height="10" rx="1.5"/><path d="M5 7l2 1.5L5 10M8.5 10h2.5"/></svg>',
  file: '<svg viewBox="0 0 16 16"><path d="M4 2h5l3 3v9H4z"/><path d="M9 2v3h3"/></svg>',
  search: '<svg viewBox="0 0 16 16"><circle cx="7" cy="7" r="4.2"/><path d="M10.2 10.2l3.3 3.3"/></svg>',
  globe: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="5.8"/><path d="M2.2 8h11.6M8 2.2c1.8 1.7 2.6 3.6 2.6 5.8S9.8 12.1 8 13.8C6.2 12.1 5.4 10.2 5.4 8S6.2 3.9 8 2.2z"/></svg>',
  branch: '<svg viewBox="0 0 16 16"><circle cx="4.5" cy="3.5" r="1.6"/><circle cx="4.5" cy="12.5" r="1.6"/><circle cx="11.5" cy="6" r="1.6"/><path d="M4.5 5.1v5.8M11.5 7.6c0 2.4-3.5 2-6.4 3.6"/></svg>',
  list: '<svg viewBox="0 0 16 16"><path d="M6.5 4.5H13M6.5 8H13M6.5 11.5H13M3 4.5h.1M3 8h.1M3 11.5h.1"/></svg>',
  tool: '<svg viewBox="0 0 16 16"><path d="M10.4 2.6a3 3 0 0 0-3.7 3.9L2.8 10.4a1.3 1.3 0 0 0 1.8 1.8l3.9-3.9a3 3 0 0 0 3.9-3.7l-1.8 1.8-1.6-.4-.4-1.6z"/></svg>',
  plug: '<svg viewBox="0 0 16 16"><path d="M6 2v3M10 2v3M4.5 5h7v2.5a3.5 3.5 0 0 1-7 0zM8 11v3"/></svg>',
  copy: '<svg viewBox="0 0 16 16"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 5.5v-2a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2"/></svg>',
  expand: '<svg viewBox="0 0 16 16"><path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10"/></svg>',
  compress: '<svg viewBox="0 0 16 16"><path d="M6 2.5V6H2.5M13.5 6H10V2.5M10 13.5V10h3.5M2.5 10H6v3.5"/></svg>',
};
