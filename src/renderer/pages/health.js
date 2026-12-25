import { $, esc } from '../lib/dom.js';
import * as fmt from '../lib/format.js';
import { mascotSVG } from '../lib/mascots.js';
import { badge, onPage, pager, paginate } from '../lib/ui.js';
import { api, accountById } from '../lib/state.js';

// What a logged event means to the person reading it; anything else shows its own name.
const EVENTS = {
  'plan.check': 'Plan check', 'hub.tool': 'Memory or messages', 'hook.context': 'Memory at session start', 'curator.run': 'Memory tidying',
  'curator.skip': 'Memory tidying', 'sync.upload': 'Device sharing', 'agents.connect': 'Connecting agents', 'update.check': 'Update check',
  'update.error': 'Update', 'live.update': 'Live view', 'forecast.alerts': 'Limit warnings', 'window.error': 'Ultron window',
  'accounts:open': 'Opening an account', 'accounts:signIn': 'Sign in', 'handoff:continue': 'Continue on another account',
};

const SKILLS_SHOWN = 6;

let root;
let report;
// Which page of its skills each account's card is on.
const skillPage = {};

const line = (label, value, detail = '') => `<div class="mrow"><div class="x">${esc(label)}${detail ? `<div class="src">${esc(detail)}</div>` : ''}</div>${value}</div>`;
const state = (ok, yes, no) => badge(ok ? yes : no, { tone: ok ? 'good' : 'warn' });
const plain = text => `<span class="muted">${esc(text)}</span>`;

const problemRows = problems => problems.map(p => line(`${EVENTS[p.event] || p.event}${p.count > 1 ? ` ×${p.count}` : ''}`, plain(fmt.ago(p.t)), p.error)).join('');

function setupRows(setup) {
  if (!setup) return line('Setup', badge('CLI not set up yet', { tone: 'muted' }));
  if (setup.error) return line('Setup', badge("Can't read its settings", { tone: 'danger' }), setup.error);
  return line('Ultron hub', state(setup.hub, 'Connected', 'Missing'))
    + line('Skills', badge(`${setup.skills} of ${setup.total}`, { tone: setup.skills === setup.total ? 'good' : 'warn' }))
    + line('Skill instruction', state(setup.instruction, 'Added', 'Missing'));
}

// Newest first, without a plugin's prefix; hovering shows the full name.
function skillRows(id, skills) {
  const used = Object.entries(skills).sort((a, b) => b[1] - a[1]);
  if (!used.length) return line('Skills last used', plain('Not seen yet'));
  const shown = paginate(used, skillPage[id] || 0, SKILLS_SHOWN);
  const items = shown.rows.map(([name, t]) => `<li title="${esc(name)}"><span>${esc(name.replace(/^.*:/, ''))}</span><span>${esc(fmt.ago(t))}</span></li>`);
  return `<div class="mrow"><div class="x"><div class="skill-head">Skills last used${pager(id, shown)}</div><ul class="skill-use${shown.pages > 1 ? ' paged' : ''}">${items.join('')}</ul></div></div>`;
}

function card(entry) {
  const account = accountById(entry.id);
  const { setup, problems } = entry;
  const ready = setup && !setup.error && setup.hub && setup.instruction && setup.skills === setup.total && !problems.length;
  return `<div class="card"><div class="mh">${mascotSVG(account, 22)}<b>${esc(account.name)}</b><span class="spacer"></span>${entry.signedIn ? state(ready, 'Healthy', 'Check') : badge('Signed out', { tone: 'warn' })}</div>`
    + setupRows(setup)
    + line('Memory last used', plain(entry.memoryAt ? fmt.ago(entry.memoryAt) : 'Not this week'))
    + skillRows(entry.id, entry.skills)
    + `${problemRows(problems)}</div>`;
}

function draw() {
  const grid = $('#healthGrid', root);
  if (!grid) return;
  grid.innerHTML = report.accounts.map(card).join('')
    + (report.problems.length ? `<div class="card"><div class="mh"><span class="cap">Other problems this week</span></div>${problemRows(report.problems)}</div>` : '');
}

export async function refresh() {
  report = await api.health();
  draw();
}

export function load(el) {
  root = el;
  root.innerHTML = '<div class="health-grid" id="healthGrid"></div>';
  return refresh();
}

export function mount(el) {
  onPage(el, (id, step) => { skillPage[id] = (skillPage[id] || 0) + step; draw(); });
}
