import * as fmt from './format.js';
import { tipRows } from './ui.js';

const HOUR = 3600000;
const DAY = 24 * HOUR;

function niceMax(v) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  const n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
}

const roundedTop = (x, y, w, h, r) =>
  `<path d="M${x},${y + h} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${y + h} Z"`;

// Stacked bars. buckets: [{ label, tipTitle, values: number[] }] in `series` order.
export function stackedBars({ width, height = 240, buckets, series, format }) {
  const padL = 48, padR = 4, padT = 10, padB = 26;
  const iw = width - padL - padR, ih = height - padT - padB;
  const totals = buckets.map(b => b.values.reduce((a, v) => a + v, 0));
  const max = niceMax(Math.max(0, ...totals));
  const slot = iw / Math.max(1, buckets.length);
  const bw = Math.max(1, Math.min(28, slot * 0.62));
  const y = v => padT + ih - (v / max) * ih;
  const out = [];

  for (let i = 0; i <= 4; i++) {
    const v = (max / 4) * i;
    out.push(`<line class="${i ? 'gridline' : 'baseline'}" x1="${padL}" x2="${width - padR}" y1="${y(v)}" y2="${y(v)}"/>`,
      `<text class="axis" x="${padL - 10}" y="${y(v) + 4}" text-anchor="end">${format(v)}</text>`);
  }
  const every = Math.max(1, Math.ceil(buckets.length / Math.max(2, Math.floor(iw / 72))));
  buckets.forEach((b, i) => {
    if (i % every) return;
    out.push(`<text class="axis" x="${padL + slot * i + slot / 2}" y="${height - 6}" text-anchor="middle">${b.label}</text>`);
  });

  buckets.forEach((b, i) => {
    const x = padL + slot * i + (slot - bw) / 2;
    const segs = b.values.map((v, j) => ({ v, color: series[j].color })).filter(s => s.v > 0);
    let acc = 0;
    const bars = segs.map((s, k) => {
      const top = y(acc + s.v);
      const h = Math.max(0, y(acc) - top - (k ? 2 : 0));
      acc += s.v;
      if (h < 0.4) return '';
      const r = k === segs.length - 1 ? Math.min(4, bw / 2, h) : 0;
      return r ? `${roundedTop(x, top, bw, h, r)} fill="${s.color}"/>` : `<rect x="${x}" y="${top}" width="${bw}" height="${h}" fill="${s.color}"/>`;
    }).join('');
    const rows = series.map((s, j) => [s.name, format(b.values[j]), s.color]);
    if (series.length > 1) rows.push(['Total', format(totals[i])]);
    out.push(`<g class="col" data-tip="${tipRows(b.tipTitle, rows)}"><rect class="col-bg" x="${padL + slot * i}" y="${padT}" width="${slot}" height="${ih}" rx="4"/>${bars}</g>`);
  });

  return `<svg viewBox="0 0 ${width} ${height}" height="${height}">${out.join('')}</svg>`;
}

// Cells stretch to fill a fixed box, so switching views never changes the card's size.
// cells[r][c] = { value, tip, text? } or null for days outside the period.
export function heatGrid({ width, height, cells, rowLabels, colLabels, levels }) {
  const rows = cells.length, cols = cells[0].length;
  // An axis character is under 7 px wide.
  const labelWidth = Math.max(48, ...rowLabels.map(label => (label || '').length * 7));
  const top = 18, gap = 3;
  const cw = (width - labelWidth) / cols - gap;
  const ch = (height - top) / rows - gap;
  const max = Math.max(1, ...cells.flat().map(c => (c ? c.value : 0)));
  const level = v => (v <= 0 ? 0 : Math.min(levels.length - 1, 1 + Math.floor(Math.sqrt(v / max) * (levels.length - 1.001))));
  const out = [];
  colLabels.forEach((label, c) => {
    if (label) out.push(`<text class="axis" x="${labelWidth + c * (cw + gap)}" y="11">${label}</text>`);
  });
  rowLabels.forEach((label, r) => {
    if (label) out.push(`<text class="axis" x="0" y="${top + r * (ch + gap) + ch / 2 + 4}">${label}</text>`);
  });
  cells.forEach((row, r) => row.forEach((c, ci) => {
    if (!c) return;
    const x = labelWidth + ci * (cw + gap), yy = top + r * (ch + gap);
    const l = level(c.value);
    out.push(`<g class="cell" data-tip="${c.tip}"><rect x="${x}" y="${yy}" width="${cw}" height="${ch}" rx="${Math.min(4, cw / 3, ch / 3)}" fill="${levels[l]}"/>`
      + (c.text && ch >= 20 && cw >= 24 ? `<text class="cell-text${l >= levels.length - 2 ? ' strong' : ''}" x="${x + 6}" y="${yy + 14}">${c.text}</text>` : '') + '</g>');
  }));
  return `<svg viewBox="0 0 ${width} ${height}" height="${height}">${out.join('')}</svg>`;
}

