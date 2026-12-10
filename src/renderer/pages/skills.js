import { $, esc, on } from '../lib/dom.js';
import { ICONS, badge, button, errorText, openModal, tip, toast } from '../lib/ui.js';
import { api, state } from '../lib/state.js';

// A new skill starts from this shape: the outcome, steps, only the rules that need saying, an example and a check.
const TEMPLATE = `# <Skill name>
<The result you want, and why it matters.>

## Steps
1. <First step>
2. <Next step>

## Rules
- <Only what the agent would not do on its own, with the reason.>

## Example
Request: <something you would ask>
Good result: <what you want back>

## Done when
- <A check the agent can run. If it fails, fix it and check again.>`;
const ABOUT = "Every account's Claude Code and Codex get these. Chat in the Claude and ChatGPT apps doesn't use skills.";

let list = [];

export async function load() {
  list = await api.skills.list();
}

// The list shows only what a skill does; the rest of its description is for the agent.
const skillRow = s => `<div class="set-row"><div class="skill"><b>${esc(s.name)}</b><small>${esc(s.description.split(/(?<=\.)\s/)[0])}</small></div>`
  + `<div class="input-row">${s.bundled ? badge('Built in') : ''}${button(s.bundled ? 'View' : 'Edit', { kind: 'sm', attrs: `data-skill="${esc(s.name)}"` })}</div></div>`;

export const heading = () => `Skills <span class="info-tip" data-tip="${tip(ABOUT)}" aria-label="About skills">${ICONS.info}</span>`;

// The Skills card of the Settings page.
export function rows() {
  return [
    ...list.map(skillRow),
    `<div class="set-row"><div class="t">Your own</div>${button('Add skill', { attrs: 'data-skill-new' })}</div>`,
  ];
}

const dialog = (title, body, foot) => openModal(`<div class="modal" role="dialog" aria-modal="true" aria-label="${esc(title)}">
  <div class="modal-head"><h2>${esc(title)}</h2></div>${body}<div class="modal-foot">${foot}</div></div>`);

function view(skill) {
  dialog(skill.name, `<div class="modal-body">${esc(skill.description)}<pre class="skill-text">${esc(skill.body)}</pre></div>`,
    `<span class="spacer"></span>${button('Close', { attrs: 'data-close' })}`);
}

function confirmRemove(skill, done) {
  const close = dialog(`Delete ${skill.name}?`, '<div class="modal-body confirm">It is removed from Ultron and from every account. This can\'t be undone.</div>',
    `<span class="spacer"></span>${button('Cancel', { kind: 'ghost', attrs: 'data-close' })}${button('Delete skill', { kind: 'danger', attrs: 'data-confirm' })}`);
  $('#modal [data-close]').focus();
  $('#modal [data-confirm]').onclick = async () => {
    close();
    try { await api.skills.remove(skill.name); await done(); } catch (err) { toast(errorText(err), { kind: 'error' }); }
  };
}

// Without `skill` it adds one; the name is the skill's folder, so it is fixed afterwards.
function edit(skill, done) {
  const field = (label, control) => `<div class="field"><label>${label}</label>${control}</div>`;
  const close = dialog(skill ? `Edit ${skill.name}` : 'Add a skill', `<div class="modal-body field skill-form">
    ${field('Name', `<input class="input" name="name" value="${esc(skill?.name || '')}" placeholder="release-notes" maxlength="64" aria-label="Name" ${skill ? 'readonly' : ''}>`)}
    ${field('What it does and when to use it', `<input class="input" name="description" value="${esc(skill?.description || '')}" placeholder="Writes release notes. Use when preparing a release." maxlength="1024" aria-label="What it does and when to use it">`)}
    ${field('Instructions', `<textarea class="input" name="body" rows="14" aria-label="Instructions">${esc(skill ? skill.body : TEMPLATE)}</textarea>`)}</div>`,
  `${skill ? button('Delete', { kind: 'ghost danger', attrs: 'data-delete' }) : ''}<span class="spacer"></span>`
    + `${button('Cancel', { kind: 'ghost', attrs: 'data-close' })}${button('Save', { kind: 'primary', attrs: 'data-save' })}`);
  const value = name => $(`#modal [name="${name}"]`).value;
  $(`#modal [name="${skill ? 'description' : 'name'}"]`).focus();
  if (skill) $('#modal [data-delete]').onclick = () => confirmRemove(skill, done);
  $('#modal [data-save]').onclick = async () => {
    if (value('body').trim() === TEMPLATE) {
      toast('Fill in the instructions first', { kind: 'error' });
      return;
    }
    try {
      const { name, kept } = await api.skills.save({ name: value('name'), description: value('description'), body: value('body') }, !skill);
      close();
      toast(kept ? `Saved. An account that already has its own ${name} skill keeps that one` : `Saved ${name}`);
      await done();
    } catch (err) {
      toast(errorText(err), { kind: 'error' });
    }
  };
}

export function mount(root, redraw) {
  const done = async () => { await load(); redraw(); };
  on(root, 'click', '[data-skill]', btn => {
    const skill = list.find(s => s.name === btn.dataset.skill);
    if (skill.bundled) view(skill); else edit(skill, done);
  });
  on(root, 'click', '[data-skill-new]', () => edit(null, done));
}
