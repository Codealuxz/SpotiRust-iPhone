import { h, icon } from '../ui.js';
import { hapticTap } from '../lib/haptics.js';

// Glisser horizontal pour changer de titre (lecteur plein écran et mini-lecteur).
// L'axe n'est décidé qu'après quelques pixels : un geste vertical est laissé au défilement et à la fermeture du lecteur.
const SLOP_PX = 10;
const COMMIT_RATIO = 0.28;
const COMMIT_MIN_PX = 70;
const FLING_VELOCITY = 0.5;
const TILT_DEG_PER_PX = 0.02;
const FADE_DISTANCE_PX = 420;
const FADE_MAX = 0.45;
const OUT_MS = 170;
const IN_MS = 300;
const BACK_MS = 260;
const ENTRY_RATIO = 0.5;
const EASE = 'cubic-bezier(.22, 1, .36, 1)';

const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

const dragFrame = (dx) => ({ transform: `translateX(${dx}px) rotate(${dx * TILT_DEG_PER_PX}deg)`, opacity: 1 - Math.min(Math.abs(dx) / FADE_DISTANCE_PX, FADE_MAX) });

export function trackSwipe(zone, { visual = zone, onNext, onPrevious, enabled = () => true }) {
  let gesture = null;
  let suppressClick = false;

  function paint(dx) {
    const frame = dragFrame(dx);
    visual.style.transform = frame.transform;
    visual.style.opacity = String(frame.opacity);
  }

  function release(dx) {
    visual.style.transform = '';
    visual.style.opacity = '';
    if (reducedMotion.matches || !dx) return;
    visual.animate([dragFrame(dx), { transform: 'none', opacity: 1 }], { duration: BACK_MS, easing: EASE });
  }

  async function commit(dx, direction) {
    const run = direction > 0 ? onNext : onPrevious;
    hapticTap();
    visual.style.transform = '';
    visual.style.opacity = '';
    if (reducedMotion.matches) {
      run();
      return;
    }
    const width = visual.getBoundingClientRect().width || zone.clientWidth;
    const out = visual.animate([dragFrame(dx), { transform: `translateX(${-direction * width}px)`, opacity: 0 }], { duration: OUT_MS, easing: 'ease-in', fill: 'forwards' });
    await out.finished.catch(() => {});
    run();
    out.cancel();
    visual.animate([{ transform: `translateX(${direction * width * ENTRY_RATIO}px)`, opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: IN_MS, easing: EASE });
  }

  zone.addEventListener('pointerdown', (event) => {
    if (gesture || event.button > 0 || !enabled()) return;
    gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, t: performance.now(), dx: 0, axis: null };
    suppressClick = false;
  });

  zone.addEventListener('pointermove', (event) => {
    if (!gesture || event.pointerId !== gesture.id) return;
    const dx = event.clientX - gesture.x;
    const dy = event.clientY - gesture.y;
    if (!gesture.axis) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < SLOP_PX) return;
      if (Math.abs(dy) >= Math.abs(dx)) {
        gesture = null;
        return;
      }
      gesture.axis = 'x';
      zone.setPointerCapture(event.pointerId);
      visual.classList.add('is-swiping');
    }
    gesture.dx = dx;
    paint(dx);
  });

  const end = (event) => {
    if (!gesture || event.pointerId !== gesture.id) return;
    const { dx, axis, t } = gesture;
    gesture = null;
    if (!axis) return;
    suppressClick = true;
    visual.classList.remove('is-swiping');
    const width = zone.getBoundingClientRect().width;
    const velocity = Math.abs(dx) / Math.max(1, performance.now() - t);
    const far = Math.abs(dx) > Math.max(COMMIT_MIN_PX, width * COMMIT_RATIO);
    const flung = velocity > FLING_VELOCITY && Math.abs(dx) > SLOP_PX * 2;
    if (event.type === 'pointercancel' || !(far || flung)) {
      release(dx);
      return;
    }
    commit(dx, dx < 0 ? 1 : -1);
  };
  zone.addEventListener('pointerup', end);
  zone.addEventListener('pointercancel', end);

  // Le doigt levé après un glisser ne doit ni ouvrir le lecteur ni presser un bouton.
  // Écouté sur window en capture : passe avant tout clic posé sur la zone elle-même.
  window.addEventListener('click', (event) => {
    if (!suppressClick || !zone.contains(event.target)) return;
    suppressClick = false;
    event.stopPropagation();
    event.preventDefault();
  }, true);
}

// Glisser une ligne de titre, comme Spotify iOS : la ligne suit le doigt et découvre l'action derrière elle.
// `right` / `left` : { icon, label, run } ou fonction qui les renvoie, lue au début du geste (l'action peut dépendre de l'état).
const ROW_SLOP_PX = 12;
const ROW_COMMIT_PX = 72;
const ROW_RESIST = 0.35;
const ROW_MAX_RATIO = 0.6;
// Le bord gauche appartient au retour arrière par glissé (edgeSwipeBack, EDGE_PX = 32 dans main.js).
const EDGE_GUARD_PX = 32;
const ROW_BACK_MS = 240;
// Au-delà, le doigt immobile a déjà ouvert le menu de l'appui long (450 ms) : plus de glisser.
const ROW_HOLD_MS = 400;

