'use strict';
// The activity log, shared by the app, the hub server and the session hook: one JSON line per thing that ran.
// It holds names, outcomes and timings, never note text, messages, prompts or searches.
const fs = require('fs');
const path = require('path');
const { HUB_DIR, tailJson } = require('./files');
const { SECRET_PATTERNS } = require('./memory');

const LOG_DIR = path.join(HUB_DIR, 'logs');
const LOG_FILE = path.join(LOG_DIR, 'activity.log');
const MAX_BYTES = 2 * 1024 * 1024;

// Error messages can carry anything, so what could identify someone is taken out before it is written.
const PRIVATE = [
  ...SECRET_PATTERNS.map(([, pattern]) => [new RegExp(pattern.source, `${pattern.flags}g`), '<secret>']),
  [/https?:\/\/[^\s'"]+/gi, '<url>'],
  [/[\w.+-]+@[\w-]+\.[\w.-]+/g, '<email>'],
  [/(?:\b[a-z]:|\\\\)[\\/][^'"]*/gi, '<path>'],
  [/"[^"]*"/g, '"…"'],
  [/\S+\.md\b/gi, '<note>'],
  [/\b[\w-]{32,}\b/g, '<id>'],
];

function clean(error) {
  // A JSON error quotes the text it choked on, which can be a model's reply.
  if (error instanceof SyntaxError) return 'Invalid JSON';
  const line = String(error?.message ?? error).split(/\r?\n/)[0];
  return PRIVATE.reduce((out, [pattern, mark]) => out.replace(pattern, mark), line).slice(0, 200);
}

function log(event, fields, error) {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    if (fs.statSync(LOG_FILE, { throwIfNoEntry: false })?.size > MAX_BYTES) fs.renameSync(LOG_FILE, `${LOG_FILE}.1`);
    fs.appendFileSync(LOG_FILE, `${JSON.stringify({ at: new Date().toISOString(), event, ...fields, ...(error && { error: clean(error) }) })}\n`);
  } catch { /* Logging never gets in the way of the work. */ }
}

// Logs how long `run` took and whether it failed. `fields` is read afterwards, so `run` may add to it.
async function timed(event, fields, run) {
  const start = Date.now();
  const done = (ok, error) => log(event, { ...fields, ok, ms: Date.now() - start }, error);
  try {
    const result = await run();
    done(true);
    return result;
  } catch (error) {
    done(false, error);
    throw error;
  }
}

const recentLog = since => tailJson(LOG_FILE, MAX_BYTES).filter(entry => Date.parse(entry.at) >= since);

module.exports = { LOG_DIR, LOG_FILE, log, timed, clean, recentLog };
