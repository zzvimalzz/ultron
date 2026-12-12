'use strict';
// What Ultron knows about each provider's CLI. It lives in the hub folder because the hub server
// runs outside the app bundle and can't require anything from src/main.
const childProcess = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const CLIS = {
  claude: {
    command: 'claude', homeEnv: 'CLAUDE_CONFIG_DIR', defaultHome: path.join(os.homedir(), '.claude'),
    transcripts: 'projects', instructions: 'CLAUDE.md', credentials: '.credentials.json', login: ['auth', 'login'],
    modelArgs: model => ['--model', model], effortArgs: effort => ['--effort', effort], cheapModel: /haiku/i,
    npmPackage: '@anthropic-ai/claude-code', updateCommand: 'claude update', channelKey: 'autoUpdatesChannel',
  },
  chatgpt: {
    command: 'codex', homeEnv: 'CODEX_HOME', defaultHome: path.join(os.homedir(), '.codex'),
    transcripts: 'sessions', instructions: 'AGENTS.md', credentials: 'auth.json', login: ['login'],
    modelArgs: model => ['-m', model], effortArgs: effort => ['-c', `model_reasoning_effort=${effort}`], cheapModel: /mini/i,
    npmPackage: '@openai/codex', updateCommand: 'npm install -g @openai/codex',
  },
};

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
  if (account.cliHome) env[CLIS[account.provider].homeEnv] = account.cliHome;
  return env;
}

// Existence only: the credentials file holds tokens and is never read here.
const signedIn = account => Boolean(CLIS[account.provider]) && exists(path.join(homeOf(account), CLIS[account.provider].credentials));

// The chosen model and effort as CLI arguments.
function modelArgs(account) {
  const cli = CLIS[account.provider];
  return [...(account.model ? cli.modelArgs(account.model) : []), ...(account.effort ? cli.effortArgs(account.effort) : [])];
}

const SAFE_ARG = /^[\w@+=:,./\\-]+$/;

// cmd.exe strips one outer pair of quotes under /s. A literal % can't be escaped on a /c line,
// so callers pass free text through stdin instead of arguments.
function quoteArg(arg) {
  if (SAFE_ARG.test(arg)) return arg;
  return `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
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
};

const tierOf = (provider, plan) => (plan && TIERS[provider].find(([pattern]) => pattern.test(plan))?.[1]) || 'unknown';

const killTree = pid => childProcess.execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {});

// Starts the CLI, feeds it JSON lines and resolves with the first value `onMessage` returns.
// No model call is made, so this costs nothing; the process tree is killed once the answer is in.
function converse(account, args, { start, onMessage }) {
  return new Promise((resolve, reject) => {
    const exe = which(CLIS[account.provider].command);
    if (!exe) return reject(Object.assign(new Error('CLI not installed'), { state: 'cli-missing' }));
    const child = spawnCli(exe, args, { env: cliEnv(account), cwd: os.tmpdir(), stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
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

const DETECTORS = { claude: detectClaude, chatgpt: detectCodex };

// Offline fallback for a missing or unresponsive CLI: the plan field and nothing else from the credentials file.
const OFFLINE_PLANS = {
  claude: credentials => credentials.claudeAiOauth?.subscriptionType,
  chatgpt: credentials => JSON.parse(Buffer.from(credentials.tokens.id_token.split('.')[1], 'base64url').toString())['https://api.openai.com/auth']?.chatgpt_plan_type,
};

// Changes when a login rewrites the credentials file, which is only ever stat'ed.
function signInStamp(account) {
  try { return fs.lstatSync(path.join(homeOf(account), CLIS[account.provider].credentials)).mtimeMs; } catch { return 0; }
}

function offlinePlan(account) {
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

module.exports = { CLIS, CLAUDE_WINDOWS, exists, which, exeStamp, homeOf, cliEnv, signedIn, signInStamp, spawnCli, killTree, modelArgs, tierOf, parseClaudeInit, parseClaudeUsage, parseCodexReplies, detect };
