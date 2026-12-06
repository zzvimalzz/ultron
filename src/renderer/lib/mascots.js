// Pixel mascots. Claude, Gemini and Grok sit on a 16 x 13 grid with the body on rows 3-11 so hats have room above it;
// the ChatGPT robot is taller (16 x 22). Rects are [x, y, width, height, fill?].
// Parts are separate groups (whole figure, legs, torso, arms, eyes) so CSS can move them on their own.

export const COLORS = [
  { name: 'Blue', hex: '#3987e5' }, { name: 'Clay', hex: '#d97757' }, { name: 'Aqua', hex: '#1baf7a' },
  { name: 'Amber', hex: '#eda100' }, { name: 'Pink', hex: '#e87ba4' }, { name: 'Green', hex: '#2fa84f' },
  { name: 'Violet', hex: '#7c6ce6' }, { name: 'Red', hex: '#e34948' },
];
export const colorHex = slot => (COLORS[(slot || 1) - 1] || COLORS[0]).hex;

export const ACCESSORIES = [
  { id: 'none', label: 'None' }, { id: 'shades', label: 'Shades' }, { id: 'crown', label: 'Crown' },
  { id: 'party', label: 'Party hat' }, { id: 'headphones', label: 'Headphones' }, { id: 'beanie', label: 'Beanie' },
  { id: 'halo', label: 'Halo' }, { id: 'visor', label: 'Visor' },
];
export const EYES = [
  { id: 'normal', label: 'Classic' }, { id: 'happy', label: 'Happy' }, { id: 'wink', label: 'Wink' }, { id: 'sleepy', label: 'Sleepy' },
];

const INK = '#1b1a18';
const GOLD = '#f2c14e';
const GOLD_DARK = '#c9962a';
const GLOW = '#7df3ee';

// Each leg and arm is its own group so it can swing from its joint. `ground` is where legs are cut off when they stretch.
const BODIES = {
  claude: {
    size: [16, 13], ground: 12,
    body: [[3, 4, 10, 6]], shade: [[3, 9, 10, 1]],
    arms: [[[1, 6, 2, 2]], [[13, 6, 2, 2]]],
    legs: [[[4, 10, 1, 2]], [[6, 10, 1, 2]], [[9, 10, 1, 2]], [[11, 10, 1, 2]]],
  },
  gemini: {
    size: [16, 13], ground: 12,
    body: [[7, 3, 2, 1], [6, 4, 4, 1], [5, 5, 6, 1], [2, 6, 12, 2], [5, 8, 6, 1], [6, 9, 4, 1], [7, 10, 2, 1]], shade: [[5, 8, 6, 1], [6, 9, 4, 1]],
    legs: [[[6, 11, 1, 1]], [[9, 11, 1, 1]]],
  },
  grok: {
    size: [16, 13], ground: 12,
    body: [[5, 3, 6, 1], [3, 4, 10, 1], [2, 5, 12, 4], [3, 9, 10, 1], [5, 10, 6, 1]], shade: [[3, 9, 10, 1], [5, 10, 6, 1]],
    legs: [[[5, 11, 2, 1]], [[9, 11, 2, 1]]],
    spark: [[12, 0, 2, 1], [11, 1, 2, 1], [10, 2, 2, 1]],
  },
};

// The ChatGPT robot: a cloud head with a screen for a face, a small body and stubby legs. L light, B base, S shade, D dark, K screen.
const ROBOT = {
  size: [16, 22], ground: 22, fit: 0.72, hatDy: 1,
  head: { top: 4, rows: [
    '...LLBB.BBBBS...',
    '..LLBBBBBBBBBS..',
    '.LLBBBBBBBBBBBS.',
    'LLBBBBBBBBBBBBBS',
    'LBBKKKKKKKKKKBBS',
    'LBKKKKKKKKKKKKBS',
    'BBKKKKKKKKKKKKBS',
    'BBKKKKKKKKKKKKBS',
    'BBBKKKKKKKKKKBSS',
    '.BBBBBBBBBBBBSS.',
    '..SSBBBBBBSSSD..',
  ] },
  torso: { top: 15, rows: [
    '....LBBBBBBS....',
    '....BBBBBBBS....',
    '....BBBBBBBS....',
    '....BBBBBBSS....',
    '....SBBBBSSD....',
  ] },
  chest: [[5, 16, 1, 1], [6, 17, 1, 1], [5, 18, 1, 1], [8, 18, 2, 1]],
  arms: [[[2, 16, 2, 2, 'B'], [2, 18, 2, 1, 'S']], [[12, 16, 2, 2, 'B'], [12, 18, 2, 1, 'S']]],
  legs: [[[5, 20, 2, 1, 'S'], [4, 21, 3, 1, 'D']], [[9, 20, 2, 1, 'S'], [8, 21, 3, 1, 'D']]],
};

