'use strict';
// Ultron Hub: a stdio MCP server that Claude Code and Codex start (through Ultron's executable in
// Node mode) to share memory and messages. Ultron keeps crew.json (the account roster) and sessions.json current.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const memory = require('./memory');
const delegations = require('./delegations');
const results = require('./results');
const { CLIS } = require('./cli');
const git = require('./git');
const { object, text } = require('./schema');
const { log, timed } = require('./log');
const { whoAmI } = require('./who');
const { HUB_DIR, MEMORY_DIR, CREW_FILE, AVAILABILITY_FILE, readJson, writeJson, appendEvent, recentEvents } = require('./files');

const PROVIDER = process.argv[2] || 'claude';
// Ultron starts a delegate with the hub in job mode: it has one tool, ask, and nothing else of the hub.
const JOB = process.env.ULTRON_DELEGATION;
const ACCOUNT = process.argv[3];
const PROVIDER_NAMES = { claude: 'Claude', chatgpt: 'ChatGPT' };
const WEEK_MS = 7 * 24 * 3600 * 1000;
// How long `delegation` may block. Codex gives up on a tool call after 60 s; Claude Code waits far longer, so a Claude caller can
// stay on a job until it is done instead of leaving it behind.
const WAIT_MS = { claude: 180 * 1000, chatgpt: 45 * 1000 }[PROVIDER] || 45 * 1000;
const CAN_RUN_JOBS = ['paid', 'team'];
// Usage figures older than this say Ultron is closed.
const STALE_MS = 15 * 60 * 1000;
const INBOX_DIR = path.join(HUB_DIR, 'inbox');
const memoryDir = () => readJson(CREW_FILE, {}).memoryDir || MEMORY_DIR;

const self = () => whoAmI(PROVIDER, { account: ACCOUNT });

const nameOf = (crew, from) => crew.agents.find(a => a.id === from.agent)?.name || PROVIDER_NAMES[from.provider] || 'An agent';

function sender() {
  const { me } = self();
  return { agent: me ? me.id : null, provider: PROVIDER, cwd: process.cwd() };
}

function crewTool() {
  const { crew, me } = self();
  const record = results.tally(delegations.list());
  const lines = crew.agents.flatMap(a => [
    `- ${a.name}${me && a.id === me.id ? ' (you)' : ''}: ${a.tier} · ${a.model || 'default'}${a.effort ? `/${a.effort}` : ''} · ${a.status}`,
    ...(a.models?.length ? [`    models (effort levels): ${a.models.filter(m => m.id).map(m => `${m.id}${m.efforts.length ? ` (${m.efforts.join('/')})` : ''}`).join(', ') || 'default only'}`] : []),
    ...(record[a.id] ? [`    jobs that went well this month: ${results.summary(record[a.id])}`] : []),
  ]);
  return lines.join('\n') || 'No agents yet. Open Ultron and add an account.';
}

// Ultron writes the file each minute while it runs; an old file means it is closed.
function availabilityTool() {
  const { me } = self();
  const { updatedAt, accounts = [] } = readJson(AVAILABILITY_FILE, {});
  if (!accounts.length) return 'No usage figures yet. Ultron fills them in once it is open and has read the accounts.';
  const minutes = Math.round((Date.now() - updatedAt) / 60000);
  const age = minutes < 2 ? 'just now' : `${minutes} min ago${minutes > 15 ? ', so Ultron may be closed and these may be out of date' : ''}`;
  const rows = accounts.map(a => [`- ${a.name}${me && a.id === me.id ? ' (you)' : ''}: ${a.head}`, ...a.lines.map(l => `    ${l}`)].join('\n'));
  return [`Best account for new work first. Checked ${age}.`, ...rows].join('\n');
}

const { sameFolder } = delegations;

// A model or effort goes on the delegate's command line, also when the account's own list, which would refuse it, isn't known yet.
const SETTING_NAME = /^[\w.:/@[\]-]+$/;

// The model and effort a job runs with: what the caller asked for if the account offers it, else a cheap model for an
// explorer, else the account's own choice.
function jobSettings(agent, kind, { model, effort }) {
  const offered = agent.models || [];
  for (const name of [model, effort]) if (name && !SETTING_NAME.test(name)) throw new Error(`"${name}" isn't the name of a model or effort level.`);
  if (model && offered.length && !offered.some(m => m.id === model)) {
    throw new Error(`${agent.name} has no model "${model}". It has: ${offered.filter(m => m.id).map(m => m.id).join(', ') || 'only its default'}.`);
  }
  const chosen = model || (delegations.KINDS[kind].cheap && offered.find(m => CLIS[agent.provider].cheapModel.test(m.id))?.id) || agent.model || '';
  const efforts = offered.find(m => m.id === chosen)?.efforts || [];
  if (effort && offered.length && !efforts.includes(effort)) throw new Error(`${chosen || 'That model'} takes ${efforts.length ? `these effort levels: ${efforts.join(', ')}` : 'no effort setting'}.`);
  return { model: chosen, effort: effort || [delegations.KINDS[kind].effort, agent.effort].find(e => e && efforts.includes(e)) || '' };
}

