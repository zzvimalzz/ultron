import { $, esc, on } from '../lib/dom.js';
import * as fmt from '../lib/format.js';
import { colorHex, mascotSVG } from '../lib/mascots.js';
import { ICONS, badge, button, onPage, onSegment, options, pager, paginate, segmented, skeleton, toast } from '../lib/ui.js';
import { api, accountById, toastError } from '../lib/state.js';

const PAGE_SIZE = 10;
const KINDS = { explorer: 'Explorer', review: 'Review', plan: 'Plan', implement: 'Implement', generate: 'Generate' };
const STATES = {
  queued: ['Queued', 'muted'], working: ['Working', 'accent'], waiting: ['Asking', 'accent'], held: ['Paused', 'muted'],
  done: ['Done', 'good'], failed: ['Failed', 'danger'], stopped: ['Stopped', 'muted'],
};
const PROVIDERS = { claude: 'Claude', chatgpt: 'ChatGPT' };
const VIEWS = options([['active', 'Active'], ['history', 'History']]);
const isActive = r => ['queued', 'working', 'waiting', 'held'].includes(r.state);
const needsUser = r => (r.state === 'waiting' && r.question?.for === 'user') || r.approval === 'pending';
const basename = file => file.split(/[\\/]/).pop();

let root;
let records = null;
let view = 'active';
let page = 0;
let openId = null;

const accountFor = id => accountById(id) || { name: 'Account', color: 1, mascot: {}, provider: 'claude' };
const avatar = id => `<span class="mini" style="--account:${colorHex(accountFor(id).color)}">${mascotSVG(accountFor(id), 22)}</span>`;
const pair = r => `<span class="dg-pair">${avatar(r.from.agent)}${ICONS.arrow}${avatar(r.to)}</span>`;
const elapsed = r => (r.startedAt ? fmt.span((r.endedAt || Date.now()) - r.startedAt) : '–');
const used = r => (r.tokens ? fmt.tokens(r.tokens) : '–');
const state = r => (needsUser(r) ? badge('Needs you', { tone: 'warn' }) : badge(STATES[r.state][0], { tone: STATES[r.state][1] }));
const total = r => r.tokens + r.askerTokens;

function row(r) {
  return `<button class="dg-row" data-open="${esc(r.id)}">${pair(r)}`
    + `<span class="dg-main"><b>${esc(r.title)}</b><span>${KINDS[r.kind]} · ${esc(accountFor(r.to).name)}</span></span>`
    + `${state(r)}<span class="dg-num">${elapsed(r)}</span><span class="dg-num">${used(r)}</span></button>`;
}

// The delegate's question for the person: the choices it offered, or their own words. The detail page already shows the
// question in its thread, so there the card is only the way to answer.
function approvalCard(r, answerOnly) {
  return `<div class="dg-ask" data-ask="${esc(r.id)}">${answerOnly ? '' : `<div class="dg-ask-head">${pair(r)}<b>${esc(r.title)}</b></div>`}`
    + `<p>${esc(accountFor(r.from.agent).name)} wants ${esc(accountFor(r.to).name)} to change files in ${esc(r.folder)}. It works in a separate copy on its own branch, and nothing in your files changes until you merge it.</p>`
    + `<div class="dg-choices">${button('Allow once', { kind: 'primary', attrs: 'data-approve="once"' })}${button('Always allow', { kind: 'sm', attrs: 'data-approve="always"' })}${button('Deny', { kind: 'danger', attrs: 'data-approve="deny"' })}</div></div>`;
}

const card = (r, answerOnly) => (r.approval === 'pending' ? approvalCard(r, answerOnly) : askCard(r, answerOnly));

