import { h, icon, cover, formatTime } from '../ui.js';
import { hapticTap } from '../lib/haptics.js';
import { rowSwipe } from './swipe.js';

const STAGGER_MS = 35;
const STAGGER_MAX = 14;
// Les longues listes arrivent par paquets : afficher 1 000 lignes d'un coup gelait l'app sur iPhone.
const FIRST_ROWS = 40;
const ROWS_PER_CHUNK = 80;
const CHUNK_MARGIN = '1200px';
const SKELETON_ROWS = 9;
const SKELETON_CARDS = 4;
const SVG_NS = 'http://www.w3.org/2000/svg';
// Cœur plein MingCute de la vignette « Titres likés » du bureau (thumbs.js), à 56 % de la vignette.
const LIKED_HEART = 'M12 4.338c.675-.496 1.353-.915 2.169-1.142c3.612-1.003 6.877 1.873 7.639 5.271c1.045 4.656-2.47 8.475-6.084 10.828C14.94 19.805 12.957 21 12 21s-2.94-1.195-3.724-1.705c-3.614-2.353-7.129-6.172-6.084-10.828c.762-3.398 4.027-6.274 7.639-5.271c.816.227 1.494.646 2.169 1.142';
const LIKED_ICON_RATIO = 0.56;
// Fond flou du bureau (dom.js blurredCover) : pochette réduite puis agrandie par paliers dans un petit canvas,
// bien moins coûteux qu'un filter: blur() CSS sur toute la largeur de l'écran.
const BLUR_SMALL = 24;
const BLUR_STEP = 64;
const BLUR_CANVAS = 192;
const BLUR_RADIUS = 14;
const BLUR_OVERSCAN = 1.35;

export function likedCover({ size, className = '' } = {}) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'liked-heart');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', LIKED_HEART);
  path.setAttribute('fill', 'currentColor');
  svg.append(path);
  if (size) svg.style.cssText = `width:${Math.round(size * LIKED_ICON_RATIO)}px;height:${Math.round(size * LIKED_ICON_RATIO)}px`;
  return h('div', { class: `cover is-liked ${className}`, style: size ? `width:${size}px;height:${size}px` : null }, svg);
}

const art = (image, { liked = false, ...options }) => (liked ? likedCover(options) : cover(image, options));

function scaleInto(source, side) {
  const canvas = document.createElement('canvas');
  canvas.width = side;
  canvas.height = side;
  const context = canvas.getContext('2d');
  context.imageSmoothingQuality = 'high';
  context.drawImage(source, 0, 0, side, side);
  return canvas;
}

export function blurredCover(url, { onReady, onError } = {}) {
  const canvas = document.createElement('canvas');
  canvas.width = BLUR_CANVAS;
  canvas.height = BLUR_CANVAS;
  const image = new Image();
  image.decoding = 'async';
  image.addEventListener('load', () => {
    const step = scaleInto(scaleInto(image, BLUR_SMALL), BLUR_STEP);
    const grow = canvas.getContext('2d');
    grow.imageSmoothingQuality = 'high';
    const side = BLUR_CANVAS * BLUR_OVERSCAN;
    const offset = (BLUR_CANVAS - side) / 2;
    // Avant Safari 18 le canvas ne floute pas : la couche floute alors en CSS, seule de la page.
    if ('filter' in grow) grow.filter = `blur(${BLUR_RADIUS}px)`;
    else canvas.classList.add('needs-blur');
    grow.drawImage(step, offset, offset, side, side);
    onReady?.();
  }, { once: true });
  image.addEventListener('error', () => onError?.(), { once: true });
  image.src = url;
  return canvas;
}

// Fond d'en-tête du bureau : la pochette floutée ; un aplat pour les titres likés, l'accent sur l'accueil sans titre en cours.
export function backdrop(url, { liked = false, accent = false } = {}) {
  if (liked) return h('div', { class: 'view-backdrop is-liked is-ready', 'aria-hidden': 'true' });
  if (!url) return accent ? h('div', { class: 'view-backdrop is-accent is-ready', 'aria-hidden': 'true' }) : null;
  const node = h('div', { class: 'view-backdrop', 'aria-hidden': 'true' });
  node.append(blurredCover(url, { onReady: () => node.classList.add('is-ready'), onError: () => node.remove() }));
  return node;
}

