'use strict';
const { CLAUDE_WINDOWS } = require('../../hub/cli');

const IDLE_GAP_MS = 5 * 60 * 1000;
const ACTS_KEPT = 6;
const DETAIL_CHARS = 140;
// The input field that best says what a tool call is about, in order of preference.
const DETAIL_KEYS = ['file_path', 'file', 'notebook_path', 'description', 'pattern', 'path', 'command', 'cmd', 'url', 'query', 'title', 'prompt', 'skill'];
const ENDS = ['end_turn', 'stop_sequence', 'refusal'];
const CALLS_KEPT = 8;
// A shell command that hands work to Codex, and the thread it resumes if it names one.
const CODEX_RUN = /(?:^|[\s;&|(])codex(?:\.cmd|\.exe)?\s+(?:exec|e)\b(?:\s+resume\s+([0-9a-f-]{36}))?/;

// A Codex agent opens a skill by reading its file in a CLI folder; Claude has a tool for it.
const SKILL_FILE = /(?:\.codex|homes[\\/]+[\w-]+)[\\/]+skills[\\/]+([\w-]+)[\\/]+SKILL\.md/;

// When the session last opened each skill.
function addSkill(rec, t, name) {
  if (name) rec.skills[name] = t;
}

function emptyRecord() {
  return { sessionId: null, cwd: null, entrypoint: null, msgs: [], blocks: [], model: null, effort: null, totals: null, title: null, acts: [], codexCalls: [], spawned: [], delegatedJobs: [], skills: {}, limitHit: null, ended: false };
}

// Activity blocks: consecutive timestamps closer than IDLE_GAP_MS count as active time.
function addActivity(rec, t) {
  const last = rec.blocks[rec.blocks.length - 1];
  if (!last || t - (last[0] + last[1]) > IDLE_GAP_MS) rec.blocks.push([t, 0]);
  else if (t > last[0] + last[1]) last[1] = t - last[0];
}

const firstLine = text => String(text).trim().split('\n')[0].slice(0, DETAIL_CHARS);

function detailOf(input) {
  if (!input || typeof input !== 'object') return '';
  for (const key of DETAIL_KEYS) {
    const value = Array.isArray(input[key]) ? input[key].join(' ') : input[key];
    if (typeof value === 'string' && value.trim()) return firstLine(value);
  }
  return '';
}

// The last few things a session did, as [t, tool, detail]; an empty tool is something the agent said.
function addAct(rec, t, tool, detail) {
  const last = rec.acts[rec.acts.length - 1];
  if (last && last[0] === t && last[1] === tool && last[2] === detail) return;
  rec.acts.push([t, tool, detail]);
  if (rec.acts.length > ACTS_KEPT) rec.acts.shift();
}

function addCodexCall(rec, t, command) {
  const run = typeof command === 'string' && command.match(CODEX_RUN);
  if (!run) return;
  rec.codexCalls.push([t, run[1] || '']);
  if (rec.codexCalls.length > CALLS_KEPT) rec.codexCalls.shift();
}

// The desktop app answers a started session with its own id; that id is how the child is found later.
const SPAWN_RESULT = /Started session ".*?" \(session_id: (local_[0-9a-f-]{36})/;
const SPAWNS_KEPT = 20;

const DELEGATION_RESULT = /^Started (?:team (g-[0-9a-f]{6}):|(d-[0-9a-f]{6}):)/;

function addDelegation(rec, text) {
  const match = text.match(DELEGATION_RESULT);
  if (!match) return;
  const id = match[1] || match[2];
  if (!rec.delegatedJobs.includes(id)) rec.delegatedJobs.push(id);
  if (rec.delegatedJobs.length > 100) rec.delegatedJobs.shift();
}

function readClaudeToolResults(rec, line) {
  const d = parseJson(line);
  if (d?.type !== 'user' || !Array.isArray(d.message?.content)) return;
  for (const block of d.message.content) {
    if (block.type !== 'tool_result') continue;
    const text = Array.isArray(block.content) ? block.content.map(c => c.text || '').join('') : String(block.content || '');
    if (!block.is_error) addDelegation(rec, text);
    const id = text.match(SPAWN_RESULT)?.[1];
    if (id && !rec.spawned.includes(id)) rec.spawned.push(id);
  }
  if (rec.spawned.length > SPAWNS_KEPT) rec.spawned.shift();
}

// A reply refused for a used-up plan window, as { t, minutes, resetsAt }.
function addLimitHit(rec, t, quota) {
  const minutes = CLAUDE_WINDOWS[quota?.rateLimitType];
  if (quota?.status === 'rejected' && minutes) rec.limitHit = { t, minutes, resetsAt: quota.resetsAt * 1000 };
}

function parseJson(line) {
  if (line.charCodeAt(0) !== 123) return null;
  try { return JSON.parse(line); } catch { return null; }
}

// Claude Code: one line per event; streamed assistant content repeats the same message id and usage.
// Only assistant lines carry usage and actions, and their timestamps alone are enough for active
// time, so other (often huge) lines are skipped without parsing.
const CLAUDE_TITLE = /^\{"type":"(custom-title|ai-title)"/;

function readClaudeLine(rec, line) {
  if (CLAUDE_TITLE.test(line)) {
    const d = parseJson(line);
    rec.title = d?.customTitle || d?.aiTitle || rec.title;
    return;
  }
  if (!line.includes('"type":"assistant"')) {
    if (line.includes('(session_id: local_') || (line.includes('"type":"tool_result"') && line.includes('Started '))) readClaudeToolResults(rec, line);
    if (line.includes('[Request interrupted by user')) rec.ended = true;
    return;
  }
  const d = parseJson(line);
  if (!d || d.type !== 'assistant') return;
  rec.sessionId ||= d.sessionId || null;
  rec.cwd ||= d.cwd || null;
  rec.entrypoint ||= d.entrypoint || null;
  const t = Date.parse(d.timestamp);
  if (Number.isNaN(t)) return;
  addActivity(rec, t);
  addLimitHit(rec, t, d.quotaLimits);
  const m = d.message;
  if (!m) return;
  for (const block of Array.isArray(m.content) ? m.content : []) {
    if (block.type === 'tool_use') {
      addAct(rec, t, block.name, detailOf(block.input));
      addCodexCall(rec, t, block.input?.command);
      if (block.name === 'Skill') addSkill(rec, t, block.input?.skill);
    } else if (block.type === 'text' && block.text?.trim()) addAct(rec, t, '', firstLine(block.text));
  }
  if (m.stop_reason) rec.ended = ENDS.includes(m.stop_reason);
  if (!m.usage || !m.model || m.model === '<synthetic>') return;
  const u = m.usage;
  rec.msgs.push([t, m.model, u.input_tokens || 0, u.cache_creation_input_tokens || 0,
    u.cache_read_input_tokens || 0, u.output_tokens || 0, m.id || d.requestId || d.uuid]);
}

// Codex runs most tools through one `exec` tool whose input is JavaScript calling tools.<name>({...}).
const CODEX_INNER = /tools\.(\w+)\(/;
const CODEX_FILE = /\*\*\* (?:Update|Add|Delete) File: ([^\n"\\]+)/;
const CODEX_ARG = /\b(?:cmd|path|file|query|url|q|ref_id)\s*:\s*"((?:[^"\\]|\\.)*)"/;

function unquote(text) {
  try { return JSON.parse(`"${text}"`); } catch { return text; }
}

function codexCall(p) {
  if (p.type === 'function_call') return [p.name, detailOf(parseJson(String(p.arguments || '')))];
  if (p.type === 'local_shell_call') return ['shell', detailOf(p.action)];
  if (p.type === 'web_search_call') return ['web_search', detailOf(p.action)];
  const input = String(p.input || '');
  const inner = input.match(CODEX_INNER);
  const file = input.match(CODEX_FILE);
  const arg = input.match(CODEX_ARG);
  const detail = file ? file[1].trim() : arg ? firstLine(unquote(arg[1])) : inner ? '' : firstLine(input);
  return [inner ? inner[1] : p.name, detail];
}

// Codex rollouts report cumulative totals; per-response usage is the delta between token_count events.
// Every line starts with {"timestamp":"<ISO>", so activity is read without parsing the payload.
const CODEX_PREFIX = '{"timestamp":"';
const CODEX_PARSED = /"type":"(session_meta|turn_context|token_count|task_started|task_complete|custom_tool_call|function_call|local_shell_call|web_search_call)"|"role":"assistant"/;

function readCodexLine(rec, line) {
  if (!line.startsWith(CODEX_PREFIX)) return;
  const t = Date.parse(line.slice(CODEX_PREFIX.length, CODEX_PREFIX.length + 24));
  const head = line.slice(0, 200);
  if (!Number.isNaN(t) && /"type":"(response_item|event_msg)"/.test(head)) addActivity(rec, t);
  const delegationOutput = /"type":"(?:custom_tool_call_output|function_call_output)"/.test(head) && line.includes('Started ');
  if (!delegationOutput && !CODEX_PARSED.test(head)) return;
  const d = parseJson(line);
  if (!d) return;
  const p = d.payload || {};
  if (d.type === 'session_meta') {
    rec.sessionId ||= p.id || null;
    rec.cwd ||= p.cwd || null;
    rec.entrypoint ||= p.originator || 'codex';
  } else if (d.type === 'turn_context') {
    rec.model = p.model || rec.model;
    rec.effort = p.effort || rec.effort;
    rec.cwd ||= p.cwd || null;
  }
  if (Number.isNaN(t)) return;
  if (delegationOutput) {
    const chunks = Array.isArray(p.output) ? p.output.map(c => c.text) : [p.output];
    for (const chunk of chunks) {
      if (typeof chunk !== 'string' || !chunk.includes('Started ')) continue;
      const content = parseJson(chunk)?.content;
      addDelegation(rec, Array.isArray(content) ? content.map(c => c.text || '').join('') : chunk);
    }
  }
  if (d.type === 'event_msg' && (p.type === 'task_started' || p.type === 'task_complete')) rec.ended = p.type === 'task_complete';
  if (d.type === 'response_item' && /call$/.test(p.type || '')) {
    addAct(rec, t, ...codexCall(p));
    addSkill(rec, t, SKILL_FILE.exec(line)?.[1]);
  }
  if (d.type === 'response_item' && p.type === 'message' && p.role === 'assistant') {
    const text = (Array.isArray(p.content) ? p.content : []).map(c => c.text || '').join(' ');
    if (text.trim()) addAct(rec, t, '', firstLine(text));
  }
  if (d.type !== 'event_msg' || p.type !== 'token_count' || !p.info || !p.info.total_token_usage) return;
  const cur = p.info.total_token_usage;
  const prev = rec.totals || { input_tokens: 0, cached_input_tokens: 0, cache_write_input_tokens: 0, output_tokens: 0 };
  const delta = k => Math.max(0, (cur[k] || 0) - (prev[k] || 0));
  const cached = delta('cached_input_tokens');
  const output = delta('output_tokens');
  const input = Math.max(0, delta('input_tokens') - cached);
  const cacheWrite = delta('cache_write_input_tokens');
  rec.totals = cur;
  if (input + cached + output + cacheWrite === 0) return;
  rec.msgs.push([t, rec.model || 'codex', input, cacheWrite, cached, output, `${rec.sessionId}:${d.ordinal ?? t}`]);
}

const FORMATS = { claude: readClaudeLine, chatgpt: readCodexLine };

function readLines(rec, provider, text) {
  const read = FORMATS[provider];
  for (const line of text.split('\n')) read(rec, line);
  return rec;
}

module.exports = { emptyRecord, readLines };
