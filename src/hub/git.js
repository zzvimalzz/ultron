'use strict';
// Git for delegations, always as an argument list (never a shell). Shared by the hub and Ultron's runner.
const { execFile, execFileSync } = require('child_process');
const { promisify } = require('util');

const OPTIONS = { timeout: 60 * 1000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 };
const complaint = err => new Error(String(err.stderr || err.message).trim().split('\n')[0]);

// Runs git in `cwd` and returns its output; a failure carries git's own first line of complaint.
function run(cwd, ...args) {
  try {
    return execFileSync('git', ['-C', cwd, ...args], { ...OPTIONS, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
  } catch (err) {
    throw complaint(err);
  }
}

// The same without blocking, for Ultron's own process: its window would freeze while git copies or merges a large repository.
async function runAsync(cwd, ...args) {
  try {
    return (await promisify(execFile)('git', ['-C', cwd, ...args], OPTIONS)).stdout.trim();
  } catch (err) {
    throw complaint(err);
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

module.exports = { run, runAsync, root, isClean };
