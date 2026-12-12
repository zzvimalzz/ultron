'use strict';
// A delegate that changes code works in its own copy of the repository (a git worktree on its own branch), so nothing in the
// user's checkout moves until they merge it. Ultron makes the commit itself: the delegate only edits files.
const fs = require('fs');
const path = require('path');
const git = require('../hub/git');
const { HUB_DIR } = require('../hub/files');

const WORK_DIR = path.join(HUB_DIR, 'work');
const COMMITTER = ['-c', 'user.name=Ultron', '-c', 'user.email=ultron@localhost'];

// A generate job has no repository, only a folder of its own to save into.
function emptyFolder(record) {
  const workdir = path.join(WORK_DIR, record.id);
  fs.mkdirSync(workdir, { recursive: true });
  return { workdir };
}

// The copy holds only what is committed, so it borrows the dependencies of the real one (a junction). Only when the project
// ignores them: otherwise committing the copy would take the junction along.
const MODULES = 'node_modules';
const isIgnored = (repo, name) => { try { git.run(repo, 'check-ignore', '-q', name); return true; } catch { return false; } };

function create(record) {
  const repo = git.root(record.folder);
  if (!repo) throw new Error("That folder isn't in a git repository with a commit");
  const worktree = path.join(WORK_DIR, record.id);
  const branch = `ultron/${record.id}`;
  const target = git.run(repo, 'rev-parse', '--abbrev-ref', 'HEAD');
  const base = git.run(repo, 'rev-parse', 'HEAD');
  // Git's own answer, because the folder may be spelled differently from the root (short 8.3 names on Windows).
  const inside = git.run(record.folder, 'rev-parse', '--show-prefix');
  git.run(repo, 'worktree', 'add', '-b', branch, worktree, 'HEAD');
  if (fs.existsSync(path.join(repo, MODULES)) && isIgnored(repo, MODULES)) fs.symlinkSync(path.join(repo, MODULES), path.join(worktree, MODULES), 'junction');
  return { repo, worktree, branch, target, base, workdir: path.join(worktree, inside) };
}

// Commits whatever the delegate changed. `changes` is "3 files, +40 −2" for everything on the branch since it was made.
function commit(record) {
  git.run(record.worktree, 'add', '-A');
  if (git.run(record.worktree, 'status', '--porcelain')) git.run(record.worktree, ...COMMITTER, 'commit', '-m', record.title);
  const sha = git.run(record.worktree, 'rev-parse', 'HEAD');
  if (sha === record.base) return { commit: null, changes: '' };
  const rows = git.run(record.worktree, 'diff', '--numstat', record.base, 'HEAD').split('\n').map(line => line.split('\t'));
  const sum = column => rows.reduce((total, row) => total + (Number(row[column]) || 0), 0);
  return { commit: sha, changes: `${rows.length} file${rows.length === 1 ? '' : 's'}, +${sum(0)} −${sum(1)}` };
}

// Removes the copy and its branch. The junction goes first: git would otherwise walk into the real dependencies.
function discard(record) {
  try { fs.rmdirSync(path.join(record.worktree, MODULES)); } catch { /* none */ }
  try { git.run(record.repo, 'worktree', 'remove', '--force', record.worktree); } catch { fs.rmSync(record.worktree, { recursive: true, force: true }); }
  try { git.run(record.repo, 'worktree', 'prune'); git.run(record.repo, 'branch', '-D', record.branch); } catch { /* already gone */ }
}

// Merges the branch into the branch it was made from, then clears it away. A conflict leaves the checkout as it was.
function merge(record) {
  const now = git.run(record.repo, 'rev-parse', '--abbrev-ref', 'HEAD');
  if (now !== record.target) throw new Error(`The checkout is on ${now}; switch back to ${record.target} to merge`);
  try {
    git.run(record.repo, ...COMMITTER, 'merge', '--no-ff', '-m', `Merge ${record.branch}: ${record.title}`, record.branch);
  } catch (err) {
    const files = git.run(record.repo, 'diff', '--name-only', '--diff-filter=U').split('\n').filter(Boolean);
    try { git.run(record.repo, 'merge', '--abort'); } catch { /* nothing started */ }
    throw new Error(files.length ? `It conflicts with your changes in ${files.join(', ')}. The branch ${record.branch} is kept` : err.message);
  }
  discard(record);
}

module.exports = { WORK_DIR, create, emptyFolder, commit, discard, merge };
