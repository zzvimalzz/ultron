import { esc } from './dom.js';
import { ago, resetDate, resetTime, until } from './format.js';
import { hint } from './forecast.js';
import { ICONS, skeleton, tip } from './ui.js';

const NAMES = { 300: '5-hour', 10080: 'Weekly' };
export const windowName = minutes => NAMES[minutes] || (minutes >= 40000 ? 'Monthly' : minutes >= 1440 ? `${Math.round(minutes / 1440)}-day` : `${Math.round(minutes / 60)}-hour`);
const heat = used => (used >= 90 ? 'hot' : used >= 75 ? 'warm' : '');

export const LIMIT_NOTES = { missing: 'Install the CLI to see usage limits', failed: 'Usage limits unavailable right now, retrying every minute', signin: 'Usage limits need the CLI', other: 'CLI is on a different account', unmetered: 'This plan has no usage limits to show' };

function meter(w, checkedAt, forecast) {
  const name = windowName(w.minutes);
  const warning = hint(forecast);
  // Rounded down, so a bar only reads 100% once the limit is really reached.
  const used = Math.min(100, Math.floor(w.percent));
  return `<div class="meter ${heat(used)}" data-tip="${tip(`${name} limit · ${100 - used}% left · Checked ${ago(checkedAt)}`)}">`
    + `<div class="meter-top"><span>${name}</span><b>${used}%</b></div>`
    + `<div class="meter-track" role="progressbar" aria-label="${name} limit used" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${used}"><i style="width:${used}%"></i></div>`
    + `<div class="meter-foot">${w.resetsAt ? `Resets ${esc(resetTime(w.resetsAt))}` : 'Not started'}</div>`
    + `${warning ? `<div class="meter-foot ${warning.tone}">${esc(warning.text)}</div>` : ''}</div>`;
}

const pausedPanel = w => `<div class="paused-panel">${ICONS.pause}<div><b>${windowName(w.minutes)} limit reached</b>`
  + `<span>Resets ${esc(resetDate(w.resetsAt))}</span></div><em>${until(w.resetsAt)}</em></div>`;

function note(live, canSignIn) {
  if (live.limitsNote === 'checking') return skeleton('100%', '34px');
  const action = ['signin', 'other'].includes(live.limitsNote) && canSignIn ? '<button class="link" data-sign-in>Sign in</button>' : '';
  return `<div class="limits-note"><span>${LIMIT_NOTES[live.limitsNote]}</span>${action}</div>`;
}

// The limits strip on an account card: a meter per window, or the pause once one is used up.
export function limitsStrip(live, { canSignIn, forecast = {}, continueId = '' }) {
  if (live.launchOnly || (!live.limits && !live.limitsNote)) return '';
  const { limits } = live;
  const body = !limits ? note(live, canSignIn)
    : limits.paused ? pausedPanel(limits.paused) + (continueId ? `<button class="link paused-continue" data-continue="${continueId}">Continue on another account ${ICONS.arrow}</button>` : '')
      : `<div class="meters">${limits.windows.map(w => meter(w, limits.checkedAt, forecast[w.minutes])).join('')}</div>`;
  return `<div class="limits">${body}</div>`;
}
