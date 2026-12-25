import { $, esc, cssVar } from '../lib/dom.js';
import * as fmt from '../lib/format.js';
import { heatGrid, stackedBars } from '../lib/charts.js';
import { colorHex } from '../lib/mascots.js';
import { ICONS, infoTip, onPage, onSegment, options, pager, paginate, segmented, skeleton, tip, tipRows, toast } from '../lib/ui.js';
import { api, state } from '../lib/state.js';

const RANGES = options([['24h', '24H'], ['7d', '7D'], ['30d', '30D'], ['90d', '90D'], ['all', 'All']]);
const RHYTHMS = options([['week', 'Week'], ['month', 'Month'], ['year', 'Year']]);
const METRICS = options([['total', 'Total'], ['output', 'Output']]);
const SCOPES = options([['device', 'This device'], ['all', 'All devices']]);
const PROJECT_ROWS = 6;
// Calendar days, so a clock change inside the span doesn't move a label to the evening before.
const dayAt = (start, days) => { const d = new Date(start); d.setDate(d.getDate() + days); return d.getTime(); };
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const OTHER = { id: 'other', name: 'VS Code & CLI' };

let root;
let loading = false;
let requestId = 0;

// The first eight colours have a theme-tuned variable; the rest of the palette is used as it is.
const seriesColor = slot => cssVar(`--s${slot}`) || colorHex(slot);

// Account tabs come from config and all-time data, so they never change with the range. A launch-only account has no usage to show.
function accountOptions() {
  if (state.usageData?.scope === 'all') return state.usageData.accounts.map(a => ({ id: a.id, name: a.name, color: a.color ? seriesColor(a.color) : cssVar('--text-3') }));
  const has = state.usageData ? state.usageData.lastActivity : {};
  const list = state.config.accounts.filter(a => !state.overview[a.id]?.launchOnly).map(a => ({ id: a.id, name: a.name, color: seriesColor(a.color) }));
  if (has.other) list.push({ ...OTHER, color: cssVar('--text-3') });
  return list;
}

const BUCKET_LABELS = {
  hour: t => [fmt.time(t, { hour: 'numeric', minute: '2-digit' }), `${fmt.weekday(t)} ${fmt.dmy(t)}, ${fmt.time(t, { hour: 'numeric', minute: '2-digit' })}`],
  day: t => [fmt.dm(t), `${fmt.weekday(t)} ${fmt.dmy(t)}`],
  week: t => [fmt.dm(t), `Week of ${fmt.dmy(t)}`],
  month: t => [fmt.date(t, { month: '2-digit', year: 'numeric' }), fmt.date(t, { month: 'long', year: 'numeric' })],
};

const chartSeries = () => accountOptions()
  .filter(s => (state.usage.account === 'all' ? state.usageData.lastActivity[s.id] : s.id === state.usage.account));

function timeline(width) {
  const { timeline: tl } = state.usageData;
  const { metric } = state.usage;
  const series = chartSeries();
  const buckets = tl.buckets.map(b => {
    const [label, tipTitle] = BUCKET_LABELS[tl.unit](b.t);
    return { label, tipTitle, values: series.map(s => (b.byAccount[s.id] || {})[metric] || 0) };
  });
  return stackedBars({ width, buckets, series, format: fmt.tokens });
}

function rhythmGrid(width) {
  const { week, weekStart, days, daysStart } = state.usageData.rhythm;
  const levels = [0, 1, 2, 3, 4, 5].map(i => cssVar(`--seq-${i}`));
  const cell = (value, title, text) => ({ value, text, tip: tipRows(title, [['Responses', fmt.number(value)]]) });
  const dayCell = i => {
    if (i < 0 || i >= days.length) return null;
    const t = dayAt(daysStart, i);
    return cell(days[i], `${fmt.weekday(t)} ${fmt.dmy(t)}`, String(new Date(t).getDate()));
  };
  let cells, rowLabels, colLabels;
  if (state.usage.rhythm === 'week') {
    cells = week.map((hours, r) => hours.map((v, h) =>
      cell(v, `${fmt.weekday(dayAt(weekStart, r))} ${fmt.dmy(dayAt(weekStart, r))} · ${fmt.hour(h)}`)));
    rowLabels = week.map((_, r) => `${fmt.weekday(dayAt(weekStart, r))} ${fmt.dm(dayAt(weekStart, r))}`);
    colLabels = Array.from({ length: 24 }, (_, h) => (h % 3 ? '' : fmt.hour(h)));
  } else if (state.usage.rhythm === 'month') {
    const weeks = 5;
    const first = Math.floor((days.length - 1) / 7) * 7 - (weeks - 1) * 7;
    cells = Array.from({ length: weeks }, (_, w) => WEEKDAYS.map((_, d) => dayCell(first + w * 7 + d)));
    rowLabels = cells.map((_, w) => fmt.dm(dayAt(daysStart, first + w * 7)));
    colLabels = WEEKDAYS;
  } else {
    const weeks = Math.ceil(days.length / 7);
    cells = WEEKDAYS.map((_, d) => Array.from({ length: weeks }, (_, w) => dayCell(w * 7 + d)));
    rowLabels = WEEKDAYS.map((d, i) => (i % 2 ? '' : d));
    colLabels = Array.from({ length: weeks }, (_, w) => {
      const t = dayAt(daysStart, w * 7);
      const prev = dayAt(daysStart, (w - 1) * 7);
      return w > 0 && new Date(t).getMonth() !== new Date(prev).getMonth() ? fmt.date(t, { month: 'short' }) : '';
    });
  }
  return heatGrid({ width, height: 210, cells, rowLabels, colLabels, levels });
}

