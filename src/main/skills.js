'use strict';
const fs = require('fs');
const path = require('path');
const { HUB_DIR } = require('../hub/files');

const BUNDLED_DIR = path.join(__dirname, '..', 'hub', 'skills');
const OWN_DIR = path.join(HUB_DIR, 'skills');
const MARKER = '<!-- Installed by Ultron -->';

const fileIn = (dir, name) => path.join(dir, name, 'SKILL.md');
const readFile = file => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
const namesIn = dir => (fs.existsSync(dir) ? fs.readdirSync(dir).filter(name => fs.existsSync(fileIn(dir, name))) : []);
// A built-in skill wins over one of the user's with the same name.
const sources = () => new Map([OWN_DIR, BUNDLED_DIR].flatMap(dir => namesIn(dir).map(name => [name, dir])));

function parse(text) {
  const [, head = '', body = text] = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(text) || [];
  let description = /^description: (.*)$/m.exec(head)?.[1].trim() || '';
  if (description.startsWith('"')) try { description = JSON.parse(description); } catch { /* hand-written */ }
  return { description, body: body.replace(MARKER, '').trim() };
}

function list() {
  return [...sources()].map(([name, dir]) => ({ name, bundled: dir === BUNDLED_DIR, ...parse(readFile(fileIn(dir, name))) }))
    .sort((a, b) => b.bundled - a.bundled || a.name.localeCompare(b.name));
}

// Writes one of the user's own skills and returns the folder name it got.
function save({ name, description, body }, isNew) {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 64).replace(/^-|-$/g, '');
  if (!slug) throw new Error('Give the skill a name');
  const summary = description.replace(/\s+/g, ' ').trim();
  if (!summary || !body.trim()) throw new Error('Add a description and instructions');
  const file = fileIn(OWN_DIR, slug);
  if (namesIn(BUNDLED_DIR).includes(slug) || (isNew && fs.existsSync(file))) throw new Error(`There's already a skill called ${slug}`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // A JSON string is also a YAML string, so a colon or quote in the description can't break the header.
  fs.writeFileSync(file, `---\nname: ${slug}\ndescription: ${JSON.stringify(summary)}\n---\n\n${body.trim()}\n`);
  return slug;
}

// Removes a SKILL.md, and its folder only when nothing else was put in it.
function drop(file) {
  fs.rmSync(file);
  try { fs.rmdirSync(path.dirname(file)); } catch { /* the user added files */ }
}

// A copy in an agent's home without the marker is the user's own, so it is never replaced or removed.
const installedIn = (home, name) => {
  const file = fileIn(path.join(home, 'skills'), name);
  const text = readFile(file);
  return { file, text, theirs: text !== null && !text.includes(MARKER) };
};

// Copies every skill into an agent's home.
function sync(home) {
  for (const [name, dir] of sources()) {
    const { file, text, theirs } = installedIn(home, name);
    if (theirs) continue;
    const source = readFile(fileIn(dir, name));
    const next = source.includes(MARKER) ? source : `${source.trimEnd()}\n\n${MARKER}\n`;
    if (next === text) continue;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, next);
  }
}

// Deletes one of the user's own skills, along with the copies in the agents' homes. Built-in ones stay.
function remove(name, homes) {
  if (sources().get(name) !== OWN_DIR) return;
  for (const home of homes) {
    const { file, text, theirs } = installedIn(home, name);
    if (text !== null && !theirs) drop(file);
  }
  drop(fileIn(OWN_DIR, name));
}

// Takes every copy Ultron made out of an agent's home.
function clear(home) {
  for (const name of namesIn(path.join(home, 'skills'))) {
    const { file, theirs } = installedIn(home, name);
    if (!theirs) drop(file);
  }
}

const hasOwnCopy = (home, name) => installedIn(home, name).theirs;
const isIn = (home, name) => installedIn(home, name).text !== null;

module.exports = { list, save, sync, remove, clear, hasOwnCopy, isIn };
