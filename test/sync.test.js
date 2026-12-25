'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const TEMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ultron-sync-'));
Object.assign(process.env, { HOME: TEMP, USERPROFILE: TEMP, LOCALAPPDATA: path.join(TEMP, 'Local'), APPDATA: path.join(TEMP, 'Roaming') });

const { emptyRecord, readLines } = require('../src/main/usage/parsers');
const { aggregate } = require('../src/main/usage/aggregate');
const { snapshotUsage, fromRows } = require('../src/main/usage/buckets');
const { createSync } = require('../src/main/sync');
const { claudeTurn, jsonl, HOUR, DAY } = require('./fixtures');

const NOW = Date.now();
const noContext = { sessionOwner: new Map(), firstLaunch: {} };
const account = { id: 'claude-a', provider: 'claude', name: 'Claude Work', color: 2, emailHash: 'hash-of-an-email' };

// One session per turn, 1160 tokens each, at the given ages.
function recordsAt(ages, accountId = account.id) {
  return Object.fromEntries(ages.map((age, i) => {
    const turn = claudeTurn({ sessionId: `s${i}`, cwd: path.join(TEMP, 'secret-project'), t: NOW - age, model: 'claude-opus-5-5', id: `m${i}` });
    return [path.join(TEMP, `s${i}.jsonl`), { ...readLines(emptyRecord(), 'claude', jsonl(turn)), provider: 'claude', account: accountId }];
  }));
}

const ages = [3 * HOUR, 30 * HOUR, 5 * DAY, 40 * DAY];
const keyOf = id => `key-${id}`;
const usageOf = (records, accounts = [account]) => snapshotUsage(records, noContext, accounts, keyOf, NOW);
const device = (id, shared, extra = {}) => ({ deviceId: id, name: id, updatedAt: NOW, accounts: { [keyOf(account.id)]: { name: 'Claude Work', provider: 'claude', color: 2 } }, ...shared, ...extra });

test('merged totals match the local totals for every range', () => {
  const records = recordsAt(ages);
  const shared = usageOf(records);
  for (const range of ['24h', '7d', '30d', '90d', 'all']) {
    const local = aggregate(records, noContext, [account], { range }, NOW);
    const merged = fromRows([device('a', shared)], { range }, NOW);
    for (const field of ['total', 'input', 'cacheWrite', 'cacheRead', 'output', 'messages', 'sessions']) {
      assert.strictEqual(merged.totals[field], local.totals[field], `${range} ${field}`);
    }
    assert.strictEqual(merged.timeline.unit, local.timeline.unit, range);
    assert.strictEqual(merged.timeline.buckets.reduce((s, b) => s + b.total, 0), local.timeline.buckets.reduce((s, b) => s + b.total, 0), range);
    assert.deepStrictEqual(merged.projects, local.projects, `${range} projects`);
    assert.deepStrictEqual(merged.sources, local.sources, `${range} sources`);
    assert.deepStrictEqual(merged.rhythm, local.rhythm, `${range} heatmap`);
  }
});

test('a snapshot holds hourly rows for the last week, daily rows before, and only the folder name of a project', () => {
  const shared = usageOf(recordsAt(ages));
  const dayStart = t => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
  assert.ok(shared.rows.some(r => r[0] % HOUR === 0 && NOW - r[0] < 3 * DAY && r[2] === 'Opus 5.5'));
  assert.ok(shared.rows.some(r => r[0] % HOUR === 0 && NOW - r[0] > 4 * DAY && NOW - r[0] < 6 * DAY));
  assert.ok(shared.rows.filter(r => NOW - r[0] > 8 * DAY + HOUR).every(r => r[0] === dayStart(r[0])));
  assert.ok(shared.work.some(w => w[2] === 'secret-project'));
  assert.ok(!JSON.stringify(shared).includes(JSON.stringify(TEMP).slice(1, -1)), 'no full path leaves the device');
});

test('devices add up, and an account with the same key on two devices is one account', () => {
  const laptop = device('laptop', usageOf(recordsAt([HOUR, 2 * HOUR])));
  const desktop = device('desktop', usageOf(recordsAt([3 * HOUR])), { name: 'Desktop' });
  const merged = fromRows([laptop, desktop], { range: '24h' }, NOW);
  assert.strictEqual(merged.totals.total, 3 * 1160);
  assert.strictEqual(merged.accounts.length, 1);
  assert.deepStrictEqual(merged.devices.map(d => [d.name, d.total]), [['laptop', 2 * 1160], ['Desktop', 1160]]);
  assert.strictEqual(fromRows([laptop, desktop], { range: '24h', account: 'nobody' }, NOW).totals.total, 0);
});

test('malformed rows from a server are ignored', () => {
  const good = usageOf(recordsAt([HOUR]));
  const merged = fromRows([device('a', { rows: [...good.rows, [1, 2, 3], ['x'], null], work: [...good.work, [1], null] })], { range: '24h' }, NOW);
  assert.strictEqual(merged.totals.total, 1160);
  assert.deepStrictEqual(merged.projects.map(p => p.name), ['secret-project']);
  assert.deepStrictEqual(fromRows([device('old', { rows: good.rows })], { range: '24h' }, NOW).projects, [], 'a device without project data still adds up');
});

