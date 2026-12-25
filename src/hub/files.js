'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

// The hub lives in the home folder, not AppData: MSIX apps (Claude, ChatGPT) launch the hub server
// inside their container, where AppData writes are redirected and invisible to Ultron.
const HUB_DIR = path.join(os.homedir(), '.ultron');
const CREW_FILE = path.join(HUB_DIR, 'crew.json');
const SESSIONS_FILE = path.join(HUB_DIR, 'sessions.json');
const AVAILABILITY_FILE = path.join(HUB_DIR, 'availability.json');
const EVENTS_FILE = path.join(HUB_DIR, 'events.jsonl');
const MEMORY_DIR = path.join(HUB_DIR, 'memory');
const NODE_LAUNCHER = path.join(HUB_DIR, 'bin', 'ultron-node.cmd');

// Node mode can't read inside app.asar; the hub folder is unpacked next to it.
const unpacked = file => file.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

// An empty string for a file that isn't there or can't be read.
const readText = file => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };

// Written beside the file and moved over it, so a crash halfway never leaves a torn one.
function writeJson(file, data, indent = 2) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, indent));
  fs.renameSync(tmp, file);
}

function appendEvent(event) {
  fs.mkdirSync(HUB_DIR, { recursive: true });
  fs.appendFileSync(EVENTS_FILE, `${JSON.stringify({ t: Date.now(), ...event })}\n`);
}

// For append-only files of JSON lines where only the recent tail matters: at most the last `bytes` are parsed.
function tailJson(file, bytes) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    return buf.toString('utf8').split('\n').slice(start ? 1 : 0)
      .map(line => { try { return JSON.parse(line); } catch { return null; } })
      .filter(Boolean);
  } catch {
    return [];
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

const recentEvents = since => tailJson(EVENTS_FILE, 256 * 1024).filter(e => e.t >= since);

module.exports = { HUB_DIR, MEMORY_DIR, NODE_LAUNCHER, unpacked, CREW_FILE, SESSIONS_FILE, AVAILABILITY_FILE, EVENTS_FILE, readJson, readText, writeJson, appendEvent, tailJson, recentEvents };