function askCard(r, answerOnly = false) {
  const choices = r.question.options.map(o => button(o, { kind: 'sm', attrs: `data-reply="${esc(o)}"` })).join('');
  return `<div class="dg-ask" data-ask="${esc(r.id)}">`
    + `${answerOnly ? '' : `<div class="dg-ask-head">${pair(r)}<b>${esc(r.title)}</b></div><p>${esc(r.question.text)}</p>`}`
    + `${choices ? `<div class="dg-choices">${choices}</div>` : ''}`
    + `<div class="input-row"><input class="input" data-reply-text placeholder="Your answer" aria-label="Your answer">${button('Send', { kind: 'primary', attrs: 'data-reply-send' })}</div></div>`;
}

// Live updates redraw the page; an answer being typed must survive that.
function keepTyping(container, rebuild) {
  const typed = [...container.querySelectorAll('[data-reply-text]')].map(i => [i.closest('[data-ask]').dataset.ask, i.value, i === document.activeElement]);
  rebuild();
  for (const [id, value, focused] of typed) {
    const input = container.querySelector(`[data-ask="${id}"] [data-reply-text]`);
    if (!input) continue;
    input.value = value;
    if (focused) input.focus();
  }
}

function listPage() {
  const shown = records.filter(r => (view === 'active') === isActive(r));
  const paged = paginate(shown, page, PAGE_SIZE);
  const asking = records.filter(needsUser);
  return `<div class="page-head"><h1>Delegation</h1>${segmented('dgview', VIEWS, view)}</div>`
    + (asking.length ? `<div class="dg-needs"><span class="dg-label">Needs you</span>${asking.map(r => card(r)).join('')}</div>` : '')
    + `<div class="dg-list">${paged.rows.length ? `<div class="dg-cols"><span></span><span>Time</span><span>Tokens</span></div>${paged.rows.map(row).join('')}`
      : `<div class="dg-empty">${view === 'active' ? 'Nothing running' : 'No history yet'}</div>`}</div>${pager('dg', paged)}`;
}

function message(m, r) {
  const who = { caller: accountFor(r.from.agent).name, delegate: accountFor(r.to).name, user: 'You', ultron: 'Ultron' }[m.from];
  return `<div class="dg-msg"><div><b>${esc(who)}</b><span>${fmt.time(m.t, { hour: 'numeric', minute: '2-digit' })}</span></div><p>${esc(m.text)}</p></div>`;
}

const fact = (label, value) => `<div><span>${label}</span><b>${value}</b></div>`;

const controls = r => (r.state === 'held' ? button('Resume', { kind: 'primary', attrs: `data-resume="${esc(r.id)}"` })
  : r.state === 'queued' || r.state === 'working' ? button('Pause', { icon: ICONS.pause, attrs: `data-pause="${esc(r.id)}"` }) : '');

// What a finished job left behind: a branch to merge or discard, or the images it made.
function outcome(r) {
  const done = ['done', 'failed', 'stopped'].includes(r.state);
  if (r.worktree && done && r.merged) return `<div class="dg-outcome"><b>${r.merged === 'merged' ? 'Merged' : 'Discarded'}</b><span>${esc(r.branch)}</span></div>`;
  if (r.worktree && done) {
    return `<div class="dg-outcome"><div><b>${esc(r.changes || 'Unfinished work')}</b><span>${esc(r.branch)} into ${esc(r.target)}</span></div><div class="dg-actions">`
      + `${r.commit ? button('Merge', { kind: 'primary', attrs: `data-merge="${esc(r.id)}"` }) : ''}${button('Discard', { kind: 'danger', attrs: `data-discard="${esc(r.id)}"` })}</div></div>`;
  }
  if (r.files?.length) {
    return `<div class="dg-outcome"><div><b>${r.files.length} image${r.files.length === 1 ? '' : 's'}</b><span>${r.files.map(f => esc(basename(f))).join(', ')}</span></div>`
      + `<div class="dg-actions">${button('Open folder', { attrs: `data-folder="${esc(r.workdir)}"` })}</div></div>`;
  }
  return '';
}

