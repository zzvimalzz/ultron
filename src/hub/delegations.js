'use strict';
// One account asking another to do a job. A delegation is one JSON file under ~/.ultron/delegations: the hub creates it and
// answers about it, Ultron's main process runs it. Both sides read and write only this record.
//
// States: queued, working, waiting (the delegate asked a question), held (paused), then done, failed or stopped.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { HUB_DIR, readJson, writeJson } = require('./files');
const git = require('./git');

const DIR = path.join(HUB_DIR, 'delegations');
const ID = /^d-[0-9a-f]{6}$/;
const ACTIVE = ['queued', 'working', 'waiting', 'held'];
const FINISHED = ['done', 'failed', 'stopped'];
const TITLE_CHARS = 44;
const KEEP_MS = 30 * 24 * 3600 * 1000;
// What an agent gets back inline; a longer answer is kept in a file next to the record.
const INLINE_CHARS = 6000;
// A question for the asker that sits this long goes to the person.
const ESCALATE_MS = 3 * 60 * 1000;
// How long a delegate waits for an answer before it carries on without one.
const ANSWER_WAIT_MS = 15 * 60 * 1000;
const MAX_OPTIONS = 6;
// The most jobs one request can start together.
const MAX_JOBS = 4;
const MAX_IMAGES = 4;
const IMAGES = /\.(png|jpe?g|webp)$/i;
const MAX_REFERENCE_BYTES = 12 * 1024 * 1024;

function referenceImages(images, provider, folder) {
  if (!Array.isArray(images) || images.length > MAX_IMAGES) throw new Error(`Supply up to ${MAX_IMAGES} image paths.`);
  if (images.length && provider !== 'chatgpt') throw new Error('Image attachments require a ChatGPT delegate. For Claude, include a readable local image path in the task.');
  return images.map(image => {
    if (typeof image !== 'string' || !IMAGES.test(image)) throw new Error('Reference images must be PNG, JPEG, or WebP files.');
    const full = path.resolve(folder, image);
    const stat = fs.statSync(full, { throwIfNoEntry: false });
    if (!stat?.isFile() || !stat.size || stat.size > MAX_REFERENCE_BYTES) throw new Error(`Image must exist and be between 1 byte and 12 MiB: ${path.basename(full)}`);
    return full;
  });
}

// `hours` is how long a job of the kind usually runs, which the forecast's job lengths answer for (0.5, 1, 2 or 4).
const KINDS = {
  explorer: {
    label: 'Explorer', effort: 'low', cheap: true, words: 400, hours: 0.5,
    brief: 'Map what is there for someone about to work on it: the layout, entry points, the main modules and what each does, conventions, how to run and test it. Name real paths. Do not paste code or file contents.',
  },
  review: {
    label: 'Review', words: 300, hours: 0.5,
    brief: 'Review the code or change described below. Report real problems first, most serious first, each with the file and line and a one-line fix. Skip praise and style nitpicks.',
  },
  plan: {
    label: 'Plan', words: 300, hours: 1,
    brief: 'Make a plan for the work described below: the steps in order, the files each one touches, the risks, and how to check it worked. Do not make the changes.',
  },
  // The two that write. An implement job edits its own copy of the repository and needs the user's approval first; a generate
  // job only writes into a folder of its own, and only Codex has the image tool.
  implement: {
    label: 'Implement', words: 200, hours: 2, write: true, approval: true,
    brief: 'Make the change described below, in the files of this folder. Keep it small and in the style of the code around it. Run the existing tests if you can. Do not commit: Ultron does that.',
  },
  generate: {
    label: 'Generate', words: 60, hours: 0.5, write: true, providers: ['chatgpt'],
    brief: 'Use the imagegen skill with the built-in image_gen tool, never the API-key fallback. Make what is described below and save each final image as a PNG in this folder, which is yours alone.',
  },
};

const file = id => path.join(DIR, `${id}.json`);

// Records written before a job could wait for several others have no `after`, or a single one.
const read = target => {
  const record = readJson(target, null);
  return record && { ...record, after: [].concat(record.after || []) };
};

function get(id) {
  return ID.test(id) ? read(file(id)) : null;
}

function list() {
  try {
    return fs.readdirSync(DIR).filter(name => name.endsWith('.json')).map(name => read(path.join(DIR, name))).filter(Boolean);
  } catch {
    return [];
  }
}

const titleOf = task => {
  const first = task.trim().split('\n')[0];
  if (first.length <= TITLE_CHARS) return first;
  const cut = first.slice(0, TITLE_CHARS);
  return `${cut.slice(0, cut.lastIndexOf(' ') > TITLE_CHARS / 2 ? cut.lastIndexOf(' ') : TITLE_CHARS - 1)}…`;
};

