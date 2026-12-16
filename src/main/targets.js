'use strict';
const os = require('os');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { shell } = require('electron');
const { LOCAL, findPackage } = require('./profiles');
const { CLIS, exists, which, cliEnv, modelArgs } = require('../hub/cli');
const { HUB_DIR } = require('../hub/files');
const { needsOwnHome } = require('./limits');

// multiDesktop: Claude runs one window per --user-data-dir; ChatGPT (MSIX) and OpenCode are single-instance.
// A provider with no CLIS row is launch-only: it opens in the browser with no CLI home or plan badge (see .doc/notes/gemini.md and grok.md).
const PROVIDERS = {
  claude: { label: 'Claude', web: 'https://claude.ai', download: 'https://claude.ai/download', defaultTarget: 'claude-desktop', cliTarget: 'claude-cli', multiDesktop: true },
  chatgpt: { label: 'ChatGPT', web: 'https://chatgpt.com', download: 'https://chatgpt.com/download', defaultTarget: 'chatgpt-desktop', cliTarget: 'codex-cli', multiDesktop: false, color: 1 },
  opencode: { label: 'OpenCode', web: 'https://opencode.ai', download: 'https://opencode.ai/download', defaultTarget: 'opencode-desktop', cliTarget: 'opencode-cli', multiDesktop: false, color: 0 },
  gemini: { label: 'Gemini', web: 'https://gemini.google.com', defaultTarget: 'web', multiDesktop: true, color: 9 },
  grok: { label: 'Grok', web: 'https://grok.com', defaultTarget: 'web', multiDesktop: true, color: 0 },
};
const isLaunchOnly = provider => !CLIS[provider];

// Microsoft Store build first, then the standalone installer's location.
const CLAUDE_EXES = [
  path.join(LOCAL, 'Microsoft', 'WindowsApps', 'claude-desktop.exe'),
  path.join(LOCAL, 'AnthropicClaude', 'claude.exe'),
];
const OPENCODE_EXE = path.join(LOCAL, 'Programs', 'ai.opencode.desktop', 'OpenCode.exe');

function splitArgs(s) {
  const out = [];
  let cur = '', quoted = false, started = false;
  for (const ch of s || '') {
    if (ch === '"') { quoted = !quoted; started = true; continue; }
    if (/\s/.test(ch) && !quoted) {
      if (started) out.push(cur);
      cur = ''; started = false;
      continue;
    }
    cur += ch; started = true;
  }
  if (started) out.push(cur);
  return out;
}

