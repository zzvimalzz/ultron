'use strict';
// Claude Code SessionStart hook: prints the vault's context for the session's folder. It never blocks a session.
const path = require('path');
const memory = require('./memory');
const { CREW_FILE, MEMORY_DIR, readJson } = require('./files');
const { timed } = require('./log');
const { whoAmI } = require('./who');

let input = '';
process.stdin.on('data', chunk => { input += chunk; });
process.stdin.on('end', () => {
  const entry = { home: path.basename(process.env.CLAUDE_CONFIG_DIR || '.claude'), chars: 0 };
  timed('hook.context', entry, () => {
    const { cwd } = JSON.parse(input);
    entry.account = whoAmI('claude', { cwd }).me?.id || null;
    const crew = readJson(CREW_FILE, {});
    const vault = crew.memoryDir || MEMORY_DIR;
    if (!memory.isVault(vault)) return;
    const additionalContext = memory.context(vault, cwd);
    entry.chars = additionalContext.length;
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext } }));
  }).catch(() => { /* stay silent */ });
});
