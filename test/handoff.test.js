'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { handoffNote } = require('../src/main/handoff');

test('a handoff note carries the work over and leaves secrets out', () => {
  const key = ['-----BEGIN', 'PRIVATE KEY-----\nabc123\n-----END PRIVATE KEY-----'].join(' ');
  const password = ['password', 'correct-horse-battery'].join(' = ');
  const note = handoffNote({
    from: 'Alpha',
    session: { cwd: 'C:\work\demo', title: 'Add the export button' },
    conversation: `User: add an export button\n${password}\n${key}\nAssistant: the button is in, tests are next`,
    changes: '## main\n M app.js',
  });
  assert.match(note, /# Handoff from Alpha/);
  assert.match(note, /Add the export button/);
  assert.match(note, /M app\.js/);
  assert.match(note, /tests are next/);
  assert.ok(!note.includes('correct-horse-battery'));
  assert.ok(!note.includes('abc123'));
});
