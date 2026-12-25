'use strict';
// What Ultron knows about each provider's CLI. It lives in the hub folder because the hub server
// runs outside the app bundle and can't require anything from src/main.
const childProcess = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const CLIS = {
  claude: {
    command: 'claude', homeEnv: home => ({ CLAUDE_CONFIG_DIR: home }), defaultHome: path.join(os.homedir(), '.claude'),
    transcripts: 'projects', instructions: 'CLAUDE.md', credentials: '.credentials.json', login: ['auth', 'login'],
    modelArgs: model => ['--model', model], effortArgs: effort => ['--effort', effort], cheapModel: /haiku/i,
    npmPackage: '@anthropic-ai/claude-code', updateCommand: 'claude update', channelKey: 'autoUpdatesChannel',
  },
  chatgpt: {
    command: 'codex', homeEnv: home => ({ CODEX_HOME: home }), defaultHome: path.join(os.homedir(), '.codex'),
    transcripts: 'sessions', instructions: 'AGENTS.md', credentials: 'auth.json', login: ['login'],
    modelArgs: model => ['-m', model], effortArgs: effort => ['-c', `model_reasoning_effort=${effort}`], cheapModel: /mini/i,
    npmPackage: '@openai/codex', updateCommand: 'npm install -g @openai/codex',
  },
  // No `instructions` or `transcripts` yet: Ultron only signs it in, checks it and opens it. Its home stands in for the
  // user's home folder, so the XDG folders under it keep one account's database, settings and sign-ins apart.
  opencode: {
    command: 'opencode', defaultHome: os.homedir(), login: ['auth', 'login', 'opencode'],
    // The desktop app's server holds OpenCode's port, so an account with its own home can't start one: it runs a private one.
    ownHomeArgs: ['--standalone'],
    homeEnv: home => ({ XDG_DATA_HOME: path.join(home, '.local', 'share'), XDG_CONFIG_HOME: path.join(home, '.config'), XDG_STATE_HOME: path.join(home, '.local', 'state') }),
    // npm skips install scripts unless told to, and without this one the command is a placeholder that won't run.
    npmPackage: '@opencode/cli', updateCommand: 'npm install -g @opencode/cli@latest --allow-scripts=@opencode/cli',
  },
};

// Agents are the providers that take Ultron's memory and hub, and can be given work.
const isAgent = provider => Boolean(CLIS[provider]?.instructions);

// App execution aliases (WindowsApps\*.exe) can't be stat'ed, only lstat'ed.
function exists(p) {
  try { fs.lstatSync(p); return true; } catch { return false; }
}

