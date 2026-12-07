import { $, $$, cssVar, esc, on } from '../lib/dom.js';
import * as fmt from '../lib/format.js';
import { heatGrid, projectionChart, stackedBars } from '../lib/charts.js';
import { CONFIDENCE, STATUS, brief, gauge, pct, rate, verdict } from '../lib/forecast.js';
import { LIMIT_NOTES, windowName } from '../lib/limits.js';
import { colorHex, mascotSVG } from '../lib/mascots.js';
import { planBadge } from '../lib/plan.js';
import { ICONS, button, onSegment, onSelect, segmented, select, skeleton, tip, tipRows } from '../lib/ui.js';
import { launch } from './accounts.js';
import { api, state, accountById } from '../lib/state.js';

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const URGENCY = { limited: 0, over: 1, early: 2, tight: 3, ok: 4, learning: 5, idle: 6 };
const HOUR = 3600000;
const INFO = 'Ultron reads each account\'s usage limits, learns your weekly rhythm from your past usage, and projects where every window is heading. '
  + 'It checks each forecast against what really happened, so it gets sharper over time. Chat on claude.ai counts toward limits but is not stored locally, so it shows up only as faster-than-expected use.';

let root;
// What the advisor is asked about: a known project, or a new one at a length.
let jobProject = '';
let jobHours = 1;

// Every account that has limits, in the user's order: with a forecast, still being read (`note` 'checking'), or without one.
function rows() {
  return state.config.accounts.flatMap(account => {
    const live = state.overview[account.id] || {};
    const entry = state.forecast.accounts.find(a => a.id === account.id);
    if (live.launchOnly || (!entry && !live.limitsNote)) return [];
    return [{ account, entry, note: entry ? '' : live.limitsNote }];
  });
}
const entries = () => rows().filter(r => r.entry).map(r => r.entry);

// The window closest to trouble, across every account.
function mostUrgent() {
  const all = entries().flatMap(entry => entry.windows.map(w => ({ account: accountById(entry.id), w })));
  return all.sort((x, y) => URGENCY[x.w.status] - URGENCY[y.w.status] || (x.w.hitAt || Infinity) - (y.w.hitAt || Infinity))[0];
}

function banner() {
  const { account, w } = mostUrgent();
  const name = esc(account.name);
  const win = windowName(w.minutes).toLowerCase();
  const said = {
    limited: ['sleepy', `${name} hit its ${win} limit`, `Back ${fmt.resetTime(w.resetsAt)} · ${fmt.until(w.resetsAt)} to go`],
    over: ['normal', `${name} is on pace to run out of ${win} usage`, `Expected around ${fmt.resetTime(w.hitAt)}, ${fmt.span(w.resetsAt - w.hitAt)} before it resets on ${fmt.resetTime(w.resetsAt)}`],
    early: ['normal', `${name} is using its ${win} limit fast`, `At your usual pace it runs out around ${fmt.resetTime(w.hitAt)} and resets on ${fmt.resetTime(w.resetsAt)}`],
    tight: ['normal', `${name}'s ${win} usage is getting tight`, `Expected to reach about ${pct(w.projected)} by its reset on ${fmt.resetTime(w.resetsAt)}`],
    ok: ['happy', 'All clear', ''],
  }[w.status] || ['normal', 'Learning your pace', ''];
  const face = { ...account, mascot: { ...account.mascot, eyes: said[0] } };
  return `<div class="fc-banner tone-${STATUS[w.status].tone}" role="status">
    <span class="fc-mascot" style="--account:${colorHex(account.color)}">${mascotSVG(face, 64)}</span>
    <div><h2>${said[1]}</h2>${said[2] ? `<p>${said[2]}</p>` : ''}</div></div>`;
}

