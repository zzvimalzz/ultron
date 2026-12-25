import { $, esc, on } from '../lib/dom.js';
import * as fmt from '../lib/format.js';
import { colorHex, mascotSVG } from '../lib/mascots.js';
import { markdown } from '../lib/markdown.js';
import { ICONS, button, confirmFirst, iconButton, modalOpen, onPage, onSegment, openDrawer, openModal, options, pager, paginate, segmented, skeleton, tip, toast, withSpinner } from '../lib/ui.js';
import { api, accountById, state as app, toastError } from '../lib/state.js';

const PAGE_SIZE = 12;
const CHAT_SIZE = 30;
const KINDS = { explorer: 'Explorer', review: 'Review', plan: 'Plan', implement: 'Implement', generate: 'Generate' };
const STATES = { queued: 'Queued', working: 'Working', waiting: 'Asking', held: 'Paused', done: 'Done', failed: 'Failed', stopped: 'Stopped' };
const LIVE = ['queued', 'working', 'waiting', 'held'];
// A finished job stays under Active until it has been quiet for half an hour (or while it still has changes to merge).
const QUIET_MS = 30 * 60 * 1000;
const lastSeen = r => Math.max(r.createdAt, r.endedAt || 0, r.thread[r.thread.length - 1]?.t || 0);
const unmerged = r => r.worktree && r.commit && !r.merged;
const isActive = r => LIVE.includes(r.state) || unmerged(r) || Date.now() - lastSeen(r) < QUIET_MS;
const isLive = r => LIVE.includes(r.state);
const needsUser = r => (r.state === 'waiting' && r.question?.for === 'user') || r.approval === 'pending';
const basename = file => file.split(/[\\/]/).pop();
const finished = r => ['done', 'failed', 'stopped'].includes(r.state);
// Under "All quiet" when nothing is running; HELP is behind the heading's question mark.
const HOW_TO = ['Open a chat on Claude or ChatGPT', 'Ask in plain words: “Have ChatGPT review this”', 'Follow the job here'];
const howTo = `<ol class="dg-how">${HOW_TO.map(step => `<li>${step}</li>`).join('')}</ol>`;
// The help panel. `flow` is what the page then shows, as [label, tone] steps.
const HOW_IT_WORKS = [
  ['Ask in a chat', 'Open Claude or ChatGPT and describe the job in plain words.'],
  ['Another account does it', 'Ultron hands the job to an account with room. It works on its own, so your chat stays free.'],
  ['Follow it here', 'This page shows its progress and its answer. The answer also goes back to your chat.'],
];
const JOB_TYPES = [
  { name: 'Explore', tag: ['Looks only', 'ok'], text: 'Reads your project and explains what is where and how it fits together.', say: 'Have ChatGPT explore how login works', flow: [['Working', 'work'], ['Done, with a summary', 'ok']] },
  { name: 'Review', tag: ['Looks only', 'ok'], text: 'Reads code or a change and lists the problems, worst first.', say: 'Ask Claude 2 to review my latest changes' },
  { name: 'Plan', tag: ['Looks only', 'ok'], text: 'Reads, then writes the steps, the risks and how to check it worked.', say: 'Have someone plan the move to the new database' },
  { name: 'Implement', tag: ['Changes files', 'ask'], text: 'Makes the change in a separate copy of your project. Your own files stay as they are until you approve it and then merge it.', say: 'Delegate: add a dark mode switch', flow: [['Needs you', 'ask'], ['Working', 'work'], ['To merge', 'ok']] },
  { name: 'Generate', tag: ['Makes images', 'work'], text: 'Creates pictures and saves them for you. Only ChatGPT can do this.', say: 'Have ChatGPT generate a logo for the app' },
];
const EXTRAS = [
  { name: 'Check the work', text: 'Add this to a change. Ultron runs the project’s tests, and an account on another provider reviews it.', say: 'Implement this and verify it', flow: [['Working', 'work'], ['Tests passed', 'ok'], ['Review: OK', 'ok']] },
  { name: 'Second opinion', text: 'Two providers review the same thing, then a third job combines what they found.', say: 'Review this with a second opinion', flow: [['Claude reviews', 'ok'], ['ChatGPT reviews', 'ok'], ['Combined', 'ok']] },
  { name: 'One session per account', text: 'An account you hand jobs to keeps one session for the whole chat, whatever the jobs are, so it remembers the earlier ones. Jobs for it go one at a time. A new session only starts when you ask.', say: 'Have ChatGPT review it, then ask it to fix what it found' },
  { name: 'Side by side', text: 'Say so, and jobs for the same account run at the same time. Each gets a session of its own next to the main one, and the main one is told what they found when it carries on.', say: 'Have ChatGPT build the page and make the logo at the same time', flow: [['Build working', 'work'], ['Logo working', 'work']] },
  { name: 'Several at once', text: 'Up to four jobs in one request. Say “then” to make one wait for another’s answer.', say: 'Plan it, then implement the plan', flow: [['Plan done', 'ok'], ['Implement working', 'work']] },
  { name: 'Wait for room', text: 'If every account has used its limit, the job waits and starts by itself when the first one is back.', say: 'Review this, and wait if nobody has room', flow: [['Queued, starts Mon 4:15 pm', 'idle']] },
  { name: 'Set a spending cap', text: 'Ultron stops the jobs once they use more than you set.', say: 'Review this with a budget of 200k tokens', flow: [['Stopped: over 20k tokens', 'idle']] },
];
const CONTROLS = [
  ['Allow or deny', 'Before a job changes any files it asks you here: Allow once, Always allow, or Deny.'],
  ['Merge or discard', 'When it finishes, merge the changes into your project or throw them away.'],
  ['Pause or stop', 'Open a running job and use the buttons at the top.'],
  ['Answer questions', 'A job can ask you something. It shows under “Needs you”, and you answer there.'],
  ['One conversation', 'Jobs that share a delegate session have one card and one chat. Each message is labelled with its job, newest last.'],
];
const WORDS = [
  ['Delegator', 'The account you asked, which hands the job over.'],
  ['Delegate', 'The account that does the job.'],
  ['Team', 'Several jobs from one request, shown as one card.'],
  ['Merge', 'Put finished changes into your project.'],
  ['Token', 'A small piece of text an AI reads or writes. Usage limits count them.'],
];
const HEADING = `<h1>Delegation<button class="info-tip" data-help data-tip="What you can ask for" aria-label="What you can ask for">${ICONS.help}</button></h1>`;

