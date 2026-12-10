import { $, esc, on } from '../lib/dom.js';
import * as fmt from '../lib/format.js';
import { share } from '../lib/forecast.js';
import { windowName } from '../lib/limits.js';
import { colorHex, mascotSVG } from '../lib/mascots.js';
import { button, iconButton, openModal, toast, ICONS } from '../lib/ui.js';
import { api, state, accountById, toastError } from '../lib/state.js';

const IDEAS = {
  tests: ['Add tests', 'Find the most important behaviour in this project that has no test, add tests for it, run them and fix what they show.'],
  bugs: ['Hunt bugs', 'Review this project for real bugs. Fix the ones you can confirm, each with a test.'],
  docs: ['Update docs', 'Bring the README and other docs in line with what the code does today.'],
  tidy: ['Tidy up', 'Remove dead code and duplication without changing behaviour, then run the tests.'],
};
const SHOWN = 3;
const picked = new Map();
const ideaFor = (account, project) => picked.get(`${account}|${project}`) || 'tests';

function row(entry, { name, advice }) {
  const { minutes } = entry.expiring;
  const cost = advice.cost[minutes];
  const chosen = ideaFor(entry.id, name);
  const chips = Object.entries(IDEAS).map(([id, [label]]) => `<button class="fc-idea" data-idea="${id}" aria-pressed="${id === chosen}">${label}</button>`).join('');
  return `<div class="fc-useup-row" data-job="${esc(entry.id)}" data-project="${esc(name)}">
    <div class="fc-useup-name"><b>${esc(name)}</b><small>${cost === undefined ? 'Cost not known yet' : `About ${share(cost)} of its ${windowName(minutes).toLowerCase()} limit`}</small></div>
    <div class="fc-ideas">${chips}<button class="fc-idea" data-own>Own idea</button></div>
    ${iconButton('data-copy', ICONS.copy, 'Copy prompt')}${button('Start', { kind: 'sm', attrs: 'data-start' })}</div>`;
}

// Accounts with room about to expire, soonest first, take turns picking the recent projects that should finish in what
// each has left. A project goes to one account only, so two agents are never started in the same folder.
function picks() {
  const cards = state.forecast.accounts.filter(e => e.expiring && accountById(e.id) && !state.overview[e.id]?.limits?.paused)
    .sort((a, b) => a.expiring.resetsAt - b.expiring.resetsAt).map(entry => ({ entry, projects: [] }));
  const recent = [...state.forecast.projects].sort((a, b) => b.lastActive - a.lastActive);
  const taken = new Set();
  for (let turn = 0; turn < SHOWN; turn++) {
    for (const { entry, projects } of cards) {
      const next = recent.find(p => !taken.has(p.name) && entry.advice.projects[p.name]?.status === 'go');
      if (!next) continue;
      taken.add(next.name);
      projects.push({ name: next.name, advice: entry.advice.projects[next.name] });
    }
  }
  return cards.filter(card => card.projects.length);
}

export function useItUp() {
  return picks().map(({ entry, projects }) => {
    const account = accountById(entry.id);
    const { unused, minutes, resetsAt } = entry.expiring;
    return `<div class="card fc-useup" style="--account:${colorHex(account.color)}">
      <div class="fc-useup-head"><span class="mini">${mascotSVG(account, 22)}</span><h2>Use it up on ${esc(account.name)}</h2>
        <span>${share(unused)} of its ${windowName(minutes).toLowerCase()} limit expires ${fmt.resetTime(resetsAt)}</span></div>
      ${projects.map(p => row(entry, p)).join('')}</div>`;
  }).join('');
}

async function start(accountId, project, task) {
  try {
    await api.handoff.job(accountId, project, task);
    toast(`Starting in ${project} on ${accountById(accountId).name}…`, { icon: mascotSVG(accountById(accountId), 22) });
  } catch (err) {
    toastError(err, accountId);
  }
}

function ownIdea(accountId, project) {
  const close = openModal(`<div class="modal" role="dialog" aria-modal="true" aria-label="Your own job">
    <div class="modal-head"><h2>A job for ${esc(project)}</h2></div>
    <div class="modal-body field"><textarea class="input" rows="6" aria-label="What to do" placeholder="Add a dark theme to the settings screen"></textarea></div>
    <div class="modal-foot"><span class="spacer"></span>${button('Cancel', { attrs: 'data-close' })}${button('Start', { kind: 'primary', attrs: 'data-start-own' })}</div></div>`);
  const text = $('#modal textarea');
  text.focus();
  $('#modal [data-start-own]').onclick = () => {
    if (!text.value.trim()) { text.focus(); return; }
    close();
    start(accountId, project, text.value.trim());
  };
}

export function mountUseItUp(root, redraw) {
  const jobOf = el => el.closest('[data-job]').dataset;
  const taskOf = ({ job, project }) => IDEAS[ideaFor(job, project)][1];
  on(root, 'click', '[data-idea]', btn => {
    const { job, project } = jobOf(btn);
    picked.set(`${job}|${project}`, btn.dataset.idea);
    redraw();
  });
  on(root, 'click', '[data-own]', btn => ownIdea(jobOf(btn).job, jobOf(btn).project));
  on(root, 'click', '[data-copy]', async btn => {
    await navigator.clipboard.writeText(taskOf(jobOf(btn)));
    toast('Prompt copied');
  });
  on(root, 'click', '[data-start]', btn => start(jobOf(btn).job, jobOf(btn).project, taskOf(jobOf(btn))));
}
