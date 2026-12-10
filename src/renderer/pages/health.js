import { $, esc } from '../lib/dom.js';
import * as fmt from '../lib/format.js';
import { mascotSVG } from '../lib/mascots.js';
import { badge } from '../lib/ui.js';
import { api, accountById } from '../lib/state.js';

// What a logged event means to the person reading it; anything else shows its own name.
const EVENTS = {
  'plan.check': 'Plan check', 'hub.tool': 'Memory or messages', 'hook.context': 'Memory at session start', 'curator.run': 'Memory tidying',
  'curator.skip': 'Memory tidying', 'sync.upload': 'Device sharing', 'agents.connect': 'Connecting agents', 'update.check': 'Update check',
  'update.error': 'Update', 'live.update': 'Live view', 'forecast.alerts': 'Limit warnings', 'window.error': 'Ultron window',
  'accounts:open': 'Opening an account', 'accounts:signIn': 'Sign in', 'handoff:continue': 'Continue on another account',
};

let root;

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

function card(entry) {
  const account = accountById(entry.id);
  const { setup, problems } = entry;
  const ready = setup && !setup.error && setup.hub && setup.instruction && setup.skills === setup.total && !problems.length;
  const used = Object.entries(entry.skills).sort((a, b) => b[1] - a[1]);
  return `<div class="card"><div class="mh">${mascotSVG(account, 22)}<b>${esc(account.name)}</b><span class="spacer"></span>${state(ready, 'Healthy', 'Check')}</div>`
    + setupRows(setup)
    + line('Memory last used', plain(entry.memoryAt ? fmt.ago(entry.memoryAt) : 'Not this week'))
    + line('Skills last used', plain(used.length ? fmt.ago(used[0][1]) : 'Not seen yet'), used.map(([name, t]) => `${name} ${fmt.ago(t).toLowerCase()}`).join(' · '))
    + `${problemRows(problems)}</div>`;
}

export async function refresh() {
  const data = await api.health();
  const grid = $('#healthGrid', root);
  if (!grid) return;
  grid.innerHTML = data.accounts.map(card).join('')
    + (data.problems.length ? `<div class="card"><div class="mh"><span class="cap">Other problems this week</span></div>${problemRows(data.problems)}</div>` : '');
}

export function load(el) {
  root = el;
  root.innerHTML = '<div class="health-grid" id="healthGrid"></div>';
  return refresh();
}
