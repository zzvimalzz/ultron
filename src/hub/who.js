'use strict';
// Which account an agent process belongs to, for the hub server and the session hook.
const crypto = require('crypto');
const os = require('os');
const path = require('path');
const { CREW_FILE, SESSIONS_FILE, readJson } = require('./files');

// crew.json carries this instead of the Claude account id itself.
const identityOf = id => crypto.createHash('sha256').update(id).digest('hex').slice(0, 16);

// Claude Code passes the signed-in account's id down to what it starts; otherwise its config file names the login.
function claudeIdentity(env) {
  const id = env.CLAUDE_CODE_ACCOUNT_UUID || readJson(path.join(env.CLAUDE_CONFIG_DIR || os.homedir(), '.claude.json'), {}).oauthAccount?.accountUuid;
  return id ? identityOf(id) : null;
}

const folderKey = folder => path.resolve(folder).toLowerCase();

function newestSession(provider, cwd) {
  return readJson(SESSIONS_FILE, [])
    .filter(s => s.provider === provider && s.cwd && folderKey(s.cwd) === folderKey(cwd))
    .sort((a, b) => b.last - a.last)[0];
}

// In order of certainty: the account named in the config entry, the signed-in Claude account,
// the newest session in this folder, and the only account of the provider.
function whoAmI(provider, { account, cwd = process.cwd() } = {}) {
  const crew = readJson(CREW_FILE, { agents: [] });
  const mine = crew.agents.filter(a => a.provider === provider);
  const identity = provider === 'claude' && claudeIdentity(process.env);
  const me = mine.find(a => a.id === account)
    || (identity && mine.find(a => a.identity === identity))
    || mine.find(a => a.id === newestSession(provider, cwd)?.agent)
    || (mine.length === 1 ? mine[0] : null);
  return { crew, me: me || null, mine };
}

module.exports = { whoAmI, identityOf };