const newId = prefix => `${prefix}-${crypto.randomBytes(3).toString('hex')}`;
const newTeam = () => newId('g');
// The jobs started together, in the order they were asked for.
const team = group => list().filter(r => r.group === group).sort((a, b) => a.seat - b.seat);

// `from` names the caller: { agent, provider, cwd }. Jobs started together share `group` and keep their `seat` in it;
// `after` lists the jobs this one waits for; `budget` is the most tokens its team's delegates may use (0: no limit); `notBefore` is when a deferred job may start;
// `fresh` asks for a new delegate session instead of the one the account already has for the asker; `parallel` runs the job
// at the same time as the others, in a session of its own, still part of the same asking chat.
function create({ from, to, kind, task, folder, model, effort, cacheKey, picked, group, seat, after, budget, notBefore, fresh, parallel, images = [], continues, awaitAsker, inferredFolder }) {
  const id = newId('d');
  const record = {
    id, createdAt: Date.now(), from, to, kind, title: titleOf(task), folder, model: model || '', effort: effort || '', cacheKey: cacheKey || '', picked: picked || '',
    group: group || '', seat: seat || 0, after: [].concat(after || []), budget: budget || 0, notBefore: notBefore || 0, fresh: Boolean(fresh), parallel: Boolean(parallel),
    state: 'queued', sessionId: null, error: '', result: '', resultFile: '', question: null, told: false, stop: false, hold: false,
    approval: KINDS[kind].approval ? 'pending' : null, notified: false,
    ...(continues && { continues }), ...(awaitAsker && { awaitAsker }), ...(inferredFolder && { inferredFolder }),
    thread: [{ t: Date.now(), from: 'caller', type: 'brief', text: task, ...(images.length && { images }) }],
  };
  writeJson(file(id), record);
  return record;
}

function implementPlan(id, { task = 'Implement the agreed plan and verify the changes.', folder, images = [] } = {}) {
  const plan = get(id);
  if (plan?.kind !== 'plan' || plan.state !== 'done' || !plan.sessionId) throw new Error('Choose a completed Plan with a delegate session.');
  const existing = list().find(r => r.continues === id && ACTIVE.includes(r.state));
  if (existing) return existing;
  const target = [folder || plan.folder, !folder && plan.askerFolder].find(candidate => candidate && git.root(candidate));
  if (!target) throw new Error('Give the project repository folder to continue this plan.');
  return create({
    from: plan.from, to: plan.to, kind: 'implement', task, folder: target, model: plan.model, effort: plan.effort,
    after: [plan.id], continues: plan.id, images,
  });
}

// Reads the record again before writing, so two writers touching different fields don't undo each other.
function update(id, change) {
  const record = get(id);
  if (!record) return null;
  const next = { ...record, ...change(record) };
  writeJson(file(id), next);
  return next;
}

const post = (record, from, type, text, images = []) => ({ thread: [...record.thread, { t: Date.now(), from, type, text, ...(images.length && { images }) }] });

// A follow-up for the delegate: the same session carries on, so only the new message is sent. The job has not ended again
// yet, and the user is told when it does.
function reply(id, text, images) {
  return update(id, r => ({ ...post(r, 'caller', 'reply', text, images), state: 'queued', error: '', told: false, stop: false, finishNotified: false, endedAt: undefined }));
}

// The delegate has a question and waits for it. `audience` is who it thinks should answer: the asker or the person.
function ask(id, { text, options = [], audience }) {
  const question = {
    id: `q${Date.now().toString(36)}`, text, options: options.slice(0, MAX_OPTIONS).map(String),
    for: audience === 'user' ? 'user' : 'delegator', at: Date.now(), told: false, notified: false,
  };
  return update(id, r => ({ ...post(r, 'delegate', 'question', text), question, state: 'waiting' }));
}

// `by` is 'caller' or 'user'. Only an open question can be answered.
function answer(id, by, text) {
  return update(id, r => (r.question ? { ...post(r, by, 'answer', text), question: null, state: 'working' } : {}));
}

// A question the asker did not answer in time goes to the person.
const escalate = id => update(id, r => (r.question ? { ...post(r, 'ultron', 'note', 'Passed to you'), question: { ...r.question, for: 'user' } } : {}));

// A job that never started starts fresh; otherwise its session carries on.
function resume(id) {
  return update(id, r => ({ ...(r.sessionId ? post(r, 'user', 'reply', 'Continue where you left off.') : {}), state: 'queued', hold: false, error: '' }));
}

