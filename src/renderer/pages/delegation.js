import { $, esc, on } from '../lib/dom.js';
import * as fmt from '../lib/format.js';
import { colorHex, mascotSVG } from '../lib/mascots.js';
import { markdown } from '../lib/markdown.js';
import { ICONS, button, iconButton, modalOpen, onPage, onSegment, openModal, options, pager, paginate, segmented, skeleton, tip, toast } from '../lib/ui.js';
import { api, accountById, state as app, toastError } from '../lib/state.js';

const PAGE_SIZE = 12;
const KINDS = { explorer: 'Explorer', review: 'Review', plan: 'Plan', implement: 'Implement', generate: 'Generate' };
const STATES = { queued: 'Queued', working: 'Working', waiting: 'Asking', held: 'Paused', done: 'Done', failed: 'Failed', stopped: 'Stopped' };
const LIVE = ['queued', 'working', 'waiting', 'held'];
// A finished job stays under Active until it has been quiet for half an hour (or while it still has changes to merge).
const QUIET_MS = 30 * 60 * 1000;
const lastSeen = r => Math.max(r.createdAt, r.endedAt || 0, r.thread[r.thread.length - 1]?.t || 0);
const unmerged = r => r.worktree && r.commit && !r.merged;
const isActive = r => LIVE.includes(r.state) || unmerged(r) || Date.now() - lastSeen(r) < QUIET_MS;
const isLive = r => LIVE.includes(r.state);
const shorter = text => (text.length > 60 ? `${text.slice(0, text.lastIndexOf(' ', 60) > 30 ? text.lastIndexOf(' ', 60) : 59)}…` : text);
const needsUser = r => (r.state === 'waiting' && r.question?.for === 'user') || r.approval === 'pending';
const basename = file => file.split(/[\\/]/).pop();
const finished = r => ['done', 'failed', 'stopped'].includes(r.state);

let root;
let records = null;
let view = 'active';
let page = 0;
let openId = null;
let zoom = null;
const expanded = new Set();

const accountFor = id => accountById(id) || { name: 'Account', color: 1, mascot: {}, provider: 'claude' };
const avatar = id => `<span class="mini" style="--account:${colorHex(accountFor(id).color)}">${mascotSVG(accountFor(id), 22)}</span>`;
const pair = r => `<span class="dg-pair">${avatar(r.from.agent)}${ICONS.arrow}${avatar(r.to)}</span>`;
const elapsed = r => (r.startedAt ? fmt.span((r.endedAt || Date.now()) - r.startedAt) : '–');
const used = r => (r.tokens ? fmt.tokens(r.tokens) : '–');
const total = r => r.tokens + r.askerTokens;
const modelLine = r => `${esc(r.model || 'Default model')}${r.effort ? ` · ${esc(r.effort)}` : ''}`;
const stamp = t => fmt.time(t, { hour: 'numeric', minute: '2-digit' });
const toneOf = r => (needsUser(r) ? 'ask' : { queued: 'idle', working: 'work', waiting: 'ask', held: 'idle', done: 'ok', failed: 'bad', stopped: 'idle' }[r.state]);

// A dot and a word, not a pill: the dot breathes while the job works.
const status = r => `<span class="dg-status ${toneOf(r)}"><i></i>${needsUser(r) ? 'Needs you' : STATES[r.state]}</span>`;

// What the middle of the track shows once a job is not simply running.
const MIDS = { waiting: ['ask', '?'], done: ['ok', ICONS.check], failed: ['bad', ICONS.close], held: ['idle', ICONS.pause], stopped: ['idle', ICONS.close] };

// A job is two mascots and a track: packets run to the delegate while it works and back to the asker while it waits.
function person(account, size, { side = '', working = false, detail = '' } = {}) {
  const inner = `<span>${mascotSVG(account, size)}</span><b>${esc(account.name)}</b>${detail ? `<small>${esc(detail)}</small>` : ''}`;
  return side
    ? `<button class="dg-m${working ? ' working' : ''}" data-job-open="${side}" data-tip="${tip(`Open ${account.name}'s session`)}">${inner}</button>`
    : `<span class="dg-m${working ? ' working' : ''}">${inner}</span>`;
}

