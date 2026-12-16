// Smooth mascots share the pixel mascots' horizontal grid. CSS animates the parts independently.

export const group = (cls, content) => `<g class="${cls}">${content}</g>`;
export const expressions = (neutral, bright, sleepy) => group('m-face-plane',
  group('m-neutral', neutral) + group('m-bright', bright) + group('m-sleepy', sleepy));

function ball(hex, hat) {
  const pill = x => `<rect x="${x}" y="5.37" width="1.02" height="2.26" rx=".51"/>`;
  const eyes = expressions(group('m-blink', pill(6.02) + group('m-wink', pill(8.96))),
    '<path d="M5.7 6.6q.85-1.6 1.7 0m1.2 0q.85-1.6 1.7 0m-3.14.9q.84 1.15 1.68 0"/>',
    '<path d="M5.9 6.7h1.3m1.6 0h1.3"/>');
  const sphere = `<circle cx="8" cy="6.5" r="5.5" style="fill:${hex}"/>`
    + '<circle cx="8" cy="6.5" r="5.5" fill="url(#grok-sphere)"/>';
  return group('m-all', group('m-torso', sphere
    + `<g class="m-eyes" style="--eye-ink:${hex.startsWith('var') ? 'var(--surface)' : '#fff'};fill:var(--eye-ink)">${eyes}`
    + '<rect class="m-profile" x="11.77" y="5.45" width=".82" height="2.1" rx=".41"/></g>' + hat));
}

const JELLY = 'M2.2 8.9C2.2 4.9 4.6 2 8 2S13.8 4.9 13.8 8.9C13.8 11.2 11.7 12 8 12S2.2 11.2 2.2 8.9Z';
const NAVY = '#152244';
const GLOW = '#9ff3ff';
const curvedSides = d => `<path class="m-side-left" d="${d}" fill="url(#mascot-side-left)"/>`
  + `<path class="m-side-right" d="${d}" fill="url(#mascot-side-right)"/>`;

// Gradients every mascot on the page shares, so no copy needs ids of its own. Stops are [offset, colour, opacity].
const radial = (id, stops, shape = '') => `<radialGradient id="${id}"${shape}>`
  + `${stops.map(([offset, color, opacity]) => `<stop offset="${offset}" stop-color="${color}" stop-opacity="${opacity}"/>`).join('')}</radialGradient>`;
const fade = (id, color) => radial(id, [[0, color, 1], [0.4, color, 0.9], [1, color, 0]]);
document.body.insertAdjacentHTML('beforeend', `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>`
  + `<clipPath id="jelly-body"><path d="${JELLY}"/></clipPath>`
  + '<linearGradient id="mascot-side-left"><stop stop-color="#070d32" stop-opacity=".6"/><stop offset=".48" stop-color="#070d32" stop-opacity="0"/></linearGradient>'
  + '<linearGradient id="mascot-side-right" x1="100%" x2="0%"><stop stop-color="#070d32" stop-opacity=".6"/><stop offset=".48" stop-color="#070d32" stop-opacity="0"/></linearGradient>'
  + `${fade('jelly-red', '#f5443b')}${fade('jelly-yellow', '#fbbc04')}${fade('jelly-green', '#34a853')}`
  + radial('grok-sphere', [[0, '#f8faff', .76], [.28, '#e2edff', .44], [.51, '#e2edff', 0],
    [.74, '#192543', .19], [.92, '#080f27', .55], [1, '#080f27', .76]], ' cx=".31" cy=".24" r=".81"')
  + radial('terminal-shade', [[0, '#080e36', 0], [0.53, '#080e36', 0], [0.81, '#080e36', 0.28], [1, '#080e36', 0.74]], ' cx=".54" cy=".42" r=".65"')
  + radial('terminal-light', [[0, '#d3e5ff', 0.78], [0.46, '#b0caff', 0.33], [1, '#b0caff', 0]], ' cx=".37" cy="0" r=".76"')
  + radial('terminal-puff', [[0, '#b0caff', 0.42], [0.62, '#b0caff', 0.17], [1, '#b0caff', 0]], ' cx=".38" cy=".3" r=".67"')
  + radial('terminal-glass', [[0, '#202d55', 1], [0.74, '#172247', 1], [1, '#080e23', 1]], ' cx=".5" cy=".61" r=".71"')
  + '<linearGradient id="terminal-contact" x2="0%" y2="100%"><stop stop-color="#091235" stop-opacity=".78"/><stop offset=".48" stop-color="#091235" stop-opacity="0"/></linearGradient>'
  + '</defs></svg>');