function which(cmd) {
  const exts = (process.env.PATHEXT || '.EXE;.CMD;.BAT').toLowerCase().split(';');
  for (const dir of (process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
    const hit = exts.map(ext => path.join(dir, cmd + ext)).find(exists);
    if (hit) return hit;
  }
  return null;
}

// Changes when an update replaces the CLI's executable (or its npm shim).
function exeStamp(provider) {
  try { return fs.lstatSync(which(CLIS[provider].command)).mtimeMs; } catch { return 0; }
}

const homeOf = account => account.cliHome || CLIS[account.provider].defaultHome;

// ELECTRON_RUN_AS_NODE is dropped so a CLI started by the hub doesn't make the Electron projects it runs behave as Node.
function cliEnv(account, base = process.env) {
  const env = { ...base };
  delete env.ELECTRON_RUN_AS_NODE;
  if (account.cliHome) Object.assign(env, CLIS[account.provider].homeEnv(account.cliHome));
  return env;
}

// OpenCode keeps sign-ins in its database: only when they last changed is read, never a key.
function databaseStamp(home) {
  let db;
  try {
    const { DatabaseSync } = require('node:sqlite');
    db = new DatabaseSync(path.join(home, '.local', 'share', 'opencode', 'opencode.db'), { readOnly: true });
    return db.prepare('SELECT max(time_updated) AS at FROM credential').get().at || 0;
  } catch {
    return 0;
  } finally {
    db?.close();
  }
}

// Changes when a login rewrites the sign-in, and is 0 without one. A credentials file is only ever stat'ed: it holds tokens.
function signInStamp(account) {
  if (account.provider === 'opencode') return databaseStamp(homeOf(account));
  try { return fs.lstatSync(path.join(homeOf(account), CLIS[account.provider].credentials)).mtimeMs; } catch { return 0; }
}

const signedIn = account => Boolean(CLIS[account.provider]) && signInStamp(account) > 0;

// The chosen model and effort as CLI arguments.
function modelArgs(account) {
  const cli = CLIS[account.provider];
  return [...(account.model ? cli.modelArgs(account.model) : []), ...(account.effort ? cli.effortArgs(account.effort) : [])];
}

const SAFE_ARG = /^[\w@+=:,./\\-]+$/;

// cmd.exe strips one outer pair of quotes under /s. A quote inside an argument is doubled: cmd.exe doesn't know \", so it would
// end the quoted part there and run what follows an & as a command. A literal % can't be escaped on a /c line, so callers pass
// free text through stdin instead of arguments.
function quoteArg(arg) {
  if (SAFE_ARG.test(arg)) return arg;
  return `"${arg.replace(/(\\*)"/g, '$1$1""').replace(/(\\+)$/, '$1$1')}"`;
}

// npm installs CLIs as .cmd shims, which Windows only runs through cmd.exe.
function spawnCli(file, args, options = {}) {
  if (/\.(cmd|bat)$/i.test(file)) {
    const line = `"${[file, ...args].map(quoteArg).join(' ')}"`;
    return childProcess.spawn('cmd.exe', ['/d', '/s', '/c', line], { ...options, windowsVerbatimArguments: true });
  }
  return childProcess.spawn(file, args, options);
}

const DETECT_TIMEOUT_MS = 25000;

// Claude's names for the two plan windows, as the length in minutes that Codex reports directly.
const CLAUDE_WINDOWS = { five_hour: 300, seven_day: 10080 };

// First hit wins; anything unmatched is 'unknown'.
const TIERS = {
  claude: [[/free/i, 'free'], [/team|enterprise/i, 'team'], [/pro|max|paid/i, 'paid']],
  chatgpt: [[/^free$/i, 'free'], [/team|business|enterprise|edu/i, 'team'], [/plus|pro|go|paid/i, 'paid']],
  opencode: [[/free/i, 'free'], [/go|console|paid/i, 'paid']],
};

const tierOf = (provider, plan) => (plan && TIERS[provider].find(([pattern]) => pattern.test(plan))?.[1]) || 'unknown';

const killTree = pid => childProcess.execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {});

// The account's CLI, run away from any project so no project settings apply.
function startCli(account, args, stdin, env) {
  const exe = which(CLIS[account.provider].command);
  if (!exe) throw Object.assign(new Error('CLI not installed'), { state: 'cli-missing' });
  return spawnCli(exe, args, { env: { ...cliEnv(account), ...env }, cwd: os.tmpdir(), stdio: [stdin, 'pipe', 'ignore'], windowsHide: true });
}

// Runs one command to its end and resolves with what it printed.
function capture(account, args, env) {
  return new Promise((resolve, reject) => {
    const child = startCli(account, args, 'ignore', env);
    let out = '';
    const timer = setTimeout(() => { if (child.pid) killTree(child.pid); reject(new Error('Timed out')); }, DETECT_TIMEOUT_MS);
    child.stdout.on('data', chunk => { out += chunk; });
    child.once('error', err => { clearTimeout(timer); reject(err); });
    child.once('close', code => {
      clearTimeout(timer);
      if (code) reject(new Error(`CLI exited with ${code}`)); else resolve(out);
    });
  });
}

// Starts the CLI, feeds it JSON lines and resolves with the first value `onMessage` returns.
// No model call is made, so this costs nothing; the process tree is killed once the answer is in.
function converse(account, args, { start, onMessage }) {
  return new Promise((resolve, reject) => {
    const child = startCli(account, args, 'pipe');
    let buffer = '';
    let done = false;
    const finish = (err, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (child.pid) killTree(child.pid);
      if (err) reject(err); else resolve(value);
    };
    const timer = setTimeout(() => finish(new Error('Timed out')), DETECT_TIMEOUT_MS);
    const send = message => child.stdin.write(`${JSON.stringify(message)}\n`);
    child.once('error', finish);
    child.once('exit', () => finish(new Error('CLI exited')));
    child.stdin.on('error', () => {});
    child.stdout.on('data', chunk => {
      buffer += chunk;
      let newline;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        let message;
        try { message = JSON.parse(line); } catch { continue; }
        const out = onMessage(message, send);
        if (out !== undefined) return finish(null, out);
      }
    });
    start(send);
  });
}