function tile({ account, entry, note }) {
  if (note === 'checking') return placeholderTile();
  const head = `<span class="fc-tile-head"><span class="mini">${mascotSVG(account, 22)}</span><b>${esc(account.name)}</b>${entry ? '<i class="fc-status"></i>' : ''}</span>`;
  const style = `--account:${colorHex(account.color)}`;
  if (!entry) return `<div class="fc-tile" style="${style}">${head}<p class="fc-off">${esc(LIMIT_NOTES[note])}</p></div>`;
  const worst = entry.windows.reduce((a, w) => (URGENCY[w.status] < URGENCY[a.status] ? w : a));
  const bars = entry.windows.map(w => `<div class="fc-mini tone-${STATUS[w.status].tone}"><span>${windowName(w.minutes)}</span><b>${esc(brief(w))}</b>`
    + `<div class="fc-track"><i class="ahead" style="width:${Math.min(100, w.projected ?? 0)}%"></i><i style="width:${Math.min(100, w.percent)}%"></i></div></div>`).join('');
  return `<button class="fc-tile tone-${STATUS[worst.status].tone}" data-jump="${esc(account.id)}" style="${style}">${head}${bars}</button>`;
}

const placeholderTile = () => `<div class="fc-tile">${skeleton('55%', '18px')}${skeleton('100%', '30px')}${skeleton('100%', '30px')}</div>`;

const stat = (label, value, hint, cls = '') => `<div class="fc-stat ${cls}"${hint ? ` data-tip="${hint}"` : ''}><span>${label}</span><b>${value}</b></div>`;

const runOutRange = w => tipRows('Likely between', [['Earliest', fmt.resetTime(w.hitEarly)], ['Latest', w.hitLate ? fmt.resetTime(w.hitLate) : 'Not before the reset']]);

function forecastStats(w) {
  const low = w.curve.low.at(-1)[1];
  const high = w.curve.high.at(-1)[1];
  return `<div class="fc-stats">
    ${stat('Resets', fmt.resetTime(w.resetsAt), tipRows('Resets in', [[fmt.dmy(w.resetsAt), fmt.until(w.resetsAt)]]))}
    ${stat('By the reset', pct(w.projected), tipRows('Likely range', [['Low', `${Math.round(low)}%`], ['High', pct(high)]]))}
    ${stat('Your pace', rate(w, w.pace.expected), tipRows('Pace', [['Expected', rate(w, w.pace.expected)], ['Safe', rate(w, w.pace.safe)]]), w.pace.expected > w.pace.safe ? 'bad' : '')}
  </div>`;
}

// A window with no forecast yet shows the account's recent activity instead.
function activityStats(entry, w) {
  const { from, tokens } = entry.recent;
  const total = tokens.reduce((a, v) => a + v, 0);
  const busiest = tokens.indexOf(Math.max(...tokens));
  return `<div class="fc-stats">
    ${stat('This window', fmt.tokens(w.used))}
    ${stat('Last 24 hours', fmt.tokens(total))}
    ${stat('Busiest hour', total ? fmt.time(from + busiest * HOUR, { hour: 'numeric', minute: '2-digit' }) : '—')}</div>`;
}

function windowPanel(entry, w) {
  const status = STATUS[w.status];
  const say = verdict(w);
  const forecasted = Boolean(w.curve?.mid);
  return `<div class="fc-win tone-${status.tone}">
    <div class="fc-top">
      ${gauge(w)}
      <div class="fc-say"><span class="cap">${windowName(w.minutes)}</span><h3${w.status === 'over' || w.status === 'early' ? ` data-tip="${runOutRange(w)}"` : ''}>${esc(say.title)}</h3>${say.sub ? `<p>${esc(say.sub)}</p>` : ''}</div>
      <span class="badge ${status.tone}">${status.label}</span>
    </div>
    ${forecasted ? `<div class="chart fc-chart" data-chart="${entry.id}:${w.minutes}"></div>${forecastStats(w)}
      <div class="fc-foot"><span data-tip="${tip('How sure Ultron is: it grows with the days of history and the windows it has learned from.')}">Confidence · <b>${CONFIDENCE[w.confidence]}</b></span></div>`
    : `<div class="fc-chart-title cap">Last 24 hours</div><div class="chart fc-chart" data-activity="${entry.id}"></div>${activityStats(entry, w)}`}
  </div>`;
}

