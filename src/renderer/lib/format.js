export function tokens(n) {
  const abs = Math.abs(n || 0);
  const short = (v, unit) => (v >= 100 ? Math.round(v) : +v.toFixed(v >= 10 ? 1 : 2)) + unit;
  if (abs >= 1e9) return short(n / 1e9, 'B');
  if (abs >= 1e6) return short(n / 1e6, 'M');
  if (abs >= 1e3) return short(n / 1e3, 'K');
  return String(Math.round(n || 0));
}

export function duration(ms) {
  const minutes = Math.round((ms || 0) / 60000);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return { h, m, text: h ? `${h}h ${m}m` : `${m}m` };
}

export function ago(t) {
  if (!t) return 'Never';
  const s = (Date.now() - t) / 1000;
  if (s < 60) return 'Just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d ago`;
  return dmy(t);
}

// Compact age for live activity: 8s, 4m, 2h.
export function since(t) {
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : `${Math.floor(s / 3600)}h`;
}

// Day first and a 12-hour clock, whatever the system locale says.
const LOCALE = 'en-GB';
export const date = (t, options) => new Date(t).toLocaleDateString(LOCALE, options);
// The space before am/pm never breaks a line, so a time wraps whole.
export const time = (t, options) => new Date(t).toLocaleTimeString(LOCALE, { hour12: true, ...options }).replace(/\s+(?=[ap]m)/i, String.fromCharCode(160));
export const dmy = t => date(t, { day: '2-digit', month: '2-digit', year: 'numeric' });
export const dm = t => date(t, { day: '2-digit', month: '2-digit' });
export const weekday = t => date(t, { weekday: 'short' });
// An hour of the day on a chart axis: 12am, 3pm.
export const hour = h => `${h % 12 || 12}${h < 12 ? 'am' : 'pm'}`;
const clock = t => time(t, { hour: 'numeric', minute: '2-digit' });
// When a limit resets: the time today, else the weekday with it.
export const resetTime = t => (new Date(t).toDateString() === new Date().toDateString() ? clock(t) : `${weekday(t)} ${clock(t)}`);
export const resetDate = t => `${weekday(t)} ${dmy(t)} at ${clock(t)}`;

// A length of time, rounded up: 6d 4h, 2h 14m, 9m.
export function span(ms) {
  const minutes = Math.max(1, Math.ceil(ms / 60000));
  const d = Math.floor(minutes / 1440);
  const h = Math.floor(minutes / 60) % 24;
  return d ? `${d}d ${h}h` : h ? `${h}h ${minutes % 60}m` : `${minutes}m`;
}

export const until = t => span(t - Date.now());

export const percent = share => `${Math.round(share * 100)}%`;
export const number = n => n.toLocaleString(LOCALE);
export const count = (n, noun) => `${number(n)} ${noun}${n === 1 ? '' : 's'}`;

export function greeting(hour = new Date().getHours()) {
  return hour >= 5 && hour < 12 ? 'Good morning' : hour >= 12 && hour < 18 ? 'Good afternoon' : 'Good evening';
}