// Every model list starts with a Default entry (id ''), so the account's chosen model always has an entry to read efforts from.
const withDefault = (models, standard) => [{ id: '', label: 'Default', description: standard?.description || '', efforts: standard?.efforts || [] }, ...models];

// `message` is the control_response line, or its inner response.
function parseClaudeInit(message) {
  const body = message.response?.response || message.response || message;
  const plan = body.account?.subscriptionType || null;
  const listed = (body.models || []).map(m => ({
    id: m.value, label: m.displayName, description: m.description || '', efforts: m.supportsEffort === false ? [] : m.supportedEffortLevels || [],
  }));
  const models = withDefault(listed.filter(m => m.id !== 'default'), listed.find(m => m.id === 'default'));
  return { plan, email: body.account?.email || null, tier: tierOf('claude', plan), models, limits: null };
}

// The get_usage control response, or its inner response. Null when plan limits don't apply (signed out, API key);
// no windows when they apply but couldn't be fetched.
function parseClaudeUsage(message) {
  const body = message.response?.response || message.response || message;
  if (!body.rate_limits_available) return null;
  const windows = Object.entries(CLAUDE_WINDOWS).flatMap(([name, minutes]) => {
    const found = body.rate_limits?.[name];
    return found?.utilization == null ? [] : [{ minutes, percent: found.utilization, resetsAt: Date.parse(found.resets_at) || 0 }];
  });
  return { windows };
}

function parseCodexLimits(rateLimits) {
  const windows = [rateLimits?.rateLimits?.primary, rateLimits?.rateLimits?.secondary].filter(Boolean)
    .map(w => ({ minutes: w.windowDurationMins, percent: w.usedPercent, resetsAt: (w.resetsAt || 0) * 1000 }));
  return { windows };
}

// `replies` holds the JSON-RPC results: modelPages (one per model/list page), account and rateLimits.
function parseCodexReplies({ modelPages = [], account, rateLimits }) {
  const plan = account?.account?.planType || null;
  const shown = modelPages.flatMap(page => page.data || []).filter(m => !m.hidden);
  const listed = shown.map(m => ({
    id: m.model || m.id, label: m.displayName, description: m.description || '', efforts: (m.supportedReasoningEfforts || []).map(e => e.reasoningEffort),
  }));
  const models = withDefault(listed, listed[Math.max(0, shown.findIndex(m => m.isDefault))]);
  return { plan, email: account?.account?.email || null, tier: tierOf('chatgpt', plan), models, limits: parseCodexLimits(rateLimits) };
}

async function detectClaude(account) {
  const ask = (send, id, request) => send({ type: 'control_request', request_id: id, request });
  let init;
  const usage = await converse(account, ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'], {
    start: send => ask(send, '1', { subtype: 'initialize' }),
    onMessage: (message, send) => {
      if (message.type !== 'control_response') return undefined;
      if (init) return message;
      init = message;
      // skip_behaviors leaves out a transcript analysis Ultron has no use for.
      ask(send, '2', { subtype: 'get_usage', skip_behaviors: true });
      return undefined;
    },
  });
  return { ...parseClaudeInit(init), limits: parseClaudeUsage(usage) };
}

