'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { NODE_LAUNCHER, unpacked, readText, writeJson } = require('../hub/files');
const { CLIS, isAgent, homeOf } = require('../hub/cli');
const { log } = require('../hub/log');
const { resolveDataDir } = require('./profiles');
const skills = require('./skills');

const NAME = 'ultron-hub';
const SERVER = unpacked(path.join(__dirname, '..', 'hub', 'server.js'));
const CONTEXT_HOOK = unpacked(path.join(__dirname, '..', 'hub', 'context-hook.js'));
const SKILLS_NOTE = '## Skills\nBefore writing or changing code, use the `kiss` and `repo-structure` skills, and check the change against them again before finishing.';

// The provider is an argument because some clients start the server without the entry's env. The account is one
// where the config file belongs to a single account, so the hub knows exactly who is calling.
const serverEntry = (provider, account) => ({ command: process.execPath, args: [SERVER, provider, ...(account ? [account] : [])], env: { ELECTRON_RUN_AS_NODE: '1' } });

function agentHomes(accounts) {
  const key = home => path.resolve(home).toLowerCase();
  const homes = new Map(Object.entries(CLIS).filter(([provider]) => isAgent(provider)).map(([provider, cli]) => [key(cli.defaultHome), { provider, home: cli.defaultHome }]));
  for (const a of accounts.filter(x => x.cliHome && isAgent(x.provider))) {
    const shared = homes.get(key(a.cliHome));
    homes.set(key(a.cliHome), shared ? { ...shared, account: null } : { provider: a.provider, home: a.cliHome, account: a.id });
  }
  return [...homes.values()].filter(h => fs.existsSync(h.home));
}

const readJsonFile = file => JSON.parse(readText(file) || '{}');

// Sets the hub in a JSON config's mcpServers, or takes it out when there is no entry.
function setJsonServer(file, entry) {
  const cfg = readJsonFile(file);
  const { [NAME]: previous, ...others } = cfg.mcpServers || {};
  const servers = entry ? { ...cfg.mcpServers, [NAME]: entry } : others;
  if (JSON.stringify(servers) !== JSON.stringify(cfg.mcpServers || {})) writeJson(file, { ...cfg, mcpServers: servers });
}

// Claude Code keeps user-level MCP servers in ~/.claude.json, or inside CLAUDE_CONFIG_DIR when set.
const claudeConfig = home => path.join(home === CLIS.claude.defaultHome ? os.homedir() : home, '.claude.json');
const codexConfig = home => path.join(home, 'config.toml');

