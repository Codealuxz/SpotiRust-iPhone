import { h, logo } from '../ui.js';
import { createFlowBackground } from '../lib/flow-bg.js';

// Même écran d'attente que SpotiRust bureau : coulée de couleurs et loader en trame.
const BOOT_LABEL = 'Chargement de SpotiRust';
const BOOT_FALLBACK_COLOR = '#c6f04a';
const BOOT_LOADER_DELAY_MS = 250;
const BOOT_HOLD_MS = 350;
const BOOT_LEAVE_MS = 420;
const BOOT_TIMEOUT_MS = 10000;
// Le fond ne reste que quelques secondes : en pleine définition, il pèserait pour rien.
const BOOT_PIXEL_RATIO = 0.75;
const BRAND_SIZE = 30;

export function showBoot() {
  const slot = h('div', { class: 'boot-loader' });
  const brand = h('div', { class: 'boot-brand' }, logo(BRAND_SIZE), h('span', {}, 'Spoti', h('b', {}, 'Rust')));
  const node = document.getElementById('boot') ?? h('div', { id: 'boot' });
  node.className = 'boot';
  node.setAttribute('role', 'status');
  node.setAttribute('aria-label', BOOT_LABEL);
  node.replaceChildren(createFlowBackground('login-flow', { maxPixelRatio: BOOT_PIXEL_RATIO }), slot, brand);
  if (!node.isConnected) document.body.append(node);
  let unmount = null;
  let closed = false;
  const loaderTimer = setTimeout(() => import('../lib/trame-loader.js').then(({ mountBootLoader }) => {
    if (closed) return;
    const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || BOOT_FALLBACK_COLOR;
    unmount = mountBootLoader(slot, accent);
    slot.classList.add('is-ready');
  }, (error) => console.warn('Démarrage : loader indisponible', error)), BOOT_LOADER_DELAY_MS);
  const close = () => {
    if (closed) return;
    closed = true;
    clearTimeout(loaderTimer);
    node.classList.add('is-leaving');
    setTimeout(() => {
      unmount?.();
      node.remove();
    }, BOOT_LEAVE_MS);
  };
  setTimeout(close, BOOT_TIMEOUT_MS);
  return () => setTimeout(close, BOOT_HOLD_MS);
}