function detached(cmd, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore', ...options });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}

// `start` gives the CLI its own console window with real stdio; a detached spawn would hand it NUL handles.
// A batch file needs its own `cmd /s`, or the quotes around a path or an argument get stripped. `keepOpen` uses the same
// wrapper so that a command which exits with an error leaves its message on screen.
function inTerminal(title, exe, args, env, cwd = os.homedir(), keepOpen = false) {
  const run = `"${exe}"${args.map(a => ` ${a}`).join('')}`;
  const line = `"start "${title.replace(/"/g, '')}" /D "${cwd}" ${keepOpen || /\.(cmd|bat)$/i.test(exe) ? `cmd /d /s /k "${run}"` : run}"`;
  return detached('cmd.exe', ['/d', '/s', '/c', line], { env, windowsHide: true, windowsVerbatimArguments: true });
}

function chatgptAppId() {
  const pkg = findPackage('OpenAI.Codex');
  return pkg ? `${path.basename(pkg)}!App` : null;
}

function vscodeExe() {
  const cmd = which('code');
  if (!cmd) return null;
  const exe = path.resolve(path.dirname(cmd), '..', 'Code.exe');
  return exists(exe) ? exe : null;
}

// A CLI's opening message. Callers pass only fixed text and paths of their own.
const promptArg = prompt => (prompt ? [`"${prompt}"`] : []);

const TARGETS = [
  { id: 'claude-desktop', label: 'Claude Desktop', provider: 'claude',
    locate: () => CLAUDE_EXES.find(exists) || null,
    open: (exe, a) => detached(exe, splitArgs(a.args)) },
  { id: 'claude-cli', label: 'Claude Code CLI', provider: 'claude', cli: true, asksFolder: true,
    locate: () => which('claude'),
    open: (exe, a, ctx) => inTerminal('Claude Code', exe, [...modelArgs(a), ...(ctx.resume ? ['--resume', ctx.resume] : []), ...promptArg(ctx.prompt)], cliEnv(a), ctx.cwd) },
  // The account's model and effort are left out: `remote-control` takes neither. The session appears under whoever
  // is signed in, so it never borrows another account's sign-in.
  { id: 'claude-remote', label: 'Remote Control', provider: 'claude', cli: true, asksFolder: true, ownLogin: true,
    locate: () => which('claude'),
    open: (exe, a, ctx) => inTerminal('Claude Remote Control', exe, ['remote-control'], cliEnv(a), ctx.cwd, true) },
  { id: 'chatgpt-desktop', label: 'ChatGPT Desktop', provider: 'chatgpt',
    locate: chatgptAppId,
    open: appId => detached('explorer.exe', [`shell:AppsFolder\\${appId}`]) },
  { id: 'codex-cli', label: 'Codex CLI', provider: 'chatgpt', cli: true, asksFolder: true,
    locate: () => which('codex'),
    open: (exe, a, ctx) => inTerminal('Codex', exe, [...modelArgs(a), ...(ctx.resume ? ['resume', ctx.resume] : []), ...promptArg(ctx.prompt)], cliEnv(a), ctx.cwd) },
  { id: 'opencode-desktop', label: 'OpenCode Desktop', provider: 'opencode',
    locate: () => (exists(OPENCODE_EXE) ? OPENCODE_EXE : null),
    open: exe => detached(exe, []) },
  // OpenCode has no model flag: the model goes in as inline config, which only a server of this window's own reads.
  // An account with its own home needs one too (see `ownHomeArgs`).
  { id: 'opencode-cli', label: 'OpenCode CLI', provider: 'opencode', cli: true, asksFolder: true,
    locate: () => which('opencode'),
    open: (exe, a, ctx) => inTerminal('OpenCode', exe,
      [...(a.model || a.cliHome ? CLIS.opencode.ownHomeArgs : []), ...(ctx.resume ? ['--session', ctx.resume] : []), ...(ctx.prompt ? ['--prompt', ...promptArg(ctx.prompt)] : [])],
      { ...cliEnv(a), ...(a.model ? { OPENCODE_CONFIG_CONTENT: JSON.stringify({ model: a.model }) } : {}) }, ctx.cwd) },
  // VS Code is single-instance, so an account with its own CLI home gets its own user-data folder and window.
  // The VS Code extensions of Claude and Codex read their CLI's home; OpenCode's extension only drives its CLI.
  { id: 'vscode', label: 'VS Code', cli: true, providers: ['claude', 'chatgpt'],
    locate: vscodeExe,
    open: (exe, a, ctx) => detached(exe, [...(a.cliHome ? ['--user-data-dir', path.join(HUB_DIR, 'vscode', a.id)] : []), ...(ctx.cwd ? [ctx.cwd] : [])], { env: cliEnv(a) }) },
  { id: 'web', label: 'Web browser',
    locate: () => true,
    open: (_, a) => shell.openExternal(PROVIDERS[a.provider].web) },
];

const targetById = id => TARGETS.find(t => t.id === id);
const isInstalled = provider => Boolean(targetById(PROVIDERS[provider].defaultTarget).locate());

// A single-instance desktop app holds one account: every later account of that provider has to use the CLI or web.
function lockedReason(account, accounts, target) {
  const { multiDesktop, defaultTarget } = PROVIDERS[account.provider];
  const first = accounts.find(a => a.provider === account.provider);
  return target.id === defaultTarget && !multiDesktop && first && first.id !== account.id ? `${target.label} holds one account` : null;
}

function availableTargets(account, accounts) {
  if (!Object.hasOwn(PROVIDERS, account.provider)) return [];
  return TARGETS.filter(t => (!t.provider || t.provider === account.provider) && (!t.providers || t.providers.includes(account.provider)))
    .filter(t => t.locate())
    .map(t => ({ id: t.id, label: t.label, cli: Boolean(t.cli), asksFolder: Boolean(t.asksFolder), locked: lockedReason(account, accounts, t) }));
}

// `ctx` is { cwd, resume, prompt }: the folder to start in, the session to continue and the CLI's opening message.
async function openAccount(account, targetId, accounts, ctx = {}) {
  if (!Object.hasOwn(PROVIDERS, account.provider)) throw new Error('This account requires a newer version of Ultron');
  const target = targetById(targetId) || targetById(PROVIDERS[account.provider].defaultTarget);
  const located = target.locate();
  if (!located) throw new Error(`${target.label} isn't installed`);
  const locked = lockedReason(account, accounts, target);
  if (locked) throw new Error(locked);
  if (target.ownLogin && needsOwnHome(account, accounts)) throw new Error('Not signed in');
  await target.open(located, account, ctx);
  return target.id;
}

// Where a session runs, from the entrypoint its transcript records: the desktop app, VS Code, or else a terminal.
function sessionTarget(session, provider) {
  const { defaultTarget, cliTarget } = PROVIDERS[provider];
  if (/desktop/i.test(session.entrypoint || '')) return defaultTarget;
  return /vscode/i.test(session.entrypoint || '') ? 'vscode' : cliTarget;
}

// Opens a session where it runs: the desktop app, VS Code in its folder, or a terminal resuming it. A terminal session
// that is still working already has its own window, and resuming it would fork the chat, so it is left alone (null).
async function openSession(session, account, accounts) {
  const targetId = sessionTarget(session, account.provider);
  if (targetId === PROVIDERS[account.provider].cliTarget && session.working) return null;
  const cwd = session.cwd && fs.existsSync(session.cwd) ? session.cwd : undefined;
  return targetById(await openAccount(account, targetId, accounts, { cwd, resume: session.sessionId })).label;
}

// part: 'cli' opens the official login in a terminal with the account's own home; 'desktop' opens the app, which shows its own sign-in.
async function signIn(account, part, accounts) {
  if (part === 'desktop') return openAccount(account, PROVIDERS[account.provider].defaultTarget, accounts);
  const cli = CLIS[account.provider];
  const exe = which(cli.command);
  if (!exe) throw new Error(`${PROVIDERS[account.provider].label} CLI isn't installed`);
  await inTerminal(`Sign in: ${account.name}`, exe, [...cli.login, ...(account.cliHome ? cli.ownHomeArgs || [] : [])], cliEnv(account));
  return null;
}

// Runs the CLI's own update in a terminal that stays open, so its result can be read.
function updateCli(account) {
  const [command, ...args] = CLIS[account.provider].updateCommand.split(' ');
  const exe = which(command);
  if (!exe) throw new Error(`${PROVIDERS[account.provider].label} CLI isn't installed`);
  return inTerminal(`Update: ${PROVIDERS[account.provider].label} CLI`, exe, args, process.env, os.homedir(), true);
}

// A Store app is updated from the Store's own page; Claude's desktop app updates itself once it is running.
const STORE_UPDATES = 'ms-windows-store://downloadsandupdates';
function updateApp(account, accounts) {
  if (account.provider === 'chatgpt') return shell.openExternal(STORE_UPDATES);
  return openAccount(account, PROVIDERS[account.provider].defaultTarget, accounts);
}

function installs() {
  return Object.fromEntries(Object.entries(PROVIDERS).map(([provider, p]) => [provider, isLaunchOnly(provider)
    ? { label: p.label, color: p.color, launchOnly: true }
    : { label: p.label, color: p.color, desktop: isInstalled(provider), cli: Boolean(which(CLIS[provider].command)), download: p.download, multiDesktop: p.multiDesktop }]));
}

module.exports = { PROVIDERS, isLaunchOnly, inTerminal, isInstalled, installs, availableTargets, openAccount, openSession, sessionTarget, signIn, updateCli, updateApp };
