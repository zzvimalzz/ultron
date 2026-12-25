'use strict';
// The renderer turns an agent's text into markup; whatever the text says, it must never add markup of its own.
const test = require('node:test');
const assert = require('node:assert');
const { pathToFileURL } = require('url');
const path = require('path');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'src', 'renderer', 'lib', 'markdown.js')).href);

test('lists, code, bold and links become markup', async () => {
  const { markdown } = await load();
  const html = markdown('**Done**\n- one `two`\n- three\n\n```js\nconst a = 1 < 2;\n```\nSee [docs](https://example.com/a?b=1&c=2).');
  assert.match(html, /<strong>Done<\/strong>/);
  assert.match(html, /<ul><li>one <code>two<\/code><\/li><li>three<\/li><\/ul>/);
  assert.match(html, /<code>const a = 1 &lt; 2;<\/code>/);
  assert.match(html, /<a href="https:\/\/example\.com\/a\?b=1&amp;c=2" target="_blank" rel="noopener noreferrer">docs<\/a>/);
});

test('tables and numbered lists', async () => {
  const { markdown } = await load();
  assert.match(markdown('| a | b |\n| --- | --- |\n| 1 | 2 |'), /<table><thead><tr><th>a<\/th><th>b<\/th><\/tr><\/thead><tbody><tr><td>1<\/td><td>2<\/td><\/tr><\/tbody><\/table>/);
  assert.match(markdown('1. first\n2. second'), /<ol><li>first<\/li><li>second<\/li><\/ol>/);
  assert.match(markdown('1. first\n\nMore about it.\n\n2. second'), /<ol><li>first<\/li><\/ol>.*<ol start="2"><li>second<\/li><\/ol>/s, 'text between two items keeps the count');
});

test('markup and script links in the text stay text', async () => {
  const { markdown } = await load();
  const html = markdown('<img src=x onerror=alert(1)> [x](javascript:alert(1)) `<b>`');
  assert.doesNotMatch(html, /<img/);
  assert.doesNotMatch(html, /href="javascript/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(html, /<code>&lt;b&gt;<\/code>/);
});