function track(r) {
  const [tone, glyph] = MIDS[r.state] || [];
  return `<span class="dg-track"><i></i><i></i><i></i>${glyph ? `<span class="dg-mid ${tone}">${glyph}</span>` : ''}</span>`;
}

const colours = r => `--from:${colorHex(accountFor(r.from.agent).color)};--to:${colorHex(accountFor(r.to).color)}`;

// Pictures a job saved are fetched once, the first time they are shown, and kept as data URLs.
const IMAGES = new Map();
function imageUrl(file) {
  if (!IMAGES.has(file)) {
    IMAGES.set(file, '');
    api.delegations.image(file).then(url => { IMAGES.set(file, url); draw(); }, () => { IMAGES.set(file, null); draw(); });
  }
  return IMAGES.get(file);
}

// Jobs work under ~/.ultron/work, and only files there can be shown.
const WORK = /[\\/]\.ultron[\\/]work[\\/]/;
const IMAGE = /\.(png|jpe?g|gif|webp)$/i;
const IMAGE_LINE = /^\s*(?:[-*•]\s*)?(?:!\[[^\]]*\]\(([^)]+)\)|((?:[A-Za-z]:)?[\\/][^\n]+?\.(?:png|jpe?g|gif|webp)))\s*$/i;

// A message as markup plus the pictures it carries: files a job saved, and lines that are only an image path or `![](path)`.
function content(m, r) {
  const saved = m.type === 'result' && r.files?.length;
  const images = [];
  const kept = [];
  for (const line of (saved ? m.text.replace(/\n*Saved:\n[\s\S]*$/, '') : m.text).split('\n')) {
    const hit = line.match(IMAGE_LINE);
    const file = hit && (hit[1] || hit[2]);
    if (file && WORK.test(file) && IMAGE.test(file)) images.push(file); else kept.push(line);
  }
  for (const file of saved ? r.files : []) if (!images.includes(file)) images.push(file);
  return { html: markdown(kept.join('\n')), images };
}

const allImages = r => [...new Set(r.thread.flatMap(m => (SIDE[m.from] && m.type !== 'note' ? content(m, r).images : [])))];

function picture(file) {
  const url = imageUrl(file);
  if (url === null) return `<button class="dg-fig missing" data-file="${esc(file)}">${ICONS.file}<span>${esc(basename(file))}</span></button>`;
  if (!url) return '<span class="dg-fig loading"></span>';
  return `<button class="dg-fig" data-zoom="${esc(file)}" aria-label="View ${esc(basename(file))}"><img src="${url}" alt="${esc(basename(file))}"><span>${esc(basename(file))}</span></button>`;
}

function jobCard(r) {
  const from = accountFor(r.from.agent);
  const to = accountFor(r.to);
  const thumb = file => { const url = imageUrl(file); return url ? `<img src="${url}" alt="">` : '<i></i>'; };
  const thumbs = r.files?.length ? `<span class="dg-thumbs">${r.files.slice(0, 4).map(thumb).join('')}</span>` : '';
  const merge = unmerged(r) && finished(r)
    ? `<span class="dg-job-act">${ICONS.branch}<span>${esc(r.changes || 'Changes ready')}</span>${button('Merge', { kind: 'primary sm', attrs: `data-merge="${esc(r.id)}"` })}${button('Discard', { kind: 'sm', attrs: `data-discard="${esc(r.id)}"` })}</span>` : '';
  return `<div class="dg-job ${toneOf(r)}" data-open="${esc(r.id)}" role="link" tabindex="0" style="${colours(r)}">`
    + `<div class="dg-job-top">${status(r)}<span class="dg-kind">${KINDS[r.kind]}</span></div>`
    + `<div class="dg-relay ${r.state}">${person(from, 44)}${track(r)}${person(to, 44, { working: r.state === 'working' || r.state === 'queued' })}</div>`
    + `<div class="dg-job-body"><b>${esc(shorter(r.title))}</b><span>${modelLine(r)}</span></div>${thumbs}${merge}`
    + `<div class="dg-job-foot"><span>${isLive(r) ? elapsed(r) : fmt.ago(lastSeen(r))}</span><span>${used(r)} tokens</span></div></div>`;
}