// An explorer's answer is kept for the same question about the same commit of a clean checkout, whoever asked.
const MAPS = path.join(DIR, 'maps');
const mapFile = key => path.join(MAPS, `${key}.txt`);
const cached = key => { try { return fs.readFileSync(mapFile(key), 'utf8'); } catch { return null; } };
function cache(key, text) {
  fs.mkdirSync(MAPS, { recursive: true });
  fs.writeFileSync(mapFile(key), text);
}

// Finished delegations are kept for a month; `onRemove` lets the runner clear what a record left behind.
function prune(onRemove = () => {}) {
  for (const r of list()) {
    if (!FINISHED.includes(r.state) || Date.now() - (r.endedAt || r.createdAt) < KEEP_MS) continue;
    onRemove(r);
    fs.rmSync(file(r.id), { force: true });
    fs.rmSync(path.join(DIR, `${r.id}.md`), { force: true });
  }
  try {
    for (const name of fs.readdirSync(MAPS)) {
      const old = path.join(MAPS, name);
      if (Date.now() - fs.statSync(old).mtimeMs > KEEP_MS) fs.rmSync(old, { force: true });
    }
  } catch { /* no maps yet */ }
}

// The record file is read as UTF-8 text by whoever needs the full answer.
function keepResult(id, text) {
  if (text.length <= INLINE_CHARS) return '';
  const target = path.join(DIR, `${id}.md`);
  fs.writeFileSync(target, text);
  return target;
}

const sameFolder = (a, b) => Boolean(a && b) && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

// The session that asked: that account's newest in the same folder that was already open when the job was given.
function exactCallerOf(sessions, record) {
  const matches = sessions.filter(s => !s.parent && !s.delegation && (!s.provider || s.provider === record.from.provider)
    && (s.delegatedJobs?.includes(record.id) || (record.group && s.delegatedJobs?.includes(record.group))));
  return matches.length === 1 ? matches[0] : null;
}

function callerOf(sessions, record) {
  if (record.askerSession) return sessions.find(s => s.id === record.askerSession) || null;
  return exactCallerOf(sessions, record) || sessions.filter(s => !s.parent && !s.delegation && record.from.agent && s.account === record.from.agent
    && (sameFolder(s.cwd, record.from.cwd) || sameFolder(s.cwd, record.folder)) && s.started <= record.createdAt)
    .sort((a, b) => b.lastActivity - a.lastActivity)[0] || null;
}

// A delegate account keeps one session for each asking session, whatever the kind of job (both CLIs resume a session from any
// folder). Prefer a prerequisite's session when the asking chat and delegate match, then the newest job in that chat.
// Failed and parallel jobs do not become the session later jobs continue.
function previousSession(records, record, askerSession) {
  if (record.continues) return records.find(r => r.id === record.continues)?.sessionId || null;
  if (!askerSession || record.fresh || record.parallel) return null;
  const prior = records.filter(r => r.id !== record.id && r.sessionId && !r.parallel && r.askerSession === askerSession && r.to === record.to && r.state !== 'failed')
    .sort((a, b) => b.startedAt - a.startedAt);
  return (prior.find(r => record.after?.includes(r.id)) || prior[0])?.sessionId || null;
}

// A session has one process at a time, so a job waits its turn while another is in it. ChatGPT's CLI names a new session only
// after it has started, so a job also waits for one that is still to name the session it would carry on in.
const IN_SESSION = ['working', 'waiting'];
function sessionBusy(records, record, previous) {
  const session = record.sessionId || previous;
  const follows = !record.sessionId && !record.fresh && !record.parallel && record.askerSession;
  return records.some(r => r.id !== record.id && IN_SESSION.includes(r.state)
    && (r.sessionId ? r.sessionId === session : follows && !r.parallel && r.askerSession === record.askerSession && r.to === record.to));
}

// Parallel jobs that finished in a session of their own: the main session hasn't seen them, so its next message tells it
// (once: `passedOn`). Only a job in the main session does, not another parallel one.
const parallelToTell = (records, record) => (record.parallel || !record.askerSession ? []
  : records.filter(r => r.parallel && r.state === 'done' && !r.passedOn && r.askerSession === record.askerSession && r.to === record.to));

// What a session used between two moments; `replies` are its [time, tokens].
const tokensBetween = (replies = [], from = 0, to = Infinity) => replies.reduce((sum, [t, n]) => (t >= from && t <= to ? sum + n : sum), 0);

// What a job used in its delegate's session. Jobs can share a session and their runs never overlap, so each counts the replies
// written during its own `runs` ([start, end], the end null while it goes on). They are counted from the transcript every time,
// because the last replies are read after the process has ended. A record from before this has no `runs` and counts its
// session up to the job's end.
const tokensUsed = (r, replies) => (r.runs || [[0, r.endedAt]]).reduce((sum, [from, to]) => sum + tokensBetween(replies[r.sessionId], from, to ?? Infinity), 0);