function barList(items, valueText, colorFor) {
  if (!items.length) return '<div class="empty">Nothing in this range</div>';
  const max = Math.max(1, ...items.map(i => i.value));
  return `<div class="bars">${items.map(i => `<div class="bar-row"><div class="top"><span class="n">${esc(i.name)}</span><span class="v">${valueText(i)}</span></div>`
    + `<div class="bar-track"><div class="bar-fill" style="width:${(i.value / max) * 100}%${colorFor ? `;background:${colorFor(i)}` : ''}"></div></div></div>`).join('')}</div>`;
}

function breakdown() {
  const data = state.usageData;
  if (state.usage.account === 'all') {
    const rows = accountOptions().map(a => {
      const used = data.perAccount[a.id] || {};
      return { ...a, value: used.total || 0, activeMs: used.activeMs || 0 };
    });
    return barList(rows, r => `${fmt.tokens(r.value)} · ${fmt.duration(r.activeMs).text}`, r => r.color);
  }
  const total = data.sources.reduce((a, s) => a + s.total, 0) || 1;
  return barList(data.sources.map(s => ({ name: s.name, value: s.total })), s => `${fmt.tokens(s.value)} · ${fmt.percent(s.value / total)}`);
}

function kpi(icon, label, value, foot) {
  return `<div class="card kpi"><div class="label">${icon}${label}</div><div class="value">${value}</div>${foot ? `<div class="foot">${foot}</div>` : ''}</div>`;
}

function body() {
  const data = state.usageData;
  const u = state.usage;
  const t = data.totals;
  const d = fmt.duration(t.activeMs);
  const mix = [['Input', t.input, '--s1'], ['Cache write', t.cacheWrite, '--s3'], ['Cache read', t.cacheRead, '--s7'], ['Output', t.output, '--s2']];
  const mixTotal = t.total || 1;
  const share = v => { const p = (v / mixTotal) * 100; return p >= 10 ? `${p.toFixed(0)}%` : p >= 0.1 ? `${p.toFixed(1)}%` : p > 0 ? '<0.1%' : '0%'; };
  const projects = paginate(data.projects, u.projectPage, PROJECT_ROWS);
  const series = u.account === 'all' ? chartSeries() : [];

  return `
    <div class="kpis">
      ${kpi(ICONS.token, 'Tokens', fmt.tokens(t.total))}
      ${kpi(ICONS.model, 'Top model', data.topModel ? esc(data.topModel.model) : '—', data.topModel && `${fmt.percent(data.topModel.share)} of responses`)}
      ${kpi(ICONS.clock, 'Active time', d.h ? `${d.h}<small>h</small> ${d.m}<small>m</small>` : `${d.m}<small>m</small>`)}
      ${kpi(ICONS.chat, 'Sessions', fmt.number(t.sessions), fmt.count(t.messages, 'response'))}
    </div>

    <div class="card">
      <div class="card-head"><h2>Token mix</h2></div>
      <div class="comp-bar">${mix.map(([k, v, c]) => `<span style="flex:${Math.max(v, mixTotal * 0.004)};background:var(${c})" data-tip="${tipRows(k, [['Tokens', fmt.tokens(v)], ['Share', share(v)]])}"></span>`).join('')}</div>
      <div class="comp-legend">${mix.map(([k, v, c]) => `<div class="item"><div class="k"><i style="background:var(${c})"></i>${k}</div><div class="v">${fmt.tokens(v)}<span>${share(v)}</span></div></div>`).join('')}</div>
    </div>

    <div class="card">
      <div class="card-head">
        <h2>Tokens over time</h2>
        <div class="head-tools">
          <div class="legend">${series.map(s => `<span><i style="background:${s.color}"></i>${esc(s.name)}</span>`).join('')}</div>
          ${segmented('metric', METRICS, u.metric)}
        </div>
      </div>
      <div class="chart" id="timeline"></div>
    </div>

    <div class="card">
      <div class="card-head">
        <h2>When you work</h2>
        <div class="head-tools">
          <div class="heat-scale">Less ${[0, 1, 2, 3, 4, 5].map(i => `<i style="background:var(--seq-${i})"></i>`).join('')} More</div>
          ${segmented('rhythm', RHYTHMS, u.rhythm)}
        </div>
      </div>
      <div class="chart" id="rhythm"></div>
    </div>

    <div class="grid-2">
      <div class="card">
        <div class="card-head"><h2>Models</h2></div>
        <div class="scroll-area">${barList(data.models.map(m => ({ name: m.model, value: m[u.metric], messages: m.messages })), m => `${fmt.tokens(m.value)} · ${fmt.count(m.messages, 'response')}`)}</div>
      </div>
      <div class="card">
        <div class="card-head"><h2>${u.account === 'all' ? 'By account' : 'By source'}</h2></div>
        <div class="scroll-area">${breakdown()}</div>
      </div>
    </div>

    ${data.scope === 'all' ? `<div class="card">
      <div class="card-head"><h2>Devices</h2></div>
      <div class="scroll-area">${barList(data.devices.map(d => ({ name: d.name, value: d.total, activeMs: d.activeMs })), r => `${fmt.tokens(r.value)} · ${fmt.duration(r.activeMs).text}`)}</div>
    </div>` : ''}

    <div class="card">
      <div class="card-head"><h2>Projects</h2>${pager('projects', projects)}</div>
      <div class="table-area">
        ${projects.rows.length ? `<table class="list"><thead><tr><th>Project</th><th class="r">Sessions</th><th class="r">Tokens</th><th class="r">Last active</th></tr></thead><tbody>
          ${projects.rows.map(p => `<tr><td class="name" title="${esc(p.name)}">${esc(p.name)}</td><td class="r">${p.sessions}</td><td class="r">${fmt.tokens(p.total)}</td><td class="r muted">${fmt.ago(p.lastActive)}</td></tr>`).join('')}
        </tbody></table>` : '<div class="empty">Nothing in this range</div>'}
      </div>
    </div>`;
}