// The delegate's question for the person: the choices it offered, or their own words. The detail page already shows the
// question in its thread, so there the card is only the way to answer.
function approvalCard(r, answerOnly) {
  return `<div class="dg-ask" data-ask="${esc(r.id)}">${answerOnly ? '' : `<div class="dg-ask-head">${pair(r)}<span><b>${esc(r.title)}</b><small>${esc(accountFor(r.from.agent).name)} wants permission</small></span></div>`}`
    + `<p>${esc(accountFor(r.from.agent).name)} wants ${esc(accountFor(r.to).name)} to change files in <code title="${esc(r.folder)}">${esc(basename(r.folder))}</code>. It works in a separate copy on its own branch, and nothing in your files changes until you merge it.</p>`
    + `<div class="dg-choices">${button('Allow once', { kind: 'primary', attrs: 'data-approve="once"' })}${button('Always allow', { attrs: 'data-approve="always"' })}${button('Deny', { kind: 'danger', attrs: 'data-approve="deny"' })}</div></div>`;
}

function askCard(r, answerOnly = false) {
  const choices = r.question.options.map(o => button(o, { kind: 'sm', attrs: `data-reply="${esc(o)}"` })).join('');
  return `<div class="dg-ask" data-ask="${esc(r.id)}">`
    + `${answerOnly ? `<small class="dg-reply-label">Reply to ${esc(accountFor(r.to).name)}</small>` : `<div class="dg-ask-head">${pair(r)}<span><b>${esc(r.title)}</b><small>${esc(accountFor(r.to).name)} asks</small></span></div><p class="dg-quote">${esc(r.question.text)}</p>`}`
    + `${choices ? `<div class="dg-choices">${choices}</div>` : ''}`
    + `<div class="input-row"><input class="input" data-reply-text placeholder="Or type your own answer" aria-label="Your answer">${button('Send', { kind: 'primary', attrs: 'data-reply-send' })}</div></div>`;
}

const card = (r, answerOnly) => (r.approval === 'pending' ? approvalCard(r, answerOnly) : askCard(r, answerOnly));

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

// "2 working · 1 needs you": only what is not zero.
function summary() {
  const n = test => records.filter(test).length;
  const parts = [
    [n(r => r.state === 'working'), 'work', c => `${c} working`], [n(needsUser), 'ask', c => `${c} ${c === 1 ? 'needs' : 'need'} you`],
    [n(r => unmerged(r) && finished(r)), 'ok', c => `${c} to merge`], [n(r => r.state === 'queued'), 'idle', c => `${c} queued`], [n(r => r.state === 'held'), 'idle', c => `${c} paused`],
  ].filter(([count]) => count);
  return parts.length ? parts.map(([count, tone, say]) => `<span class="dg-tone ${tone}"><i></i>${say(count)}</span>`).join('') : '<span>Nothing running right now</span>';
}

function emptyState() {
  const [one, two] = app.config.accounts.slice(0, 2).map(a => ({ ...a, mascot: { ...a.mascot, eyes: 'sleepy' } }));
  const sleepers = one ? `<div class="dg-sleep">${mascotSVG(one, 56)}<span class="dg-zz">z</span><span class="dg-flat"></span>${two ? mascotSVG(two, 56) : ''}</div>` : '';
  return `<div class="dg-empty">${sleepers}<b>${view === 'active' ? 'All quiet' : 'No history yet'}</b>`
    + `<span>${view === 'active' ? 'When one account hands another a job, it shows up here as a card.' : 'Jobs move here after half an hour without activity.'}</span></div>`;
}