let root;
let records = null;
let view = 'active';
let page = 0;
let openId = null;
// Where the shown stretch of a conversation ends; null follows the newest message.
let chatEnd = null;
let chatTotal = 0;
let zoom = null;
const expanded = new Set();

const accountFor = id => accountById(id) || { name: 'Account', color: 1, mascot: {}, provider: 'claude' };
const avatar = id => `<span class="mini" style="--account:${colorHex(accountFor(id).color)}">${mascotSVG(accountFor(id), 22)}</span>`;
const pair = r => `<span class="dg-pair">${avatar(r.from.agent)}${ICONS.arrow}${avatar(r.to)}</span>`;
// From the first start to the last end, or to now while any job has not ended.
const elapsed = jobs => {
  const started = jobs.map(r => r.startedAt).filter(Boolean);
  const end = jobs.every(r => r.endedAt) ? Math.max(...jobs.map(r => r.endedAt)) : Date.now();
  return started.length ? fmt.span(end - Math.min(...started)) : '–';
};
const used = r => (r.tokens ? fmt.tokens(r.tokens) : '–');
const total = r => r.tokens + r.askerTokens;
const modelLine = r => `${esc(r.model || 'Default model')}${r.effort ? ` · ${esc(r.effort)}` : ''}`;
const stamp = t => fmt.time(t, { hour: 'numeric', minute: '2-digit' });
const toneOf = r => (needsUser(r) ? 'ask' : { queued: 'idle', working: 'work', waiting: 'ask', held: 'idle', done: 'ok', failed: 'bad', stopped: 'idle' }[r.state]);

// A dot and a word, not a pill: the dot breathes while the job works.
const stateName = r => (needsUser(r) ? 'Needs you' : r.state === 'done' && unmerged(r) ? 'To merge' : STATES[r.state]);
const kindOf = r => `${KINDS[r.kind]}${r.parallel ? ' · Parallel' : ''}`;
const status = r => `<span class="dg-status ${toneOf(r)}"><i></i>${stateName(r)}</span>`;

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

// Jobs started together are one team, approved together; a job on its own is a team of one.
const teamOf = r => (r.group ? records.filter(x => x.group === r.group).sort((a, b) => a.seat - b.seat) : [r]);
const teams = () => records.filter((r, i) => !r.group || records.findIndex(x => x.group === r.group) === i).map(teamOf);
// A team speaks through its most pressing job.
const RANK = ['Needs you', 'Asking', 'Working', 'Queued', 'Paused', 'Failed', 'To merge', 'Done', 'Stopped'];
const faceOf = jobs => jobs.reduce((a, r) => (RANK.indexOf(stateName(r)) < RANK.indexOf(stateName(a)) ? r : a));
// A session's jobs follow one another, oldest first: an earlier answer or failure gives way to what came later.
const headOf = jobs => faceOf(jobs.filter((r, i) => i === jobs.length - 1 || isLive(r) || unmerged(r)));
// One approval covers a team, so it is asked once.
const asksOf = jobs => [...jobs.filter(r => needsUser(r) && r.approval !== 'pending'), ...jobs.filter(r => r.approval === 'pending').slice(0, 1)];

// A job that comes after another, and what it is waiting for or was given.
const earlierOf = r => records.filter(x => r.after.includes(x.id));
const earlierName = earlier => earlier.map(x => `${accountFor(x.to).name}'s ${KINDS[x.kind].toLowerCase()}`).join(' and ');
const deferred = r => r.state === 'queued' && r.notBefore > Date.now();
const startsAt = r => `${fmt.weekday(r.notBefore)} ${stamp(r.notBefore)}`;
const blocked = r => r.state === 'queued' && !r.startedAt && (earlierOf(r).length > 0 || deferred(r));
// The verdict a review gave on a job's changes: the first line of its answer, when it starts with "Verdict:".
const verdictOn = r => {
  const review = records.find(x => x.kind === 'review' && x.state === 'done' && x.after.includes(r.id));
  const verdict = /^Verdict:\s*(.+)/i.exec(review?.result || '')?.[1];
  return verdict ? ` · ${esc(accountFor(review.to).name)}'s review: ${esc(verdict)}` : '';
};
const testsOn = r => (r.tests ? ` · Tests ${r.tests.ok ? 'passed' : 'failed'}${r.tests.fixes ? ` after ${r.tests.fixes} fix${r.tests.fixes === 1 ? '' : 'es'}` : ''}` : '');
// A job waiting for the user's permission is not at work, so it has no dots and its delegate doesn't move.
const busy = r => r.state === 'working' || (r.state === 'queued' && !blocked(r) && r.approval !== 'pending');

