'use strict';
// Starts a terminal session from a brief on disk: handing a session to another account, or a suggested job. Only a fixed
// sentence reaches the command line, so nothing from a conversation or a text box is ever read by the shell.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { HUB_DIR } = require('../hub/files');
const { scanSecrets } = require('../hub/memory');
const { condense } = require('./usage/transcript');
const { projectName, DAY } = require('./usage/aggregate');
const { PROVIDERS, openAccount } = require('./targets');

const HANDOFF_DIR = path.join(HUB_DIR, 'handoff');
const RECENT_MS = 7 * DAY;
// How far back a project's folder is looked for.
const FOLDER_MS = 90 * DAY;
const SESSIONS_SHOWN = 4;
const CONVERSATION_CHARS = 8000;
const CHANGED_SHOWN = 40;

const onDisk = s => !s.parent && s.cwd && fs.existsSync(s.cwd);
const latestFirst = list => list.sort((a, b) => b.lastActivity - a.lastActivity);

const redact = text => text.replace(/-----BEGIN [\s\S]*?(-----END [^\n]*-----|$)/g, '[key left out]')
  .split('\n').map(line => (scanSecrets(line) ? '[a line that looked like a secret was left out]' : line)).join('\n');

const changedFiles = cwd => new Promise(resolve => {
  execFile('git', ['status', '--short', '--branch'], { cwd, windowsHide: true, timeout: 5000 },
    (err, out) => resolve(err ? '' : out.trim().split('\n').slice(0, CHANGED_SHOWN).join('\n')));
});

const handoffNote = ({ from, session, conversation, changes }) => redact([
  `# Handoff from ${from}`,
  `Folder: ${session.cwd}${session.title ? `\nSession: ${session.title}` : ''}`,
  'Continue this work where it stopped. What follows is a record of the earlier session, so check the files before relying on it, and do not redo finished steps.',
  ...(changes ? [`## Git status\n\n${changes}`] : []),
  `## Conversation\n\n${conversation}`,
].join('\n\n'));

const taskBrief = task => `# Job\n\n${task}\n\nKeep your changes on a new git branch if this is a repository. Do not push or publish anything.\n`;

function createHandoff({ usage, accounts }) {
  const accountOf = id => accounts().find(a => a.id === id);
  const resumable = fromId => latestFirst(usage.sessions(accounts(), RECENT_MS).filter(s => s.account === fromId && onDisk(s))).slice(0, SESSIONS_SHOWN);

  async function launch(accountId, cwd, name, brief) {
    const account = accountOf(accountId);
    fs.mkdirSync(HANDOFF_DIR, { recursive: true });
    for (const old of fs.readdirSync(HANDOFF_DIR)) {
      const file = path.join(HANDOFF_DIR, old);
      if (Date.now() - fs.statSync(file).mtimeMs > RECENT_MS) fs.rmSync(file, { force: true });
    }
    const file = path.join(HANDOFF_DIR, `${name.replace(/[^\w.-]+/g, '-')}.md`);
    fs.writeFileSync(file, brief);
    await openAccount(account, PROVIDERS[account.provider].cliTarget, accounts(), { cwd, prompt: `Read ${file} and do what it says.` });
  }

  return {
    sessions: fromId => resumable(fromId).map(({ id, title, cwd, lastActivity, working }) => ({ id, title, project: projectName(cwd), lastActivity, working })),

    async continueOn(fromId, sessionId, toId) {
      const session = resumable(fromId).find(s => s.id === sessionId);
      if (!session) throw new Error('That session is no longer available');
      const { text } = await condense(session.file, session.provider, CONVERSATION_CHARS);
      const note = handoffNote({ from: accountOf(fromId).name, session, conversation: text, changes: await changedFiles(session.cwd) });
      await launch(toId, session.cwd, session.id, note);
    },

    async startJob(accountId, project, task) {
      const [last] = latestFirst(usage.sessions(accounts(), FOLDER_MS).filter(s => onDisk(s) && projectName(s.cwd) === project));
      if (!last) throw new Error(`The folder for ${project} is gone`);
      await launch(accountId, last.cwd, `job-${accountId}-${project}`, taskBrief(task));
    },
  };
}

module.exports = { createHandoff, handoffNote };
