import { h, toast } from '../ui.js';
import { fetchLikedTracks } from '../lib/spotify.js';
import { shuffled } from '../lib/prefs.js';
import { hapticTap, hapticSuccess } from '../lib/haptics.js';

// Jackpot musical : une roue de pochettes de titres likés tourne, s'arrête sous le pointeur et lance le titre.
const SEGMENTS = 12;
const STEP = 360 / SEGMENTS;
const VIEW = 400;
const CENTER = VIEW / 2;
const RADIUS = 194;
const COVER_RING = 142;
const COVER_SIZE = 64;
const TURNS = 5;
// Le pointeur ne tombe jamais pile sur une séparation.
const LANDING_SPREAD = 0.6;
const SPIN_MS = 5200;
const SPIN_REDUCED_MS = 400;
const SPIN_EASING = 'cubic-bezier(0.15, 0.85, 0.22, 1)';
const PLAY_DELAY_MS = 700;
const LEAVE_MS = 220;
const FOLLOW_UP = 99;
const SOURCE = 'Titres likés';
const SVG_NS = 'http://www.w3.org/2000/svg';

let open = null;
let angle = 0;

function svg(tag, attrs = {}, children = []) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, String(value));
  node.append(...children);
  return node;
}

function point(degrees, radius) {
  const radians = ((degrees - 90) * Math.PI) / 180;
  return [CENTER + Math.cos(radians) * radius, CENTER + Math.sin(radians) * radius];
}

function wedge(index) {
  const [x1, y1] = point(index * STEP - STEP / 2, RADIUS);
  const [x2, y2] = point(index * STEP + STEP / 2, RADIUS);
  return svg('path', { class: `wheel-wedge${index % 2 ? ' is-alt' : ''}`, d: `M${CENTER} ${CENTER}L${x1} ${y1}A${RADIUS} ${RADIUS} 0 0 1 ${x2} ${y2}Z` });
}

function segmentCover(track, index) {
  const x = CENTER - COVER_SIZE / 2;
  const y = CENTER - COVER_RING - COVER_SIZE / 2;
  const art = track.cover
    ? svg('image', { href: track.cover, x, y, width: COVER_SIZE, height: COVER_SIZE, 'clip-path': 'url(#wheel-clip)', preserveAspectRatio: 'xMidYMid slice' })
    : svg('rect', { class: 'wheel-blank', x, y, width: COVER_SIZE, height: COVER_SIZE, rx: 12 });
  return svg('g', { class: 'wheel-slot', transform: `rotate(${index * STEP} ${CENTER} ${CENTER})` }, [art]);
}

function wheelOf(tracks) {
  const clip = svg('clipPath', { id: 'wheel-clip', clipPathUnits: 'objectBoundingBox' }, [svg('rect', { x: 0, y: 0, width: 1, height: 1, rx: 0.2 })]);
  return svg('svg', { class: 'wheel-disc', viewBox: `0 0 ${VIEW} ${VIEW}`, 'aria-hidden': 'true' }, [
    svg('defs', {}, [clip]),
    ...tracks.map((unused, index) => wedge(index)),
    ...tracks.map(segmentCover),
    svg('circle', { class: 'wheel-rim', cx: CENTER, cy: CENTER, r: RADIUS }),
  ]);
}

function hubOf(track) {
  if (!track) return [h('span', { class: 'wheel-hub-hint' }, 'Prêt ?')];
  return [
    track.cover ? h('img', { class: 'wheel-hub-cover', src: track.cover, alt: '', draggable: false }) : null,
    h('strong', {}, track.name),
    h('span', {}, track.artists.join(', ')),
  ].filter(Boolean);
}

function close() {
  if (!open) return;
  const node = open;
  open = null;
  node.classList.add('is-leaving');
  setTimeout(() => node.remove(), LEAVE_MS);
}

