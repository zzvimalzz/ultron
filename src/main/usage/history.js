'use strict';
// Claude Code deletes old transcripts, so what one counted is kept here for good: tokens and times, never what was said.
const fs = require('fs');
const path = require('path');
const { log } = require('../../hub/log');

// Codex compresses old rollouts in place, so a transcript is the same one with or without .zst.
const keyOf = file => file.replace(/\.zst$/, '');

function createHistory(historyFile) {
  let kept = {};
  let unsaved = false;
  try {
    kept = JSON.parse(fs.readFileSync(historyFile, 'utf8'));
  } catch (err) {
    // A file that can't be read is set aside, never overwritten.
    if (err.code !== 'ENOENT') {
      try { fs.renameSync(historyFile, `${historyFile}.unreadable-${Date.now()}`); } catch { /* nothing to set aside */ }
    }
  }

  function save() {
    try {
      fs.mkdirSync(path.dirname(historyFile), { recursive: true });
      fs.writeFileSync(`${historyFile}.tmp`, JSON.stringify(kept));
      fs.renameSync(`${historyFile}.tmp`, historyFile);
      unsaved = false;
    } catch (err) {
      log('history.save', { ok: false }, err);
    }
  }

  // `gone` are [file, record] pairs that were just lost; `present` are the files that exist now.
  function settle(gone, present, ownerOf) {
    const live = new Set([...present].map(keyOf));
    for (const key of Object.keys(kept)) {
      if (live.has(key)) { delete kept[key]; unsaved = true; }
    }
    for (const [file, rec] of gone) {
      if (live.has(keyOf(file)) || (!rec.msgs.length && !rec.blocks.length)) continue;
      const { provider, sessionId, cwd, entrypoint, msgs, blocks } = rec;
      kept[keyOf(file)] = { provider, account: ownerOf(file, rec), sessionId, cwd, entrypoint, msgs, blocks };
      unsaved = true;
    }
    if (unsaved) save();
  }

  return { settle, records: () => kept };
}

module.exports = { createHistory };
