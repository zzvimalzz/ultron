'use strict';
// What one device shares with the others: token totals by account and model, plus the project folder name and source
// each session worked in. Never transcripts, full paths or titles.
const path = require('path');
const { attribute } = require('./attribution');
const {
  buildTimeline, createRhythm, largestFirst, sourceList, prettyModel, projectName, sourceName, rangeStart, startOfBucket, startOfDay, HOUR, DAY,
} = require('./aggregate');

const KEEP_DAYS = 400;
// A week stays hourly so the 24H range and the week heatmap work across devices; older usage is daily.
const HOURLY_MS = 8 * DAY;

// Row: [bucketStart, accountKey, model, input, cacheWrite, cacheRead, output, responses, activeMs, sessions].
// Active time and sessions ride on the row with an empty model.
// Work row: [bucketStart, accountKey, project, source, tokens, sessions, lastActive].
const ROW_LENGTH = 10;
const WORK_LENGTH = 7;

function snapshotUsage(records, ctx, accounts, keyOf, now = Date.now()) {
  const since = now - KEEP_DAYS * DAY;
  const rows = new Map();
  const work = new Map();
  const seen = new Set();
  const counted = new Set();
  const bucketOf = t => (now - t < HOURLY_MS ? startOfBucket(t, 'hour') : startOfDay(t));
  const entry = (map, id, blank) => {
    const key = id.join('|');
    if (!map.has(key)) map.set(key, [...id, ...blank]);
    return map.get(key);
  };

  for (const [file, rec] of Object.entries(records)) {
    const key = keyOf(attribute(file, rec, ctx, accounts));
    const isSubagent = file.includes(`${path.sep}subagents${path.sep}`);
    const lastBlock = rec.blocks[rec.blocks.length - 1];
    const project = projectName(rec.cwd);
    const source = sourceName(rec.entrypoint);
    const rowFor = (t, model) => entry(rows, [bucketOf(t), key, model], [0, 0, 0, 0, 0, 0, 0]);
    const workFor = t => {
      const w = entry(work, [bucketOf(t), key, project, source], [0, 0, 0]);
      if (lastBlock) w[6] = Math.max(w[6], lastBlock[0] + lastBlock[1]);
      return w;
    };

    for (const [t, model, input, cacheWrite, cacheRead, output, id] of rec.msgs) {
      if (t < since || seen.has(id)) continue;
      seen.add(id);
      const row = rowFor(t, prettyModel(model));
      row[3] += input; row[4] += cacheWrite; row[5] += cacheRead; row[6] += output; row[7]++;
      if (!isSubagent) workFor(t)[4] += input + cacheWrite + cacheRead + output;
    }
    if (isSubagent) continue;
    for (const [start, duration] of rec.blocks) {
      if (start < since) continue;
      rowFor(start, '')[8] += duration;
      workFor(start);
    }
    const sid = rec.sessionId || file;
    if (rec.blocks.length && rec.blocks[0][0] >= since && !counted.has(sid)) {
      counted.add(sid);
      rowFor(rec.blocks[0][0], '')[9]++;
      workFor(rec.blocks[0][0])[5]++;
    }
  }
  return { rows: [...rows.values()], work: [...work.values()] };
}

const shaped = (length, textAt) => row => Array.isArray(row) && row.length === length
  && row.every((v, i) => (textAt.includes(i) ? typeof v === 'string' : Number.isFinite(v)));
const isRow = shaped(ROW_LENGTH, [1, 2]);
const isWork = shaped(WORK_LENGTH, [1, 2, 3]);

// `devices` are snapshots: { deviceId, name, updatedAt, accounts: { key: { name, provider, color } }, rows, work }.
// The result has the shape the Usage page reads. A device that predates `work` adds to everything except projects and sources.
function fromRows(devices, { account = 'all', range = '30d' } = {}, now = Date.now()) {
  const since = rangeStart(range, now);
  const totals = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0, total: 0, messages: 0, sessions: 0, activeMs: 0 };
  const perAccount = {};
  const lastActivity = {};
  const accounts = {};
  const models = new Map();
  const projects = new Map();
  const sources = new Map();
  const points = [];
  const perDevice = [];
  const { rhythm, add: addResponses } = createRhythm(now);
  const inRange = t => t + (now - t < HOURLY_MS ? HOUR : DAY) > since;
  let first = Infinity;

  for (const device of devices) {
    const mine = { id: device.deviceId, name: device.name, updatedAt: device.updatedAt, total: 0, activeMs: 0 };
    for (const [key, info] of Object.entries(device.accounts || {})) {
      if (accounts[key]) continue;
      // Two different accounts with one name get told apart by the device they live on.
      const taken = Object.values(accounts).some(a => a.name === info.name);
      accounts[key] = { id: key, ...info, name: taken ? `${info.name} · ${device.name}` : info.name };
    }
    for (const row of device.rows.filter(isRow)) {
      const [t, key, model, input, cacheWrite, cacheRead, output, messages, activeMs, sessions] = row;
      if (account === 'all' || account === key) addResponses(t, messages);
      if (!inRange(t)) continue;
      const tokens = input + cacheWrite + cacheRead + output;
      const pa = (perAccount[key] ||= { total: 0, output: 0, messages: 0, activeMs: 0 });
      pa.total += tokens; pa.output += output; pa.messages += messages; pa.activeMs += activeMs;
      lastActivity[key] = Math.max(lastActivity[key] || 0, t);
      if (account !== 'all' && account !== key) continue;
      first = Math.min(first, t);
      totals.input += input; totals.cacheWrite += cacheWrite; totals.cacheRead += cacheRead; totals.output += output;
      totals.total += tokens; totals.messages += messages; totals.sessions += sessions; totals.activeMs += activeMs;
      mine.total += tokens; mine.activeMs += activeMs;
      if (model) {
        const m = models.get(model) || { model, total: 0, output: 0, messages: 0 };
        m.total += tokens; m.output += output; m.messages += messages;
        models.set(model, m);
      }
      if (tokens) points.push({ t, acct: key, tokens, output });
    }
    for (const [t, key, name, source, tokens, sessions, lastActive] of (Array.isArray(device.work) ? device.work : []).filter(isWork)) {
      if (!inRange(t) || (account !== 'all' && account !== key)) continue;
      const p = projects.get(name) || { name, total: 0, sessions: 0, lastActive: 0 };
      p.total += tokens; p.sessions += sessions; p.lastActive = Math.max(p.lastActive, lastActive);
      projects.set(name, p);
      sources.set(source, (sources.get(source) || 0) + tokens);
    }
    perDevice.push(mine);
  }

  const top = [...models.values()].sort((a, b) => b.messages - a.messages)[0];
  return {
    generatedAt: now,
    scope: 'all',
    range,
    totals,
    topModel: top ? { model: top.model, share: top.messages / totals.messages } : null,
    models: largestFirst([...models.values()]),
    timeline: buildTimeline(points, range, since, first, now),
    rhythm,
    projects: largestFirst([...projects.values()]),
    sources: sourceList(sources),
    perAccount,
    lastActivity,
    accounts: Object.values(accounts),
    devices: largestFirst(perDevice),
  };
}

module.exports = { snapshotUsage, fromRows, isRow };