async function detectCodex(account, { version = '0' } = {}) {
  const replies = { modelPages: [] };
  const request = (send, id, method, params) => send({ id, method, ...(params ? { params } : {}) });
  let modelsDone = false;
  await converse(account, ['app-server'], {
    start: send => request(send, 1, 'initialize', { clientInfo: { name: 'ultron', version } }),
    onMessage: (message, send) => {
      if (message.id === 1) {
        send({ method: 'initialized' });
        request(send, 2, 'model/list', {});
        request(send, 3, 'account/read', {});
        request(send, 4, 'account/rateLimits/read');
      } else if (message.id === 2) {
        replies.modelPages.push(message.result || {});
        if (message.result?.nextCursor) request(send, 2, 'model/list', { cursor: message.result.nextCursor });
        else modelsDone = true;
      } else if (message.id === 3) {
        replies.account = message.result;
      } else if (message.id === 4) {
        replies.rateLimits = message.result;
      }
      return modelsDone && 'account' in replies && 'rateLimits' in replies ? replies : undefined;
    },
  });
  return parseCodexReplies(replies);
}

// OpenCode Go's windows, by the names its limits request uses.
const OPENCODE_WINDOWS = { rolling: 300, weekly: 10080, monthly: 43200 };

// `data` is what the limits request answers: null when signed out of OpenCode's service, and `go` only on a Go plan.
// A plan without `go` has no usage windows at all.
function parseOpencodeLimits(data) {
  const windows = Object.entries(OPENCODE_WINDOWS).flatMap(([name, minutes]) => {
    const found = data?.go?.[name];
    return found ? [{ minutes, percent: found.percent, resetsAt: found.resetsAt || 0 }] : [];
  });
  const plan = data?.go ? 'Go' : data?.budgets?.length ? 'Console' : data?.workspace ? 'Free' : null;
  return { plan, tier: tierOf('opencode', plan), limits: { windows, unmetered: !data?.go } };
}

// `opencode models` prints one `provider/model` per line.
function parseOpencodeModels(text) {
  const listed = text.split(/\r?\n/).map(line => line.trim()).filter(line => /^[\w.-]+\/\S+$/.test(line)).map(id => {
    const [provider, ...name] = id.split('/');
    return { id, label: name.join('/'), description: provider, efforts: [] };
  });
  if (!listed.length) throw new Error('No models listed');
  return withDefault(listed);
}

// Each command gets a server of its own (`--standalone`), so an account never talks to the one the desktop app runs.
// A check must not update the CLI behind the user's back: an npm update without its install script breaks it.
async function detectOpencode(account) {
  const env = { OPENCODE_DISABLE_AUTOUPDATE: '1' };
  const limits = await capture(account, ['--standalone', 'api', 'GET', '/api/experimental/usage/limits'], env);
  const models = await capture(account, ['--standalone', 'models'], env);
  return { ...parseOpencodeLimits(JSON.parse(limits).data), models: parseOpencodeModels(models) };
}

const DETECTORS = { claude: detectClaude, chatgpt: detectCodex, opencode: detectOpencode };

// Offline fallback for a missing or unresponsive CLI: the plan field and nothing else from the credentials file.
const OFFLINE_PLANS = {
  claude: credentials => credentials.claudeAiOauth?.subscriptionType,
  chatgpt: credentials => JSON.parse(Buffer.from(credentials.tokens.id_token.split('.')[1], 'base64url').toString())['https://api.openai.com/auth']?.chatgpt_plan_type,
};

function offlinePlan(account) {
  if (!OFFLINE_PLANS[account.provider]) return null;
  try {
    const file = path.join(homeOf(account), CLIS[account.provider].credentials);
    return OFFLINE_PLANS[account.provider](JSON.parse(fs.readFileSync(file, 'utf8'))) || null;
  } catch {
    return null;
  }
}

async function detect(account, options) {
  const base = { plan: null, tier: 'unknown', models: [], limits: null };
  if (!signedIn(account)) return { ...base, state: 'signed-out', checkedAt: Date.now() };
  try {
    return { ...base, ...(await DETECTORS[account.provider](account, options)), state: 'ok', checkedAt: Date.now() };
  } catch (err) {
    const plan = offlinePlan(account);
    return { ...base, plan, tier: tierOf(account.provider, plan), state: err.state || 'error', error: err, checkedAt: Date.now() };
  }
}

module.exports = { CLIS, isAgent, CLAUDE_WINDOWS, exists, which, exeStamp, homeOf, cliEnv, signedIn, signInStamp, spawnCli, killTree, modelArgs, tierOf, parseClaudeInit, parseClaudeUsage, parseCodexReplies, parseOpencodeLimits, parseOpencodeModels, detect };