// The delegates of a team, shoulder to shoulder where one delegate would stand.
const crowd = (jobs, size) => `<span class="dg-crowd"><span>${jobs.map(r => `<span class="dg-mate${busy(r) ? ' working' : ''}">${mascotSVG(accountFor(r.to), size)}</span>`).join('')}</span><b>${jobs.length} jobs</b></span>`;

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

// A message as markup plus the pictures it carries: the files its own "Saved:" list names (a later run lists the folder again,
// so an earlier message keeps only the pictures that existed then), and lines that are only an image path or `![](path)`.
const SAVED = /\n*Saved:\n([\s\S]*)$/;
const isPicture = file => WORK.test(file) && IMAGE.test(file);

function content(m, r) {
  const saved = m.type === 'result' && r.files?.length ? SAVED.exec(m.text) : null;
  const images = saved ? saved[1].split('\n').map(line => line.trim()).filter(isPicture) : [];
  const kept = [];
  for (const line of saved ? m.text.slice(0, saved.index).split('\n') : m.text.split('\n')) {
    const hit = line.match(IMAGE_LINE);
    const file = hit && (hit[1] || hit[2]);
    if (file && isPicture(file)) images.push(file); else kept.push(line);
  }
  return { html: markdown(kept.join('\n')), images: [...new Set(images)] };
}

const allImages = r => [...new Set(r.thread.flatMap(m => (SIDE[m.from] && m.type !== 'note' ? content(m, r).images : [])))];

function picture(file) {
  const url = imageUrl(file);
  if (url === null) return `<button class="dg-fig missing" data-file="${esc(file)}">${ICONS.file}<span>${esc(basename(file))}</span></button>`;
  if (!url) return '<span class="dg-fig loading"></span>';
  return `<button class="dg-fig" data-zoom="${esc(file)}" aria-label="View ${esc(basename(file))}"><img src="${url}" alt="${esc(basename(file))}"><span>${esc(basename(file))}</span></button>`;
}

function jobCard(jobs) {
  const session = jobs.length > 1 && jobs.every(job => channelKey(job) === channelKey(jobs[0]));
  const team = jobs.length > 1 && !session;
  const r = session ? headOf(jobs) : faceOf(jobs);
  const sum = jobs.reduce((n, job) => n + job.tokens, 0);
  const sub = team ? esc([...new Set(jobs.map(job => accountFor(job.to).name))].join(', ')) : r.state === 'done' && r.report?.summary ? esc(r.report.summary) : deferred(r) ? `Waits for a limit to reset, starts ${startsAt(r)}` : modelLine(r);
  return `<div class="dg-job ${toneOf(r)}" data-open="${esc(team ? r.group : jobs[0].id)}" role="link" tabindex="0" style="${colours(r)}">`
    + `<div class="dg-job-top">${status(r)}<span class="dg-kind">${session ? fmt.count(jobs.length, 'job') : team ? 'Team' : kindOf(r)}</span></div>`
    + `<div class="dg-relay ${r.state}">${person(accountFor(r.from.agent), 44)}${track(r)}${team ? crowd(jobs, 40) : person(accountFor(r.to), 44, { working: busy(r) })}</div>`
    + `<div class="dg-job-body"><b>${esc(jobs[0].title)}</b><span>${sub}</span></div>`
    + `<div class="dg-job-foot"><span>${jobs.some(isLive) ? elapsed(jobs) : fmt.ago(Math.max(...jobs.map(lastSeen)))}</span><span>${sum ? fmt.tokens(sum) : '–'} tokens</span></div></div>`;
}

// The delegate's question for the person: the choices it offered, or their own words. The detail page already shows the
// question in its thread, so there the card is only the way to answer.
function approvalCard(r, answerOnly) {
  const writers = teamOf(r).filter(x => x.approval === 'pending');
  const unique = list => [...new Set(list)];
  const asker = esc(accountFor(r.from.agent).name);
  const delegates = unique(writers.map(x => esc(accountFor(x.to).name))).join(' and ');
  const folders = unique(writers.map(x => x.folder)).map(folder => `<code title="${esc(folder)}">${esc(basename(folder))}</code>`).join(' and ');
  return `<div class="dg-ask" data-ask="${esc(r.id)}">${answerOnly ? '' : `<div class="dg-ask-head" data-open="${esc(r.id)}" role="link" tabindex="0">${pair(r)}<span><b>${esc(writers.map(x => x.title).join(' · '))}</b><small>${asker} wants permission</small></span></div>`}`
    + `<p>${asker} wants ${delegates} to change files in ${folders}. ${writers.length > 1 ? 'Each job' : 'It'} works in a separate copy on its own branch, Ultron runs the project's tests there, and nothing in your files changes until you merge it.</p>`
    + `<div class="dg-choices">${button('Allow once', { kind: 'primary', attrs: 'data-approve="once"' })}${r.continues ? '' : button('Always allow', { attrs: 'data-approve="always"' })}${button('Deny', { kind: 'danger', attrs: 'data-approve="deny"' })}</div></div>`;
}

function askCard(r, answerOnly = false) {
  const choices = r.question.options.map(o => button(o, { kind: 'sm', attrs: `data-reply="${esc(o)}"` })).join('');
  return `<div class="dg-ask" data-ask="${esc(r.id)}">`
    + `${answerOnly ? `<small class="dg-reply-label">Reply to ${esc(accountFor(r.to).name)}</small>` : `<div class="dg-ask-head" data-open="${esc(r.id)}" role="link" tabindex="0">${pair(r)}<span><b>${esc(r.title)}</b><small>${esc(accountFor(r.to).name)} asks</small></span></div><p class="dg-quote">${esc(r.question.text)}</p>`}`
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
    [n(r => r.state === 'working'), 'work', c => `${c} working`], [teams().flatMap(asksOf).length, 'ask', c => `${c} ${c === 1 ? 'needs' : 'need'} you`],
    [n(r => unmerged(r) && finished(r)), 'ok', c => `${c} to merge`], [n(r => r.state === 'queued'), 'idle', c => `${c} queued`], [n(r => r.state === 'held'), 'idle', c => `${c} paused`],
  ].filter(([count]) => count);
  return parts.length ? parts.map(([count, tone, say]) => `<span class="dg-tone ${tone}"><i></i>${say(count)}</span>`).join('') : '<span>Nothing running right now</span>';
}

