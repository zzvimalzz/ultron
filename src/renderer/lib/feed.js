import { esc } from './dom.js';
import * as fmt from './format.js';
import { colorHex, mascotSVG } from './mascots.js';
import { accountById } from './state.js';

// Who did what, in the order given. Each entry is { agent, provider, t, text }.
export function feedRows(entries, empty) {
  return entries.map(e => {
    const who = accountById(e.agent) || { name: 'Ultron', color: 7, mascot: {}, provider: e.provider || 'claude' };
    return `<div class="feed-row"><span class="mini" style="--account:${colorHex(who.color)}">${mascotSVG(who, 18)}</span><div class="feed-main">`
      + `<div class="feed-head"><b>${esc(who.name)}</b> ${esc(e.text)}<span class="muted">${fmt.ago(e.t)}</span></div></div></div>`;
  }).join('') || `<div class="feed-empty muted">${esc(empty)}</div>`;
}
