'use strict';
// A delegate that changes code works in its own copy of the repository (a git worktree on its own branch), so nothing in the
// user's checkout moves until they merge it. Ultron makes the commit itself: the delegate only edits files.
const fs = require('fs');
const path = require('path');
const { runAsync: git } = require('../hub/git');
const { HUB_DIR } = require('../hub/files');

const WORK_DIR = path.join(HUB_DIR, 'work');
// Ultron's own commits never wait for the user's signing key.
const COMMITTER = ['-c', 'user.name=Ultron', '-c', 'user.email=ultron@localhost', '-c', 'commit.gpgSign=false'];
// The project's hooks run when the branch is merged. On the copy, a failing one would lose the delegate's work.
const NO_HOOKS = ['-c', 'core.hooksPath=/dev/null'];

// A generate job has no repository, only a folder of its own to save into.
function emptyFolder(record) {
  const workdir = path.join(WORK_DIR, record.id);
  fs.mkdirSync(workdir, { recursive: true });
  return { workdir };
}

// The copy holds only what is committed, so it borrows the dependencies of the real one (a junction). Only when the project
// ignores them: otherwise committing the copy would take the junction along.
const MODULES = 'node_modules';
const isIgnored = (repo, name) => git(repo, 'check-ignore', '-q', name).then(() => true, () => false);

async function create(record) {
  let base;
  try { base = await git(record.folder, 'rev-parse', '--verify', 'HEAD'); } catch { throw new Error("That folder isn't in a git repository with a commit"); }
  const repo = await git(record.folder, 'rev-parse', '--show-toplevel');
  const worktree = path.join(WORK_DIR, record.id);
  const branch = `ultron/${record.id}`;
  const target = await git(repo, 'rev-parse', '--abbrev-ref', 'HEAD');
  // Git's own answer, because the folder may be spelled differently from the root (short 8.3 names on Windows).
  const inside = await git(record.folder, 'rev-parse', '--show-prefix');
  await git(repo, 'worktree', 'add', '-b', branch, worktree, base);
  if (fs.existsSync(path.join(repo, MODULES)) && await isIgnored(repo, MODULES)) fs.symlinkSync(path.join(repo, MODULES), path.join(worktree, MODULES), 'junction');
  return { repo, worktree, branch, target, base, workdir: path.join(worktree, inside) };
}

// Commits whatever the delegate changed. `changes` is "3 files, +40 −2" for everything on the branch since it was made.
async function commit(record) {
  await git(record.worktree, 'add', '-A');
  if (await git(record.worktree, 'status', '--porcelain')) await git(record.worktree, ...COMMITTER, ...NO_HOOKS, 'commit', '-m', record.title);
  const sha = await git(record.worktree, 'rev-parse', 'HEAD');
  if (sha === record.base) return { commit: null, changes: '' };
  const rows = (await git(record.worktree, 'diff', '--numstat', record.base, 'HEAD')).split('\n').map(line => line.split('\t'));
  const sum = column => rows.reduce((total, row) => total + (Number(row[column]) || 0), 0);
  return { commit: sha, changes: `${rows.length} file${rows.length === 1 ? '' : 's'}, +${sum(0)} −${sum(1)}` };
}

// Removes the copy and its branch. The junction goes first, and nothing else goes if it can't be removed: git would otherwise
// walk into the real dependencies.
async function discard(record) {
  const modules = path.join(record.worktree, MODULES);
  if (fs.lstatSync(modules, { throwIfNoEntry: false })?.isSymbolicLink()) fs.rmdirSync(modules);
  try { await git(record.repo, 'worktree', 'remove', '--force', record.worktree); } catch { fs.rmSync(record.worktree, { recursive: true, force: true }); }
  try { await git(record.repo, 'worktree', 'prune'); await git(record.repo, 'branch', '-D', record.branch); } catch { /* already gone */ }
}

// Merges the branch into the branch it was made from, then clears it away. A conflict leaves the checkout as it was.
async function merge(record) {
  const now = await git(record.repo, 'rev-parse', '--abbrev-ref', 'HEAD');
  if (now !== record.target) throw new Error(`The checkout is on ${now}; switch back to ${record.target} to merge`);
  try {
    await git(record.repo, ...COMMITTER, 'merge', '--no-ff', '-m', `Merge ${record.branch}: ${record.title}`, record.branch);
  } catch (err) {
    const files = (await git(record.repo, 'diff', '--name-only', '--diff-filter=U')).split('\n').filter(Boolean);
    try { await git(record.repo, 'merge', '--abort'); } catch { /* nothing started */ }
    throw new Error(files.length ? `It conflicts with your changes in ${files.join(', ')}. The branch ${record.branch} is kept` : err.message);
  }
  await discard(record);
}

// One at a time: git locks a repository while it writes, and a merge that fails must not abort another one's.
let queue = Promise.resolve();
const inTurn = action => record => {
  const done = queue.then(() => action(record));
  queue = done.catch(() => {});
  return done;
};

module.exports = { WORK_DIR, emptyFolder, create: inTurn(create), commit: inTurn(commit), discard: inTurn(discard), merge: inTurn(merge) };
