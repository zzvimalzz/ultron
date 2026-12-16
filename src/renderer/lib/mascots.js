// Mascots. Claude is pixel art on a 16 x 13 grid with the body on rows 3-11 so hats have room above it. Rects are
// [x, y, width, height, fill?]. Parts are separate groups (whole figure, legs, torso, arms, eyes) so CSS can move them on their own.
// The others are smooth vectors (drawn.js).
import { DRAWN, expressions, group } from './drawn.js';

export const COLORS = [
  { name: 'Blue', hex: '#3987e5' }, { name: 'Clay', hex: '#d97757' }, { name: 'Aqua', hex: '#1baf7a' },
  { name: 'Amber', hex: '#eda100' }, { name: 'Pink', hex: '#e87ba4' }, { name: 'Green', hex: '#2fa84f' },
  { name: 'Violet', hex: '#7c6ce6' }, { name: 'Red', hex: '#e34948' },
  { name: 'Periwinkle', hex: '#a4b4ff' }, { name: 'Teal', hex: '#08858e' }, { name: 'Plum', hex: '#834266' },
  { name: 'Lime', hex: '#a3bf43' }, { name: 'Slate', hex: '#59758a' }, { name: 'Copper', hex: '#ad7044' },
  { name: 'Indigo', hex: '#474cae' }, { name: 'Coral', hex: '#ff7566' }, { name: 'Mint', hex: '#79d8b4' },
  { name: 'Sky', hex: '#5cc4ed' }, { name: 'Gold', hex: '#d5bd53' }, { name: 'Fuchsia', hex: '#c74cad' },
  { name: 'Olive', hex: '#747f32' }, { name: 'Burgundy', hex: '#a23d4d' }, { name: 'Sand', hex: '#cbb391' },
  { name: 'Lavender', hex: '#caa0e5' },
];
// Slot 0: the text colour, so black in the light theme and white in the dark one.
export const MONO = { name: 'Black and white', hex: 'var(--text)' };
export const colorHex = slot => (slot === 0 ? MONO : COLORS[(slot || 1) - 1] || COLORS[0]).hex;

export const SHARED_ACCESSORIES = [
  { id: 'none', label: 'None' }, { id: 'sprout', label: 'Sprout' }, { id: 'antenna', label: 'Antenna' },
  { id: 'beanie', label: 'Beanie' }, { id: 'bow', label: 'Bow' }, { id: 'halo', label: 'Halo' },
  { id: 'sailor', label: 'Sailor cap' },
];
export const ACCESSORIES = [
  ...SHARED_ACCESSORIES, { id: 'shades', label: 'Shades' }, { id: 'crown', label: 'Crown' },
  { id: 'party', label: 'Party hat' }, { id: 'headphones', label: 'Headphones' }, { id: 'visor', label: 'Visor' },
];
export const EYES = [
  { id: 'normal', label: 'Classic' }, { id: 'happy', label: 'Happy' }, { id: 'wink', label: 'Wink' }, { id: 'sleepy', label: 'Sleepy' },
  { id: 'curious', label: 'Curious' },
];

const INK = '#1b1a18';
const GOLD = '#f2c14e';
const GOLD_DARK = '#c9962a';

// Each leg and arm is its own group so it can swing from its joint. `ground` is where legs are cut off when they stretch.
const CLAUDE = {
  size: [16, 13], ground: 12,
  body: [[3, 4, 10, 6]], shade: [[3, 9, 10, 1]],
  arms: [[[1, 6, 2, 2]], [[13, 6, 2, 2]]],
  legs: [[[4, 10, 1, 2]], [[6, 10, 1, 2]], [[9, 10, 1, 2]], [[11, 10, 1, 2]]],
};

const EYE_SHAPES = {
  normal: x => [[x, 5, 1, 2]],
  happy: x => [[x - 1, 6, 1, 1], [x, 5, 1, 1], [x + 1, 6, 1, 1]],
  line: x => [[x - 1, 6, 3, 1]],
  wide: x => [[x, 5, 1, 3]],
};
const EYE_STYLES = { normal: ['normal', 'normal'], happy: ['happy', 'happy'], wink: ['normal', 'line'], sleepy: ['line', 'line'], curious: ['wide', 'normal'] };