function listPage() {
  const shown = records.filter(r => (view === 'active') === isActive(r));
  const paged = paginate(shown, page, PAGE_SIZE);
  const asking = records.filter(needsUser);
  const running = records.filter(isActive).length;
  const views = options([['active', running ? `Active · ${running}` : 'Active'], ['history', 'History']]);
  const grid = rows => `<div class="dg-grid">${rows.map(jobCard).join('')}</div>`;
  const group = (label, rows) => (rows.length ? `<div class="dg-group">${label}<span>${rows.length}</span></div>${grid(rows)}` : '');
  const board = view === 'active' ? group('Running', paged.rows.filter(isLive)) + group('Recently finished', paged.rows.filter(r => !isLive(r))) : grid(paged.rows);
  return `<div class="page-head"><div><h1>Delegation</h1><p class="dg-summary">${view === 'active' ? summary() : '<span>Everything that has been quiet for half an hour</span>'}</p></div>${segmented('dgview', views, view)}</div>`
    + (asking.length ? `<div class="dg-needs"><span class="dg-label">Needs you</span>${asking.map(r => card(r)).join('')}</div>` : '')
    + (paged.rows.length ? board : emptyState()) + pager('dg', paged);
}

const SIDE = { caller: 'l', user: 'l', delegate: 'r' };
const dots = '<span class="dg-typing"><i></i><i></i><i></i></span>';
const LONG_CHARS = 1100;
const LONG_LINES = 18;

// A chat: the asker (or you, when you answer) on the left, the delegate on the right, each in its account's colour.
function message(m, r, i) {
  const side = SIDE[m.from];
  if (!side || m.type === 'note') return `<div class="dg-note" id="dg-m-${i}">${esc(m.text)}</div>`;
  const account = m.from === 'delegate' ? accountFor(r.to) : accountFor(r.from.agent);
  const you = m.from === 'user';
  const face = you ? '<span class="dg-you">You</span>' : `<span class="dg-face">${mascotSVG(account, 28)}</span>`;
  const { html, images } = content(m, r);
  const key = `${r.id}:${i}`;
  const long = m.text.length > LONG_CHARS || m.text.split('\n').length > LONG_LINES;
  const open = expanded.has(key);
  return `<div class="dg-msg ${side}${you ? ' you' : ''}" id="dg-m-${i}" style="--acc:${colorHex(account.color)}">${face}`
    + `<div class="dg-bub"><small><b>${esc(you ? 'You' : account.name)}</b><span>${stamp(m.t)}</span>`
    + `<button class="dg-mcopy" data-msg-copy="${i}" aria-label="Copy message" data-tip="Copy">${ICONS.copy}</button></small>`
    + `${html ? `<div class="dg-rich${long ? ' clip' : ''}${open ? ' open' : ''}">${html}</div>` : ''}`
    + `${long ? `<button class="dg-more" data-more="${esc(key)}">${open ? 'Show less' : 'Show more'}</button>` : ''}`
    + `${images.length ? `<div class="dg-gallery${images.length === 1 ? ' one' : ''}">${images.map(picture).join('')}</div>` : ''}</div></div>`;
}

const typing = (account, side) => `<div class="dg-msg ${side}" style="--acc:${colorHex(account.color)}"><span class="dg-face">${mascotSVG(account, 28)}</span><div class="dg-bub">${dots}</div></div>`;

// Icons on the back button's row, at the right: pause (or resume) and stop. A job that is asking something can only be stopped.
const controls = r => {
  const id = esc(r.id);
  const pause = r.state === 'held' ? iconButton(`data-resume="${id}"`, ICONS.play, 'Resume')
    : r.state === 'queued' || r.state === 'working' ? iconButton(`data-pause="${id}"`, ICONS.pause, 'Pause') : '';
  return `<div class="dg-ctl">${pause}${iconButton(`data-stop="${id}"`, ICONS.stop, 'Stop')}</div>`;
};

