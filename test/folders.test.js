'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startFolders } = require('../src/main/folders');

test('start folders put the last pick first, then recent sessions, then home', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ultron-folders-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const [home, saved, older, newer] = ['home', 'saved', 'older', 'newer'].map(name => {
    const dir = path.join(root, name);
    fs.mkdirSync(dir);
    return dir;
  });
  const sessions = [
    { cwd: older, lastActivity: 1 },
    { cwd: newer, lastActivity: 3 },
    { cwd: newer.toUpperCase(), lastActivity: 2 },
    { cwd: saved, lastActivity: 4 },
    { cwd: path.join(root, 'gone'), lastActivity: 5 },
    { cwd: root, lastActivity: 6, parent: 'a-session' },
  ];
  const names = list => list.map(f => f.name);
  assert.deepStrictEqual(names(startFolders(sessions, saved, home)), ['saved', 'newer', 'older', 'Home folder']);
  assert.deepStrictEqual(names(startFolders(sessions, home, home)), ['Home folder', 'saved', 'newer', 'older']);
  assert.deepStrictEqual(names(startFolders([], undefined, home)), ['Home folder']);
});
