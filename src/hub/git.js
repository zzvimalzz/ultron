'use strict';
// Git for delegations, always as an argument list (never a shell). Shared by the hub and Ultron's runner.
const { execFileSync } = require('child_process');

const TIMEOUT_MS = 60 * 1000;

// Runs git in `cwd` and returns its output; a failure carries git's own first line of complaint.
function run(cwd, ...args) {
  try {
    return execFileSync('git', ['-C', cwd, ...args], { timeout: TIMEOUT_MS, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, maxBuffer: 16 * 1024 * 1024 }).toString().trim();
  } catch (err) {
    throw new Error(String(err.stderr || err.message).trim().split('\n')[0]);
  }
}

// The repository a folder belongs to, or null when it isn't in one (or has no commit yet).
function root(folder) {
  try {
    run(folder, 'rev-parse', '--verify', 'HEAD');
    return run(folder, 'rev-parse', '--show-toplevel');
  } catch {
    return null;
  }
}

const isClean = folder => run(folder, 'status', '--porcelain') === '';

module.exports = { run, root, isClean };