// Remplace un fond par un autre en fondu, comme l'accueil du bureau quand le titre en cours change.
export function swapBackdrop(holder, next) {
  for (const previous of [...holder.children]) {
    if (!previous.classList.contains('is-ready')) { previous.remove(); continue; }
    previous.addEventListener('transitionend', () => previous.remove(), { once: true });
    previous.classList.remove('is-ready');
  }
  holder.append(next);
}

export function stagger(el, index) {
  if (index > STAGGER_MAX) return el;
  el.classList.add('rise');
  el.style.animationDelay = `${Math.min(index, STAGGER_MAX) * STAGGER_MS}ms`;
  return el;
}

export function pageHeader(title, { onBack, aside } = {}) {
  return h('header', { class: 'page-head' },
    onBack ? h('button', { class: 'icon-btn page-back', 'aria-label': 'Retour', onclick: onBack }, icon('back')) : null,
    h('h1', { class: 'page-title' }, title),
    aside ?? null);
}

export function section(title, content, { aside } = {}) {
  return h('section', { class: 'section' },
    h('div', { class: 'section-head' }, h('h2', { class: 'section-title' }, title), aside ?? null),
    content);
}

// Appui long au doigt (ou clic droit) : ouvre le menu contextuel, comme le clic droit du bureau.
const LONG_PRESS_MS = 450;
const LONG_PRESS_SLOP_PX = 10;
export function longPress(el, onPress) {
  if (!onPress) return el;
  let timer = null;
  let start = null;
  let fired = false;
  const cancel = () => { clearTimeout(timer); timer = null; };
  el.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'mouse') return;
    fired = false;
    start = { x: event.clientX, y: event.clientY };
    cancel();
    timer = setTimeout(() => {
      fired = true;
      el.classList.remove('is-held');
      hapticTap('medium');
      onPress();
    }, LONG_PRESS_MS);
    el.classList.add('is-held');
  });
  el.addEventListener('pointermove', (event) => {
    if (timer && Math.hypot(event.clientX - start.x, event.clientY - start.y) > LONG_PRESS_SLOP_PX) { cancel(); el.classList.remove('is-held'); }
  });
  for (const type of ['pointerup', 'pointercancel', 'pointerleave']) el.addEventListener(type, () => { cancel(); el.classList.remove('is-held'); });
  el.addEventListener('click', (event) => {
    if (!fired) return;
    fired = false;
    event.preventDefault();
    event.stopPropagation();
  }, true);
  el.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    if (!fired) onPress();
  });
  return el;
}

export function shelf(items) {
  return h('div', { class: 'shelf' }, items);
}

export function card({ image, title, subtitle, round = false, liked = false, onclick, onmenu }, index = 0) {
  return stagger(longPress(h('button', { class: `card pressable ${round ? 'card-round' : ''}`, onclick },
    art(image, { round, liked, className: 'card-cover' }),
    h('span', { class: 'card-title' }, title),
    subtitle ? h('span', { class: 'card-sub' }, subtitle) : null), onmenu), index);
}

export function tile({ image, title, liked = false, onclick, onmenu }, index = 0) {
  return stagger(longPress(h('button', { class: 'tile pressable', onclick },
    art(image, { liked, className: 'tile-cover' }),
    h('span', { class: 'tile-title' }, title)), onmenu), index);
}

export function listRow({ image, title, subtitle, round = false, liked = false, onclick, onmenu, trailing }, index = 0) {
  return stagger(longPress(h('div', { class: 'row' },
    h('button', { class: 'row-main pressable', onclick },
      art(image, { round, liked, size: 52, className: 'row-cover' }),
      h('span', { class: 'row-text' }, h('span', { class: 'row-title' }, title), subtitle ? h('span', { class: 'row-sub' }, subtitle) : null)),
    trailing ?? null), onmenu), index);
}