// Ticks along a time axis: every hour for a short window, else every midnight.
function timeTicks(start, end) {
  const ticks = [];
  if (end - start <= 12 * HOUR) {
    for (let t = Math.ceil(start / HOUR) * HOUR; t < end; t += HOUR) ticks.push([t, fmt.time(t, { hour: 'numeric' })]);
    return ticks;
  }
  const midnight = new Date(start);
  midnight.setHours(24, 0, 0, 0);
  for (let t = midnight.getTime(); t < end; t += DAY) ticks.push([t, fmt.weekday(t)]);
  return ticks;
}

// A usage window from its start to its reset: what was used, where it is heading, and the range that could cover.
// `curve` is { actual, mid, low, high } as lists of [time, percent]; the colour comes from --tone on the container.
export function projectionChart({ width, height = 176, start, end, now, percent, curve, hitAt }) {
  const padL = 36, padR = 12, padT = 12, padB = 24;
  const iw = width - padL - padR, ih = height - padT - padB;
  const peak = curve.high ? Math.max(...curve.high.map(p => p[1])) : percent;
  const max = Math.max(100, Math.min(150, Math.ceil(peak / 25) * 25));
  const x = t => padL + (t - start) / (end - start) * iw;
  const y = v => padT + ih - Math.min(v, max) / max * ih;
  const line = pts => pts.map(([t, v], i) => `${i ? 'L' : 'M'}${x(t).toFixed(1)},${y(v).toFixed(1)}`).join('');
  const out = [];

  for (let v = 0; v <= max; v += 25) {
    out.push(`<line class="${v === 0 ? 'baseline' : v === 100 ? 'fc-limit' : 'gridline'}" x1="${padL}" x2="${width - padR}" y1="${y(v)}" y2="${y(v)}"/>`,
      `<text class="axis" x="${padL - 8}" y="${y(v) + 4}" text-anchor="end">${v}%</text>`);
  }
  for (const [t, label] of timeTicks(start, end)) {
    out.push(`<line class="gridline" x1="${x(t)}" x2="${x(t)}" y1="${padT}" y2="${padT + ih}" stroke-dasharray="2 4"/>`,
      `<text class="axis" x="${x(t)}" y="${height - 6}" text-anchor="middle">${label}</text>`);
  }
  if (curve.mid) {
    const band = [...curve.high, ...[...curve.low].reverse()];
    out.push(`<path class="fc-band" d="${line(band)}Z"/>`);
  }
  out.push(`<path class="fc-area" d="${line(curve.actual)}L${x(now)},${y(0)}L${x(start)},${y(0)}Z"/>`);
  if (curve.mid) out.push(`<path class="fc-proj" d="${line(curve.mid)}"/>`);
  out.push(`<path class="fc-actual" d="${line(curve.actual)}"/>`,
    `<line class="fc-now" x1="${x(now)}" x2="${x(now)}" y1="${padT}" y2="${padT + ih}"/>`,
    `<circle class="fc-dot" cx="${x(now)}" cy="${y(percent)}" r="4.5"/>`);
  if (hitAt && hitAt < end) {
    const flip = x(hitAt) > width - 90;
    out.push(`<circle class="fc-hit" cx="${x(hitAt)}" cy="${y(100)}" r="5"/>`,
      `<text class="fc-hit-text" x="${x(hitAt) + (flip ? -9 : 9)}" y="${y(100) - 8}" text-anchor="${flip ? 'end' : 'start'}">Runs out</text>`);
  }

  // Hovering anywhere along the curve reads off that moment.
  const points = [...curve.actual.slice(0, -1).map(([t, v]) => ({ t, v })), ...(curve.mid || [[now, percent]]).map(([t, v], i) => ({ t, v, low: curve.low?.[i][1], high: curve.high?.[i][1] }))];
  points.forEach((p, i) => {
    const left = i ? (x(points[i - 1].t) + x(p.t)) / 2 : x(p.t);
    const right = i < points.length - 1 ? (x(p.t) + x(points[i + 1].t)) / 2 : x(p.t);
    const rows = p.low === undefined || p.t <= now ? [['Used', `${Math.round(p.v)}%`]]
      : [['Projected', `${Math.round(p.v)}%`], ['Likely range', `${Math.round(p.low)}–${Math.round(p.high)}%`]];
    const title = `${fmt.weekday(p.t)} ${fmt.time(p.t, { hour: 'numeric', minute: '2-digit' })}`;
    out.push(`<g class="col" data-tip="${tipRows(title, rows)}"><rect class="col-bg" x="${left}" y="${padT}" width="${Math.max(1, right - left)}" height="${ih}"/></g>`);
  });

  return `<svg viewBox="0 0 ${width} ${height}" height="${height}">${out.join('')}</svg>`;
}
