'use strict';
// Holds one delegation's CLI in a process of its own: Windows ends a process's children with it, so without this, closing Ultron
// would end the job. It reads the prompt from the run folder and leaves the output there, touching `beat` while it runs and
// writing `end.json` when the CLI ends. It lives in the hub folder because it runs outside the app bundle.
const fs = require('fs');
const path = require('path');
const { spawnCli, killTree } = require('./cli');
const { writeJson } = require('./files');

const BEAT_MS = 1000;

const runFiles = dir => ({
  in: path.join(dir, 'in.txt'), out: path.join(dir, 'out.txt'), err: path.join(dir, 'err.txt'),
  beat: path.join(dir, 'beat'), end: path.join(dir, 'end.json'),
});

function host([dir, timeoutMs, exe, ...args]) {
  const files = runFiles(dir);
  const beat = () => fs.writeFileSync(files.beat, '');
  beat();
  setInterval(beat, BEAT_MS);
  const end = how => { writeJson(files.end, { at: Date.now(), ...how }); process.exit(); };
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const stdio = [fs.openSync(files.in, 'r'), fs.openSync(files.out, 'w'), fs.openSync(files.err, 'w')];
  const child = spawnCli(exe, args, { env, stdio, windowsHide: true });
  let timedOut = false;
  setTimeout(() => { timedOut = true; killTree(child.pid); }, Number(timeoutMs));
  child.once('error', err => end({ error: err.message }));
  child.once('exit', () => end(timedOut ? { error: 'Timed out' } : {}));
}

if (require.main === module) host(process.argv.slice(2));

module.exports = { runFiles };
