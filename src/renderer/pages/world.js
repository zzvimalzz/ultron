import { $, esc, on } from '../lib/dom.js';
import { colorHex, mascotSVG } from '../lib/mascots.js';
import { state } from '../lib/state.js';
import { phase } from '../lib/ui.js';

const LIVES = {
  claude: { pace: 1, stops: [0, 1], lines: ['Race you to the pond!', 'I found a good spot to think.', 'Want to explore?'], reply: 'Sure. Show me the way!' },
  chatgpt: { pace: 1.14, stops: [1, 2], lines: ['> hello, world_', 'I counted the stepping stones.', 'Meet me by the lantern?'], reply: '> ready when you are_' },
  gemini: { pace: .81, stops: [0, 3], lines: ['The pond caught a rainbow!', 'Look how the grass changes color.', 'Let’s take the scenic route.'], reply: 'I’ll take the route with more colors.' },
  grok: { pace: 1.42, stops: [0, 2, 3], lines: ['I rolled here in record time.', 'Want to see a trick?', 'Last one to the plaza is a pebble.'], reply: 'Try to keep up!' },
  opencode: { pace: .9, stops: [1, 2], lines: ['I claim this square.', 'The path is clear.', 'I left room for you on the bench.'], reply: 'I know a shortcut.' },
};
const STOPS = [[24, 48], [45, 71], [76, 48], [76, 77]];
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const jitter = width => (Math.random() - .5) * width;
let root;
let residents = [];
let timer;
let paused = false;

function pose(resident, action, face = 0) {
  resident.node.dataset.action = action;
  resident.node.dataset.face = face < 0 ? 'left' : face > 0 ? 'right' : 'front';
  resident.bubble.hidden = true;
}

function position(resident, x, y) {
  resident.x = x;
  resident.y = y;
  resident.node.style.setProperty('--x', x.toFixed(2));
  resident.node.style.setProperty('--y', y.toFixed(2));
}

function speak(resident, now, face = 0, text) {
  pose(resident, 'talk', face);
  resident.bubble.textContent = text ?? resident.life.lines[resident.line++ % resident.life.lines.length];
  resident.bubble.hidden = false;
  resident.next = now + 3200;
}

function roam(resident, now) {
  const { stops, pace } = resident.life;
  const [x, y] = STOPS[stops[resident.stop++ % stops.length]];
  const target = { x: x + jitter(27), y: y + jitter(12) };
  const duration = Math.max(950, Math.min(2500, distance(resident, target) * 48 / pace));
  resident.node.style.setProperty('--trip', `${duration}ms`);
  pose(resident, 'move', target.x - resident.x);
  position(resident, target.x, target.y);
  resident.next = now + duration;
}

function tick() {
  const now = performance.now();
  for (const resident of residents) {
    if (now < resident.next) continue;
    const action = resident.node.dataset.action;
    if (action === 'listen') {
      speak(resident, now, resident.node.dataset.face === 'left' ? -1 : 1, resident.life.reply);
      continue;
    }
    if (action !== 'idle') {
      pose(resident, 'idle');
      resident.next = now + 450 + Math.random() * 1350;
      continue;
    }
    const neighbor = residents.find(other => other !== resident && other.node.dataset.action === 'idle' && distance(other, resident) < 17);
    const choice = Math.random();
    if (neighbor && choice < .55) {
      speak(resident, now, neighbor.x - resident.x, `Want to explore, ${neighbor.name}?`);
      pose(neighbor, 'listen', resident.x - neighbor.x);
      neighbor.next = now + 1900;
    } else if (choice < .20) {
      pose(resident, 'rest');
      resident.next = now + 3600;
    } else if (choice < .39 || reducedMotion.matches) {
      speak(resident, now);
    } else {
      roam(resident, now);
    }
  }
  schedule();
}

function schedule() {
  clearTimeout(timer);
  if (!paused && !document.hidden && residents.length) timer = setTimeout(tick, 420);
}

export function leave() {
  clearTimeout(timer);
  residents = [];
  root.replaceChildren();
}

export function render() {
  leave();
  const accounts = state.config.accounts;
  root.innerHTML = `<div class="page-head"><h1>World</h1>${accounts.length ? '<button class="btn" type="button" data-world-pause></button>' : ''}</div>
    <div class="world-stage" aria-label="Mascot habitat">
      <div class="world-landscape" aria-hidden="true">
        <i class="world-bank"></i><i class="world-pond"></i><i class="world-trail"></i>
        <i class="world-plaza"></i><i class="world-grove"></i><i class="world-pier"></i>
        <i class="world-bench"></i><i class="world-lantern"></i><i class="world-flowers"></i>
      </div>
      ${accounts.map((account, i) => `<button type="button" class="world-resident" data-resident="${i}" aria-label="Greet ${esc(account.name)}" style="--resident:${colorHex(account.color)};${phase(i)}">
        <span class="world-sprite">${mascotSVG(account, 72)}</span>
        <span class="world-name">${esc(account.name)}</span><span class="world-bubble" hidden></span>
      </button>`).join('')}
      ${accounts.length ? '' : '<p class="world-empty">Add an account to meet its mascot here.</p>'}
    </div><div data-world-reply class="world-sr" role="status"></div>`;
  const now = performance.now();
  residents = accounts.map((account, i) => {
    const node = $(`[data-resident="${i}"]`, root);
    const life = Object.hasOwn(LIVES, account.provider) ? LIVES[account.provider] : LIVES.claude;
    const resident = { name: account.name, node, life, bubble: $('.world-bubble', node), line: i, stop: i, next: now + 650 + (i % 7) * 210 };
    pose(resident, 'idle');
    position(resident, 17 + (i * 37 % 64), 43 + (i * 19 % 39));
    return resident;
  });
  if (residents.length) updatePause();
}

function updatePause() {
  $('.world-stage', root).classList.toggle('paused', paused);
  $('[data-world-pause]', root).textContent = paused ? 'Resume' : 'Pause';
  schedule();
}

export function mount(el) {
  root = el;
  document.addEventListener('visibilitychange', schedule);
  on(root, 'click', '[data-world-pause]', () => {
    paused = !paused;
    updatePause();
  });
  on(root, 'click', '[data-resident]', button => {
    const resident = residents[Number(button.dataset.resident)];
    speak(resident, performance.now());
    $('[data-world-reply]', root).textContent = `${resident.name}: ${resident.bubble.textContent}`;
  });
}