// Le pointeur sursaute (et l'iPhone vibre) à chaque part qui passe dessous.
function followTicks(disc, pointer, animation) {
  let lastSegment = null;
  const frame = () => {
    if (animation.playState !== 'running') return;
    const matrix = new DOMMatrix(getComputedStyle(disc).transform);
    const turned = ((Math.atan2(matrix.b, matrix.a) * 180) / Math.PI + 360) % 360;
    const segment = Math.floor(((360 - turned + STEP / 2) % 360) / STEP);
    if (lastSegment !== null && segment !== lastSegment) {
      pointer.animate([{ transform: 'rotate(-18deg)' }, { transform: 'rotate(0)' }], { duration: 140, easing: 'ease-out' });
      hapticTap('light');
    }
    lastSegment = segment;
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

async function spin(overlay, pool, ctx) {
  const tracks = shuffled(pool).slice(0, SEGMENTS);
  while (tracks.length < SEGMENTS) tracks.push(...shuffled(pool).slice(0, SEGMENTS - tracks.length));
  const winnerIndex = Math.floor(Math.random() * SEGMENTS);
  const winner = tracks[winnerIndex];
  const disc = wheelOf(tracks);
  const hub = overlay.querySelector('.wheel-hub');
  const status = overlay.querySelector('.slot-status');
  const again = overlay.querySelector('.slot-again');
  const pointer = overlay.querySelector('.wheel-pointer');
  overlay.querySelector('.wheel-spin').replaceChildren(disc);
  hub.classList.remove('is-won');
  hub.replaceChildren(...hubOf(null));
  status.textContent = 'Ça tourne…';
  again.disabled = true;

  // Rotation qui amène la part gagnante sous le pointeur, après quelques tours complets.
  const start = angle % 360;
  const jitter = (Math.random() - 0.5) * STEP * LANDING_SPREAD;
  const landing = (((-winnerIndex * STEP + jitter - start) % 360) + 360) % 360;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const end = start + (reduced ? 0 : TURNS * 360) + landing;
  angle = end;
  const animation = disc.animate([{ transform: `rotate(${start}deg)` }, { transform: `rotate(${end}deg)` }], {
    duration: reduced ? SPIN_REDUCED_MS : SPIN_MS,
    easing: reduced ? 'ease-out' : SPIN_EASING,
    fill: 'forwards',
  });
  if (!reduced) followTicks(disc, pointer, animation);
  await animation.finished.catch(() => {});
  if (open !== overlay) return;

  disc.querySelectorAll('.wheel-slot')[winnerIndex]?.classList.add('is-won');
  hub.replaceChildren(...hubOf(winner));
  hub.classList.add('is-won');
  status.textContent = `Ça tombe sur ${winner.name}`;
  again.disabled = false;
  hapticSuccess();
  setTimeout(() => {
    if (open !== overlay) return;
    const rest = shuffled(pool.filter((track) => track.id !== winner.id)).slice(0, FOLLOW_UP);
    ctx.play([winner, ...rest], 0, SOURCE);
  }, PLAY_DELAY_MS);
}

export async function openJackpot(ctx) {
  if (open) return;
  let liked;
  try {
    liked = await fetchLikedTracks();
  } catch (error) {
    toast(error.message, 'error');
    return;
  }
  if (liked.length < 2) {
    toast('Il faut au moins deux titres likés pour lancer la roue.');
    return;
  }
  const again = h('button', { class: 'btn slot-again', type: 'button' }, 'Spin');
  const overlay = h('div', { class: 'slot', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Jackpot musical' },
    h('div', { class: 'slot-machine' },
      h('p', { class: 'slot-title' }, 'Jackpot musical'),
      h('div', { class: 'wheel' },
        h('div', { class: 'wheel-spin' }),
        h('div', { class: 'wheel-hub', 'aria-live': 'polite' }),
        h('i', { class: 'wheel-pointer', 'aria-hidden': 'true' })),
      h('p', { class: 'slot-status', 'aria-live': 'polite' }),
      h('div', { class: 'slot-actions' }, again, h('button', { class: 'btn btn-ghost slot-close', type: 'button' }, 'Fermer'))));
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay || event.target.closest('.slot-close')) close();
  });
  again.addEventListener('click', () => spin(overlay, liked, ctx));
  document.body.append(overlay);
  open = overlay;
  spin(overlay, liked, ctx);
}
