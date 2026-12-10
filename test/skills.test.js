'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

// The modules resolve the home folder at load time, so it points at a temp one first.
const TEMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ultron-skills-'));
Object.assign(process.env, { HOME: TEMP, USERPROFILE: TEMP });

const skills = require('../src/main/skills');
const { saveSkill, removeSkill } = require('../src/main/agents');

const claude = path.join(TEMP, '.claude');
const second = path.join(TEMP, 'second');
const accounts = [{ provider: 'claude', cliHome: second }];
const installed = (home, name) => path.join(home, 'skills', name, 'SKILL.md');
const note = { name: 'Release Notes!', description: 'Use when: writing "notes"', body: 'Keep it short.' };

test("the user's skills reach every account and leave when deleted", () => {
  fs.mkdirSync(claude);
  fs.mkdirSync(second);
  const builtIn = skills.list();
  assert.deepStrictEqual(builtIn.map(s => [s.name, s.bundled]), [['kiss', true], ['repo-structure', true]]);
  assert.ok(builtIn.every(s => s.description && s.body && !s.body.includes('Installed by Ultron')));

  assert.deepStrictEqual(saveSkill(accounts, note, true), { name: 'release-notes', kept: false });
  for (const home of [claude, second]) assert.match(fs.readFileSync(installed(home, 'release-notes'), 'utf8'), /Keep it short\.[\s\S]*Installed by Ultron/);
  assert.deepStrictEqual(skills.list().at(-1), { name: 'release-notes', bundled: false, description: note.description, body: note.body });

  assert.throws(() => saveSkill(accounts, note, true), /already a skill/);
  assert.throws(() => saveSkill(accounts, { ...note, name: 'kiss' }, true), /already a skill/);
  assert.throws(() => saveSkill(accounts, { ...note, name: '??' }, true), /name/);
  saveSkill(accounts, { ...note, body: 'Lead with the change.' }, false);
  assert.match(fs.readFileSync(installed(second, 'release-notes'), 'utf8'), /Lead with the change/);

  removeSkill(accounts, 'release-notes');
  removeSkill(accounts, 'kiss');
  assert.ok(!fs.existsSync(installed(claude, 'release-notes')) && !fs.existsSync(installed(second, 'release-notes')));
  assert.deepStrictEqual(skills.list().map(s => s.name), ['kiss', 'repo-structure']);
});

test("an agent's own skill of the same name is never replaced or removed", () => {
  const theirs = installed(claude, 'deploy');
  fs.mkdirSync(path.dirname(theirs), { recursive: true });
  fs.writeFileSync(theirs, 'mine');
  assert.strictEqual(saveSkill(accounts, { ...note, name: 'deploy' }, true).kept, true);
  skills.sync(claude);
  removeSkill(accounts, 'deploy');
  assert.strictEqual(fs.readFileSync(theirs, 'utf8'), 'mine');
});