// `swipe` : { right, left } de rowSwipe (glisser vers la droite / la gauche), voir swipeActions dans save.js.
export function trackRow(track, { onplay, onmenu, swipe = null, showCover = true, number = null }, index = 0) {
  const row = h('div', { class: 'row track-row', 'data-track': track.id },
    h('button', { class: 'row-main pressable', onclick: onplay },
      showCover ? cover(track.cover, { className: 'track-cover' }) : h('span', { class: 'track-number' }, number ?? ''),
      h('span', { class: 'row-text' },
        h('span', { class: 'row-title' }, track.name),
        h('span', { class: 'row-sub' }, track.explicit ? h('span', { class: 'explicit', 'aria-label': 'Explicite' }, 'E') : null, h('span', { class: 'row-sub-text' }, track.artists.join(', ')))),
      h('span', { class: 'track-time' }, formatTime(track.durationMs / 1000))),
    h('button', { class: 'icon-btn row-more', 'aria-label': `Actions pour ${track.name}`, onclick: onmenu }, icon('more', 20)));
  if (swipe) rowSwipe(row, swipe);
  return stagger(longPress(row, onmenu), index);
}

// Ajoute les éléments par paquets au fil du défilement, onChunk sert à repeindre l'état des lignes ajoutées.
export function progressive(container, items, make, { onChunk } = {}) {
  let next = Math.min(FIRST_ROWS, items.length);
  container.append(...items.slice(0, next).map(make));
  if (next >= items.length) return container;
  const sentinel = h('div', { class: 'list-sentinel', 'aria-hidden': 'true' });
  container.append(sentinel);
  const observer = new IntersectionObserver((entries) => {
    if (!entries.some((entry) => entry.isIntersecting)) return;
    const end = Math.min(next + ROWS_PER_CHUNK, items.length);
    sentinel.before(...items.slice(next, end).map((item, i) => make(item, next + i)));
    next = end;
    onChunk?.();
    if (next >= items.length) {
      observer.disconnect();
      sentinel.remove();
    }
  }, { rootMargin: CHUNK_MARGIN });
  observer.observe(sentinel);
  return container;
}

const bone = (className) => h('span', { class: `sk ${className}`, 'aria-hidden': 'true' });

export function skeletonRows(count = SKELETON_ROWS, { cover = true } = {}) {
  return h('div', { class: 'list sk-list', role: 'status', 'aria-label': 'Chargement…' }, Array.from({ length: count }, (_, i) => h('div', { class: 'sk-row', style: `--sk-i:${i}` },
    cover ? bone('sk-cover') : null,
    h('span', { class: 'sk-text' }, bone('sk-line sk-line-title'), bone('sk-line sk-line-sub')))));
}

export function skeletonHero({ round = false } = {}) {
  return h('div', { class: 'sk-hero', 'aria-hidden': 'true' }, bone(`sk-hero-cover ${round ? 'is-round' : ''}`), bone('sk-line sk-line-kind'), bone('sk-line sk-line-heading'), bone('sk-line sk-line-meta'));
}

export function skeletonShelves(count = 3) {
  return h('div', { class: 'sk-shelves', role: 'status', 'aria-label': 'Chargement…' }, Array.from({ length: count }, () => h('div', { class: 'sk-shelf' },
    bone('sk-line sk-line-section'),
    h('div', { class: 'shelf' }, Array.from({ length: SKELETON_CARDS }, (_, i) => h('div', { class: 'sk-card', style: `--sk-i:${i}` }, bone('sk-card-cover'), bone('sk-line sk-line-title')))))));
}

export function skeletonCollection({ round = false } = {}) {
  return h('div', { class: 'sk-collection', role: 'status', 'aria-label': 'Chargement…' }, skeletonHero({ round }), skeletonRows());
}

export function loading(label = 'Chargement…') {
  return h('div', { class: 'state-line' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), label);
}

export function emptyState(message, iconName = 'info') {
  return h('div', { class: 'state-line state-empty' }, icon(iconName, 20), message);
}

export function errorState(error, retry) {
  return h('div', { class: 'state-line state-error' }, icon('alert', 20), h('span', {}, error.message),
    retry ? h('button', { class: 'chip', onclick: retry }, 'Réessayer') : null);
}

export function greeting(date = new Date()) {
  const hour = date.getHours();
  if (hour < 5) return 'Bonne nuit';
  if (hour < 12) return 'Bonjour';
  if (hour < 18) return 'Bon après-midi';
  return 'Bonsoir';
}