const availabilityOf = agent => readJson(AVAILABILITY_FILE, {}).accounts?.find(r => r.id === agent.id);
const canTake = (agent, spec) => CAN_RUN_JOBS.includes(agent.tier) && (!spec.providers || spec.providers.includes(agent.provider));

// "auto": the account with the most room for a job of this kind, by the forecast Ultron publishes each minute. Never the asker's
// own account (the point is to use another one's room); one without usage figures only when none has room for sure. `taken`
// counts the jobs each account already has in this request: each gets one before any gets two. `unlike` lists providers to
// avoid when another one has room: a review finds more when it doesn't share the author's blind spots. Accounts level on room
// are told apart by how their jobs of this kind went this month. With `defer`, when none has room the one that is back soonest
// is picked and the job waits for it.
function pickAgent(crew, me, kind, taken, { unlike, defer }) {
  const spec = delegations.KINDS[kind];
  const record = results.tally(delegations.list());
  const slotOf = agent => record[agent.id]?.[kind];
  const { updatedAt = 0, accounts: ranked = [] } = readJson(AVAILABILITY_FILE, {});
  const fresh = Date.now() - updatedAt < STALE_MS;
  const verdictOf = agent => (fresh && ranked.find(r => r.id === agent.id)?.verdicts?.[spec.hours]) || 'unknown';
  const order = [...(fresh ? ranked.map(r => r.id) : []), ...crew.agents.map(a => a.id)];
  const options = [...new Set(order)].map(id => crew.agents.find(a => a.id === id)).filter(a => a && canTake(a, spec) && a.id !== me?.id);
  const why = { go: `it has room for a ${spec.hours} h job`, tight: 'it has the most room, though little', unknown: 'no usage figures are available' };
  const verdicts = Object.keys(why);
  const backOf = agent => (fresh && ranked.find(r => r.id === agent.id)?.backs?.[spec.hours]) || 0;
  const withRoom = options.filter(a => why[verdictOf(a)]);
  const apart = withRoom.filter(a => !unlike.includes(a.provider));
  const [agent] = (apart.length ? apart : withRoom)
    .sort((a, b) => (taken[a.id] || 0) - (taken[b.id] || 0) || verdicts.indexOf(verdictOf(a)) - verdicts.indexOf(verdictOf(b)) || results.rate(slotOf(b)) - results.rate(slotOf(a)));
  if (agent) return { agent, why: [why[verdictOf(agent)], results.said(slotOf(agent), kind)].filter(Boolean).join(', and ') };
  const later = defer && options.filter(a => backOf(a) > Date.now()).sort((a, b) => backOf(a) - backOf(b))[0];
  if (later) return { agent: later, why: `no account has room now, and ${later.name} is back ${at(backOf(later))}`, notBefore: backOf(later) };
  throw new Error(options.length ? `No account has room for a ${spec.hours} h job right now: ${options.map(a => `${a.name} ${verdictOf(a) === 'paused' ? 'is paused' : 'should wait for its limit to reset'}`).join(', ')}.${options.some(a => backOf(a) > Date.now()) ? ' Pass defer: true to hold the job until the first of them is back.' : ''}`
    : `No other account can take a ${spec.label.toLowerCase()} job.`);
}

// A time for an agent to tell the person.
const at = t => new Date(t).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true });

const isAuto = to => !to || to.trim().toLowerCase() === 'auto';

function namedAgent(crew, to) {
  const agent = crew.agents.find(a => a.name.toLowerCase() === to.trim().toLowerCase() || a.id === to);
  if (!agent) throw new Error(`No agent called "${to}". Agents: ${crew.agents.map(a => a.name).join(', ')}.`);
  return agent;
}

// The jobs a new one waits for: earlier ones of the same request by their number, or any other by its id.
function jobsBefore(after, seat) {
  return [...new Set([].concat(after || []).map(String))].map(ref => {
    if (/^\d+$/.test(ref)) {
      if (Number(ref) < 1 || Number(ref) > seat) throw new Error(`after: "${ref}" must be the number of a job listed before this one.`);
      return Number(ref);
    }
    const record = delegations.get(ref);
    if (!record || ['failed', 'stopped'].includes(record.state)) throw new Error(record ? `${ref} ${record.state}, so nothing can come after it.` : `No delegation ${ref}.`);
    return ref;
  });
}

