import * as fmt from './format.js';
import { state } from './state.js';

export const STATUS = {
  ok: { tone: 'good', label: 'On track' },
  tight: { tone: 'warn', label: 'Getting tight' },
  over: { tone: 'danger', label: 'Will run out' },
  early: { tone: 'warn', label: 'Fast pace' },
  limited: { tone: 'danger', label: 'Limit reached' },
  idle: { tone: 'muted', label: 'Not started' },
  learning: { tone: 'muted', label: 'Learning' },
};
// A forecast past double the limit is a rough guess, so it reads as 200%+.
export const pct = value => (value >= 200 ? '200%+' : `${Math.round(value)}%`);
export const CONFIDENCE = { low: 'Low', medium: 'Medium', high: 'High' };
export const VERDICTS = { go: ['Good to go', 'good'], tight: ['Tight', 'warn'], wait: ['Wait', 'danger'], paused: ['Paused', 'danger'], unknown: ['No estimate', 'muted'] };
export const share = value => (value < 1 ? '<1%' : `${Math.round(value)}%`);

// What a job on this project (else an hour of work) would do to the account's limits.
export const adviceFor = (id, project) => {
  const { advice } = state.forecast?.accounts.find(a => a.id === id) || {};
  return (project && advice?.projects[project]) || advice?.lengths[1] || { status: 'unknown' };
};

// Accounts a session can be handed to: their CLI is signed in as themselves. Only an agent's sessions can be read,
// so there is nothing to hand over from any other account.
export const continueTargets = fromId => (state.overview[fromId]?.agent ? state.config.accounts.filter(a => {
  const live = state.overview[a.id] || {};
  return a.id !== fromId && !live.launchOnly && live.signedIn && !['signin', 'other', 'missing'].includes(live.limitsNote);
}) : []);

// This account's forecast windows, by their length in minutes.
export const forecastOf = id => Object.fromEntries((state.forecast?.accounts.find(a => a.id === id)?.windows || []).map(w => [w.minutes, w]));

// How a window that is heading past its limit falls short of its reset.
const shortfall = f => `${fmt.span(f.resetsAt - f.hitAt)} before the ${fmt.resetTime(f.resetsAt)} reset${f.ease >= 0.05 ? ` · ease off about ${Math.round(f.ease * 100)}%` : ''}`;

// The one sentence a window gets, and the line under it when there is something to add.
export function verdict(f) {
  switch (f.status) {
    case 'over': return { title: `Runs out ${fmt.resetTime(f.hitAt)}`, sub: shortfall(f) };
    case 'early': return { title: `At your usual pace, out ${fmt.resetTime(f.hitAt)}`, sub: shortfall(f) };
    case 'tight': return { title: 'Getting close', sub: `Expected ${pct(f.projected)} by ${fmt.resetTime(f.resetsAt)}` };
    case 'ok': return { title: 'On track', sub: `Expected ${pct(f.projected)} by ${fmt.resetTime(f.resetsAt)}` };
    case 'limited': return { title: `Paused until ${fmt.resetTime(f.resetsAt)}`, sub: `${fmt.until(f.resetsAt)} to go` };
    case 'idle': return { title: 'Not started', sub: '' };
    default: return { title: 'Learning your pace', sub: '' };
  }
}

// One short phrase for a window on an overview tile.
export function brief(f) {
  switch (f.status) {
    case 'over': return `Runs out ${fmt.resetTime(f.hitAt)}`;
    case 'early': return `Usual pace: out ${fmt.resetTime(f.hitAt)}`;
    case 'limited': return `Paused · ${fmt.until(f.resetsAt)}`;
    case 'tight': case 'ok': return `${pct(f.projected)} by ${fmt.resetTime(f.resetsAt)}`;
    case 'idle': return 'Not started';
    default: return 'Learning';
  }
}

// The line on an account card's meter when its window needs a warning.
export function hint(f) {
  if (f?.status === 'over') return { tone: 'danger', text: `Runs out ${fmt.resetTime(f.hitAt)}` };
  if (f?.status === 'early') return { tone: 'warn', text: brief(f) };
  if (f?.status === 'tight') return { tone: 'warn', text: `Heading to ${pct(f.projected)} by reset` };
  return null;
}

// A rate in percent per hour, shown per day for long windows.
export function rate(f, perHour) {
  const long = f.minutes >= 1440;
  const value = perHour * (long ? 24 : 1);
  return `${value >= 10 ? Math.round(value) : +value.toFixed(1)}%/${long ? 'day' : 'h'}`;
}

// A ring with what has been used, and a paler arc for where the window is heading.
export function gauge(f) {
  const r = 34;
  const c = 2 * Math.PI * r;
  const arc = (value, cls) => (value > 0 ? `<circle class="${cls}" cx="44" cy="44" r="${r}" stroke-dasharray="${Math.min(100, value) / 100 * c} ${c}" transform="rotate(-90 44 44)"/>` : '');
  const heading = f.projected !== undefined && f.status !== 'limited';
  return `<svg class="fc-ring" viewBox="0 0 88 88" aria-hidden="true"><circle class="track" cx="44" cy="44" r="${r}"/>`
    + `${heading ? arc(f.projected, 'ahead') : ''}${arc(f.percent, 'now')}`
    + `<text class="big" x="44" y="${heading ? 45 : 50}" text-anchor="middle">${Math.floor(f.percent)}%</text>`
    + `${heading ? `<text class="small" x="44" y="59" text-anchor="middle">→ ${pct(f.projected)}</text>` : ''}</svg>`;
}