function emptyState() {
  const [one, two] = app.config.accounts.slice(0, 2).map(a => ({ ...a, mascot: { ...a.mascot, eyes: 'sleepy' } }));
  const sleepers = one ? `<div class="dg-sleep">${mascotSVG(one, 56)}<span class="dg-zz">z</span><span class="dg-flat"></span>${two ? mascotSVG(two, 56) : ''}</div>` : '';
  return `<div class="dg-empty">${sleepers}<b>${view === 'active' ? 'All quiet' : 'No history yet'}</b>`
    + `${view === 'active' ? howTo : '<span>Jobs move here after half an hour without activity.</span>'}</div>`;
}

function showHelp() {
  const flow = steps => `<div class="dg-help-seen"><small>Example</small>${steps.map(([label, tone]) => `<span class="dg-status ${tone}"><i></i>${esc(label)}</span>`).join(ICONS.arrow)}</div>`;
  const card = ({ name, tag, text, say, flow: steps }) => `<div class="dg-help-item"><div class="dg-help-top"><b>${esc(name)}</b>${tag ? `<span class="dg-status ${tag[1]}"><i></i>${esc(tag[0])}</span>` : ''}</div>`
    + `<p>${esc(text)}</p><q>${esc(say)}</q>${steps ? flow(steps) : ''}</div>`;
  const rows = (list, tag = 'ul') => `<${tag} class="dg-help-rows">${list.map(([name, text]) => `<li><b>${esc(name)}</b><span>${esc(text)}</span></li>`).join('')}</${tag}>`;
  const part = (title, body) => `<section><h3>${esc(title)}</h3>${body}</section>`;
  openDrawer(`<div class="dg-help"><p class="dg-help-lead">One AI hands a job to another. Just ask in a chat.</p>`
    + part('How it works', rows(HOW_IT_WORKS, 'ol'))
    + part('Kinds of job', JOB_TYPES.map(card).join(''))
    + part('Make it better', EXTRAS.map(card).join(''))
    + part('You stay in charge', rows(CONTROLS))
    + part('Words you will see', rows(WORDS))
    + '</div>', { title: 'How Delegation works' });
}

const byStart = (a, b) => a.createdAt - b.createdAt;

// Jobs that share a delegate session get one board card, oldest first. The rest stay a team or a job on its own.
function boardRows(sessions) {
  const shared = r => sessions.get(channelKey(r)).length > 1;
  const rows = Map.groupBy(records, r => (shared(r) ? channelKey(r) : r.group || r.id));
  return [...rows.values()].map(jobs => jobs.sort(shared(jobs[0]) ? byStart : (a, b) => a.seat - b.seat));
}
const chatNames = jobs => {
  const names = [...new Set([jobs[0].from.agent, ...jobs.map(r => r.to)])].map(id => accountFor(id).name);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
};

function chatRows(rows) {
  if (!rows.length) return '<p class="dg-empty-note">A delegate session with more than one job shows here as one conversation.</p>';
  return `<div class="dg-chats">${rows.map(jobs => `<button class="dg-chat-row" data-open="${esc(jobs[0].id)}"><span class="dg-tone ${toneOf(headOf(jobs))}"><i></i></span>`
    + `<b>${esc(chatNames(jobs))}</b><span>${fmt.count(jobs.length, 'job')} · ${fmt.count(jobs.reduce((n, r) => n + r.thread.length, 0), 'message')}</span>`
    + `<small>${fmt.ago(Math.max(...jobs.map(lastSeen)))}</small></button>`).join('')}</div>`;
}

function listPage() {
  const sessions = Map.groupBy(records, channelKey);
  const all = boardRows(sessions);
  const active = all.filter(jobs => jobs.some(isActive));
  const chats = [...sessions.values()].filter(jobs => jobs.length > 1).map(jobs => jobs.sort(byStart))
    .sort((a, b) => Math.max(...b.map(lastSeen)) - Math.max(...a.map(lastSeen)));
  // A job that needs you is shown once, in the Needs you strip, whose card opens it.
  const rows = view === 'chats' ? chats : view === 'active' ? active.filter(jobs => !jobs.every(needsUser)) : all.filter(jobs => !jobs.some(isActive));
  const paged = paginate(rows, page, PAGE_SIZE);
  const asking = teams().flatMap(asksOf);
  const views = options([['active', active.length ? `Active · ${active.length}` : 'Active'], ['history', 'History'], ['chats', 'Conversations']]);
  const group = (label, rows) => (rows.length ? `<div class="dg-group">${label}<span>${rows.length}</span></div>${grid(rows)}` : '');
  const board = view === 'active' ? group('Running', paged.rows.filter(jobs => jobs.some(isLive))) + group('Recently finished', paged.rows.filter(jobs => !jobs.some(isLive))) : grid(paged.rows);
  const about = { active: summary, history: () => '<span>Everything that has been quiet for half an hour</span>', chats: () => '<span>Every job of a delegate session in one conversation</span>' }[view]();
  return `<div class="page-head"><div>${HEADING}<p class="dg-summary">${about}</p></div>${segmented('dgview', views, view)}</div>`
    + (asking.length ? `<div class="dg-needs"><span class="dg-label">Needs you</span>${asking.map(r => card(r)).join('')}</div>` : '')
    + (view === 'chats' ? chatRows(paged.rows) : paged.rows.length ? board : asking.length ? '' : emptyState()) + pager('dg', paged);
}