// A rainbow jelly. The picked colour is the body; red, yellow and green drift across it.
function jelly(hex, hat) {
  const blot = (x, y, r, paint) => `<circle class="m-flow" cx="${x}" cy="${y}" r="${r}" fill="url(#jelly-${paint})"/>`;
  const eye = x => `<ellipse cx="${x}" cy="7.3" rx=".58" ry=".85"/><circle cx="${x + 0.18}" cy="7" r=".23" fill="#fff"/>`;
  const happy = x => `<path d="M${x - 0.7} 7.6q.7-.95 1.4 0"/>`;
  const line = `fill="none" stroke="${NAVY}" stroke-width=".38" stroke-linecap="round"`;
  const cheek = x => `<ellipse cx="${x}" cy="8.8" rx=".8" ry=".45" fill="#ff7aa8" opacity=".55"/>`;
  const face = expressions(cheek(4.7) + cheek(11.3)
    + group('m-blink', `<g fill="${NAVY}">${eye(6.3)}${eye(9.7)}</g>`) + `<path d="M7 9q1 .9 2 0" ${line}/>`,
  `${cheek(4.6)}${cheek(11.4)}<g ${line}>${happy(6.3)}${happy(9.7)}</g><path d="M6.9 8.65h2.2q-1.1 2.05-2.2 0" fill="${NAVY}"/>`,
  `<path d="M5.6 7.5q.7 .55 1.4 0m2 0q.7 .55 1.4 0" ${line}/><ellipse cx="8" cy="9" rx=".45" ry=".37" fill="${NAVY}"/>`);
  // Green lies between yellow and the body colour, so no blend turns muddy.
  const body = `<g clip-path="url(#jelly-body)"><rect width="16" height="13" style="fill:${hex}"/>`
    + `${blot(5.2, 12.8, 5.4, 'green')}${blot(1.8, 9, 4.8, 'yellow')}${blot(3.8, 2.6, 5, 'red')}</g>`
    + '<ellipse cx="5.4" cy="4.2" rx="1.7" ry=".85" fill="#fff" opacity=".4" transform="rotate(-35 5.4 4.2)"/>';
  const profile = group('m-profile', eye(11.65) + cheek(10.65) + `<path d="M11.79 8.73q.54.68 1.04.06" ${line}/>`);
  return group('m-all', group('m-torso', body + curvedSides(JELLY) + group('m-eyes', face + profile) + hat));
}