const ACCESSORY_RECTS = {
  shades: [[4, 5, 3, 2, INK], [9, 5, 3, 2, INK], [7, 5, 2, 1, INK], [4, 5, 1, 1, '#6d6c66'], [9, 5, 1, 1, '#6d6c66']],
  visor: [[3, 5, 10, 2, INK], [4, 5, 8, 1, '#ff4d4d'], [5, 6, 6, 1, '#b3261e']],
  crown: [[4, 3, 8, 1, GOLD_DARK], [4, 2, 8, 1, GOLD], [4, 1, 1, 1, GOLD], [7, 1, 2, 1, GOLD], [11, 1, 1, 1, GOLD], [7, 2, 2, 1, '#e5484d']],
  party: [[6, 3, 4, 1, '#6250d6'], [7, 2, 2, 1, '#e87ba4'], [7, 1, 2, 1, '#6250d6'], [7, 0, 2, 1, GOLD]],
  headphones: [[4, 2, 8, 1, '#3a3936'], [3, 3, 1, 1, '#3a3936'], [12, 3, 1, 1, '#3a3936'], [2, 4, 2, 2, '#2a2927'], [12, 4, 2, 2, '#2a2927'], [2, 4, 1, 2, '#e5484d'], [13, 4, 1, 2, '#e5484d']],
  beanie: [[3, 3, 10, 1, '#1f5aa8'], [4, 2, 8, 1, '#2a78d6'], [5, 1, 6, 1, '#2a78d6'], [7, 0, 2, 1, '#f0efec']],
  halo: [[5, 1, 6, 1, GOLD], [4, 2, 1, 1, GOLD_DARK], [11, 2, 1, 1, GOLD_DARK]],
  sprout: [[7.5, .9, 1, 2.9, '#4b9860'], [5.25, .35, 2.4, 1.15, '#6bbb74'], [8.3, 0, 2.15, 1.45, '#9bdb79']],
  antenna: [[7.55, .55, .9, 3.2, '#445476'], [6.8, 0, 2.4, 1.25, '#5fe8ff'], [7.15, .12, .65, .4, '#efffff']],
  bow: [[4.8, 1.6, 2.4, 2.3, '#a7447b'], [8.8, 1.6, 2.4, 2.3, '#a7447b'], [7.1, 2.08, 1.8, 1.25, '#f89cc0']],
  sailor: [[5.25, 1.45, 5.5, 1.55, '#ffefd3'], [4.4, 2.8, 7.2, 1.15, '#4e76ba'], [7.65, 1.65, .7, .75, '#de8465']],
};
const FACE_ACCESSORIES = new Set(['shades', 'visor']);

const channels = hex => { const n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
const darken = (hex, amount) => `rgb(${channels(hex).map(c => Math.round(c * (1 - amount))).join(',')})`;
const rects = (list, fill, radius = 0) => list.map(([x, y, w, h, f]) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${radius}" fill="${f || fill}"/>`).join('');

const legsGroup = (legs, fill) => group('m-legs', legs.map(leg => group('m-leg', rects(leg, fill))).join(''));

function figureSVG(shape, hex, { accessory, clothes, eyes }) {
  const hidesEyes = FACE_ACCESSORIES.has(accessory);
  const eyesOf = style => EYE_STYLES[style].map((eye, i) => rects(EYE_SHAPES[eye](i ? 10 : 5), INK)).join('');
  const face = hidesEyes ? '' : expressions(group('m-blink', eyesOf(Object.hasOwn(EYE_STYLES, eyes) ? eyes : 'normal')),
    eyesOf('happy'), eyesOf('sleepy'));
  const arms = (shape.arms || []).map((arm, i) => group(`m-arm ${i ? 'm-arm-r' : 'm-arm-l'}`, rects(arm, hex))).join('');
  const eyewear = hidesEyes ? rects(clothes.slice(0, -2), '')
    + group('m-lens-light', rects(clothes.slice(-2), '')) : '';
  return group('m-all', legsGroup(shape.legs, darken(hex, .22))
    + group('m-torso', rects(shape.body, hex) + rects(shape.shade, darken(hex, .22)) + arms
      + group('m-eyes', face) + eyewear + (hidesEyes ? '' : group('m-accessory', rects(clothes, '')))));
}

export function mascotSVG({ provider = 'claude', color = 1, hex = colorHex(color), mascot = {} }, size = 64, { centered = false } = {}) {
  const drawn = Object.hasOwn(DRAWN, provider) ? DRAWN[provider] : undefined;
  const { accessory = 'none', eyes = 'normal' } = mascot;
  const shape = drawn || CLAUDE;
  const [w, bottom] = shape.size;
  const fit = shape.fit || 1;
  const width = Math.round(size * fit);
  const kind = drawn ? provider : 'claude';
  const allowed = drawn ? SHARED_ACCESSORIES : ACCESSORIES;
  const clothes = allowed.some(option => option.id === accessory) ? ACCESSORY_RECTS[accessory] || [] : [];
  const bodyTop = shape.top ?? shape.body[0][1];
  const hatScale = drawn ? .78 : 1;
  const hatAnchor = drawn ? bodyTop - 3.8 * hatScale : 0;
  const top = Math.min(bodyTop, ...clothes.map(rect => hatAnchor + rect[1] * hatScale));
  const frameTop = Math.min(0, Math.floor(top - .6));
  const height = Math.round(width * (bottom - frameTop) / w);
  const hat = clothes.length ? `<g transform="translate(${8 * (1 - hatScale)} ${hatAnchor}) scale(${hatScale})">${group('m-accessory', rects(clothes, '', .32))}</g>` : '';
  const inner = drawn ? drawn.draw(hex, hat) : figureSVG(shape, hex, { accessory, clothes, eyes });
  let position = '';
  if (centered) {
    const scale = Math.min(width / w, height / (bottom - frameTop));
    const y = (scale * (bottom + frameTop - top - shape.ground) - height) / 2;
    position = ` x="${-width / 2}" y="${y}"`;
  }
  return `<svg class="mascot mascot-${kind}" viewBox="0 ${frameTop} ${w} ${bottom - frameTop}"${position} width="${width}" height="${height}" style="--fit:${fit};--aspect:${w / (bottom - frameTop)};--headroom:${-frameTop}px;--ground-inset:${bottom - shape.ground}px"${drawn ? '' : ' shape-rendering="crispEdges"'} aria-hidden="true">${group('m-turn', inner)}</svg>`;
}

export const brandSVG = size => mascotSVG({ hex: '#c7c6c0', mascot: { accessory: 'visor' } }, size);