const grid = rows => `<div class="dg-grid">${rows.map(jobCard).join('')}</div>`;

const SIDE = { caller: 'l', user: 'l', delegate: 'r' };
const dots = '<span class="dg-typing"><i></i><i></i><i></i></span>';
const LONG_CHARS = 1100;
const LONG_LINES = 18;

// A chat: the asker (or you, when you answer) on the left, the delegate on the right, each in its account's colour. In a
// conversation of several jobs, `labelled` says which one a message belongs to.
function message(m, r, i, labelled = false) {
  const side = SIDE[m.from];
  const at = `dg-m-${r.id}-${i}`;
  if (!side || m.type === 'note') return m.text.includes('\n') ? `<div class="dg-note rich" id="${at}">${markdown(m.text)}</div>` : `<div class="dg-note" id="${at}">${esc(m.text)}</div>`;
  const account = m.from === 'delegate' ? accountFor(r.to) : accountFor(r.from.agent);
  const you = m.from === 'user';
  const face = you ? '<span class="dg-you">You</span>' : `<span class="dg-face">${mascotSVG(account, 28)}</span>`;
  const { html, images } = content(m, r);
  const key = `${r.id}:${i}`;
  const long = m.text.length > LONG_CHARS || m.text.split('\n').length > LONG_LINES;
  const open = expanded.has(key);
  return `<div class="dg-msg ${side}${you ? ' you' : ''}" id="${at}" style="--acc:${colorHex(account.color)}">${face}`
    + `<div class="dg-bub"><small><b>${esc(you ? 'You' : account.name)}</b><span>${stamp(m.t)}</span>`
    + `${labelled ? `<span class="dg-tag">${esc(kindOf(r))}</span>` : ''}`
    + `<button class="dg-mcopy" data-msg-copy="${i}" data-job="${esc(r.id)}" aria-label="Copy message" data-tip="Copy">${ICONS.copy}</button></small>`
    + `${html ? `<div class="dg-rich${long ? ' clip' : ''}${open ? ' open' : ''}">${html}</div>` : ''}`
    + `${long ? `<button class="dg-more" data-more="${esc(key)}">${open ? 'Show less' : 'Show more'}</button>` : ''}`
    + `${images.length ? `<div class="dg-gallery${images.length === 1 ? ' one' : ''}">${images.map(picture).join('')}</div>` : ''}</div></div>`;
}

const typing = (account, side) => `<div class="dg-msg ${side}" style="--acc:${colorHex(account.color)}"><span class="dg-face">${mascotSVG(account, 28)}</span><div class="dg-bub">${dots}</div></div>`;

// The delegate session a job belongs to. One that has not started yet, such as a continuation awaiting approval, belongs to
// the session it will carry on in.
const channelKey = r => {
  if (r.sessionId) return `${r.to}:${r.sessionId}`;
  const source = !r.fresh && !r.parallel && records.find(job => job.sessionId && job.to === r.to
    && (job.id === r.continues || (r.askerSession && job.askerSession === r.askerSession && r.after.includes(job.id))));
  return source ? `${source.to}:${source.sessionId}` : r.id;
};
const channelOf = r => records.filter(x => channelKey(x) === channelKey(r)).sort(byStart);

// The newest finished plan, until a later job implements it.
function implementButton(jobs) {
  const plan = jobs.findLast(r => r.kind === 'plan' && r.state === 'done' && r.sessionId);
  const applied = plan && jobs.slice(jobs.indexOf(plan) + 1)
    .some(r => r.kind === 'implement' && !['failed', 'stopped'].includes(r.state) && r.merged !== 'discarded');
  return plan && !applied ? button('Implement this plan', { kind: 'primary sm', attrs: `data-implement="${esc(plan.id)}"` }) : '';
}

// Icons on the back button's row, at the right: pause (or resume) and stop. A job that is asking something can only be stopped.
function liveControls(r) {
  if (!isLive(r)) return '';
  const id = esc(r.id);
  const pause = r.state === 'held' ? iconButton(`data-resume="${id}"`, ICONS.play, 'Resume')
    : r.state === 'queued' || r.state === 'working' ? iconButton(`data-pause="${id}"`, ICONS.pause, 'Pause') : '';
  return `${pause}${iconButton(`data-stop="${id}"`, ICONS.stop, 'Stop')}`;
}

// What a finished job left behind: a branch to merge or discard, or the images it made.
const outcomeCard = (icon, title, detail, actions = '') => `<div class="dg-outcome"><span class="dg-ico">${icon}</span><div><b>${title}</b><span>${detail}</span></div>${actions ? `<div class="dg-actions">${actions}</div>` : ''}</div>`;

function outcome(r, of = '') {
  if (r.worktree && finished(r) && r.merged) return outcomeCard(r.merged === 'merged' ? ICONS.check : ICONS.close, r.merged === 'merged' ? 'Merged' : 'Discarded', `${of}${esc(r.branch)}`);
  if (r.worktree && finished(r)) {
    return outcomeCard(ICONS.branch, esc(r.changes || 'Unfinished work'), `${of}${esc(r.branch)} into ${esc(r.target)}, in its own copy until you merge${testsOn(r)}${verdictOn(r)}`,
      `${r.commit ? button('Merge', { kind: 'primary', attrs: `data-merge="${esc(r.id)}"` }) : ''}${button('Discard', { kind: 'danger', attrs: `data-discard="${esc(r.id)}"` })}`);
  }
  if (r.files?.length) {
    return outcomeCard(ICONS.folder, `${fmt.count(r.files.length, 'image')} saved`, `${of}${r.files.map(f => esc(basename(f))).join(', ')}`,
      button('Open folder', { icon: ICONS.folder, attrs: `data-folder="${esc(r.workdir)}"` }));
  }
  return '';
}

