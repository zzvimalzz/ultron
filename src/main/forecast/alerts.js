'use strict';
const { DAY } = require('../usage/aggregate');

const CYCLE_SLICE_MS = 30 * 60 * 1000;

const windowName = minutes => (minutes === 300 ? '5-hour' : minutes === 10080 ? 'weekly' : minutes >= 40000 ? 'monthly' : `${Math.round(minutes / 60)}-hour`);

function when(t, now) {
  const clock = new Date(t).toLocaleTimeString('en-GB', { hour12: true, hour: 'numeric', minute: '2-digit' });
  return new Date(t).toDateString() === new Date(now).toDateString() ? clock : `${new Date(t).toLocaleDateString('en-GB', { weekday: 'short' })} ${clock}`;
}

function span(ms) {
  const minutes = Math.max(1, Math.round(ms / 60000));
  const h = Math.floor(minutes / 60);
  return h >= 48 ? `${Math.round(h / 24)} days` : h ? `${h}h ${minutes % 60 ? `${minutes % 60}m` : ''}`.trim() : `${minutes}m`;
}

// A window is worth a heads-up once it is well under way and heading for the limit with some conviction.
const worthWarning = w => w.status === 'over' && w.hitAt && w.percent >= (w.minutes >= 1440 ? 25 : 40) && (w.confidence !== 'low' || w.percent >= 60);

// What to tell the user now. `seen` maps what was already announced to when that stops mattering, and is updated here.
function pendingAlerts(accounts, names, seen, now) {
  const alerts = [];
  const announce = (key, expires, alert) => {
    if (seen[key]) return;
    seen[key] = expires;
    alerts.push({ key, ...alert });
  };
  for (const [key, expires] of Object.entries(seen)) if (expires < now) delete seen[key];

  for (const account of accounts) {
    const name = names[account.id] || 'An account';
    const paused = account.windows.filter(w => w.status === 'limited');
    for (const w of account.windows) {
      const cycle = `${account.id}:${w.minutes}:${Math.round(w.resetsAt / CYCLE_SLICE_MS)}`;
      if (w.status === 'limited') {
        announce(`${cycle}:limited`, w.resetsAt + DAY, { account: account.id, title: `${name} hit its ${windowName(w.minutes)} limit`, body: `It's back ${when(w.resetsAt, now)}.` });
      } else if (worthWarning(w)) {
        const ease = Math.round(w.ease * 100);
        announce(`${cycle}:over`, w.resetsAt + DAY, {
          account: account.id,
          title: `${name} may run out of ${windowName(w.minutes)} usage`,
          body: `On pace to hit the limit ${when(w.hitAt, now)}, ${span(w.resetsAt - w.hitAt)} before it resets.${ease >= 5 ? ` Easing off about ${ease}% would get you through.` : ''}`,
        });
      }
    }
    // A day's notice that room is about to be lost.
    const lapsing = account.expiring;
    if (lapsing && !paused.length && lapsing.resetsAt - now <= DAY) {
      announce(`${account.id}:expiring:${Math.round(lapsing.resetsAt / CYCLE_SLICE_MS)}`, lapsing.resetsAt + DAY, {
        account: account.id,
        title: `${name} has ${Math.round(lapsing.unused)}% of its ${windowName(lapsing.minutes)} limit to spare`,
        body: `It resets ${when(lapsing.resetsAt, now)}, and what you haven't used doesn't carry over.`,
      });
    }
    // Paused earlier and nothing is limited any more: say it's back.
    const pausedKey = `${account.id}:paused`;
    if (paused.length) seen[pausedKey] = now + 30 * DAY;
    else if (seen[pausedKey] && account.windows.length) {
      delete seen[pausedKey];
      alerts.push({ key: `${pausedKey}:back`, account: account.id, title: `${name} is back`, body: 'Its usage limit has reset.' });
    }
  }
  return alerts;
}

module.exports = { pendingAlerts, windowName, when, span };
