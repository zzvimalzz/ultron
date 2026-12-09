'use strict';
// The folders sessions have run in, so a terminal can start where the work is.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { projectName, DAY } = require('./usage/aggregate');

// How far back a project's folder is looked for.
const FOLDER_MS = 90 * DAY;
const SHOWN = 5;

const isFolder = dir => {
  try { return fs.statSync(dir).isDirectory(); } catch { return false; }
};
const onDisk = s => !s.parent && Boolean(s.cwd) && isFolder(s.cwd);
const latestFirst = list => list.sort((a, b) => b.lastActivity - a.lastActivity);

// The folder picked last, then where sessions ran lately. The home folder is always offered.
function startFolders(sessions, saved, home = os.homedir()) {
  const recent = latestFirst(sessions.filter(onDisk)).map(s => s.cwd).filter(cwd => projectName(cwd) !== 'Scratch sessions');
  const same = (a, b) => a.toLowerCase() === b.toLowerCase();
  const dirs = [...(saved && isFolder(saved) ? [saved] : []), ...recent]
    .filter((dir, i, all) => all.findIndex(other => same(other, dir)) === i)
    .slice(0, SHOWN);
  if (!dirs.some(dir => same(dir, home))) dirs.push(home);
  return dirs.map(dir => ({ path: dir, name: same(dir, home) ? 'Home folder' : path.basename(dir) || dir }));
}

module.exports = { FOLDER_MS, isFolder, onDisk, latestFirst, startFolders };
