'use strict';
// The check an implement job's copy must pass before the job counts as done: the project's own `npm test`, run by Ultron on the
// copy. A test script the delegate changed is not run, because Ultron runs it outside the delegate's sandbox.
const fs = require('fs');
const path = require('path');
const git = require('../hub/git');
const { spawnCli, which, killTree } = require('../hub/cli');

const TIMEOUT_MS = 10 * 60 * 1000;
const TAIL_CHARS = 1500;
// Colour codes from a test runner are noise in a message.
const ANSI = /\x1b\[[0-9;]*m/g;

const testScript = json => { try { return JSON.parse(json).scripts?.test || ''; } catch { return ''; } };

// 'none' (no npm test to run), 'changed' (the delegate edited the script) or 'ready'.
function status(job) {
  let now = '';
  try { now = testScript(fs.readFileSync(path.join(job.workdir, 'package.json'), 'utf8')); } catch { /* no package.json */ }
  if (!now || !which('npm')) return 'none';
  let before = '';
  try { before = testScript(git.run(job.worktree, 'show', `${job.base}:${git.run(job.workdir, 'rev-parse', '--show-prefix')}package.json`)); } catch { /* it is new */ }
  return now === before ? 'ready' : 'changed';
}

// Runs the tests in the copy. `onStart(pid)` lets the runner stop them. Resolves { ok, tail }: the end of what they printed.
function runTests(dir, onStart) {
  return new Promise(resolve => {
    const child = spawnCli(which('npm'), ['test'], { cwd: dir, env: { ...process.env, CI: '1' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    onStart(child.pid);
    let output = '';
    const collect = chunk => { output = (output + chunk).slice(-TAIL_CHARS); };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    const timer = setTimeout(() => { output += '\nTimed out'; killTree(child.pid); }, TIMEOUT_MS);
    const end = ok => { clearTimeout(timer); resolve({ ok, tail: output.replace(ANSI, '').trim() }); };
    child.once('error', err => { output += err.message; end(false); });
    child.once('close', code => end(code === 0));
  });
}

module.exports = { status, runTests };