function accountCard({ account, entry, note }) {
  const style = `--account:${colorHex(account.color)}`;
  if (note === 'checking') return `<div class="card">${skeleton('100%', '300px')}</div>`;
  const head = `<div class="fc-head"><span class="mini">${mascotSVG(account, 22)}</span><b>${esc(account.name)}</b>${planBadge(state.overview[account.id] || {})}</div>`;
  if (!entry) return `<div class="card fc-card" id="fc-${esc(account.id)}" style="${style}">${head}<p class="fc-off">${esc(LIMIT_NOTES[note])}</p></div>`;
  return `<div class="card fc-card" id="fc-${esc(account.id)}" style="${style}">${head}
    <div class="fc-wins">${entry.windows.map(w => windowPanel(entry, w)).join('')}</div></div>`;
}

const against = ratio => (ratio === null ? null : ratio >= 1.1 ? `${Math.round((ratio - 1) * 100)}% above usual` : ratio <= 0.9 ? `${Math.round((1 - ratio) * 100)}% below usual` : 'in line with usual');

// When in the week the forecast expects the work, from the weekly profile (Monday first).
function habits() {
  const slots = state.forecast.week;
  const days = DAY_NAMES.map((_, d) => slots.slice(d * 24, d * 24 + 24).reduce((sum, v) => sum + v, 0));
  if (!days.some(Boolean)) return [];
  const hours = Array.from({ length: 24 }, (_, h) => DAY_NAMES.reduce((sum, _, d) => sum + slots[d * 24 + h], 0));
  const peak = hours.indexOf(Math.max(...hours));
  return [
    ['Busiest day', DAY_NAMES[days.indexOf(Math.max(...days))]],
    ['Busiest hour', `${fmt.hour(peak)} – ${fmt.hour((peak + 1) % 24)}`],
    ['Quietest day', DAY_NAMES[days.indexOf(Math.min(...days))]],
  ];
}

function rhythm() {
  const { trend } = state.forecast;
  const top = Math.max(trend.projected, trend.typical * 1.25, ...trend.weeks.map(w => w.total), 1);
  const bars = trend.weeks.map((wk, i) => {
    const current = i === trend.weeks.length - 1;
    const share = trend.typical ? Math.round(wk.total / trend.typical * 100) : null;
    return `<div class="fc-week${current ? ' now' : ''}" data-tip="${tipRows(`Week of ${fmt.dmy(wk.start)}`, [['Activity', share === null ? '—' : `${share}% of a usual week`]])}">`
      + `<div class="fc-bar">${current ? `<i class="ahead" style="height:${Math.max(0, trend.projected - wk.total) / top * 100}%"></i>` : ''}<i style="height:${wk.total / top * 100}%"></i></div>`
      + `<span>${fmt.dm(wk.start)}</span></div>`;
  }).join('');
  const thisWeek = trend.weeks.at(-1).total;
  const facts = [['Today', against(trend.todayRatio)], ['This week', against(trend.weekRatio)],
    ['Heading for', trend.typical ? `${Math.round(trend.projected / trend.typical * 100)}% of a usual week` : null],
    ['Used so far', thisWeek ? fmt.tokens(thisWeek) : null], ['Expected by Sunday', fmt.tokens(trend.projected)], ['A usual week', trend.typical ? fmt.tokens(trend.typical) : null],
    ...habits()].filter(f => f[1]);
  return `<div class="card">
    <div class="card-head"><h2>Your rhythm</h2></div>
    <div class="fc-rhythm">
      <div class="fc-weeks">${trend.typical ? `<i class="fc-typical" style="bottom:${24 + trend.typical / top * 100}px"></i>` : ''}${bars}</div>
      <div class="fc-facts">${facts.length ? facts.map(([k, v]) => `<div class="fc-fact"><span>${k}</span><b>${v}</b></div>`).join('')
        : '<p class="muted">A couple of weeks of use and Ultron can say how this week compares.</p>'}</div>
    </div>
  </div>`;
}

function weekCard() {
  return `<div class="card">
    <div class="card-head"><h2>What the forecast expects this week</h2>
      <div class="heat-scale">Quiet ${[0, 1, 2, 3, 4, 5].map(i => `<i style="background:var(--seq-${i})"></i>`).join('')} Busy</div></div>
    <div class="chart" id="fcWeek"></div></div>`;
}