// The robot's eyes are what its screen shows; the classic look is a terminal prompt.
const CURSOR = [[8, 11, 3, 1]];
const SCREEN_EYES = {
  normal: [[4, 9, 1, 1], [5, 10, 1, 1], [4, 11, 1, 1]],
  happy: [[4, 10, 1, 1], [5, 9, 1, 1], [6, 10, 1, 1], [9, 10, 1, 1], [10, 9, 1, 1], [11, 10, 1, 1]],
  wink: [[4, 10, 3, 1], [9, 10, 1, 1], [10, 9, 1, 1], [11, 10, 1, 1]],
  sleepy: [[4, 10, 3, 1], [9, 10, 3, 1]],
};

const EYE_SHAPES = {
  normal: x => [[x, 5, 1, 2]],
  happy: x => [[x - 1, 6, 1, 1], [x, 5, 1, 1], [x + 1, 6, 1, 1]],
  line: x => [[x - 1, 6, 3, 1]],
};
const EYE_STYLES = { normal: ['normal', 'normal'], happy: ['happy', 'happy'], wink: ['normal', 'line'], sleepy: ['line', 'line'] };

const ACCESSORY_RECTS = {
  shades: [[4, 5, 3, 2, INK], [9, 5, 3, 2, INK], [7, 5, 2, 1, INK], [4, 5, 1, 1, '#6d6c66'], [9, 5, 1, 1, '#6d6c66']],
  visor: [[3, 5, 10, 2, INK], [4, 5, 8, 1, '#ff4d4d'], [5, 6, 6, 1, '#b3261e']],
  crown: [[4, 3, 8, 1, GOLD_DARK], [4, 2, 8, 1, GOLD], [4, 1, 1, 1, GOLD], [7, 1, 2, 1, GOLD], [11, 1, 1, 1, GOLD], [7, 2, 2, 1, '#e5484d']],
  party: [[6, 3, 4, 1, '#6250d6'], [7, 2, 2, 1, '#e87ba4'], [7, 1, 2, 1, '#6250d6'], [7, 0, 2, 1, GOLD]],
  headphones: [[4, 2, 8, 1, '#3a3936'], [3, 3, 1, 1, '#3a3936'], [12, 3, 1, 1, '#3a3936'], [2, 4, 2, 2, '#2a2927'], [12, 4, 2, 2, '#2a2927'], [2, 4, 1, 2, '#e5484d'], [13, 4, 1, 2, '#e5484d']],
  beanie: [[3, 3, 10, 1, '#1f5aa8'], [4, 2, 8, 1, '#2a78d6'], [5, 1, 6, 1, '#2a78d6'], [7, 0, 2, 1, '#f0efec']],
  halo: [[5, 1, 6, 1, GOLD], [4, 2, 1, 1, GOLD_DARK], [11, 2, 1, 1, GOLD_DARK]],
};
// The robot's face is on its screen and its ears are at the sides of a wider head, so these three are drawn for it.
ROBOT.accessories = {
  shades: [[3, 9, 10, 1, '#e8e7e2'], [3, 10, 4, 1, '#55544f'], [9, 10, 4, 1, '#55544f'], [7, 10, 2, 1, '#e8e7e2']],
  visor: [[3, 10, 10, 1, '#ff4d4d'], [5, 11, 6, 1, '#b3261e']],
  headphones: [[4, 3, 8, 1, '#3a3936'], [2, 4, 2, 1, '#3a3936'], [12, 4, 2, 1, '#3a3936'], [1, 5, 1, 1, '#3a3936'], [14, 5, 1, 1, '#3a3936'], [0, 6, 1, 1, '#3a3936'], [15, 6, 1, 1, '#3a3936'],
    [0, 7, 2, 4, '#2a2927'], [14, 7, 2, 4, '#2a2927'], [0, 8, 1, 2, '#e5484d'], [15, 8, 1, 2, '#e5484d']],
};
const FACE_ACCESSORIES = new Set(['shades', 'visor']);