const tailOf = kind => `Answer in plain text, at most ${KINDS[kind].words} words. Name files by path. Say what you could not check. Then end with one last line: RESULT and this JSON, filled in: {"summary":"one sentence","confidence":"high, medium or low","files":["paths you name"],"open":["what you could not check"]}`;

// The delegate ends its answer with one RESULT line of JSON. The answer is what comes before it; a missing or broken line
// leaves the answer as it was.
const REPORT = /\n*RESULT (\{.*\})\s*$/;
const clip = (value, chars) => String(value || '').slice(0, chars);
const clipped = (value, max) => (Array.isArray(value) ? value.slice(0, max).map(item => clip(item, 200)).filter(Boolean) : []);
function splitReport(answer) {
  const found = REPORT.exec(answer);
  if (!found) return { text: answer, report: null };
  try {
    const { summary, confidence, files, open } = JSON.parse(found[1]);
    return { text: answer.slice(0, found.index).trim(), report: { summary: clip(summary, 200), confidence: ['high', 'medium', 'low'].includes(confidence) ? confidence : '', files: clipped(files, 20), open: clipped(open, 5) } };
  } catch {
    return { text: answer, report: null };
  }
}
const ASKING = 'If you need a decision or a fact you cannot find in the files, call the ask tool once: for "delegator" if the one who asked would know, or "user" if only the person can decide. Do not ask what you can look up.';

// What parallel jobs of the same account did meanwhile, in sessions of their own.
const meanwhileOf = done => done.length && `While you worked, your parallel jobs finished in sessions of their own, so you haven't seen their work:\n${done.map(({ kind, title, result }) => `- ${KINDS[kind].label.toLowerCase()} "${title}": ${clip(result, 600)}`).join('\n')}`;

// What the delegate reads. The caller's own conversation is never included: only the task it wrote, what the jobs this one
// comes after answered, and what the rest of its team is doing. `earlier` and `mates` are lists of { name, record }.
function briefOf(record, callerName, earlier = [], mates = [], parallelDone = []) {
  const { brief, write } = KINDS[record.kind];
  const task = record.thread.find(m => m.type === 'brief').text;
  const rule = write ? 'Change files only in your folder.' : 'You are read-only: do not change, create or delete any file.';
  const before = earlier.map(({ name, record: { kind, result, report, commit, merged, base, branch } }) => {
    // Changes still on their branch are not in the folder, so say how to read them.
    const changes = commit && !merged ? `\nIts changes are not in your files. Read them with: git diff ${base} ${branch}` : '';
    const doubts = [report?.confidence && `It rated its own answer ${report.confidence} confidence.`, report?.open.length && `It could not check: ${report.open.join('; ')}.`].filter(Boolean).join(' ');
    return `${name} did a ${KINDS[kind].label.toLowerCase()} job before yours. It is another agent's answer, so check it against the files:\n${result}${doubts && `\n${doubts}`}${changes}`;
  });
  const beside = mates.length && `Others on the same team have these jobs, so leave them to them:\n${mates.map(({ name, record: { kind, title } }) => `- ${name}, ${KINDS[kind].label.toLowerCase()}: ${title}`).join('\n')}`;
  const continued = record.continues && 'Continue the approved plan in this chat. Use the earlier plan and any reference images already in the conversation. Apply the changes in the current worktree.';
  return [`${callerName} asked you for this. ${rule}`, brief, continued, `Folder: ${record.workdir || record.folder}`, `Task:\n${task}`, ...before, beside, meanwhileOf(parallelDone), ASKING, tailOf(record.kind)].filter(Boolean).join('\n\n');
}

function followUpOf(record, callerName, parallelDone = []) {
  const { from, text } = record.thread.filter(m => m.type === 'reply').pop();
  const rule = !KINDS[record.kind].write && 'This job is still read-only. If asked to edit files, explain that the caller needs a new Implement job.';
  return [`${from === 'ultron' ? 'Ultron' : callerName} followed up:\n\n${text}`, meanwhileOf(parallelDone), rule, tailOf(record.kind)].filter(Boolean).join('\n\n');
}

module.exports = {
  ACTIVE, FINISHED, INLINE_CHARS, ESCALATE_MS, ANSWER_WAIT_MS, MAX_JOBS, KINDS,
  MAX_IMAGES, referenceImages,
  get, list, newTeam, team, create, implementPlan, update, post, reply, ask, answer, escalate, resume, keepResult, cached, cache, prune, sameFolder, exactCallerOf, callerOf, previousSession, sessionBusy, parallelToTell, tokensBetween, tokensUsed, briefOf, followUpOf, splitReport,
};
