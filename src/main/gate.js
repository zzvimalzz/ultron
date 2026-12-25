'use strict';
// The check an implement job's copy must pass before the job counts as done: the project's own `npm test`, run by Ultron on the
// copy. If the delegate changed a script that `npm test` runs, it is not run, because Ultron runs it outside the delegate's sandbox.
const fs = require('fs');
const path = require('path');
const { runAsync: git } = require('../hub/git');
const { spawnCli, which, killTree } = require('../hub/cli');

const TIMEOUT_MS = 10 * 60 * 1000;
const TAIL_CHARS = 1500;
// Colour codes from a test runner are noise in a message.
const ANSI = /\x1b\[[0-9;]*m/g;

const testScripts = json => { try { const { pretest, test, posttest } = JSON.parse(json).scripts || {}; return { pretest, test, posttest }; } catch { return {}; } };

// 'none' (no npm test to run), 'changed' (the delegate edited the script) or 'ready'.
async function status(job) {
  let now = {};
  try { now = testScripts(fs.readFileSync(path.join(job.workdir, 'package.json'), 'utf8')); } catch { /* no package.json */ }
  if (!now.test || !which('npm')) return 'none';
  let before = {};
  try { before = testScripts(await git(job.worktree, 'show', `${job.base}:${await git(job.workdir, 'rev-parse', '--show-prefix')}package.json`)); } catch { /* it is new */ }
  return JSON.stringify(now) === JSON.stringify(before) ? 'ready' : 'changed';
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