// A soft toy robot with a cloud-shaped shell around its terminal screen.
function chatbot(hex, hat) {
  const paint = hex === '#3987e5' ? '#3e69ce' : hex;
  const shell = (d, light = 1) => `<path d="${d}" style="fill:${paint}"/>`
    + `<path d="${d}" fill="url(#terminal-shade)"/><path d="${d}" fill="url(#terminal-light)" opacity="${light}"/>`;
  const foot = x => group('m-leg', `<g transform="translate(${x} 0)">`
    + `${shell('M.1 17.4Q1.3 16.9 2.65 17.4C2.8 18.1 2.6 19.2 2.22 19.72Q1.96 20 1.06 19.94C.32 19.9 .09 19.32 .03 18.46Q-.03 17.84 .1 17.4Z', 0.48)}</g>`);
  const mitten = shell('M4.38 13.28C3.27 13.26 2.21 14.72 2.15 16.32C2.11 17.37 2.65 18.01 3.4 18.12C4.14 18.22 4.36 17.55 4.46 16.94L5 14.43Q5.22 13.54 4.38 13.28Z', 0.42);
  const belly = 'M5.18 13.18C6.1 12.75 9.93 12.8 10.98 13.42C11.94 14.14 12.25 16.14 11.61 17.16C10.71 18.55 5.83 18.72 4.77 17.47C3.9 16.47 4.23 14.13 5.18 13.18Z';
  const torso = shell(belly, 0.53) + `<path d="${belly}" fill="url(#terminal-contact)"/>`
    + curvedSides(belly)
    + '<path class="m-chest-plane" d="m7.8 14.77 .82 .68 -.82 .68m1.57-.6h1.05" fill="none" stroke="#dbe1ee" stroke-width=".39" stroke-linejoin="round" stroke-linecap="round"/>';

  const face = expressions(`<g fill="none" stroke="${GLOW}" stroke-width=".54" stroke-linejoin="round">`
    + '<path d="m6.43 7.46 1.2 1.14 -1.2 1.15" stroke-linecap="round"/>'
    + `<rect class="m-cursor" x="9.83" y="9.13" width="2.06" height=".51" rx=".08" fill="${GLOW}" stroke="none"/></g>`,
  `<path d="m6.8 8.4 1.05-.9 1 .9m.65 0 1.02-.9 1.02.9m-3.4.9q1 1.22 2 0" fill="none" stroke="${GLOW}" stroke-width=".42" stroke-linecap="round" stroke-linejoin="round"/>`,
  `<path d="M7.25 8.65h1.3m1.28 0h1.3" fill="none" stroke="${GLOW}" stroke-width=".42" stroke-linecap="round"/>`);
  const sideBezel = '<path d="M8.71 7.59C8.71 5.78 9.43 5.46 11 5.57L13.03 5.81C14.11 5.95 14.66 6.54 14.66 7.73V9.68C14.66 11.07 14.04 11.56 12.87 11.8L10.74 12.13C9.36 12.28 8.71 11.69 8.71 10.14Z" fill="url(#terminal-glass)" stroke="#83adfb" stroke-opacity=".52" stroke-width=".16"/>'
    + '<path d="M9.19 7.02C9.34 6.18 9.84 6.04 10.94 6.1L13.12 6.36" fill="none" stroke="#93bafa" stroke-opacity=".25" stroke-width=".18" stroke-linecap="round"/>';
  const sidePrompt = expressions(`<path d="m9.98 7.81 1.21 .94 -1.21 .98"/><path class="m-cursor" d="M12.02 9.53h1.15"/>`,
    '<path d="m9.82 8.42 .73-.74 .7.74m.77 0 .71-.74 .63.68m-2.48.68q.74.97 1.47-.06"/>',
    '<path d="M10.05 8.77h1.05m1.1 0h.95"/>');
  const sideScreen = left => group(`m-terminal-side-${left ? 'left' : 'right'}`,
    (left ? `<g transform="translate(16 0) scale(-1 1)">${sideBezel}</g>` : sideBezel)
    + `<g transform="translate(${left ? '-7.37' : '0'} 0)" fill="none" stroke="${GLOW}" stroke-width=".43" stroke-linecap="round" stroke-linejoin="round">${sidePrompt}</g>`);
  const cloud = 'M3.03 3.56C3.54 1.5 4.93 .38 6.62 .38C7.65 .38 8.4 .65 9.02 1.18C10.93 .45 13.28 1.62 13.58 3.94C15.07 4.52 16 5.76 16 7.47Q16 8.64 15.42 9.39C15.83 11.22 14.6 13.03 12.65 13.44C10.91 13.84 6.46 13.89 4.44 13.67C1.95 13.42 .63 11.84 .65 10.16L.75 9.64C.16 9.01 0 8.32 0 7.43C0 5.55 1.26 3.72 3.03 3.56Z';
  const head = shell(cloud)
    + '<g fill="url(#terminal-puff)"><ellipse cx="2.58" cy="6.65" rx="2.48" ry="2.97"/><ellipse cx="6.6" cy="3.15" rx="3.29" ry="2.72"/><ellipse cx="10.45" cy="3.55" rx="3.08" ry="2.52"/><ellipse cx="8.15" cy="11.76" rx="5.68" ry="1.81"/></g>'
    + curvedSides(cloud)
    + group('m-screen-plane', '<path d="M4.46 7.82C4.46 5.54 5.57 5.3 8.77 5.28C12.8 5.25 13.66 5.54 13.66 7.82V9.92C13.61 11.84 12.98 12.21 8.99 12.28C5.12 12.29 4.46 11.91 4.46 9.92Z" fill="url(#terminal-glass)" stroke="#76a2f2" stroke-opacity=".43" stroke-width=".14"/>'
      + group('m-eyes', face)) + sideScreen(true) + sideScreen(false) + hat;

  return group('m-all', group('m-legs', foot(5.05) + foot(8.58))
    + group('m-torso', group('m-arm m-arm-l', mitten)
      + group('m-arm m-arm-r', `<g transform="translate(16 0) scale(-1 1)">${mitten}</g>`)
      + torso)
    + group('m-head', head));
}

