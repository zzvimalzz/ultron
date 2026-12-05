import { ICONS } from './ui.js';

// Tool name -> what the agent is doing, for Claude Code and Codex tool names. The first match wins.
const KINDS = [
  ['obsidian', /ultron.hub.*obsidian/i, 'Using Obsidian', 'gem'],
  ['memory', /ultron.hub/i, 'Using memory', 'book'],
  ['edit', /^(Edit|MultiEdit|Write|NotebookEdit|apply_patch)$/, 'Editing', 'edit'],
  ['read', /^(Read|NotebookRead|view_image)$/, 'Reading', 'file'],
  ['search', /^(Grep|Glob|LS|ToolSearch)$/, 'Searching', 'search'],
  ['run', /^(Bash|PowerShell|Monitor|exec_command|write_stdin|shell|wait)$/, 'Running', 'terminal'],
  ['web', /web|browser|chrome|navigate/i, 'Browsing', 'globe'],
  ['agent', /^(Agent|Task|SendMessage)$/, 'Delegating', 'branch'],
  ['plan', /plan|todo/i, 'Planning', 'list'],
];
const HUB_VERBS = {
  context: 'Reading context', recall: 'Recalling', remember: 'Remembering', update: 'Updating memory', forget: 'Archiving a note',
  send_message: 'Messaging', check_inbox: 'Checking inbox', crew: 'Checking the crew',
  obsidian_search: 'Searching Obsidian', obsidian_read: 'Reading a note', obsidian_save: 'Saving a note',
};
// Shared note folders: a tool call that names a path inside one counts as using it.
const VAULTS = { obsidian: { name: 'Obsidian', icon: 'gem' }, memory: { name: 'memory', icon: 'book' } };

const shortName = tool => tool.split('__').pop();
const slashes = text => text.replaceAll('/', '\\').toLowerCase();
const looksLikePath = text => /^[a-z]:[\\/]|^[\\/~]|^[\w.-]+[\\/][\w.\\/-]+$/i.test(text);
const baseName = p => p.split(/[\\/]/).filter(Boolean).pop() || p;

// act is [t, tool, detail] from the transcript scan; an empty tool is something the agent said.
// `dirs` maps a VAULTS key to its folder.
export function describe([t, tool, detail], dirs = {}) {
  if (!tool) return { t, kind: 'say', verb: '', target: detail, icon: ICONS.chat };
  const [kind, , verb, icon] = KINDS.find(([, test]) => test.test(tool)) || ['tool', null, `Using ${shortName(tool).replaceAll('_', ' ')}`, 'tool'];
  const target = looksLikePath(detail) ? baseName(detail) : detail;
  if (VAULTS[kind]) return { t, kind, verb: HUB_VERBS[shortName(tool)] || verb, target, icon: ICONS[icon] };
  const vault = Object.keys(VAULTS).find(key => dirs[key] && slashes(detail).includes(slashes(dirs[key])));
  if (vault) return { t, kind: vault, verb: `${kind === 'edit' ? 'Writing' : 'Reading'} ${VAULTS[vault].name}`, target, icon: ICONS[VAULTS[vault].icon] };
  return { t, kind, verb, target, icon: ICONS[icon], server: /^mcp__(.+?)__/.exec(tool)?.[1] };
}
