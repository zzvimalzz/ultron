import { $, esc, on } from '../lib/dom.js';
import * as fmt from '../lib/format.js';
import { feedRows } from '../lib/feed.js';
import { ICONS, badge, button, errorText, iconButton, toast } from '../lib/ui.js';
import { api } from '../lib/state.js';

const SEARCH_MS = 200;
const VERBS = { searched: title => `searched for “${title}”`, read: title => `read ${title}`, created: title => `created ${title}`, updated: title => `updated ${title}` };

let root;
let vault = { events: [] };
let notes = [];
let query = '';
let selected = '';
let note = null;
let problem = '';
let searchTimer = null;

const nameOf = file => file.split('/').pop().replace(/\.md$/i, '');
const folderOf = file => file.split('/').slice(0, -1).join('/');

function noteList() {
  const rows = notes.map(n => `<button class="mrow note-row ${n.file === selected ? 'on' : ''}" data-note="${esc(n.file)}">`
    + `<b class="x">${esc(nameOf(n.file))}</b><span class="muted">${esc(folderOf(n.file))}</span></button>`);
  return `<div class="mh"><span class="cap">Notes</span>${badge(String(notes.length))}${button('Open vault', { kind: 'sm', attrs: 'data-vault-open' })}</div>`
    + (rows.join('') || `<div class="mrow muted">${esc(problem || (query ? 'No notes match' : 'This vault has no notes yet'))}</div>`);
}

function side() {
  if (note) {
    return `<div class="card-head"><h2>${esc(nameOf(note.file))}</h2><div class="head-tools">${button('Open in Obsidian', { kind: 'sm', attrs: 'data-note-open' })}`
      + `${iconButton('data-note-close', ICONS.close, 'Close note')}</div></div><pre class="note-text">${esc(note.text)}</pre>`;
  }
  const entries = [...vault.events].reverse().map(e => ({ agent: e.from, t: e.t, text: (VERBS[e.action] || (() => e.action))(e.title) }));
  return `<h2 class="card-title">Activity</h2><div class="scroll-area feed">${feedRows(entries, 'No agent has used this vault yet')}</div>`;
}

function draw() {
  $('#obsNotes', root).innerHTML = noteList();
  $('#obsSide', root).innerHTML = side();
}

async function fetchNotes() {
  try {
    [notes, note] = await Promise.all([api.obsidian.notes(query), selected ? api.obsidian.read(selected) : null]);
    problem = '';
  } catch (err) {
    [notes, note, selected, problem] = [[], null, '', errorText(err)];
  }
  draw();
}

// Live updates keep the search and the open note.
export function update(obsidian) {
  vault = obsidian;
  return fetchNotes();
}

export function load(el, obsidian) {
  query = '';
  selected = '';
  el.innerHTML = '<input class="input mem-search" id="obsSearch" placeholder="Search notes" aria-label="Search notes">'
    + '<div class="mem-grid"><div class="card" id="obsNotes"></div><div class="card" id="obsSide"></div></div>';
  return update(obsidian);
}

const openInObsidian = file => api.obsidian.open(file).catch(() => toast("Couldn't open Obsidian. Check that it's installed.", { kind: 'error' }));

export function mount(el) {
  root = el;
  on(root, 'input', '#obsSearch', input => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { query = input.value.trim(); fetchNotes(); }, SEARCH_MS);
  });
  on(root, 'click', '[data-note]', row => { selected = row.dataset.note; fetchNotes(); });
  on(root, 'click', '[data-note-close]', () => { selected = ''; fetchNotes(); });
  on(root, 'click', '[data-note-open]', () => openInObsidian(selected));
  on(root, 'click', '[data-vault-open]', () => openInObsidian(''));
}