test('the rolling cutoff clips local usage exactly and estimates only the overlapping part of remote buckets', () => {
  const now = new Date(2026, 11, 6, 14, 30).getTime();
  const since = now - DAY;
  const bucket = since - HOUR / 2;
  const home = path.join(TEMP, 'project');
  const records = { 'thread.jsonl': { account: account.id, cwd: home, blocks: [[since - 60000, 120000]], msgs: [
    [since - 60000, 'model', 100, 0, 0, 0, 'earlier'], [since + 60000, 'model', 100, 0, 0, 0, 'later'],
  ] } };
  const options = { range: '24h' };
  const exact = aggregate(records, noContext, [account], { ...options, keyOf }, now);
  const local = device('local', exact);
  const remote = device('remote', { rows: [
    [bucket, keyOf(account.id), 'model', 200, 0, 0, 0, 2, 0, 0],
    [bucket, keyOf(account.id), '', 0, 0, 0, 0, 0, 120000, 2],
  ], work: [[bucket, keyOf(account.id), 'project', 'Other', 200, 2, since + 60000]] }, { updatedAt: now });

  const merged = fromRows([remote], options, now, local);
  assert.deepStrictEqual([merged.totals.total, merged.totals.activeMs, merged.totals.sessions], [200, 120000, 2]);
  assert.deepStrictEqual(merged.devices.map(d => [d.id, d.total, d.activeMs]), [['local', 100, 60000], ['remote', 100, 60000]]);
  assert.strictEqual(merged.projects[0].total, 200);
  assert.strictEqual(merged.timeline.buckets.reduce((total, b) => total + b.total, 0), 200);
  assert.strictEqual(merged.approximate, true);
  const offline = fromRows([{ ...remote, updatedAt: since - 60000 }], options, now, local);
  assert.deepStrictEqual(offline.totals, exact.totals);
  assert.strictEqual(offline.approximate, false);
});

// A sync server in a few lines: it keeps each device's last snapshot and answers with all of them.
function fakeServer(token, beforePut = async () => {}) {
  const saved = new Map();
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', async () => {
      requests.push({ method: req.method, url: req.url, auth: req.headers.authorization, body });
      if (req.headers.authorization !== `Bearer ${token}`) { res.writeHead(401).end(); return; }
      const id = req.url.split('/').pop();
      if (req.method === 'PUT') { await beforePut(); saved.set(id, JSON.parse(body)); }
      if (req.method === 'DELETE') saved.delete(id);
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ devices: [...saved.values()] }));
    });
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ server, saved, requests, url: `http://127.0.0.1:${server.address().port}` })));
}

async function newDevice(name, accounts, records) {
  const dir = fs.mkdtempSync(path.join(TEMP, 'device-'));
  const config = { deviceId: `${name}-0000-4000-8000-000000000000`, sync: { enabled: false, url: '', deviceName: '' } };
  const store = { get: () => config, update: patch => Object.assign(config, patch) };
  const usage = {
    snapshot: async (list, key, now) => snapshotUsage(records, noContext, list, key, now),
    query: async (list, options, now) => aggregate(records, noContext, list, options, now),
  };
  const secrets = { encrypt: async text => Buffer.from(`sealed:${text}`), decrypt: async bytes => bytes.toString().replace('sealed:', '') };
  const open = () => createSync({ store, usage, accounts: () => accounts, tokenFile: path.join(dir, 'token.bin'), cacheFile: path.join(dir, 'devices.json'), secrets, onChange() {} });
  return { config, sync: await open(), open, dir };
}

