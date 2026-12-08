import { $, esc, on } from '../lib/dom.js';
import * as fmt from '../lib/format.js';
import { VERDICTS, adviceFor, continueTargets } from '../lib/forecast.js';
import { mascotSVG } from '../lib/mascots.js';
import { button, openModal, toast } from '../lib/ui.js';
import { api, state, accountById, toastError } from '../lib/state.js';

const BEST_FIRST = ['go', 'tight', 'unknown', 'wait', 'paused'];

async function openContinue(fromId) {
  let sessions;
  try { sessions = await api.handoff.sessions(fromId); } catch (err) { toastError(err); return; }
  const from = accountById(fromId);
  let session = sessions[0];
  let chosen = '';
  const close = openModal('<div class="modal handoff" role="dialog" aria-modal="true" aria-label="Continue on another account"></div>');
  const box = $('#modal .modal');

  const choices = () => continueTargets(fromId)
    .map(account => ({ account, status: state.overview[account.id].limits?.paused ? 'paused' : adviceFor(account.id, session?.project).status }))
    .sort((a, b) => BEST_FIRST.indexOf(a.status) - BEST_FIRST.indexOf(b.status));

  function draw() {
    const list = choices();
    const to = list.find(c => c.account.id === chosen && c.status !== 'paused') || list.find(c => c.status !== 'paused');
    chosen = to?.account.id || '';
    const sessionRows = sessions.map(s => `<button class="choice" data-session="${esc(s.id)}" aria-pressed="${s === session}">`
      + `<span><b>${esc(s.title || s.project)}</b><small>${esc(s.project)} · ${fmt.ago(s.lastActivity)}</small></span></button>`).join('');
    const accountRows = list.map(({ account, status }) => `<button class="choice" data-to="${esc(account.id)}" aria-pressed="${account.id === chosen}"${status === 'paused' ? ' disabled' : ''}>`
      + `<span class="mini">${mascotSVG(account, 22)}</span><span><b>${esc(account.name)}</b></span><em class="badge ${VERDICTS[status][1]}">${VERDICTS[status][0]}</em></button>`).join('');
    box.innerHTML = `<div class="modal-head"><h2>Continue where ${esc(from.name)} left off</h2></div>
      <div class="modal-body">${session ? `<span class="cap">Session</span>${sessionRows}<span class="cap">Continue on</span>${accountRows}
        ${session.working ? '<p class="handoff-warn">This session is still working. Stop it first, so two agents don\'t edit the same files.</p>' : ''}
        <p class="muted">Ultron writes a short note from the conversation and your changed files, and opens it in a terminal in the same folder.</p>`
    : '<p class="muted">No session from the last 7 days has a folder to continue in.</p>'}</div>
      <div class="modal-foot"><span class="spacer"></span>${button('Cancel', { attrs: 'data-close' })}
        ${session && to ? button(`Continue on ${to.account.name}`, { kind: 'primary', attrs: 'data-go' }) : ''}</div>`;
  }

  box.onclick = async e => {
    const pickedSession = e.target.closest('[data-session]');
    const pickedAccount = e.target.closest('[data-to]');
    if (pickedSession) session = sessions.find(s => s.id === pickedSession.dataset.session);
    if (pickedAccount) chosen = pickedAccount.dataset.to;
    if (pickedSession || pickedAccount) draw();
    if (!e.target.closest('[data-go]')) return;
    try {
      await api.handoff.continue(fromId, session.id, chosen);
      close();
      toast(`Continuing on ${accountById(chosen).name}…`, { icon: mascotSVG(accountById(chosen), 22) });
    } catch (err) {
      toastError(err, chosen);
    }
  };
  draw();
}

export const mountHandoff = () => on(document, 'click', '[data-continue]', btn => openContinue(btn.dataset.continue));
