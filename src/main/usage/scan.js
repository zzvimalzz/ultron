'use strict';
const fs = require('fs');
const fsp = fs.promises;
const zlib = require('zlib');
const { pipeline } = require('stream');
const { emptyRecord, readLines } = require('./parsers');
const { walkFiles } = require('./walk');
const { writeJson } = require('../../hub/files');

const CACHE_VERSION = 11;

// `pipeline` passes a read error on to whoever reads the decompressed stream, so the callback has nothing to do.
function openTranscript(file, start = 0) {
  const raw = fs.createReadStream(file, { start });
  return file.endsWith('.zst') ? pipeline(raw, zlib.createZstdDecompress(), () => {}) : raw;
}

// Calls `onLines` with the text of whole lines, a chunk at a time, and returns the bytes they took; `final` includes an
// unfinished last line. Splits on the newline byte so multi-byte characters never straddle a chunk boundary. Chunks of a
// long line are collected and joined once, not re-copied on every chunk.
async function consume(stream, onLines, final) {
  let pending = [];
  let consumed = 0;
  for await (const chunk of stream) {
    const nl = chunk.lastIndexOf(10);
    if (nl < 0) { pending.push(chunk); continue; }
    const complete = Buffer.concat([...pending, chunk.subarray(0, nl)]);
    onLines(complete.toString('utf8'));
    consumed += complete.length + 1;
    pending = [chunk.subarray(nl + 1)];
  }
  if (final) onLines(Buffer.concat(pending).toString('utf8'));
  return consumed;
}

// `onGone(lost, present)` hears about transcripts that disappeared, before they leave the cache.
function createScanner(cacheFile, onGone = () => {}) {
  let cache = { version: CACHE_VERSION, files: {} };
  let savedAt = 0;
  // A newer parser re-reads what is still on disk; what is already gone survives only in the old cache.
  let stale = [];
  try {
    const saved = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    if (saved.version === CACHE_VERSION) cache = saved;
    else stale = Object.entries(saved.files);
  } catch { /* first run */ }

  async function update(file, source, st) {
    const prev = cache.files[file];
    const compressed = file.endsWith('.zst');
    // Plain transcripts are append-only, so only the new bytes are read. A shrunk file is re-read.
    const resume = prev && !compressed && prev.provider === source.provider && st.size >= prev.offset;
    const rec = resume ? prev : { ...emptyRecord(), provider: source.provider, offset: 0 };
    rec.account = source.account || null;
    const read = text => readLines(rec, source.provider, text);
    if (compressed) {
      await consume(openTranscript(file), read, true);
      rec.offset = st.size;
    } else if (st.size > rec.offset) {
      rec.offset += await consume(openTranscript(file, rec.offset), read, false);
    }
    rec.mtime = st.mtimeMs;
    rec.size = st.size;
    cache.files[file] = rec;
  }

  async function refresh(sources) {
    let changed = false;
    const seen = new Set();
    for (const source of sources) {
      for (const file of await walkFiles(source.root, name => /\.jsonl(\.zst)?$/.test(name))) {
        seen.add(file);
        let st;
        try { st = await fsp.stat(file); } catch { continue; }
        const prev = cache.files[file];
        if (prev && prev.mtime === st.mtimeMs && prev.size === st.size && prev.account === (source.account || null)) continue;
        try {
          await update(file, source, st);
          changed = true;
        } catch { /* unreadable or mid-write; retried next tick */ }
      }
    }
    const lost = Object.entries(cache.files).filter(([file]) => !seen.has(file));
    await onGone([...stale, ...lost], seen);
    stale = [];
    for (const [file] of lost) { delete cache.files[file]; changed = true; }
    if (changed && Date.now() - savedAt > 30000) {
      savedAt = Date.now();
      try { writeJson(cacheFile, cache, 0); } catch { /* cache is an optimisation */ }
    }
    return changed;
  }

  return { refresh, records: () => cache.files };
}

module.exports = { createScanner, consume, openTranscript };