function learningCard() {
  const miss = w => (w.learned.error === null ? '—' : `±${Math.round(w.learned.error)} pts`);
  const body = rows().filter(r => r.entry).flatMap(({ account, entry }) => entry.windows.map((w, i) => `<tr><td class="name">${i ? '' : esc(account.name)}</td><td>${windowName(w.minutes)}</td>`
    + `<td class="r">${w.learned.cycles}</td><td class="r">${miss(w)}</td><td class="r muted">${w.learned.k ? fmt.tokens(w.learned.k) : '—'}</td></tr>`)).join('');
  return `<div class="card">
    <div class="card-head"><h2>How it learns</h2></div>
    <table class="list"><thead><tr><th>Account</th><th>Window</th><th class="r">Windows learned</th><th class="r">Typical miss</th><th class="r">Tokens per 1%</th></tr></thead><tbody>${body}</tbody></table>
  </div>`;
}

const JOB_NOTE = 'Jobs are sized from past runs of the project, or your usual tokens per hour. Good to go means even a heavy run should finish; '
  + 'Tight means a typical one fits but a heavy one could stop halfway. Accounts with room about to expire are picked first.';
const VERDICTS = { go: ['Good to go', 'good'], tight: ['Tight', 'warn'], wait: ['Wait', 'danger'], paused: ['Paused', 'danger'], unknown: ['No estimate', 'muted'] };
const jobLabel = hours => (hours < 1 ? `${hours * 60} min` : `${hours} h`);
const share = value => (value < 1 ? '<1%' : `${Math.round(value)}%`);
const spare = a => 100 - Math.max(...Object.values(a.after));
const NO_ADVICE = { status: 'unknown', cost: {}, after: {}, until: 0, full: [], tooBig: [], unknown: [] };
const limitNames = minutes => minutes.map(m => windowName(Number(m)).toLowerCase()).join(' and ');
const lapses = ({ unused, minutes, resetsAt }) => `${share(unused)} of its ${limitNames([minutes])} limit expires ${fmt.resetTime(resetsAt)}`;

// What a job would do to one account, in a sentence.
function jobDetail(a) {
  const missing = a.unknown.length ? `No ${a.unknown.map(windowName).join(' or ').toLowerCase()} estimate` : '';
  if (a.status === 'unknown') return missing || 'More usage history needed';
  if (a.status === 'wait' || a.status === 'paused') {
    const detail = a.status === 'paused' ? `Paused until ${fmt.resetTime(a.until)}`
      : a.tooBig.length ? `Too big to finish within one ${limitNames(a.tooBig)} limit`
        : `Would run out of ${limitNames(a.full)} usage${a.until ? ` · resets ${fmt.resetTime(a.until)}` : ''}`;
    return missing ? `${detail} · ${missing}` : detail;
  }
  const uses = Object.entries(a.cost).map(([minutes, cost]) => `${share(cost)} of its ${limitNames([minutes])} limit`).join(' and ');
  return `Uses ${uses}, leaving ${Math.round(spare(a))}% spare${a.status === 'tight' ? ' · a heavier run could stop halfway' : ''}`;
}

function jobRow({ account, entry, a }, project) {
  const [label, tone] = VERDICTS[a.status];
  const fits = a.status === 'go' || a.status === 'tight';
  const runs = project?.accounts[account.id] || 0;
  const history = !project ? '' : `<em class="fc-usual${account.id === project.usual ? ' on' : ''}" data-tip="${tip(runs ? `${runs} of ${project.runs} past runs of ${project.name}` : `No past runs of ${project.name} on this account`)}">${account.id === project.usual ? 'Your usual' : runs ? `${runs} runs` : 'New here'}</em>`;
  const expiry = fits && entry.expiring ? `<em class="fc-usual on" data-tip="${tip(lapses(entry.expiring))}">Use it up</em>` : '';
  return `<div class="fc-job tone-${tone}" style="--account:${colorHex(account.color)}"><span class="mini">${mascotSVG(account, 22)}</span>
    <div><b>${esc(account.name)}</b>${history}${expiry}<p>${esc(jobDetail(a))}</p></div>
    <span class="badge ${tone}">${label}</span>${fits ? button('Open', { kind: 'sm', attrs: `data-open="${esc(account.id)}"` }) : ''}</div>`;
}