// What a finished job left behind: a branch to merge or discard, or the images it made.
const outcomeCard = (icon, title, detail, actions = '') => `<div class="dg-outcome"><span class="dg-ico">${icon}</span><div><b>${title}</b><span>${detail}</span></div>${actions ? `<div class="dg-actions">${actions}</div>` : ''}</div>`;

function outcome(r) {
  if (r.worktree && finished(r) && r.merged) return outcomeCard(r.merged === 'merged' ? ICONS.check : ICONS.close, r.merged === 'merged' ? 'Merged' : 'Discarded', esc(r.branch));
  if (r.worktree && finished(r)) {
    return outcomeCard(ICONS.branch, esc(r.changes || 'Unfinished work'), `${esc(r.branch)} into ${esc(r.target)}, in its own copy until you merge`,
      `${r.commit ? button('Merge', { kind: 'primary', attrs: `data-merge="${esc(r.id)}"` }) : ''}${button('Discard', { kind: 'danger', attrs: `data-discard="${esc(r.id)}"` })}`);
  }
  if (r.files?.length) {
    return outcomeCard(ICONS.folder, `${fmt.count(r.files.length, 'image')} saved`, r.files.map(f => esc(basename(f))).join(', '),
      button('Open folder', { icon: ICONS.folder, attrs: `data-folder="${esc(r.workdir)}"` }));
  }
  return '';
}

// Each message is a dot on the job's timeline; a click jumps to it in the conversation.
function timeline(r) {
  const end = r.endedAt || Date.now();
  const length = Math.max(1, end - r.createdAt);
  const marks = r.thread.map((m, i) => [m, i]).filter(([m]) => SIDE[m.from] && m.type !== 'note').map(([m, i]) => {
    const account = m.from === 'delegate' ? accountFor(r.to) : accountFor(r.from.agent);
    const left = Math.min(98, Math.max(2, ((m.t - r.createdAt) / length) * 100));
    const label = `${m.from === 'user' ? 'You' : account.name} · ${stamp(m.t)}`;
    return `<button class="dg-dot${m.from === 'user' ? ' you' : ''}" data-jump="${i}" style="left:${left}%;--c:${colorHex(account.color)}" aria-label="Jump to message: ${esc(label)}" data-tip="${tip(label)}"></button>`;
  });
  return `<div class="dg-timeline"><span class="dg-rule">${marks.join('')}</span><span class="dg-axis"><span>${stamp(r.createdAt)}</span><em>Messages, click a dot to jump</em><span>${isLive(r) ? 'now' : stamp(end)}</span></span></div>`;
}

const fact = (label, value, sub = '') => `<div><span>${label}</span><b>${value}</b>${sub ? `<small>${sub}</small>` : ''}</div>`;

function tokensFact(r, from, to) {
  const sum = total(r);
  const bar = sum ? `<span class="dg-split"><i style="width:${(r.askerTokens / sum) * 100}%;--c:${colorHex(from.color)}"></i><i style="width:${(r.tokens / sum) * 100}%;--c:${colorHex(to.color)}"></i></span>`
    + `<span class="dg-legend"><span><i style="--c:${colorHex(from.color)}"></i>${esc(from.name)} ${r.askerTokens ? fmt.tokens(r.askerTokens) : '–'}</span><span><i style="--c:${colorHex(to.color)}"></i>${esc(to.name)} ${used(r)}</span></span>` : '';
  return `<div class="wide"><span>Tokens, who spent what</span><b>${sum ? fmt.tokens(sum) : '–'}</b>${bar}</div>`;
}