// Checks one job and settles who does it and with what, without creating anything. `planned` is the jobs checked before it.
function planJob(crew, me, { to, kind, task, folder, model, effort, after, defer, apart, fresh, parallel, images = [] }, taken, planned) {
  const spec = delegations.KINDS[kind];
  if (!spec) throw new Error(`${kind ? `Unknown kind "${kind}"` : 'Each job needs a kind'}. Kinds: ${Object.keys(delegations.KINDS).join(', ')}.`);
  if (!task?.trim()) throw new Error('Each job needs a task.');
  const named = isAuto(to) ? null : namedAgent(crew, to);
  if (named && !CAN_RUN_JOBS.includes(named.tier)) throw new Error(`${named.name} is on a ${named.tier} plan and can't run jobs.`);
  if (named && !canTake(named, spec)) throw new Error(`${spec.label} needs ${spec.providers.map(p => PROVIDER_NAMES[p]).join(' or ')}; ${named.name} is ${PROVIDER_NAMES[named.provider]}.`);
  const before = jobsBefore(after, planned.length);
  const unlike = kind === 'review' ? [...before.filter(Number.isInteger), ...(apart ? [apart] : [])].map(n => planned[n - 1].agent.provider) : [];
  const candidates = images?.length && !named ? { ...crew, agents: crew.agents.filter(a => a.provider === 'chatgpt') } : crew;
  const { agent, why, notBefore } = named ? { agent: named } : pickAgent(candidates, me, kind, taken, { unlike, defer });
  if (!named) taken[agent.id] = (taken[agent.id] || 0) + 1;
  memory.refuseSecrets(task);
  const cwd = path.resolve(folder || process.cwd());
  if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) throw new Error(`${cwd} isn't a folder.`);
  const references = delegations.referenceImages(images, agent.provider, cwd);
  const repo = git.root(cwd);
  if (kind === 'implement' && !repo) throw new Error(`${cwd} isn't in a git repository with a commit. Implement works on a copy of one.`);
  const settings = jobSettings(agent, kind, { model, effort });
  // An explorer's map is reused for the same question about the same commit of a clean checkout.
  const cacheKey = kind === 'explorer' && !before.length && !references.length && repo && git.isClean(cwd) ? crypto.createHash('sha1').update([repo, git.run(cwd, 'rev-parse', 'HEAD'), cwd, task.trim()].join('\n')).digest('hex') : '';
  const strain = named && ['wait', 'paused'].includes(availabilityOf(named)?.verdicts?.[spec.hours]) && `${named.name} is short of room for it: ${availabilityOf(named).head}`;
  const notes = [why && `Picked ${agent.name}: ${why}.`, notBefore && `It is queued and starts ${at(notBefore)}, when that limit resets.`, strain, spec.approval && 'It starts once the user approves it in Ultron.', !spec.write && 'This job and its follow-ups are read-only. To edit files, start an implement job and pass this job ID in after.', parallel && `It runs at the same time as other jobs to ${agent.name}, in a session of its own.`, kind === 'implement' && !git.isClean(cwd) && "It works from the last commit, so changes you haven't committed are not in its copy."].filter(Boolean);
  return { agent, spec, notes, before, fields: { to: agent.id, kind, task, folder: cwd, images: references, cacheKey, picked: why, notBefore: notBefore || 0, fresh, parallel, awaitAsker: true, inferredFolder: !folder && !repo && !references.length, ...settings } };
}

const VERIFY_TASK = 'Review the changes the job before yours made, using the git diff you are given. Start your answer with "Verdict: OK" or "Verdict: Problems", then the reasons, with files and lines.';
const COMBINE_TASK = 'Two reviews of the same thing are given above. Combine them into one list of problems, most serious first. Keep only what you can confirm in the files, and say where they disagreed.';