// One delegation on a page of its own: who, what it ran with, what it used, and everything that was said.
function detailPage(r) {
  const session = r.sessionId ? `<button class="dg-copy" data-copy="${esc(r.sessionId)}" aria-label="Copy session id">${esc(r.sessionId.slice(0, 8))}${ICONS.copy}</button>` : '–';
  const failure = r.state === 'failed' ? `<div class="dg-msg fail"><div><b>Failed</b></div><p>${esc(r.error || 'It did not finish.')}</p></div>` : '';
  return `<button class="dg-back" data-back>${ICONS.arrow}Delegation</button>`
    + `<div class="page-head dg-head"><div class="dg-title">${pair(r)}<h1>${esc(r.title)}</h1></div>`
    + `<div class="dg-actions">${isActive(r) ? `${controls(r)}${button('Stop', { kind: 'danger', attrs: `data-stop="${esc(r.id)}"` })}` : ''}</div></div>`
    + `<div class="dg-facts">${fact('Status', state(r))}${fact('Kind', `${KINDS[r.kind]}${r.cached ? ' (saved map)' : ''}`)}${fact('Provider', PROVIDERS[accountFor(r.to).provider])}`
    + `${fact('Model', esc(r.model || 'Default'))}${fact('Effort', esc(r.effort || 'Default'))}${fact('Session', session)}${fact('Time', elapsed(r))}`
    + `${fact('Total tokens', total(r) ? fmt.tokens(total(r)) : '–')}${fact('Delegate', used(r))}${fact('Asker', r.askerTokens ? fmt.tokens(r.askerTokens) : '–')}</div>`
    + outcome(r)
    + `<div class="dg-thread">${r.thread.map(m => message(m, r)).join('')}${failure}${needsUser(r) ? card(r, true) : ''}</div>`;
}

function draw() {
  if (!root) return;
  if (!records) {
    root.innerHTML = `<div class="page-head"><h1>Delegation</h1></div><div class="dg-list">${[0, 1, 2].map(() => skeleton('100%', '64px')).join('')}</div>`;
    return;
  }
  const open = records.find(r => r.id === openId);
  if (!open) openId = null;
  const html = open ? detailPage(open) : listPage();
  keepTyping(root, () => { root.innerHTML = html; });
}

export async function load() {
  records = await api.delegations.list();
  draw();
}

export const render = draw;
export const waiting = () => (records || []).some(needsUser);

const act = (name, id, ...args) => api.delegations[name](id, ...args).then(load, toastError);

function sendReply(askEl, text) {
  if (text.trim()) act('answer', askEl.dataset.ask, text.trim());
}

const open = id => { openId = id; draw(); $('#scroller').scrollTop = 0; };

export function mount(el) {
  root = el;
  draw();
  onSegment(root, 'dgview', value => { view = value; page = 0; draw(); });
  onPage(root, (_name, step) => { page += step; draw(); });
  on(root, 'click', '[data-open]', btn => open(btn.dataset.open));
  on(root, 'click', '[data-back]', () => open(null));
  on(root, 'click', '[data-reply]', btn => sendReply(btn.closest('[data-ask]'), btn.dataset.reply));
  on(root, 'click', '[data-reply-send]', btn => { const card = btn.closest('[data-ask]'); sendReply(card, card.querySelector('[data-reply-text]').value); });
  on(root, 'keydown', '[data-reply-text]', (input, e) => { if (e.key === 'Enter') sendReply(input.closest('[data-ask]'), input.value); });
  on(root, 'click', '[data-approve]', btn => act('approve', btn.closest('[data-ask]').dataset.ask, btn.dataset.approve));
  on(root, 'click', '[data-merge]', btn => api.delegations.merge(btn.dataset.merge).then(() => { toast('Merged'); return load(); }, toastError));
  on(root, 'click', '[data-folder]', btn => api.openPath(btn.dataset.folder));
  for (const name of ['discard', 'stop', 'pause', 'resume']) on(root, 'click', `[data-${name}]`, btn => act(name, btn.dataset[name]));
  on(root, 'click', '[data-copy]', btn => navigator.clipboard.writeText(btn.dataset.copy).then(() => toast('Session id copied')));
}