// What the delegate said about its own answer: a sentence, how sure it was, the files it named and what it could not check.
function reportCard({ report }) {
  const { summary, confidence, files = [], open = [] } = report || {};
  const detail = [confidence && `${confidence} confidence`, files.length && `Files: ${files.map(esc).join(', ')}`, open.length && `Not checked: ${open.map(esc).join('; ')}`].filter(Boolean).join(' · ');
  return summary || detail ? outcomeCard(ICONS.info, esc(summary || 'Result'), detail) : '';
}

// The messages of one or more jobs in the order they were sent, each with its job and its place in that job's thread.
const entriesOf = jobs => jobs.flatMap(r => r.thread.map((m, i) => [m, r, i])).sort((a, b) => a[0].t - b[0].t);

// Each message is a dot on a timeline; a click jumps to it in the conversation. The room between two dots grows
// with the time between them, and messages sent back to back still keep a gap.
function rail(entries, start, end, bar = '') {
  const room = ms => `<i style="flex-grow:${Math.max(0, ms)}"></i>`;
  let last = start;
  const marks = entries.filter(([m]) => SIDE[m.from] && m.type !== 'note').map(([m, r, i]) => {
    const account = m.from === 'delegate' ? accountFor(r.to) : accountFor(r.from.agent);
    const before = room(m.t - last);
    last = m.t;
    const label = `${m.from === 'user' ? 'You' : account.name} · ${stamp(m.t)}`;
    return `${before}<button class="dg-dot${m.from === 'user' ? ' you' : ''}" data-jump="${i}" data-job="${esc(r.id)}" style="--c:${colorHex(account.color)}" aria-label="Jump to message: ${esc(label)}" data-tip="${tip(label)}"></button>`;
  });
  return `<span class="dg-rule">${bar}${marks.join('')}${room(end - last)}</span>`;
}

// The stretch a job was running, drawn behind its dots on the team's shared clock.
function runBar(r, start, end) {
  const from = r.startedAt || r.createdAt;
  const left = ((from - start) / (end - start)) * 100;
  return `<span class="dg-run ${toneOf(r)}${r.parallel ? ' parallel' : ''}" style="left:${left}%;width:${((endOf(r) - from) / (end - start)) * 100}%;--c:${colorHex(accountFor(r.to).color)}"></span>`;
}

const axis = (start, end, live) => `<span class="dg-axis"><span>${stamp(start)}</span><em>Messages, click a dot to jump</em><span>${live ? 'now' : stamp(end)}</span></span>`;
const endOf = r => r.endedAt || Date.now();
const timeline = (entries, start, end, live) => `<div class="dg-timeline">${rail(entries, start, end)}${axis(start, end, live)}</div>`;

// A team's timeline has a row for each delegate, all on the same clock.
function lanes(jobs) {
  const start = Math.min(...jobs.map(r => r.createdAt));
  const end = Math.max(...jobs.map(endOf));
  // One delegate's jobs sit together, its main session first and parallel ones after.
  const delegates = [...new Set(jobs.map(r => r.to))];
  const ordered = [...jobs].sort((a, b) => delegates.indexOf(a.to) - delegates.indexOf(b.to) || a.parallel - b.parallel);
  const rows = ordered.map(r => `<div class="dg-lane"><button class="dg-lane-who" data-open="${esc(r.id)}">${avatar(r.to)}<span><b>${esc(accountFor(r.to).name)}</b>`
    + `<small>${kindOf(r)}${earlierOf(r).length ? ` · after the ${earlierOf(r).map(x => KINDS[x.kind].toLowerCase()).join(' and ')}` : ''}</small></span></button>${rail(entriesOf([r]), start, end, runBar(r, start, end))}</div>`);
  return `<div class="dg-timeline lanes">${rows.join('')}${axis(start, end, jobs.some(isLive))}</div>`;
}

const fact = (label, value, sub = '') => `<div><span>${label}</span><b>${value}</b>${sub ? `<small>${sub}</small>` : ''}</div>`;

function tokensFact(r, from, to) {
  const sum = total(r);
  const bar = sum ? `<span class="dg-split"><i style="width:${(r.askerTokens / sum) * 100}%;--c:${colorHex(from.color)}"></i><i style="width:${(r.tokens / sum) * 100}%;--c:${colorHex(to.color)}"></i></span>`
    + `<span class="dg-legend"><span><i style="--c:${colorHex(from.color)}"></i>${esc(from.name)} ${r.askerTokens ? fmt.tokens(r.askerTokens) : '–'}</span><span><i style="--c:${colorHex(to.color)}"></i>${esc(to.name)} ${used(r)}</span></span>` : '';
  return `<div class="wide"><span>Tokens, who spent what</span><b>${sum ? fmt.tokens(sum) : '–'}</b>${bar}</div>`;
}

