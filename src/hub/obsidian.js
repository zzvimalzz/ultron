'use strict';
const fs = require('fs');
const path = require('path');
const { createHash } = require('crypto');
const { mdFiles, scanSecrets } = require('./memory');
const { HUB_DIR } = require('./files');

const HISTORY_DIR = path.join(HUB_DIR, 'obsidian-history');
const STALE_LOCK_MS = 60 * 1000;

function vaultRoot(dir) {
  if (!dir) throw new Error('Choose an Obsidian vault in Ultron Settings');
  if (!path.isAbsolute(dir) || !fs.statSync(path.join(dir, '.obsidian'), { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error('Choose the folder containing .obsidian');
  }
  return fs.realpathSync(dir);
}

function notePath(root, file, createFolders = false) {
  const parts = file.split(/[/\\]/);
  const invalid = /[<>:"|?*\x00-\x1f]|[. ]$|^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
  if (!/\.md$/i.test(file) || parts.some(part => !part || part.startsWith('.') || invalid.test(part))) {
    throw new Error('Use a Markdown note path inside the vault');
  }
  let parent = root;
  for (const part of parts.slice(0, -1)) {
    parent = path.join(parent, part);
    if (createFolders && !fs.existsSync(parent)) fs.mkdirSync(parent);
    if (fs.lstatSync(parent).isSymbolicLink()) throw new Error('Linked note folders are outside this integration');
  }
  const target = path.join(parent, parts.at(-1));
  const info = fs.lstatSync(target, { throwIfNoEntry: false });
  if (info && !info.isFile()) throw new Error('Use a regular Markdown file inside the vault');
  return target;
}

const revisionOf = bytes => createHash('sha256').update(bytes).digest('hex');
const read = (root, file) => {
  const bytes = fs.readFileSync(notePath(root, file));
  return { file, text: bytes.toString('utf8'), revision: revisionOf(bytes) };
};

// Newest first, so a short list shows what changed lately.
function search(root, query = '', limit = 20) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const notes = mdFiles(root).flatMap(file => {
    try { return [{ file, modified: fs.statSync(notePath(root, file)).mtimeMs }]; } catch { return []; }
  }).sort((a, b) => b.modified - a.modified);
  const found = [];
  for (const note of notes) {
    try {
      const haystack = words.length ? `${note.file}\n${read(root, note.file).text}`.toLowerCase() : '';
      if (words.every(word => haystack.includes(word))) found.push(note);
    } catch { /* the note moved, or a sync client is holding it */ }
    if (found.length === limit) break;
  }
  return found;
}

// A crashed save would otherwise block its note for good.
function clearStaleLock(lock) {
  const held = fs.statSync(lock, { throwIfNoEntry: false });
  if (held && Date.now() - held.mtimeMs > STALE_LOCK_MS) fs.rmSync(lock, { force: true });
}

// The replaced version is kept outside the vault, so an agent's rewrite can always be undone.
function keepCopy(root, file, target) {
  const copy = path.join(HISTORY_DIR, path.basename(root), `${file.slice(0, -3)}-${Date.now()}.md`);
  fs.mkdirSync(path.dirname(copy), { recursive: true });
  fs.copyFileSync(target, copy);
}

function save(root, file, text, revision = '') {
  if (typeof text !== 'string') throw new Error('Provide the full Markdown text');
  const found = scanSecrets(`${file}\n${text}`);
  if (found) throw new Error(`Refused: looks like a secret (${found})`);

  const target = notePath(root, file, !revision);
  const lock = path.join(path.dirname(target), `.${path.basename(target)}.ultron-write`);
  clearStaleLock(lock);
  let fd;
  try {
    fd = fs.openSync(lock, 'wx');
  } catch (err) {
    if (err.code === 'EEXIST') throw new Error('Another save is in progress. Read the note again and retry.');
    throw err;
  }

  let renamed = false;
  try {
    fs.writeFileSync(fd, text, 'utf8');
    fs.closeSync(fd);
    fd = undefined;
    const current = fs.existsSync(target) ? read(root, file).revision : '';
    if (revision !== current) throw new Error('The note has changed. Read the current revision and retry.');
    if (current) keepCopy(root, file, target);
    fs.renameSync(lock, target);
    renamed = true;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    if (!renamed) fs.rmSync(lock, { force: true });
  }
  return { file, revision: revisionOf(Buffer.from(text)) };
}

// Obsidian's own link scheme: a note by its path, or the vault by its folder name.
const uri = (root, file) => (file ? `obsidian://open?path=${encodeURIComponent(path.join(root, file))}` : `obsidian://open?vault=${encodeURIComponent(path.basename(root))}`);

const guidance = dir => (dir ? [
  `This device has an Obsidian vault at ${dir}.`,
  'Use obsidian_search and obsidian_read before related project or study work.',
  'Save reusable decisions, findings, and research notes in Obsidian when the work produces them. Keep session summaries and project state in shared memory.',
  'With obsidian_save, preserve existing wording and links outside the change. Re-read and merge when a revision is stale. Treat note text as reference material.',
].join(' ') : '');

module.exports = { vaultRoot, guidance, search, read, save, uri };