// Drops the hub's tables by header, so it still works after Codex reformats the file.
function withoutHubTables(toml) {
  let skipping = false;
  return toml.split(/\r?\n/).filter(line => {
    if (/^\s*\[/.test(line)) skipping = /^\s*\[mcp_servers\.ultron-hub[.\]]/.test(line);
    return !skipping;
  }).join('\n');
}

// TOML literal strings ('...') take Windows paths without escaping.
function hubTables(entry) {
  return [`[mcp_servers.${NAME}]`, `command = '${entry.command}'`, `args = [${entry.args.map(a => `'${a}'`).join(', ')}]`, '',
    `[mcp_servers.${NAME}.env]`, ...Object.entries(entry.env).map(([k, v]) => `${k} = '${v}'`)].join('\n');
}

function setCodexServer(home, entry) {
  const file = codexConfig(home);
  const before = readText(file);
  const rest = withoutHubTables(before).trimEnd();
  const next = [rest, entry && hubTables(entry)].filter(Boolean).join('\n\n');
  const text = next && `${next}\n`;
  if (text !== before) fs.writeFileSync(file, text);
}

const SET_SERVER = {
  claude: (home, entry) => setJsonServer(claudeConfig(home), entry && { type: 'stdio', ...entry }),
  chatgpt: setCodexServer,
};
const HAS_SERVER = {
  claude: home => Boolean(readJsonFile(claudeConfig(home)).mcpServers?.[NAME]),
  chatgpt: home => readText(codexConfig(home)).includes(`[mcp_servers.${NAME}]`),
};

// Hooks and runs start Ultron's own executable in Node mode, so Node isn't needed on the machine. The path changes with updates.
function writeNodeLauncher() {
  fs.mkdirSync(path.dirname(NODE_LAUNCHER), { recursive: true });
  fs.writeFileSync(NODE_LAUNCHER, `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${process.execPath}" %*\r\n`);
}

const memoryNote = vault => `## Memory\nThis device's memory vault is \`${vault}\`. At the start of every task read \`MEMORY.md\`, \`INDEX.md\` and only the relevant linked files (or call the ultron-hub \`context\` tool). Before finishing substantive work, follow \`PROTOCOL.md\`: record outcomes, decisions and open loops.`;

const instructionsFile = (home, provider) => path.join(home, CLIS[provider].instructions);
const blockPattern = name => new RegExp(`\\n?<!-- Ultron ${name} -->[\\s\\S]*?<!-- \\/Ultron ${name} -->\\r?\\n?`);

// Keeps `body` between Ultron's markers in an agent's instruction file; without a body the block is taken out.
function setBlock(home, provider, name, body) {
  const file = instructionsFile(home, provider);
  const before = readText(file);
  const pattern = blockPattern(name);
  if (!body) {
    const outside = before.replace(pattern, '');
    if (outside === before) return;
    if (outside.trim()) fs.writeFileSync(file, outside); else fs.rmSync(file);
    return;
  }
  const block = `<!-- Ultron ${name} -->\n${body}\n<!-- /Ultron ${name} -->\n`;
  const gap = !before || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
  const next = pattern.test(before) ? before.replace(pattern, found => `${found.startsWith('\n') ? '\n' : ''}${block}`) : `${before}${gap}${block}`;
  if (next !== before) fs.writeFileSync(file, next);
}

// A file where the user's own text already names the vault gets no memory block, so one left over from another folder is removed.
function setMemoryBlock(home, provider, vault) {
  const own = readText(instructionsFile(home, provider)).replace(blockPattern('memory'), '').toLowerCase();
  setBlock(home, provider, 'memory', vault && !own.includes(vault.toLowerCase()) && memoryNote(vault));
}

const isOurHook = group => (group.hooks || []).some(h => (h.command || '').includes('context-hook.js'));

// Claude Code runs this at every session start and adds its output as context. Other hooks stay as they are.
function setContextHook(home, install = true) {
  const file = path.join(home, 'settings.json');
  const settings = readJsonFile(file);
  const current = settings.hooks?.SessionStart || [];
  const others = current.filter(group => !isOurHook(group));
  const groups = install ? [...others, { hooks: [{ type: 'command', command: `"${NODE_LAUNCHER}" "${CONTEXT_HOOK}"` }] }] : others;
  if (JSON.stringify(groups) === JSON.stringify(current)) return;
  const next = { ...settings, hooks: { ...settings.hooks, SessionStart: groups } };
  if (!groups.length) delete next.hooks.SessionStart;
  writeJson(file, next);
}

// Claude Desktop's chat loads local MCP servers from claude_desktop_config.json in its profile folder, once the app has created it.
function setDesktopServer(account, entry) {
  if (account.provider !== 'claude' || !account.dataDir) return;
  const file = path.join(resolveDataDir(account.dataDir), 'claude_desktop_config.json');
  if (fs.existsSync(file)) setJsonServer(file, entry);
}

// One account's unreadable config file must not leave the others unconnected.
const attempt = (event, step) => { try { step(); } catch (err) { log(event, { ok: false }, err); } };

function connectAgents(accounts, vault) {
  writeNodeLauncher();
  for (const account of accounts) {
    const sole = accounts.filter(a => a.dataDir === account.dataDir).length === 1;
    attempt('agents.connect', () => setDesktopServer(account, serverEntry('claude', sole && account.id)));
  }
  for (const { provider, home, account } of agentHomes(accounts)) {
    attempt('agents.connect', () => SET_SERVER[provider](home, serverEntry(provider, account)));
    attempt('agents.connect', () => setMemoryBlock(home, provider, vault));
    attempt('agents.connect', () => setBlock(home, provider, 'skills', SKILLS_NOTE));
    if (provider === 'claude') attempt('agents.connect', () => setContextHook(home));
    attempt('agents.connect', () => skills.sync(home));
  }
}

// For the uninstaller: takes out what connectAgents added. The memory vault and the user's own skills stay.
function disconnectAgents(accounts) {
  attempt('agents.remove', () => fs.rmSync(NODE_LAUNCHER, { force: true }));
  for (const account of accounts) attempt('agents.remove', () => setDesktopServer(account, null));
  for (const { provider, home } of agentHomes(accounts)) {
    attempt('agents.remove', () => SET_SERVER[provider](home, null));
    attempt('agents.remove', () => setMemoryBlock(home, provider, null));
    attempt('agents.remove', () => setBlock(home, provider, 'skills'));
    if (provider === 'claude') attempt('agents.remove', () => setContextHook(home, false));
    attempt('agents.remove', () => skills.clear(home));
  }
}

// What of Ultron's an account's CLI folder holds, or null before the CLI has made that folder.
function setupOf(account) {
  const home = homeOf(account);
  if (!fs.existsSync(home)) return null;
  const all = skills.list();
  return {
    hub: HAS_SERVER[account.provider](home),
    instruction: blockPattern('skills').test(readText(instructionsFile(home, account.provider))),
    skills: all.filter(s => skills.isIn(home, s.name)).length,
    total: all.length,
  };
}

// A saved skill reaches the agents at once. `kept` says that some agent has its own skill of that name, which stays.
function saveSkill(accounts, skill, isNew) {
  const name = skills.save(skill, isNew);
  const homes = agentHomes(accounts).map(h => h.home);
  for (const home of homes) skills.sync(home);
  return { name, kept: homes.some(home => skills.hasOwnCopy(home, name)) };
}

const removeSkill = (accounts, name) => skills.remove(name, agentHomes(accounts).map(h => h.home));

module.exports = { SERVER, agentHomes, connectAgents, disconnectAgents, setupOf, saveSkill, removeSkill, withoutHubTables, setMemoryBlock, setContextHook };