function rowOffset(dx, width) {
  const distance = Math.abs(dx);
  const eased = distance <= ROW_COMMIT_PX ? distance : ROW_COMMIT_PX + (distance - ROW_COMMIT_PX) * ROW_RESIST;
  return Math.sign(dx) * Math.min(eased, width * ROW_MAX_RATIO);
}

const clipFor = (offset, side) => (side === 'right'
  ? `inset(0 calc(100% - ${Math.max(0, offset)}px) 0 0)`
  : `inset(0 0 0 calc(100% - ${Math.max(0, -offset)}px))`);

export function rowSwipe(row, { right, left }) {
  const layer = h('div', { class: 'swipe-layer', 'aria-hidden': 'true' });
  row.prepend(layer);
  const movers = () => [...row.children].filter((child) => child !== layer);
  let gesture = null;
  let suppressClick = false;

  const resolve = (action) => (typeof action === 'function' ? action() : action);

  function paint(offset) {
    const side = offset >= 0 ? 'right' : 'left';
    const action = gesture.actions[side];
    if (layer.dataset.side !== side) {
      layer.dataset.side = side;
      layer.classList.toggle('is-danger', action?.tone === 'danger');
      layer.replaceChildren(action ? icon(action.icon, 22) : '');
    }
    const armed = Boolean(action) && Math.abs(offset) >= ROW_COMMIT_PX;
    if (armed !== gesture.armed) {
      gesture.armed = armed;
      layer.classList.toggle('is-armed', armed);
      // Icône d'état (plus → coche, ou l'inverse) : elle bascule au seuil, avec un petit pivot.
      if (action?.armedIcon) {
        const next = icon(armed ? action.armedIcon : action.icon, 22);
        next.classList.add('swipe-flip');
        layer.replaceChildren(next);
      }
      if (armed) hapticTap('light');
    }
    const shown = action ? offset : offset * ROW_RESIST;
    layer.style.clipPath = clipFor(shown, side);
    layer.style.setProperty('--swipe-progress', String(Math.min(1, Math.abs(shown) / ROW_COMMIT_PX)));
    for (const child of movers()) child.style.transform = `translateX(${shown}px)`;
    gesture.shown = shown;
  }

  function settle(shown) {
    const side = layer.dataset.side;
    const children = movers();
    const clear = () => {
      for (const child of children) child.style.transform = '';
      layer.style.clipPath = '';
      layer.classList.remove('is-armed', 'is-danger');
      delete layer.dataset.side;
      row.classList.remove('is-swiping');
    };
    if (reducedMotion.matches || !shown) {
      clear();
      return;
    }
    const options = { duration: ROW_BACK_MS, easing: EASE };
    const anims = children.map((child) => child.animate([{ transform: `translateX(${shown}px)` }, { transform: 'none' }], options));
    anims.push(layer.animate([{ clipPath: clipFor(shown, side) }, { clipPath: clipFor(0, side) }], options));
    clear();
    row.classList.add('is-settling');
    Promise.all(anims.map((anim) => anim.finished)).catch(() => {}).finally(() => row.classList.remove('is-settling'));
  }

  row.addEventListener('pointerdown', (event) => {
    suppressClick = false;
    if (gesture || event.button > 0 || event.clientX < EDGE_GUARD_PX) return;
    gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, t: performance.now(), axis: null, armed: false, shown: 0, actions: null };
  });

  row.addEventListener('pointermove', (event) => {
    if (!gesture || event.pointerId !== gesture.id) return;
    const dx = event.clientX - gesture.x;
    const dy = event.clientY - gesture.y;
    if (!gesture.axis) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < ROW_SLOP_PX) return;
      if (Math.abs(dy) >= Math.abs(dx) || performance.now() - gesture.t > ROW_HOLD_MS) {
        gesture = null;
        return;
      }
      gesture.axis = 'x';
      gesture.actions = { right: resolve(right), left: resolve(left) };
      row.setPointerCapture(event.pointerId);
      row.classList.add('is-swiping');
    }
    paint(rowOffset(dx, row.clientWidth));
  });

  // Une fois l'axe horizontal choisi, la page ne doit plus défiler sous le doigt.
  row.addEventListener('touchmove', (event) => {
    if (gesture?.axis === 'x' && event.cancelable) event.preventDefault();
  }, { passive: false });

  const end = (event) => {
    if (!gesture || event.pointerId !== gesture.id) return;
    const { axis, armed, shown, actions } = gesture;
    gesture = null;
    if (!axis) return;
    suppressClick = true;
    settle(shown);
    if (event.type === 'pointercancel' || !armed) return;
    const action = shown > 0 ? actions.right : actions.left;
    action?.run();
  };
  row.addEventListener('pointerup', end);
  row.addEventListener('pointercancel', end);

  // Le doigt levé après un glisser ne doit ni lancer le titre ni ouvrir le menu.
  row.addEventListener('click', (event) => {
    if (!suppressClick) return;
    suppressClick = false;
    event.stopPropagation();
    event.preventDefault();
  }, true);
  return row;
}
