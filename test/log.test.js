'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ultron-log-'));
Object.assign(process.env, { HOME: TEMP, USERPROFILE: TEMP });

const { LOG_FILE, log, timed, clean } = require('../src/hub/log');

const entries = () => fs.readFileSync(LOG_FILE, 'utf8').trim().split('\n').map(line => JSON.parse(line));

test.after(() => fs.rmSync(TEMP, { recursive: true, force: true }));

test('errors lose secrets, addresses, paths and quoted text before they are written', () => {
  const message = clean(new Error(`ENOENT: open 'D:\\Clients\\Some Co\\plan.txt' for jo@example.com at https://host.example/x?k=1 with sk-${'a'.repeat(24)} said "hello there"\nstack`));
  assert.strictEqual(message, 'ENOENT: open \'<path>\' for <email> at <url> with <secret> said "…"');
  assert.strictEqual(clean(new Error('No such file: projects/some-co/state.md')), 'No such file: <note>');
  assert.strictEqual(clean(new SyntaxError('Unexpected token in "private reply"')), 'Invalid JSON');
});

test('timed logs how long it took and passes results and failures through', async () => {
  const fields = { tool: 'recall' };
  assert.strictEqual(await timed('hub.tool', fields, () => { fields.hits = 2; return 'found'; }), 'found');
  await assert.rejects(timed('sync.upload', {}, async () => { throw new Error("Couldn't reach the server"); }), /reach/);
  const [ok, failed] = entries();
  assert.deepStrictEqual([ok.event, ok.tool, ok.hits, ok.ok], ['hub.tool', 'recall', 2, true]);
  assert.ok(Number.isInteger(ok.ms) && !Number.isNaN(Date.parse(ok.at)));
  assert.deepStrictEqual([failed.ok, failed.error], [false, "Couldn't reach the server"]);
});

test('a full log moves aside and a new one starts', () => {
  fs.writeFileSync(LOG_FILE, 'x'.repeat(3 * 1024 * 1024));
  log('app.start', { version: '0.0.0' });
  assert.ok(fs.statSync(`${LOG_FILE}.1`).size > 2 * 1024 * 1024);
  assert.strictEqual(entries().length, 1);
});