// Whether a job should start now, on which account, or wait for a reset. Among the accounts that can finish it, room that is
// about to expire goes first, then the account that usually runs the project, then the most spare.
function advisor() {
  const known = (state.forecast.projects || []).map(p => ({ ...p, usual: Object.entries(p.accounts).sort((x, y) => y[1] - x[1])[0]?.[0] }));
  const project = known.find(p => p.name === jobProject);
  const list = rows().filter(r => r.entry).map(r => ({ ...r, a: (project ? r.entry.advice.projects[project.name] : r.entry.advice.lengths[jobHours]) || NO_ADVICE }));
  if (!list.length) return '';
  const expiresAt = r => r.entry.expiring?.resetsAt ?? Number.MAX_SAFE_INTEGER;
  const fits = list.filter(r => r.a.status === 'go' || r.a.status === 'tight')
    .sort((x, y) => (x.a.status === 'tight') - (y.a.status === 'tight') || expiresAt(x) - expiresAt(y)
      || (y.account.id === project?.usual) - (x.account.id === project?.usual) || spare(y.a) - spare(x.a));
  const soonest = list.filter(r => r.a.until && !r.a.unknown.length).sort((x, y) => x.a.until - y.a.until)[0];
  const what = project ? esc(project.name) : 'it';
  const [{ account, a, entry } = {}] = fits;
  const said = fits.length
    ? [a.status === 'go' ? 'good' : 'warn', a.status === 'go' ? 'happy' : 'normal', a.status === 'go' ? `Run ${what} now on ${esc(account.name)}` : `${esc(account.name)} can take ${what}, but it will be tight`,
      entry.expiring ? lapses(entry.expiring) : '']
    : soonest
      ? ['danger', 'sleepy', `Wait until ${fmt.resetTime(soonest.a.until)}`, `${esc(soonest.account.name)} frees up first, in ${fmt.until(soonest.a.until)}`]
      : list.some(r => r.a.tooBig.length)
        ? ['danger', 'sleepy', 'Too big to finish in one go', 'Split it into smaller jobs']
        : ['muted', 'normal', 'No reliable estimate yet', ''];
  const face = { ...(account || soonest?.account || list[0].account) };
  face.mascot = { ...face.mascot, eyes: said[1] };
  const projects = [{ value: '', label: 'Something new' }, ...known.map(p => ({ value: p.name, label: `${p.name} · ${p.runs} runs` }))];
  const lengths = Object.keys(list[0].entry.advice.lengths).map(Number).sort((x, y) => x - y).map(h => ({ value: h, label: jobLabel(h) }));
  return `<div class="card fc-advisor">
    <div class="card-head"><h2>Run it now or wait</h2><span class="info-tip" data-tip="${tip(JOB_NOTE)}" aria-label="How jobs are sized">${ICONS.info}</span></div>
    <div class="fc-picks">
      <div class="fc-pick"><span>Running</span>${select('project', projects, project ? project.name : '')}</div>
      ${project ? '' : `<div class="fc-pick"><span>Job length</span>${segmented('job', lengths, jobHours)}</div>`}
    </div>
    <div class="fc-verdict tone-${said[0]}"><span class="fc-mascot" style="--account:${colorHex(face.color)}">${mascotSVG(face, 48)}</span>
      <div><h3>${said[2]}</h3>${said[3] ? `<p>${said[3]}</p>` : ''}</div>${fits.length ? button('Open', { attrs: `data-open="${esc(account.id)}"` }) : ''}</div>
    <div class="fc-jobs">${list.map(r => jobRow(r, project)).join('')}</div>
  </div>`;
}

// What shows until the first forecast is ready: the page's own shape, never half-filled numbers.
const loading = () => `<div class="fc-banner tone-muted">${skeleton('84px', '84px')}<div class="fc-lines">${skeleton('280px', '22px')}${skeleton('200px', '14px')}</div></div>
  <div class="card">${skeleton('100%', '210px')}</div>
  <div class="fc-tiles">${[0, 1, 2].map(placeholderTile).join('')}</div>
  <div class="card">${skeleton('100%', '360px')}</div>`;

