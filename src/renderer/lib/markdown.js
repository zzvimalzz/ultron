import { esc } from './dom.js';

// What an agent writes back is Markdown-ish text: paragraphs, lists, headings, quotes, tables, code and links. This turns it into
// markup. Everything is escaped first, and a link must start with http(s), so the text can never add markup of its own.
const FENCE = /^```\s*([\w+-]*)\s*$/;
const HEADING = /^(#{1,4})\s+(.*)$/;
const BULLET = /^\s*[-*•]\s+(.*)$/;
const NUMBERED = /^\s*\d+[.)]\s+(.*)$/;
// Text between two items ends the list, so the next one carries on from its own number.
const orderedFrom = line => (parseInt(line, 10) > 1 ? `ol start="${parseInt(line, 10)}"` : 'ol');
const RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const cells = line => line.trim().replace(/^\||\|$/g, '').split('|').map(cell => cell.trim());

function inline(raw) {
  const codes = [];
  let text = esc(raw).replace(/`([^`\n]+)`/g, (_, code) => `\u0000${codes.push(code) - 1}\u0000`);
  text = text
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*\w])\*([^*\s][^*\n]*)\*(?!\w)/g, '$1<em>$2</em>')
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/(^|[\s(])(https?:\/\/[^\s<)]+[^\s<).,;:])/g, '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>');
  return text.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[i]}</code>`);
}

const codeBlock = (lang, lines) => `<div class="md-code"><div class="md-code-bar"><span>${esc(lang || 'text')}</span>`
  + `<button class="md-copy" data-copy-code aria-label="Copy code">Copy</button></div><pre><code>${esc(lines.join('\n'))}</code></pre></div>`;

function table(rows) {
  const [head, , ...body] = rows.map(cells);
  return `<div class="md-table"><table><thead><tr>${head.map(c => `<th>${inline(c)}</th>`).join('')}</tr></thead>`
    + `<tbody>${body.map(r => `<tr>${head.map((_, i) => `<td>${inline(r[i] ?? '')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}

export function markdown(text) {
  const lines = String(text).replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const fence = line.match(FENCE);
    if (fence) {
      const body = [];
      for (i++; i < lines.length && !FENCE.test(lines[i]); i++) body.push(lines[i]);
      i++;
      out.push(codeBlock(fence[1], body));
    } else if (!line.trim()) {
      i++;
    } else if (HEADING.test(line)) {
      const [, hashes, title] = line.match(HEADING);
      out.push(`<h${hashes.length + 2} class="md-h">${inline(title)}</h${hashes.length + 2}>`);
      i++;
    } else if (BULLET.test(line) || NUMBERED.test(line)) {
      const pattern = BULLET.test(line) ? BULLET : NUMBERED;
      const items = [];
      for (; i < lines.length && pattern.test(lines[i]); i++) items.push(lines[i].match(pattern)[1]);
      const [open, close] = pattern === BULLET ? ['ul', 'ul'] : [orderedFrom(line), 'ol'];
      out.push(`<${open}>${items.map(item => `<li>${inline(item)}</li>`).join('')}</${close}>`);
    } else if (line.startsWith('>')) {
      const quote = [];
      for (; i < lines.length && lines[i].startsWith('>'); i++) quote.push(lines[i].replace(/^>\s?/, ''));
      out.push(`<blockquote>${quote.map(inline).join('<br>')}</blockquote>`);
    } else if (line.includes('|') && RULE.test(lines[i + 1] || '')) {
      const rows = [];
      for (; i < lines.length && lines[i].includes('|'); i++) rows.push(lines[i]);
      out.push(table(rows));
    } else {
      const paragraph = [];
      for (; i < lines.length && lines[i].trim() && !FENCE.test(lines[i]) && !HEADING.test(lines[i]) && !BULLET.test(lines[i]) && !NUMBERED.test(lines[i]) && !lines[i].startsWith('>'); i++) paragraph.push(lines[i]);
      out.push(`<p>${paragraph.map(inline).join('<br>')}</p>`);
    }
  }
  return out.join('');
}
