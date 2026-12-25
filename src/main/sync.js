'use strict';
// Shares this device's usage totals and project folder names with the user's own sync server and merges what the other devices shared.
// The server is any HTTPS service with PUT/DELETE /v1/devices/<id> that answers { devices: [...] }; it holds nothing but these snapshots.
const crypto = require('crypto');
const fs = require('fs');
const { claudeAccountId } = require('./profiles');
const { readJson, writeJson } = require('../hub/files');
const { timed } = require('../hub/log');
const { fromRows, isRow } = require('./usage/buckets');

const SYNC_MS = 10 * 60 * 1000;
const FIRST_SYNC_MS = 20 * 1000;
const TIMEOUT_MS = 20 * 1000;
const OTHER_NAME = 'VS Code & CLI';

// Accounts are matched across devices by a keyed hash of something that identifies them, so the server never sees an address or id.
// Claude's CLI doesn't always report an email, so its own account id comes first.
const hmac = (token, text) => crypto.createHmac('sha256', token).update(text).digest('hex').slice(0, 32);
const identityOf = a => (a.provider === 'claude' && claudeAccountId(a)) || a.emailHash;

function validUrl(text) {
  if (!text) return '';
  let url;
  try { url = new URL(text); } catch { throw new Error('Enter a valid server URL'); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) throw new Error('The server URL must start with https://');
  return url.origin + url.pathname.replace(/\/+$/, '');
}