const channels = hex => { const n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
const mix = (hex, target, amount) => `rgb(${channels(hex).map(c => Math.round(c + (target - c) * amount)).join(',')})`;
const darken = (hex, amount) => mix(hex, 0, amount);
const lighten = (hex, amount) => mix(hex, 255, amount);

const rects = (list, fill) => list.map(([x, y, w, h, f]) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${f || fill}"/>`).join('');
const group = (cls, content) => `<g class="${cls}">${content}</g>`;

// Rows of letters to rects, one per run of the same letter; `top` is the y of the first row.
function paint(rows, top, colors) {
  return rows.flatMap((row, y) => [...row.matchAll(/([A-Z])\1*/g)].map(m => `<rect x="${m.index}" y="${top + y}" width="${m[0].length}" height="1" fill="${colors[m[1]]}"/>`)).join('');
}

function accessoryRects(shape, name) {
  const own = shape.accessories?.[name];
  if (own) return own;
  const list = ACCESSORY_RECTS[name] || [];
  const dy = shape.hatDy && !FACE_ACCESSORIES.has(name) ? shape.hatDy : 0;
  return dy ? list.map(([x, y, w, h, f]) => [x, y + dy, w, h, f]) : list;
}

const legsGroup = (legs, fill) => group('m-legs', legs.map(leg => group('m-leg', rects(leg, fill))).join(''));

function robotSVG(hex, { accessory, clothes, eyes }) {
  const colors = { L: lighten(hex, 0.25), B: hex, S: darken(hex, 0.2), D: darken(hex, 0.38), K: darken(hex, 0.82) };
  const hidesEyes = FACE_ACCESSORIES.has(accessory);
  const screen = hidesEyes ? '' : rects(SCREEN_EYES[eyes] || SCREEN_EYES.normal, GLOW) + (eyes === 'normal' ? group('m-cursor', rects(CURSOR, GLOW)) : '');
  const colored = list => list.map(([x, y, w, h, key]) => [x, y, w, h, colors[key]]);
  return group('m-all',
    legsGroup(ROBOT.legs.map(colored), '')
    + group('m-torso', paint(ROBOT.torso.rows, ROBOT.torso.top, colors) + group('m-chest', rects(ROBOT.chest, GLOW))
      + ROBOT.arms.map((arm, i) => group(`m-arm ${i ? 'm-arm-r' : 'm-arm-l'}`, rects(colored(arm), ''))).join(''))
    + group('m-head', paint(ROBOT.head.rows, ROBOT.head.top, colors) + group('m-eyes', group('m-blink', screen))
      + rects(clothes, '')));
}

function figureSVG(shape, hex, { accessory, clothes, eyes }) {
  const hidesEyes = FACE_ACCESSORIES.has(accessory);
  const eyeRects = hidesEyes ? '' : EYE_STYLES[eyes].map((style, i) => rects(EYE_SHAPES[style](i ? 10 : 5), INK)).join('');
  const arms = (shape.arms || []).map((arm, i) => group(`m-arm ${i ? 'm-arm-r' : 'm-arm-l'}`, rects(arm, hex))).join('');
  return group('m-all', legsGroup(shape.legs, darken(hex, 0.22))
    + group('m-torso', rects(shape.body, hex) + rects(shape.shade, darken(hex, 0.22)) + arms
      + group('m-eyes', group('m-blink', eyeRects)) + rects(clothes, '')))
    + (shape.spark ? group('m-spark', rects(shape.spark, GOLD)) : '');
}

export function mascotSVG({ provider = 'claude', color = 1, hex = colorHex(color), mascot = {} }, size = 64, { centered = false } = {}) {
  const { accessory = 'none', eyes = 'normal' } = mascot;
  const shape = provider === 'chatgpt' ? ROBOT : BODIES[provider] || BODIES.claude;
  const [w, h] = shape.size;
  const fit = shape.fit || 1;
  const width = Math.round(size * fit);
  const height = Math.round(width * h / w);
  const kind = shape === ROBOT ? 'chatgpt' : BODIES[provider] ? provider : 'claude';
  const clothes = accessoryRects(shape, accessory);
  const appearance = { accessory, clothes, eyes };
  const inner = shape === ROBOT ? robotSVG(hex, appearance) : figureSVG(shape, hex, appearance);
  let position = '';
  if (centered) {
    const top = Math.min(shape.head?.top ?? shape.body[0][1], ...[...clothes, ...(shape.spark || [])].map(rect => rect[1]));
    const scale = Math.min(width / w, height / h);
    const y = (scale * (h - top - shape.ground) - height) / 2;
    position = ` x="${-width / 2}" y="${y}"`;
  }
  return `<svg class="mascot mascot-${kind}" viewBox="0 0 ${w} ${h}"${position} width="${width}" height="${height}" style="--fit:${fit};--ground-inset:${h - shape.ground}px" shape-rendering="crispEdges" aria-hidden="true">${inner}</svg>`;
}

export const brandSVG = size => mascotSVG({ hex: '#c7c6c0', mascot: { accessory: 'visor' } }, size);