// OpenCode's mark, a frame with a block in the lower part of its window: here the block is who lives in it.
function doorway(hex, hat) {
  const tint = (amount, base) => `color-mix(in srgb, ${hex} ${amount}%, ${base})`;
  const block = tint(26, 'var(--surface)');
  const ink = tint(30, 'var(--text)');
  const foot = x => group('m-leg', `<rect x="${x}" y="9.9" width="2.2" height="2.1" rx=".55" style="fill:${tint(72, '#000')}"/>`);
  const eye = x => `<rect x="${x}" y="5.3" width=".9" height="1.55" rx=".45"/>`;
  const hand = x => [0, 0.4, 0.8].map(dx => `<rect x="${x + dx}" y="7.85" width=".4" height="1.15" rx=".2"/>`).join('');
  const face = expressions(group('m-blink', eye(6.7) + eye(8.4)) + '<rect x="7.5" y="7.4" width="1" height=".35" rx=".17"/>',
    '<path d="m6.5 6.4 .63-.65 .64.65m.46 0 .64-.65 .63.65m-2.2.64q.7.93 1.4 0"/>',
    '<path d="M6.55 6.4h1.1m.7 0h1.1"/>');
  const room = `<rect x="5.9" y="2.1" width="4.2" height="6.3" style="fill:${tint(7, 'var(--surface)')}"/>`
    + `<rect class="m-cursor" x="6.4" y="2.8" width="1.1" height=".45" style="fill:${ink}"/>`
    + group('m-face', `<rect x="5.9" y="4.2" width="4.2" height="7" style="fill:${block}"/>`
      + `<g class="m-eyes" style="--eye-ink:${ink};fill:var(--eye-ink)">${face}</g>`);
  // The nested svg is a window: what slides below the sill is out of sight.
  const frame = `<svg x="5.9" y="2.1" width="4.2" height="6.3" viewBox="5.9 2.1 4.2 6.3">${room}</svg>`
    + `<path fill-rule="evenodd" style="fill:${hex}" d="M4.5 0h7a.7.7 0 0 1 .7.7v9.1a.7.7 0 0 1-.7.7h-7a.7.7 0 0 1-.7-.7V.7A.7.7 0 0 1 4.5 0ZM5.9 2.1v6.3h4.2V2.1Z"/>`
    + group('m-hands', `<g style="fill:${block};stroke:${ink};stroke-width:.12">${hand(6.1)}${hand(8.7)}</g>`);
  const front = group('m-legs', foot(4.3) + foot(9.5)) + frame;
  const side = group('m-legs', foot(2.55) + foot(5.55))
    + `<path d="M2.4 .7A.7 .7 0 0 1 3.1 0H8V10.5H3.1A.7 .7 0 0 1 2.4 9.8Z" style="fill:${tint(72, '#000')}"/>`
    + `<rect x="3.25" y=".7" width="4.05" height="8.95" rx=".42" style="fill:${tint(45, 'var(--surface)')}"/>`
    + `<path d="M4.2 8.4h2.15" stroke-width=".44" stroke-linecap="round" style="stroke:${tint(50, 'var(--text)')}"/>`;
  return group('m-all', group('m-torso', group('m-box-side', side) + group('m-box-front', front) + hat));
}

export const DRAWN = {
  grok: { size: [16, 13], ground: 12, top: 1, mono: true, draw: ball },
  gemini: { size: [16, 13], ground: 12, top: 2, draw: jelly },
  chatgpt: { size: [16, 20], ground: 20, top: 0.38, fit: 0.76, draw: chatbot },
  opencode: { size: [16, 13], ground: 12, top: 0, mono: true, draw: doorway },
};