// One delegation on a page of its own: a compact header with both accounts and the timeline, then everything that was said.
function detailPage(r) {
  const from = accountFor(r.from.agent);
  const to = accountFor(r.to);
  const session = r.sessionId ? `<button class="dg-copy" data-copy="${esc(r.sessionId)}" aria-label="Copy session id">${esc(r.sessionId.slice(0, 8))}${ICONS.copy}</button>` : '–';
  const failure = r.state === 'failed' ? `<div class="dg-note fail">${ICONS.close}<span>${esc(r.error || 'It did not finish.')}</span></div>` : '';
  const live = isActive(r) && isLive(r);
  const picked = r.picked ? ` · picked automatically, ${esc(r.picked)}` : '';
  const thinking = r.state === 'working' || r.state === 'queued' ? typing(to, 'r')
    : r.state === 'waiting' && r.question?.for === 'delegator' ? typing(from, 'l') : '';
  return `<div class="dg-bar"><button class="dg-back" data-back>${ICONS.arrow}Delegation</button>${live ? controls(r) : ''}</div>`
    + `<section class="dg-hero ${r.state}" style="${colours(r)}"><div class="dg-hero-main">`
    + `<div class="dg-hero-tags">${status(r)}<span class="dg-kind">${KINDS[r.kind]}${r.cached ? ' · saved map' : ''}</span></div>`
    + `<h1>${esc(r.title)}</h1><p class="dg-sub">Started ${stamp(r.createdAt)}${picked}</p>`
    + `</div>`
    + `<div class="dg-relay big ${r.state}">${person(from, 80, { side: 'from', detail: r.askerModel || 'Delegator' })}${track(r)}`
    + `${person(to, 80, { side: 'to', working: r.state === 'working', detail: `${r.model || 'Default model'}${r.effort ? ` · ${r.effort}` : ''}` })}${timeline(r)}</div></section>`
    + `<div class="dg-facts">${fact('Time', elapsed(r), `${stamp(r.createdAt)} to ${isLive(r) ? 'now' : stamp(r.endedAt || r.createdAt)}`)}${tokensFact(r, from, to)}`
    + `${fact('Folder', `<button class="dg-copy" data-folder="${esc(r.folder)}" data-tip="${tip(r.folder)}">${ICONS.folder}${esc(basename(r.folder))}</button>`, esc(r.folder))}${fact('Session', session, `${esc(to.name)}'s session`)}</div>`
    + outcome(r)
    + `<section class="dg-chat"><header><b>Conversation</b><span>${fmt.count(r.thread.length, 'message')}${allImages(r).length ? ` · ${fmt.count(allImages(r).length, 'image')}` : ''}</span></header>`
    + `<div class="dg-thread">${r.thread.map((m, i) => message(m, r, i)).join('')}${thinking}${failure}${needsUser(r) ? `<div class="dg-reply">${card(r, true)}</div>` : ''}</div>`
    + '</section>';
}