function placeholders() {
  const kpiCard = `<div class="card kpi">${skeleton('60%', '14px')}<div style="margin-top:14px">${skeleton('70%', '30px')}</div><div style="margin-top:10px">${skeleton('50%', '12px')}</div></div>`;
  return `<div class="kpis">${kpiCard.repeat(4)}</div><div class="card">${skeleton('100%', '300px')}</div>`;
}

// Charts size to their container, so they wait until the page is visible.
function drawCharts() {
  const tl = $('#timeline', root);
  const rh = $('#rhythm', root);
  if (tl && tl.clientWidth) tl.innerHTML = timeline(tl.clientWidth);
  if (rh && rh.clientWidth) rh.innerHTML = rhythmGrid(rh.clientWidth);
}

// Offered once another device has shared its usage.
const sharing = () => Boolean(state.sync?.enabled && state.sync.devices.length);
const scopeChoice = () => (sharing() ? segmented('scope', SCOPES, state.usage.scope) : '');

export function render() {
  const u = state.usage;
  const data = state.usageData;
  const hasUsage = data && (data.totals.messages || data.totals.sessions || data.totals.activeMs);
  const accounts = [{ value: 'all', label: 'All' }, ...accountOptions().map(a => ({ value: a.id, label: a.name, dot: a.color }))];
  root.innerHTML = `
    <div class="page-head"><h1>Usage</h1>${data?.approximate ? `<span class="badge" data-tip="${tip('Remote usage is estimated where a snapshot bucket crosses the start of this range.')}">Partial estimates</span>` : infoTip('Claude Code and Codex sessions.', 'About this data')}</div>
    <div class="filters">
      ${scopeChoice()}
      ${segmented('account', accounts, u.account)}
      <span class="spacer"></span>
      ${segmented('range', RANGES, u.range)}
    </div>
    <div class="usage-body stack ${loading ? 'is-loading' : ''}">${!data ? placeholders() : hasUsage ? body() : `<div class="empty-card">${u.range === 'all' ? 'No usage yet' : 'Nothing in this range'}</div>`}</div>`;
  drawCharts();
}

export async function load() {
  const id = ++requestId;
  loading = true;
  if (!state.usageData) render();
  try {
    const sync = await api.sync.status();
    if (id !== requestId) return;
    state.sync = sync;
    const u = state.usage;
    if (u.scope === 'all' && !sharing()) Object.assign(u, { scope: 'device', account: 'all' });
    const data = await api.usage({ scope: u.scope, account: u.account, range: u.range });
    if (id !== requestId) return;
    if (u.scope === 'all' && data.scope !== 'all') Object.assign(u, { scope: 'device', account: 'all' });
    if (data.scope === 'all' && u.account !== 'all' && !data.accounts.some(a => a.id === u.account)) {
      u.account = 'all';
      return load();
    }
    state.usageData = data;
  } catch {
    if (id === requestId) toast('Could not read usage data', { kind: 'error' });
  }
  if (id === requestId) { loading = false; render(); }
}

export function mount(el) {
  root = el;
  onSegment(root, 'scope', v => { state.usage.scope = v; state.usage.account = 'all'; state.usageData = null; load(); });
  onSegment(root, 'account', v => { state.usage.account = v; state.usage.projectPage = 0; load(); });
  onSegment(root, 'range', v => { state.usage.range = v; state.usage.projectPage = 0; load(); });
  onSegment(root, 'metric', v => { state.usage.metric = v; render(); });
  onSegment(root, 'rhythm', v => { state.usage.rhythm = v; render(); });
  onPage(root, (_name, step) => { state.usage.projectPage += step; render(); });
  new ResizeObserver(() => { if (state.usageData) drawCharts(); }).observe(root);
}