function body() {
  const list = state.forecast ? rows() : [];
  if (!state.forecast || (!list.some(r => r.entry) && list.some(r => r.note === 'checking'))) return loading();
  if (!list.length) {
    return `<div class="card empty-card">${mascotSVG({ color: 1, mascot: { eyes: 'sleepy' } }, 72)}<b>Nothing to forecast yet</b>`
      + '<span>Forecasts learn from usage limits. Sign in to the Claude or Codex CLI on an account and its windows appear here.</span></div>';
  }
  const tiles = list.length > 1 ? `<div class="fc-tiles">${list.map(tile).join('')}</div>` : '';
  const cards = list.map(accountCard).join('');
  return list.some(r => r.entry) ? `${banner()}${advisor()}${tiles}${cards}${rhythm()}${weekCard()}${learningCard()}` : `${tiles}${cards}`;
}

// Charts size to their container, so they wait until the page is visible.
function drawCharts() {
  if (!state.forecast) return;
  for (const el of $$('.fc-chart', root)) {
    if (!el.clientWidth) continue;
    const [id, minutes] = (el.dataset.chart || el.dataset.activity).split(':');
    const entry = state.forecast.accounts.find(a => a.id === id);
    if (!entry) continue;
    if (el.dataset.activity !== undefined) {
      const { from, tokens } = entry.recent;
      if (!tokens.some(Boolean)) {
        el.innerHTML = '<div class="empty">No activity in the last 24 hours</div>';
        continue;
      }
      const buckets = tokens.map((value, i) => ({
        label: fmt.hour(new Date(from + i * HOUR).getHours()),
        tipTitle: `${fmt.weekday(from + i * HOUR)} ${fmt.time(from + i * HOUR, { hour: 'numeric', minute: '2-digit' })}`,
        values: [value],
      }));
      el.innerHTML = stackedBars({ width: el.clientWidth, height: el.clientHeight, buckets, series: [{ name: 'Activity', color: colorHex(accountById(id).color) }], format: fmt.tokens });
      continue;
    }
    const w = entry.windows.find(x => x.minutes === Number(minutes));
    if (w) el.innerHTML = projectionChart({ width: el.clientWidth, height: el.clientHeight, start: w.start, end: w.resetsAt, now: state.forecast.generatedAt, percent: w.percent, curve: w.curve, hitAt: w.hitAt });
  }
  const week = $('#fcWeek', root);
  if (week?.clientWidth) {
    const { week: slots } = state.forecast;
    const peak = Math.max(1, ...slots);
    const levels = [0, 1, 2, 3, 4, 5].map(i => cssVar(`--seq-${i}`));
    const cells = WEEKDAYS.map((_, d) => Array.from({ length: 24 }, (_, h) => {
      const value = slots[d * 24 + h];
      return { value, tip: tipRows(`${WEEKDAYS[d]} · ${fmt.hour(h)}`, [['Expected', `${Math.round(value / peak * 100)}% of your busiest hour`]]) };
    }));
    week.innerHTML = heatGrid({ width: week.clientWidth, height: 210, cells, rowLabels: WEEKDAYS, colLabels: Array.from({ length: 24 }, (_, h) => (h % 3 ? '' : fmt.hour(h))), levels });
  }
}

export function render() {
  const strip = $('.fc-tiles', root)?.scrollLeft || 0;
  root.innerHTML = `
    <div class="page-head"><h1>Forecast</h1><span class="info-tip" data-tip="${tip(INFO)}" aria-label="About forecasts">${ICONS.info}</span></div>
    <div class="stack">${body()}</div>`;
  const tiles = $('.fc-tiles', root);
  if (tiles) tiles.scrollLeft = strip;
  drawCharts();
}

export async function load() {
  try {
    state.forecast = await api.forecast();
  } catch {
    state.forecast ||= { accounts: [] };
  }
  render();
}

export function mount(el) {
  root = el;
  new ResizeObserver(() => drawCharts()).observe(root);
  on(root, 'click', '[data-jump]', tileEl => document.getElementById(`fc-${tileEl.dataset.jump}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  on(root, 'click', '[data-open]', openEl => launch(openEl.dataset.open));
  onSegment(root, 'job', hours => {
    jobHours = Number(hours);
    render();
  });
  onSelect(root, 'project', name => {
    jobProject = name;
    render();
  });
}
