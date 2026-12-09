import { $, esc } from '../lib/dom.js';
import { button, openModal } from '../lib/ui.js';
import { api, toastError } from '../lib/state.js';

// Asks which folder an account's terminal starts in. Choosing one opens it.
export async function openStartIn(account, start) {
  let folders;
  try { folders = await api.folders(account.id); } catch (err) { toastError(err); return; }
  const rows = folders.map(f => `<button class="choice" data-folder="${esc(f.path)}"><span><b>${esc(f.name)}</b><small>${esc(f.path)}</small></span></button>`).join('');
  const close = openModal(`<div class="modal startin" role="dialog" aria-modal="true" aria-label="Choose a folder">
    <div class="modal-head"><h2>Start ${esc(account.name)} in</h2></div>
    <div class="modal-body">${rows}</div>
    <div class="modal-foot">${button('Browse…', { attrs: 'data-browse' })}<span class="spacer"></span>${button('Cancel', { attrs: 'data-close' })}</div>
  </div>`);
  const box = $('#modal .modal');
  box.onclick = async e => {
    const row = e.target.closest('[data-folder]');
    const folder = row ? row.dataset.folder : e.target.closest('[data-browse]') && await api.pickFolder();
    if (!folder) return;
    close();
    start(folder);
  };
  $('[data-folder]', box).focus();
}