// A team on a page of its own: who is doing what and when, then each job's card.
function teamPage(jobs) {
  const r = faceOf(jobs);
  const from = accountFor(r.from.agent);
  return `<div class="dg-bar"><button class="dg-back" data-back>${ICONS.arrow}Delegation</button><div class="dg-ctl">${implementButton(jobs)}</div></div>`
    + `<section class="dg-hero ${r.state}" style="${colours(r)}"><div class="dg-hero-main">`
    + `<div class="dg-hero-tags">${status(r)}<span class="dg-kind">Team</span></div>`
    + `<h1>${esc(jobs[0].title)}</h1><p class="dg-sub">Started ${stamp(jobs[0].createdAt)}</p></div>`
    + `<div class="dg-relay big ${r.state}">${person(from, 80, { detail: 'Delegator' })}${track(r)}${crowd(jobs, 56)}</div>`
    + `${lanes(jobs)}</section>`
    + asksOf(jobs).map(job => card(job)).join('')
    + jobs.map(job => outcome(job, `${esc(job.title)} · `)).join('')
    + `<div class="dg-group">Jobs<span>${jobs.length}</span></div>${grid(jobs.map(job => [job]))}`;
}

const imagesOf = jobs => [...new Set(jobs.flatMap(allImages))];

// A delegate session on a page of its own, whether it has had one job or several: a compact header with both accounts and
// the timeline, then everything that was said, a page at a time. The pages are counted back from the newest message, so the
// one that opens is full.
function detailPage(jobs) {
  const first = jobs[0];
  const r = headOf(jobs);
  const several = jobs.length > 1;
  const from = accountFor(first.from.agent);
  const to = accountFor(r.to);
  const sessionId = jobs.findLast(job => job.sessionId)?.sessionId;
  const session = sessionId ? `<button class="dg-copy" data-copy="${esc(sessionId)}" aria-label="Copy session id">${esc(sessionId.slice(0, 8))}${ICONS.copy}</button>` : '–';
  const picked = first.picked ? ` · picked automatically, ${esc(first.picked)}` : '';
  const waits = earlierOf(r).filter(job => !jobs.includes(job));
  const after = (waits.length ? ` · ${blocked(r) ? 'waiting for' : 'after'} ${esc(earlierName(waits))}` : '') + (deferred(r) ? ` · waits for a limit to reset, starts ${startsAt(r)}` : '');
  const team = !several && teamOf(first).length > 1;
  const live = jobs.some(isLive);
  const ended = Math.max(...jobs.map(job => job.endedAt || job.createdAt));
  const sum = key => jobs.reduce((n, job) => n + job[key], 0);
  const images = imagesOf(jobs).length;

  const entries = entriesOf(jobs);
  chatTotal = entries.length;
  const end = chatEnd ?? chatTotal;
  const shown = { from: Math.max(0, end - CHAT_SIZE), to: end, total: chatTotal };
  const stretch = entries.slice(shown.from, end);
  let day = '';
  const rows = stretch.map(([m, job, i]) => {
    const today = fmt.dm(m.t);
    const divider = !several || today === day ? '' : `<div class="dg-day">${fmt.weekday(m.t)} ${today}</div>`;
    day = today;
    const failure = job.state === 'failed' && i === job.thread.length - 1 ? `<div class="dg-note fail">${ICONS.close}<span>${esc(job.error || 'It did not finish.')}</span></div>` : '';
    return divider + message(m, job, i, several) + failure;
  });
  const thinking = busy(r) ? typing(to, 'r')
    : r.state === 'waiting' && r.question?.for === 'delegator' ? typing(from, 'l') : '';
  const asks = [...Map.groupBy(jobs.filter(needsUser), job => job.group || job.id).values()].flatMap(asksOf)
    .map(job => `<div class="dg-reply">${card(job, true)}</div>`).join('');
  // The timeline covers the messages shown, so every dot has its message on the page.
  const start = shown.from ? stretch[0][0].t : first.createdAt;
  const until = chatEnd === null ? Math.max(...jobs.map(endOf)) : stretch.at(-1)[0].t;

  return `<div class="dg-bar"><button class="dg-back" data-back="${team ? esc(first.group) : ''}">${ICONS.arrow}${team ? 'Team' : 'Delegation'}</button>`
    + `<div class="dg-ctl">${implementButton(jobs)}${liveControls(r)}</div></div>`
    + `<section class="dg-hero ${r.state}" style="${colours(r)}"><div class="dg-hero-main">`
    + `<div class="dg-hero-tags">${status(r)}<span class="dg-kind">${several ? fmt.count(jobs.length, 'job') : `${kindOf(r)}${r.cached ? ' · saved map' : ''}`}</span></div>`
    + `<h1>${esc(first.title)}</h1><p class="dg-sub">Started ${stamp(first.createdAt)}${after}${picked}</p>`
    + `</div>`
    + `<div class="dg-relay big ${r.state}">${person(from, 80, { side: 'from', detail: r.askerModel || 'Delegator' })}${track(r)}`
    + `${person(to, 80, { side: 'to', working: r.state === 'working', detail: `${r.model || 'Default model'}${r.effort ? ` · ${r.effort}` : ''}` })}</div>`
    + `${timeline(stretch, start, until, chatEnd === null && live)}</section>`
    + `<div class="dg-facts">${fact('Time', elapsed(jobs), `${stamp(first.createdAt)} to ${live ? 'now' : stamp(ended)}`)}${tokensFact({ tokens: sum('tokens'), askerTokens: sum('askerTokens') }, from, to)}`
    + `${fact('Folder', `<button class="dg-copy" data-folder="${esc(r.folder)}" data-tip="${tip(r.folder)}">${ICONS.folder}<span>${esc(basename(r.folder))}</span></button>`, esc(r.folder))}${fact('Session', session, `${esc(to.name)}'s ${r.parallel ? 'parallel ' : ''}session`)}</div>`
    + jobs.map(job => outcome(job, several ? `${esc(job.title)} · ` : '')).join('')
    + reportCard(jobs.findLast(job => job.report) || r)
    + `<section class="dg-chat"><header><b>Conversation</b><span>${fmt.count(entries.length, 'message')}${images ? ` · ${fmt.count(images, 'image')}` : ''}</span></header>`
    + `${pager('chat', shown)}<div class="dg-thread">${rows.join('')}${chatEnd === null ? thinking + asks : ''}</div>${pager('chat', shown)}</section>`;
}