function draw() {
  if (!root) return;
  if (!records) {
    root.innerHTML = `<div class="page-head"><h1>Delegation</h1></div><div class="dg-grid">${[0, 1, 2].map(() => skeleton('100%', '210px')).join('')}</div>`;
    return;
  }
  const open = records.find(r => r.id === openId);
  if (!open) openId = null;
  const html = open ? detailPage(open) : listPage();
  keepTyping(root, () => { root.innerHTML = html; });
  if (zoom && modalOpen()) showZoom();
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

const show = id => { openId = id; draw(); $('#scroller').scrollTop = 0; };
const copy = (text, done) => navigator.clipboard.writeText(text).then(() => toast(done));

// A picture of a job at full size, with the others of the job a key away.
function showZoom() {
  const file = zoom.files[zoom.at];
  const many = zoom.files.length > 1;
  $('#modal').innerHTML = `<div class="dg-lightbox" role="dialog" aria-label="${esc(basename(file))}"><img src="${IMAGES.get(file)}" alt="${esc(basename(file))}">`
    + `<div class="dg-lb-bar"><span><b>${esc(basename(file))}</b>${many ? `<small>${zoom.at + 1} of ${zoom.files.length}</small>` : ''}</span><div>`
    + `${many ? `<button class="icon-btn" data-lb="-1" aria-label="Previous">${ICONS.arrow}</button><button class="icon-btn" data-lb="1" aria-label="Next">${ICONS.arrow}</button>` : ''}`
    + `${button('Open file', { kind: 'sm', attrs: `data-file="${esc(file)}"` })}${button('Close', { kind: 'sm', attrs: 'data-close' })}</div></div></div>`;
}

function step(by) {
  zoom.at = (zoom.at + by + zoom.files.length) % zoom.files.length;
  showZoom();
}

export function mount(el) {
  root = el;
  draw();
  onSegment(root, 'dgview', value => { view = value; page = 0; draw(); });
  onPage(root, (_name, by) => { page += by; draw(); });
  // A card holds its own buttons (merge, discard), so only a click outside them opens it.
  on(root, 'click', '[data-open]', (job, e) => { if (!e.target.closest('button')) show(job.dataset.open); });
  on(root, 'keydown', '[data-open]', (job, e) => { if (e.key === 'Enter' && e.target === job) show(job.dataset.open); });
  on(root, 'click', '[data-back]', () => show(null));
  on(root, 'click', '[data-reply]', btn => sendReply(btn.closest('[data-ask]'), btn.dataset.reply));
  on(root, 'click', '[data-reply-send]', btn => { const ask = btn.closest('[data-ask]'); sendReply(ask, ask.querySelector('[data-reply-text]').value); });
  on(root, 'keydown', '[data-reply-text]', (input, e) => { if (e.key === 'Enter') sendReply(input.closest('[data-ask]'), input.value); });
  on(root, 'click', '[data-approve]', btn => act('approve', btn.closest('[data-ask]').dataset.ask, btn.dataset.approve));
  on(root, 'click', '[data-merge]', btn => api.delegations.merge(btn.dataset.merge).then(() => { toast('Merged'); return load(); }, toastError));
  on(root, 'click', '[data-folder]', btn => api.openPath(btn.dataset.folder));
  on(root, 'click', '[data-file]', btn => api.openPath(btn.dataset.file));
  on(root, 'click', '[data-job-open]', btn => {
    api.delegations.open(openId, btn.dataset.jobOpen).then(where => toast(where ? `Opening in ${where}…` : 'Still running in the background'), toastError);
  });
  for (const name of ['discard', 'stop', 'pause', 'resume']) on(root, 'click', `[data-${name}]`, btn => act(name, btn.dataset[name]));
  on(root, 'click', '[data-copy]', btn => copy(btn.dataset.copy, 'Session id copied'));
  on(root, 'click', '[data-msg-copy]', btn => copy(records.find(r => r.id === openId).thread[btn.dataset.msgCopy].text, 'Message copied'));
  on(root, 'click', '[data-copy-code]', btn => copy(btn.closest('.md-code').querySelector('code').textContent, 'Code copied'));
  on(root, 'click', '[data-more]', btn => { const key = btn.dataset.more; if (!expanded.delete(key)) expanded.add(key); draw(); });
  on(root, 'click', '[data-jump]', btn => {
    const target = $(`#dg-m-${btn.dataset.jump}`, root);
    target.scrollIntoView({ block: 'center', behavior: 'smooth' });
    target.classList.add('flash');
    setTimeout(() => target.classList.remove('flash'), 1400);
  });
  on(root, 'click', '[data-zoom]', btn => {
    const files = allImages(records.find(r => r.id === openId));
    zoom = { files, at: files.indexOf(btn.dataset.zoom) };
    openModal('');
    showZoom();
  });
  on($('#modal'), 'click', '[data-lb]', btn => step(Number(btn.dataset.lb)));
  on($('#modal'), 'click', '[data-file]', btn => api.openPath(btn.dataset.file));
  document.addEventListener('keydown', e => {
    if (!zoom || !modalOpen()) { zoom = null; return; }
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') step(e.key === 'ArrowRight' ? 1 : -1);
  });
}