async function createSync({ store, usage, accounts, tokenFile, cacheFile, secrets, onChange }) {
  const settings = () => store.get().sync;
  const readToken = async () => { try { return await secrets.decrypt(fs.readFileSync(tokenFile)); } catch { return ''; } };
  const emptyCache = key => ({ key, devices: [], forgotten: [], lastSyncAt: 0 });
  const connect = ({ enabled, url }, secret, queue = Promise.resolve()) => ({
    enabled, url, secret, queue, key: url && secret ? hmac(secret, `device-sync-cache:${url}`) : '',
  });
  let connection = connect(settings(), await readToken());
  const saved = readJson(cacheFile, null);
  let cache = connection.key && saved?.key === connection.key && Array.isArray(saved.devices) && Array.isArray(saved.forgotten) ? saved : emptyCache(connection.key);
  let error = '';

  const ready = () => connection.enabled && Boolean(connection.key);
  const others = () => ready() ? cache.devices.filter(d => !cache.forgotten.includes(d.deviceId)) : [];
  const persist = () => { try { writeJson(cacheFile, cache); } catch { /* Keep the in-memory state if the cache can't be written. */ } };

  function keyOf(secret, list) {
    const identities = new Map(list.map(a => {
      const identity = identityOf(a);
      return [a.id, identity ? `${a.provider}:${identity}` : `${store.get().deviceId}:${a.id}`];
    }));
    return id => hmac(secret, identities.get(id) || 'other');
  }

  function accountNames(list, key, used) {
    const names = Object.fromEntries(list.map(a => [key(a.id), { name: a.name, provider: a.provider, color: a.color }]).filter(([id]) => used.has(id)));
    if (used.has(key('other'))) names[key('other')] = { name: OTHER_NAME, provider: 'claude', color: 0 };
    return names;
  }

  const deviceInfo = () => ({ deviceId: store.get().deviceId, name: settings().deviceName || 'This PC' });

  async function send(current, method, id, body) {
    let res;
    try {
      res = await fetch(`${current.url}/v1/devices/${encodeURIComponent(id)}`, {
        method, headers: { authorization: `Bearer ${current.secret}`, 'content-type': 'application/json' },
        body: body && JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new Error("Couldn't reach the server");
    }
    if (res.status === 401 || res.status === 403) throw new Error('The server rejected the token');
    if (!res.ok) throw new Error(`The server answered ${res.status}`);
    const reply = await res.json().catch(() => null);
    if (!reply || !Array.isArray(reply.devices)) throw new Error("The server's answer wasn't understood");
    return reply.devices.filter(d => d && typeof d.deviceId === 'string' && typeof d.name === 'string' && Array.isArray(d.rows) && d.rows.every(isRow));
  }

  function remember(devices) {
    cache.devices = devices.filter(d => d.deviceId !== store.get().deviceId);
    persist();
  }

  function enqueue(current, action) {
    const task = current.queue.then(() => { if (current === connection) return action(); });
    current.queue = task.catch(() => {});
    return task;
  }

  async function upload(current) {
    const list = accounts();
    const key = keyOf(current.secret, list);
    const updatedAt = Date.now();
    const data = await usage.snapshot(list, key, updatedAt);
    if (current !== connection) return;
    const names = accountNames(list, key, new Set(data.rows.map(r => r[1])));
    const snap = { v: 1, ...deviceInfo(), updatedAt, accounts: names, ...data };
    const devices = await send(current, 'PUT', snap.deviceId, snap);
    if (current !== connection) return;
    cache.lastSyncAt = Date.now();
    error = '';
    remember(devices);
  }

  function syncNow() {
    if (!ready()) return Promise.resolve();
    const current = connection;
    current.upload ||= enqueue(current, () => timed('sync.upload', {}, () => upload(current))
      .catch(err => { if (current === connection) error = err.message; }))
      .finally(() => { current.upload = null; if (current === connection) onChange(); });
    return current.upload;
  }

  async function forget(id) {
    if (!ready()) throw new Error('Sync is not set up');
    if (!others().some(d => d.deviceId === id)) return view();
    const current = connection;
    await enqueue(current, async () => {
      const devices = await send(current, 'DELETE', id);
      if (current !== connection) return;
      if (!cache.forgotten.includes(id)) cache.forgotten.push(id);
      remember(devices);
      onChange();
    });
    return view();
  }

  function showForgotten() {
    cache.forgotten = [];
    persist();
    onChange();
    syncNow();
    return view();
  }

  async function merged(options) {
    const list = accounts();
    if (!ready()) return usage.query(list, { ...options, account: 'all' });
    const current = connection;
    const now = Date.now();
    const key = keyOf(current.secret, list);
    const data = await usage.query(list, { ...options, keyOf: key }, now);
    if (current !== connection) return usage.query(list, { ...options, account: 'all' });
    const names = accountNames(list, key, new Set(Object.keys(data.lastActivity)));
    return fromRows(others(), options, now, { ...data, ...deviceInfo(), accounts: names });
  }

  async function save({ token: plain, ...patch }) {
    // Before anything is read: the rest runs in one go, so two saves can't undo each other.
    const sealed = plain?.trim() ? await secrets.encrypt(plain.trim()) : null;
    const next = { ...settings(), ...patch };
    if (patch.url !== undefined) next.url = validUrl(patch.url.trim());
    const secret = plain === undefined ? connection.secret : plain.trim();
    const previous = connection;
    if (secret !== previous.secret) {
      if (sealed) fs.writeFileSync(tokenFile, sealed);
      else fs.rmSync(tokenFile, { force: true });
    }
    const renamed = next.deviceName !== settings().deviceName;
    store.update({ sync: next });
    if (renamed || next.enabled !== previous.enabled || next.url !== previous.url || secret !== previous.secret) {
      connection = connect(next, secret);
      if (connection.key === previous.key) connection.queue = previous.queue;
      else { cache = emptyCache(connection.key); persist(); }
      error = '';
    }
    syncNow();
    return view();
  }

  function view() {
    const { enabled, url, deviceName } = settings();
    return {
      enabled, url, deviceName, hasToken: Boolean(connection.secret), error, lastSyncAt: cache.lastSyncAt, hasForgotten: cache.forgotten.length > 0,
      devices: others().map(d => ({ id: d.deviceId, name: d.name, updatedAt: d.updatedAt })),
    };
  }

  function start() {
    setTimeout(syncNow, FIRST_SYNC_MS);
    setInterval(syncNow, SYNC_MS);
  }

  return { start, syncNow, merged, save, forget, showForgotten, view };
}

module.exports = { createSync };