// Opens a job's conversation on the page that holds one of its messages, and marks it.
function jumpTo(id, i) {
  const job = records.find(r => r.id === id);
  const entries = entriesOf(channelOf(job));
  const newer = entries.length - 1 - entries.findIndex(([, r, n]) => r === job && n === i);
  const end = entries.length - Math.floor(newer / CHAT_SIZE) * CHAT_SIZE;
  openId = id;
  chatEnd = end < entries.length ? end : null;
  draw();
  const target = $(`#dg-m-${id}-${i}`, root);
  target.scrollIntoView({ block: 'center', behavior: 'smooth' });
  target.classList.add('flash');
  setTimeout(() => target.classList.remove('flash'), 1400);
}

function draw() {
  if (!root) return;
  if (!records) {
    root.innerHTML = `<div class="page-head"><div>${HEADING}</div></div><div class="dg-grid">${[0, 1, 2].map(() => skeleton('100%', '210px')).join('')}</div>`;
    return;
  }
  const open = records.find(r => r.id === openId);
  const member = records.find(r => r.group && r.group === openId);
  if (!open && !member) openId = null;
  const html = open ? detailPage(channelOf(open)) : member ? teamPage(teamOf(member)) : listPage();
  keepTyping(root, () => { root.innerHTML = html; });
  if (zoom && modalOpen()) showZoom();
}

export async function load() {
  records = await api.delegations.list();
  if (root.classList.contains('active')) draw();
}

export const render = draw;
export const waiting = () => (records || []).some(needsUser);

const act = (name, id, ...args) => api.delegations[name](id, ...args).then(load, toastError);

function sendReply(askEl, text) {
  if (text.trim()) act('answer', askEl.dataset.ask, text.trim());
}

const show = id => { openId = id; chatEnd = null; draw(); $('#scroller').scrollTop = 0; };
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
  onPage(root, (name, by) => {
    if (name === 'chat') {
      const end = (chatEnd ?? chatTotal) + by * CHAT_SIZE;
      chatEnd = end < chatTotal ? end : null;
      draw();
      $('.dg-chat', root).scrollIntoView();
      return;
    }
    page += by;
    draw();
  });
  on(root, 'click', '[data-help]', showHelp);
  on(root, 'click', '[data-open]', job => show(job.dataset.open));
  on(root, 'keydown', '[data-open]', (job, e) => { if (e.key === 'Enter') show(job.dataset.open); });
  on(root, 'click', '[data-back]', btn => show(btn.dataset.back || null));
  on(root, 'click', '[data-reply]', btn => sendReply(btn.closest('[data-ask]'), btn.dataset.reply));
  on(root, 'click', '[data-reply-send]', btn => { const ask = btn.closest('[data-ask]'); sendReply(ask, ask.querySelector('[data-reply-text]').value); });
  on(root, 'keydown', '[data-reply-text]', (input, e) => { if (e.key === 'Enter') sendReply(input.closest('[data-ask]'), input.value); });
  on(root, 'click', '[data-approve]', btn => act('approve', btn.closest('[data-ask]').dataset.ask, btn.dataset.approve));
  on(root, 'click', '[data-implement]', btn => withSpinner(btn, () => api.delegations.implement(btn.dataset.implement)
    .then(async id => { await load(); show(id); })).catch(toastError));
  on(root, 'click', '[data-merge]', btn => api.delegations.merge(btn.dataset.merge).then(() => { toast('Merged'); return load(); }, toastError));
  on(root, 'click', '[data-folder]', btn => api.openPath(btn.dataset.folder));
  on(root, 'click', '[data-file]', btn => api.openPath(btn.dataset.file));
  on(root, 'click', '[data-job-open]', btn => {
    // A job that has not started has no session yet, so the newest one that has stands for the conversation.
    const jobs = channelOf(records.find(r => r.id === openId));
    const job = jobs.findLast(r => r.sessionId) || jobs[0];
    api.delegations.open(job.id, btn.dataset.jobOpen).then(where => toast(where ? `Opening in ${where}…` : 'Still running in the background'), toastError);
  });
  on(root, 'click', '[data-discard]', btn => confirmFirst('Discard these changes?', "The job's copy and its branch are deleted. This can't be undone.", 'Discard', () => act('discard', btn.dataset.discard)));
  for (const name of ['stop', 'pause', 'resume']) on(root, 'click', `[data-${name}]`, btn => act(name, btn.dataset[name]));
  on(root, 'click', '[data-copy]', btn => copy(btn.dataset.copy, 'Session id copied'));
  on(root, 'click', '[data-msg-copy]', btn => copy(records.find(r => r.id === btn.dataset.job).thread[btn.dataset.msgCopy].text, 'Message copied'));
  on(root, 'click', '[data-copy-code]', btn => copy(btn.closest('.md-code').querySelector('code').textContent, 'Code copied'));
  on(root, 'click', '[data-more]', btn => { const key = btn.dataset.more; if (!expanded.delete(key)) expanded.add(key); draw(); });
  on(root, 'click', '[data-jump]', btn => jumpTo(btn.dataset.job, Number(btn.dataset.jump)));
  on(root, 'click', '[data-zoom]', btn => {
    const files = imagesOf(channelOf(records.find(r => r.id === openId)));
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