function delegateTool(args) {
  const { crew, me } = self();
  const asked = args.jobs || [args];
  // The jobs that come with a verify or a second opinion are put after the jobs asked for, so their numbers stay as given.
  const wanted = [...asked];
  for (const [i, job] of asked.entries()) {
    if (job.verify && job.kind !== 'implement') throw new Error('verify only applies to an implement job.');
    if (job.second_opinion && job.kind !== 'review') throw new Error('second_opinion only applies to a review job.');
    if (job.verify) wanted.push({ kind: 'review', task: VERIFY_TASK, folder: job.folder, defer: job.defer, after: String(i + 1) });
    if (job.second_opinion) {
      wanted.push({ kind: 'review', task: job.task, folder: job.folder, defer: job.defer, apart: i + 1 });
      wanted.push({ kind: 'review', task: COMBINE_TASK, folder: job.folder, defer: job.defer, after: [String(i + 1), String(wanted.length)] });
    }
  }
  if (!asked.length || wanted.length > delegations.MAX_JOBS) throw new Error(`Give between 1 and ${delegations.MAX_JOBS} jobs${wanted.length > asked.length ? ' (verify and second_opinion add jobs)' : ''}.`);
  const budget = Number(args.budget || 0);
  if (!(budget >= 0)) throw new Error('budget is a number of tokens.');
  const taken = {};
  for (const { to } of wanted.filter(job => !isAuto(job.to))) {
    const { id } = namedAgent(crew, to);
    taken[id] = (taken[id] || 0) + 1;
  }
  // Every job is checked before any is created, so one bad job starts none.
  const jobs = [];
  for (const job of wanted) jobs.push(planJob(crew, me, job, taken, jobs));
  // An account has one session, so its jobs take turns unless one is parallel, new, or waits for another anyway.
  const turns = {};
  for (const job of jobs.filter(j => !j.fields.parallel && !j.fields.fresh && !j.before.length)) {
    turns[job.agent.id] = (turns[job.agent.id] || 0) + 1;
    if (turns[job.agent.id] > 1) job.notes.push(`It takes its turn after your earlier job to ${job.agent.name}, which has one session. Pass parallel: true to run it at the same time.`);
  }
  const group = jobs.length > 1 ? delegations.newTeam() : '';
  const records = [];
  for (const [seat, job] of jobs.entries()) {
    const after = job.before.map(ref => (typeof ref === 'number' ? records[ref - 1].id : ref));
    const record = delegations.create({ from: sender(), group, seat: seat + 1, after, budget, ...job.fields });
    const saved = record.cacheKey && delegations.cached(record.cacheKey);
    if (saved) delegations.update(record.id, r => ({ ...delegations.post(r, 'delegate', 'result', saved), state: 'done', result: saved, cached: true, endedAt: Date.now() }));
    records.push({ ...record, saved: Boolean(saved) });
  }
  const who = ({ agent, spec, fields }) => `${spec.label} by ${agent.name} (${fields.model || 'default model'}${fields.effort ? `, ${fields.effort} effort` : ''})`;
  const later = jobs.some(job => job.fields.notBefore);
  const waitFor = id => (later ? `Part of this starts by itself later, so do not wait for it: tell the user when it starts, and read it with delegation id ${id} then.`
    : `Nothing reports back by itself: keep calling delegation with id ${id} and wait: true until it is done, then tell the user the answer.`);
  if (!group) {
    const [record] = records;
    if (record.saved) return `${record.id} is answered from a saved map of this commit. Call delegation with id ${record.id} to read it.`;
    return [`Started ${record.id}: ${who(jobs[0])}. ${waitFor(record.id)}`, ...jobs[0].notes].join(' ');
  }
  const lines = records.map((r, i) => [`- ${r.id}: ${who(jobs[i])}${r.after.length ? `, after ${r.after.join(' and ')}` : ''}${r.saved ? ', answered from a saved map' : ''}.`, ...jobs[i].notes].join(' '));
  return [`Started team ${group}:`, ...lines, waitFor(group)].join('\n');
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const asksCaller = record => record.state === 'waiting' && record.question.for === 'delegator';
const questionOf = record => `asks: "${record.question.text}"${record.question.options.length ? ` (options: ${record.question.options.join(' / ')})` : ''}`;

// What the delegate said about its own answer, as a line under it.
function reportLine({ report }) {
  const parts = report && [report.confidence && `Confidence: ${report.confidence}`, report.files.length && `Files: ${report.files.join(', ')}`, report.open.length && `Not checked: ${report.open.join('; ')}`].filter(Boolean);
  return parts?.length ? `\n\n${parts.join(' · ')}` : '';
}

function describeJob(record, crew) {
  const name = crew.agents.find(a => a.id === record.to)?.name || 'An account';
  const head = `${record.id} · ${delegations.KINDS[record.kind].label} by ${name} (${record.model || 'default model'}${record.effort ? `, ${record.effort}` : ''}) · ${record.state}`;
  if (record.state === 'done') return `${head}\n\n${record.result.slice(0, delegations.INLINE_CHARS)}${record.resultFile ? `\n\n(Cut short. Full answer: ${record.resultFile})` : ''}${reportLine(record)}`;
  if (record.state === 'failed') return `${head}\n\n${record.error || 'It failed.'}`;
  if (record.approval === 'pending') return `${head}\n\nWaiting for the user to approve it in Ultron.`;
  if (record.state === 'queued' && record.notBefore > Date.now()) return `${head}\n\nWaits for its limit to reset: it starts ${at(record.notBefore)}.`;
  if (record.state === 'queued' && record.after.length && !record.startedAt) return `${head}\n\nStarts once ${record.after.join(' and ')} ${record.after.length > 1 ? 'are' : 'is'} done.`;
  if (record.state === 'queued' && record.waitNoted) return `${head}\n\nWaits its turn: ${name} is busy with another job in the session it keeps for you. It starts when that one ends.`;
  if (record.state === 'held') return `${head}\n\nPaused. Call delegation_control with action resume to carry on.`;
  if (asksCaller(record)) return `${head}\n\n${name} ${questionOf(record)}\nAnswer it with delegation_answer, or pass it to the user with ask_user.`;
  if (record.state === 'waiting') return `${head}\n\n${name} ${questionOf(record)}\nWaiting for the user to answer.`;
  if (record.state === 'stopped') return record.stopReason ? `${head}\n\n${record.stopReason}` : head;
  return `${head}\n\nStill running. Call delegation with this id and wait: true to keep waiting.`;
}

async function delegationTool({ id, wait }) {
  const { crew, me } = self();
  if (!id) {
    const mine = delegations.list().filter(r => !me || r.from.agent === me.id).sort((a, b) => b.createdAt - a.createdAt).slice(0, 8);
    return mine.map(r => `${describeJob(r, crew).split('\n')[0]}${r.report?.summary ? ` — ${r.report.summary}` : ''}`).join('\n') || 'No delegations yet.';
  }
  // The id of one job, or of a team: then the wait is for all of them.
  const read = () => { const one = delegations.get(id); return one ? [one] : delegations.team(id); };
  let jobs = read();
  if (!jobs.length) throw new Error(`No delegation ${id}.`);
  const moving = r => delegations.ACTIVE.includes(r.state) && r.state !== 'held';
  // A job waiting its turn in a delegate's session is stuck while another job of that account asks the caller something.
  const blockers = () => delegations.list().filter(r => asksCaller(r) && r.from.agent === jobs[0].from.agent && jobs.some(j => j.state === 'queued' && j.to === r.to && j.id !== r.id));
  const deadline = Date.now() + WAIT_MS;
  while (wait && jobs.some(moving) && !jobs.some(asksCaller) && !blockers().length && Date.now() < deadline) {
    await sleep(1000);
    jobs = read();
  }
  for (const r of jobs.filter(r => delegations.FINISHED.includes(r.state))) delegations.update(r.id, () => ({ told: true }));
  return [...jobs, ...blockers().filter(b => !jobs.some(j => j.id === b.id))].map(r => describeJob(r, crew)).join('\n\n---\n\n');
}

function delegationReply({ id, text, images = [], implement, folder }) {
  const record = delegations.get(id);
  if (!record) throw new Error(`No delegation ${id}.`);
  if (!delegations.FINISHED.includes(record.state) || !record.sessionId) throw new Error(`${id} is ${record.state}; a follow-up can only go to a finished job that started.`);
  if (record.merged) throw new Error(`The changes of ${id} are already ${record.merged}. Start a new delegation.`);
  memory.refuseSecrets(text);
  const agent = images?.length && self().crew.agents.find(a => a.id === record.to);
  if (implement) {
    const next = delegations.implementPlan(id, { task: text, folder, images: delegations.referenceImages(images, agent?.provider, folder || record.askerFolder || record.folder) });
    return `Started ${next.id}: Implement. Ask the user to approve it in Ultron. It resumes the same delegate chat after approval. Call delegation with id ${next.id} to check it.`;
  }
  delegations.reply(id, text, delegations.referenceImages(images, agent?.provider, record.folder));
  const readOnly = record.kind === 'plan' && record.state === 'done' ? ' This was a read-only follow-up. If the user wants edits, use implement: true on the finished plan.'
    : delegations.KINDS[record.kind].write ? '' : ` It remains read-only. To edit files, start an implement job with after: ["${id}"].`;
  return `Sent. ${id} carries on in the same session; call delegation with wait: true for the answer.${readOnly}`;
}

function delegationAnswer({ id, text, ask_user: askUser }) {
  const record = delegations.get(id);
  if (!record) throw new Error(`No delegation ${id}.`);
  if (!record.question) throw new Error(`${id} has no open question.`);
  if (record.question.for === 'user') throw new Error('That question is for the user; Ultron has asked them.');
  if (askUser) {
    delegations.escalate(id);
    return `Passed to the user. ${id} carries on once they answer.`;
  }
  if (!text) throw new Error('Give the answer in text, or set ask_user.');
  memory.refuseSecrets(text);
  delegations.answer(id, 'caller', text);
  return `Answered. ${id} carries on; call delegation with wait: true for the result.`;
}

const CONTROLS = {
  pause: { from: ['queued', 'working'], run: id => delegations.update(id, () => ({ hold: true })), done: 'Pausing. Its session is kept; resume carries on where it stopped.' },
  resume: { from: ['held'], run: delegations.resume, done: 'Resuming in the same session.' },
  stop: { from: delegations.ACTIVE, run: id => delegations.update(id, () => ({ stop: true })), done: 'Stopping. Its session is kept, so delegation_reply can pick it up again.' },
};

function delegationControl({ id, action }) {
  const record = delegations.get(id);
  if (!record) throw new Error(`No delegation ${id}.`);
  const control = CONTROLS[action];
  if (!control) throw new Error(`Unknown action "${action}". Actions: ${Object.keys(CONTROLS).join(', ')}.`);
  if (!control.from.includes(record.state)) throw new Error(`${id} is ${record.state}; ${action} needs it to be ${control.from.join(' or ')}.`);
  control.run(id);
  return `${id}: ${control.done}`;
}

// A job that finished while the caller was busy elsewhere is mentioned on its next hub call.
function finishedNotes() {
  const { me } = self();
  if (!me) return '';
  const mine = delegations.list().filter(r => r.from.agent === me.id && sameFolder(r.from.cwd, process.cwd()));
  const done = mine.filter(r => !r.told && delegations.FINISHED.includes(r.state));
  const asking = mine.filter(r => asksCaller(r) && !r.question.told);
  for (const r of done) delegations.update(r.id, () => ({ told: true }));
  for (const r of asking) delegations.update(r.id, x => ({ question: { ...x.question, told: true } }));
  return [
    ...done.map(r => `Delegation ${r.id} (${delegations.KINDS[r.kind].label}) is ${r.state}. Call delegation with id ${r.id} to read it.`),
    ...asking.map(r => `Delegation ${r.id} ${questionOf(r)} Answer with delegation_answer.`),
  ].map(line => `\n\n${line}`).join('');
}

// Job mode: the delegate's one way to ask. It waits here for the answer, from the one who asked or from the user.
async function askTool({ question, options, audience }) {
  if (!delegations.ask(JOB, { text: question, options, audience })) throw new Error('This job is gone.');
  const deadline = Date.now() + delegations.ANSWER_WAIT_MS;
  while (Date.now() < deadline) {
    await sleep(1000);
    const record = delegations.get(JOB);
    if (!record) break;
    if (!record.question) return [...record.thread].reverse().find(m => m.type === 'answer').text;
  }
  delegations.update(JOB, () => ({ question: null, state: 'working' }));
  return 'No answer came. Carry on with your best judgement and say what you assumed.';
}

// Every memory tool leaves one event with a title only, never note text, so Ultron can show what the agents are doing.
function memoryEvent(action, title) {
  appendEvent({ type: 'memory', action, title, from: sender() });
}

const source = () => {
  const { me } = self();
  return `${me ? me.name : PROVIDER_NAMES[PROVIDER]} (${PROVIDER})`;
};

const noteTitle = (vault, file) => memory.titleOf(fs.readFileSync(path.join(vault, file), 'utf8'), file);

function contextTool() {
  const vault = memoryDir();
  const project = memory.projectFor(vault, process.cwd());
  memoryEvent('context', project ? project.slug : 'memory');
  return memory.context(vault, process.cwd());
}

function recallTool({ query = '' }) {
  memoryEvent('recalled', memory.scanSecrets(query) ? 'a hidden search' : query || 'recent notes');
  const hits = memory.recall(memoryDir(), query, process.cwd());
  if (!hits.length) return query ? `No notes match "${query}".` : 'The vault is empty.';
  return hits.map(h => (h.text ? `## ${h.title} (${h.file})\n${h.text}` : `- ${h.title} (${h.file})`)).join(query ? '\n\n' : '\n');
}

function rememberTool(args) {
  const file = memory.remember(memoryDir(), { ...args, cwd: process.cwd() }, source());
  memoryEvent('saved', `${args.kind}: ${args.title || args.topic || path.basename(file, '.md')}`);
  return `Saved to ${file}.`;
}

function updateTool({ file, text }) {
  const vault = memoryDir();
  const title = noteTitle(vault, file);
  const name = memory.update(vault, file, text, source());
  memoryEvent('updated', title);
  return `Updated ${name}; the old version is in the archive.`;
}

function forgetTool({ file }) {
  const vault = memoryDir();
  const title = noteTitle(vault, file);
  const archived = memory.forget(vault, file);
  memoryEvent('archived', title);
  return `Archived as ${archived}.`;
}

function sendMessage({ to, text }) {
  const { crew } = self();
  const key = to.trim().toLowerCase();
  const target = ['everyone', 'all'].includes(key) ? 'all'
    : crew.agents.find(a => a.name.toLowerCase() === key || a.id === to)?.id;
  if (!target) throw new Error(`No agent called "${to}". Agents: ${crew.agents.map(a => a.name).join(', ')}, or "everyone".`);
  memory.refuseSecrets(text);
  appendEvent({ type: 'message', from: sender(), to: target, text });
  return `Sent to ${target === 'all' ? 'everyone' : crew.agents.find(a => a.id === target).name}.`;
}

function checkInbox() {
  const { crew, me, mine } = self();
  const ids = me ? [me.id] : mine.map(a => a.id);
  const inbox = path.join(INBOX_DIR, `${me ? me.id : PROVIDER}.json`);
  const { lastRead = 0 } = readJson(inbox, {});
  const messages = recentEvents(Math.max(lastRead + 1, Date.now() - WEEK_MS))
    .filter(e => e.type === 'message' && (e.to === 'all' || ids.includes(e.to)) && !(me && e.from.agent === me.id));
  writeJson(inbox, { lastRead: Date.now() });
  return messages.length
    ? messages.map(e => `From ${nameOf(crew, e.from)} at ${at(e.t)}:\n${e.text}`).join('\n\n')
    : 'No new messages.';
}

const REFERENCE_IMAGES = {
  type: 'array', maxItems: delegations.MAX_IMAGES, items: { type: 'string' },
  description: 'Attach local PNG, JPEG, or WebP reference files to a ChatGPT delegate. Paths may be absolute or relative to the original job folder. Keep the files available until the job runs.',
};

const JOB_FIELDS = {
  to: text('Agent name from crew, only if the user asked for that account. Leave empty or "auto" and Ultron picks the account with the most room.'),
  kind: { type: 'string', enum: Object.keys(delegations.KINDS), description: "Use implement whenever the user wants the delegate to edit files. It edits a copy on its own branch after the user approves. The user merges it. explorer maps, review checks, and plan proposes steps. Those three stay read-only even on follow-up. generate makes images and needs ChatGPT." },
  images: REFERENCE_IMAGES,
  task: text('The goal, what to hand back, and what is out of scope, with the files or change it is about. The other agent sees only this, not your conversation, so a vague line gets vague work.'),
  folder: text('Pass the absolute path to the project folder, especially for Implement jobs. The hub process may start outside your workspace.'), model: text('A model from crew; leave empty for the default'), effort: text('An effort level from crew; leave empty for the default'),
  after: { type: 'array', items: { type: 'string' }, description: 'Start only once all of these jobs are done, and be given their answers, and how to read any changes they have not merged: delegation ids, or in jobs the numbers (1, 2, 3) of ones listed earlier. A last job after several others combines their answers.' },
  defer: { type: 'boolean', description: 'If no account has room now, hold the job until the one that is back soonest has room, instead of refusing it. The job then starts by itself, so do not wait for it: tell the user when it will start.' },
  second_opinion: { type: 'boolean', description: 'Only for review: also give the same review to an account on another provider, then a last job combines the two, keeping what it can confirm. Counts as three jobs.' },
  parallel: { type: 'boolean', description: "Only when the user wants jobs to the same account to run at the same time: this one runs at once in a session of its own, still part of the same chat, instead of waiting its turn in the account's one session. Its answer is passed to that session when it carries on." },
  fresh: { type: 'boolean', description: "Only when the user asks for a new session: start the other account in a new session instead of the one it already has for you. By default every job to the same account, of any kind, carries on in that one session, so it remembers the earlier jobs." },
  verify: { type: 'boolean', description: 'Only for implement: also start a read-only review of its changes, on another provider when one has room. It starts when the implement job is done and counts as one of the jobs.' },
};

const TOOLS = [
  { name: 'crew', run: crewTool, inputSchema: object(),
    description: 'List the AI agents on this PC, their plan and model, and who is working right now.' },
  { name: 'availability', run: availabilityTool, inputSchema: object(),
    description: 'Which account has usage room right now, best first: each limit, its forecast, and whether a job of 30 min to 4 h fits. Call when the user asks which account to use, whether one is free, or how much usage is left.' },
  { name: 'delegate', run: delegateTool, inputSchema: object({
    ...JOB_FIELDS,
    jobs: { type: 'array', maxItems: delegations.MAX_JOBS, items: object(JOB_FIELDS, ['kind', 'task']), description: 'Several jobs to start as one team, instead of the fields above; each has its own.' },
    budget: { type: 'number', description: 'The most tokens all the jobs of this request may use together; Ultron stops them when they pass it. Counts every token the delegates use, cache reads included, so give a generous number. Leave empty for no limit.' },
  }),
    description: "Give a job, or up to four at once, to other accounts' agents, which run on their own plans. One job is enough for most things; use several (jobs) only for parts that are independent, each with its own scope, or to chain them with after. An account you delegate to keeps one session with you for all your jobs to it, whatever the kind: later jobs carry on there, one at a time, and only fresh: true or parallel: true, when the user asks for it, start another. Returns an id at once (a team id for several). Nothing reports back by itself: call delegation with wait: true until it finishes, then give the user the answer." },
  { name: 'delegation', run: delegationTool, inputSchema: object({ id: text('The id from delegate (a job or a team); leave empty to list yours'), wait: { type: 'boolean', description: `Wait up to ${WAIT_MS / 1000} seconds for it to finish` } }),
    description: 'Check a delegated job, or read its answer once done.' },
  { name: 'delegation_reply', run: delegationReply, inputSchema: object({
    id: text('A finished delegation'), text: text('The follow-up'), images: REFERENCE_IMAGES,
    implement: { type: 'boolean', description: 'Set true when the user says to proceed with a finished Plan or asks the delegate to make the planned edits. Ultron asks for approval, then resumes the same chat in a writable worktree.' },
    folder: text('Absolute repository path for implement if it differs from the original plan or the plan has no repository folder'),
  }, ['id', 'text']),
    description: 'Continue a finished delegation in the same chat. When the user says to go ahead and make the changes from a Plan, send implement: true so Ultron asks for approval and continues with the plan and image context.' },
  { name: 'delegation_answer', run: delegationAnswer, inputSchema: object({ id: text('A delegation that asks you something'), text: text('Your answer'), ask_user: { type: 'boolean', description: 'Pass the question to the user instead of answering' } }, ['id']),
    description: 'Answer a question a delegated agent asked you, or pass it to the user when only they can decide.' },
  { name: 'delegation_control', run: delegationControl, inputSchema: object({ id: text('The delegation'), action: { type: 'string', enum: Object.keys(CONTROLS), description: 'pause holds it (its session is kept), resume carries on, stop ends it' } }, ['id', 'action']),
    description: 'Pause, resume or stop a delegation.' },
  { name: 'context', run: contextTool, inputSchema: object(),
    description: "What you should know right now: durable memory and the current project's overview and state. Call at the start of substantive work." },
  { name: 'recall', run: recallTool, inputSchema: object({ query: text('Words to search for; leave empty to list recent notes') }),
    description: 'Search the memory vault; the current project ranks first.' },
  { name: 'remember', run: rememberTool, inputSchema: object({
    kind: { type: 'string', enum: ['fact', 'profile', 'area', 'project-state', 'decision', 'session', 'inbox'], description: 'What is being saved; it decides where' },
    title: text('Short title (needed for area, decision and session)'), text: text('The note, in Markdown'),
    project: text('Project name, if not the current folder'), topic: text('For profile: identity, preferences, working-style or goals'),
  }, ['kind', 'text']),
    description: 'Save to memory. kind: fact, profile (needs topic), area, project-state, decision, session, inbox. Facts about the user are saved as unconfirmed until the user confirms them.' },
  { name: 'update', run: updateTool, inputSchema: object({ file: text('Path inside the vault'), text: text('The full new content') }, ['file', 'text']),
    description: 'Replace a stale note; the old version is archived.' },
  { name: 'forget', run: forgetTool, inputSchema: object({ file: text('Path inside the vault') }, ['file']),
    description: 'Archive a note that is no longer true. Nothing is deleted.' },
  { name: 'send_message', run: sendMessage, inputSchema: object({ to: text('Agent name or "everyone"'), text: text('The message') }, ['to', 'text']),
    description: 'Send a message to another agent. Use crew to see who is there.' },
  { name: 'check_inbox', run: checkInbox, inputSchema: object(),
    description: 'Read the messages other agents sent you since you last checked.' },
];

const ASK_TOOL = { name: 'ask', run: askTool, inputSchema: object({
  question: text('One short question'), options: { type: 'array', items: { type: 'string' }, description: 'Up to 6 likely answers, if there are clear choices' },
  audience: { type: 'string', enum: ['delegator', 'user'], description: 'delegator: the agent that gave you this job would know. user: only the person can decide.' },
}, ['question', 'audience']),
  description: 'Ask the one who gave you this job, or the user, and wait for the answer. Use it once, only for something you cannot find in the files.' };

function instructions() {
  if (JOB) return 'You are doing a job for another agent. Use ask only for what you cannot find yourself.';
  const { crew } = self();
  return [
    `Ultron Hub connects you to the other AI agents on this PC (${crew.agents.map(a => a.name).join(', ') || 'none yet'}).`,
    `This device's memory vault is ${memoryDir()}. Call context at the start, recall before work that may have history, and remember outcomes (kind: session) and decisions before you finish. Follow PROTOCOL.md in the vault.`,
    'Use the crew tool to see who else is here, and availability to see which account has usage room. Use delegate to give another account a job (explore, review, plan, implement or generate; leave `to` empty and Ultron picks the account with room, or name one if the user asked), or several at once with `jobs` (`after` chains them), and delegation to read the answer. Use send_message to pass work or notes on, and check_inbox when other agents are mentioned.',
    'When the user asks you to proceed with a delegated plan, call delegation_reply with implement: true and the project folder. Tell the user to approve it in Ultron so the same delegate can continue in the same chat.',
  ].join('\n');
}

if (!JOB) memory.ensureVault(memoryDir());

const tools = () => (JOB ? [ASK_TOOL] : TOOLS);

let client = '';
const caller = () => ({ provider: PROVIDER, account: self().me?.id || null, client });

async function handle(msg) {
  const { method, params = {} } = msg;
  if (method === 'initialize') {
    client = params.clientInfo?.name || '';
    log('hub.start', caller());
    return { protocolVersion: params.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'ultron-hub', version: '1.0.0' }, instructions: instructions() };
  }
  if (method === 'ping') return {};
  if (method === 'tools/list') return { tools: tools().map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) };
  if (method === 'tools/call') {
    const tool = tools().find(t => t.name === params.name);
    if (!tool) throw Object.assign(new Error(`Unknown tool ${params.name}`), { code: -32602 });
    try {
      const reply = await timed('hub.tool', { tool: tool.name, ...caller() }, () => tool.run(params.arguments || {}));
      return { content: [{ type: 'text', text: JOB ? reply : reply + finishedNotes() }] };
    } catch (err) {
      return { content: [{ type: 'text', text: err.message }], isError: true };
    }
  }
  throw Object.assign(new Error(`Unknown method ${method}`), { code: -32601 });
}

readline.createInterface({ input: process.stdin }).on('line', async line => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.id === undefined) return;
  let reply;
  try {
    reply = { jsonrpc: '2.0', id: msg.id, result: await handle(msg) };
  } catch (err) {
    reply = { jsonrpc: '2.0', id: msg.id, error: { code: err.code || -32603, message: err.message } };
  }
  process.stdout.write(`${JSON.stringify(reply)}\n`);
});