test('two devices share totals through the server and match accounts by email without sending it', async () => {
  const { server, saved, requests, url } = await fakeServer('shared-token');
  try {
    const laptop = await newDevice('laptop', [account], recordsAt([HOUR]));
    const desktop = await newDevice('desktop', [{ ...account, id: 'claude-b', name: 'Claude' }], recordsAt([2 * HOUR, 3 * HOUR], 'claude-b'));
    for (const [d, name] of [[laptop, 'Laptop'], [desktop, 'Desktop']]) {
      await d.sync.save({ enabled: true, url, deviceName: name, token: 'shared-token' });
      await d.sync.syncNow();
    }
    await laptop.sync.syncNow();

    const view = laptop.sync.view();
    assert.strictEqual(view.error, '');
    assert.deepStrictEqual(view.devices.map(d => d.name), ['Desktop']);
    const merged = await laptop.sync.merged({ range: '24h' });
    assert.strictEqual(merged.totals.total, 3 * 1160);
    assert.strictEqual(merged.accounts.length, 1, 'the same email on both devices is one account');
    const [{ id }] = merged.accounts;
    assert.strictEqual(merged.perAccount[id]?.total, 3 * 1160, 'the page finds this PC’s account by its id');
    assert.strictEqual(merged.timeline.buckets.reduce((sum, b) => sum + (b.byAccount[id]?.total || 0), 0), 3 * 1160);
    assert.strictEqual(requests[0].auth, 'Bearer shared-token');
    assert.strictEqual(saved.size, 2);

    const sent = requests.map(r => r.body).join('');
    assert.ok(!sent.includes(account.emailHash) && !sent.includes(JSON.stringify(TEMP).slice(1, -1)) && !sent.includes('shared-token'));
    assert.ok(fs.existsSync(path.join(laptop.dir, 'token.bin')), 'the token is kept in its own file, not in the config');
    assert.ok(!JSON.stringify(laptop.config).includes('shared-token'));

    await laptop.sync.forget(desktop.config.deviceId);
    assert.deepStrictEqual(laptop.sync.view().devices, []);
    assert.ok(!saved.has(desktop.config.deviceId), 'the stored snapshot is deleted');
    await desktop.sync.syncNow();
    await laptop.sync.syncNow();
    assert.deepStrictEqual(laptop.sync.view().devices, [], 'new uploads stay hidden here');
    assert.strictEqual((await laptop.sync.merged({ range: '24h' })).totals.total, 1160);
    const reopened = await laptop.open();
    assert.ok(reopened.view().hasForgotten, 'hidden devices stay hidden across restarts');
    assert.deepStrictEqual(reopened.view().devices, []);
    assert.deepStrictEqual(reopened.showForgotten().devices.map(d => d.name), ['Desktop']);

    await laptop.sync.save({ url: `${url}/different`, token: 'new-token' });
    await laptop.sync.syncNow();
    assert.strictEqual(laptop.sync.view().lastSyncAt, 0);
    assert.deepStrictEqual(laptop.sync.view().devices, []);
    assert.deepStrictEqual((await laptop.open()).view().devices, [], 'a failed connection cannot inherit a different connection’s cache');
  } finally {
    server.close();
  }
});

test('a Claude account is matched across devices by its own account id, and different accounts with one name stay apart', async () => {
  const profile = (name, uuid) => {
    const dir = path.join(TEMP, name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ lastKnownAccountUuid: uuid }));
    return dir;
  };
  const claude = (id, dataDir) => ({ id, provider: 'claude', name: 'Claude 1', color: 2, dataDir });
  const { server, url } = await fakeServer('shared-token');
  try {
    const laptop = await newDevice('laptop', [claude('x', profile('p1', 'same-account'))], recordsAt([HOUR], 'x'));
    const desktop = await newDevice('desktop', [claude('y', profile('p2', 'same-account'))], recordsAt([2 * HOUR], 'y'));
    const stranger = await newDevice('stranger', [claude('z', profile('p3', 'another-account'))], recordsAt([3 * HOUR], 'z'));
    for (const [d, name] of [[laptop, 'Laptop'], [desktop, 'Desktop'], [stranger, 'Stranger']]) {
      await d.sync.save({ enabled: true, url, deviceName: name, token: 'shared-token' });
      await d.sync.syncNow();
    }
    await laptop.sync.syncNow();
    const merged = await laptop.sync.merged({ range: '24h' });
    assert.deepStrictEqual(merged.accounts.map(a => a.name), ['Claude 1', 'Claude 1 · Stranger']);
    assert.strictEqual(merged.totals.total, 3 * 1160);
  } finally {
    server.close();
  }
});

test('a wrong token, an unreachable server and a plain-http URL are reported in plain words', async () => {
  const { server, url } = await fakeServer('right');
  try {
    const d = await newDevice('laptop', [account], recordsAt([HOUR]));
    await d.sync.save({ enabled: true, url, token: 'wrong' });
    await d.sync.syncNow();
    assert.strictEqual(d.sync.view().error, 'The server rejected the token');
    server.close();
    await d.sync.syncNow();
    assert.strictEqual(d.sync.view().error, "Couldn't reach the server");
    await assert.rejects(d.sync.save({ url: 'http://example.org' }), /https/);
  } finally {
    server.close();
  }
});

test('an upload already in flight cannot restore data after switching servers', async () => {
  const entered = Promise.withResolvers();
  const hold = Promise.withResolvers();
  const old = await fakeServer('old-token', () => { entered.resolve(); return hold.promise; });
  const next = await fakeServer('next-token');
  try {
    const d = await newDevice('desktop', [account], recordsAt([HOUR]));
    old.saved.set('old-laptop', device('old-laptop', usageOf(recordsAt([2 * HOUR]))));
    await d.sync.save({ enabled: true, url: old.url, token: 'old-token' });
    const previousUpload = d.sync.syncNow();
    await entered.promise;
    await d.sync.save({ url: next.url, token: 'next-token' });
    await d.sync.syncNow();
    hold.resolve();
    await previousUpload;
    assert.deepStrictEqual(d.sync.view().devices, []);
    assert.strictEqual(d.sync.view().error, '');
    assert.deepStrictEqual((await d.open()).view().devices, []);
  } finally {
    hold.resolve();
    old.server.close();
    next.server.close();
  }
});
