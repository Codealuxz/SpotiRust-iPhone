import { Haptics, ImpactStyle } from '@capacitor/haptics';
import { appleHapticsPlaying, initAppleHaptics } from './apple-haptics.js';

// Retour haptique du Taptic Engine, sur le modèle du bureau : une secousse au toucher d'un bouton, des crans en glissant un curseur.
const STORAGE_KEY = 'spotirust.haptics';
export const HAPTIC_STRENGTHS = [
  { id: 'light', label: 'Léger' },
  { id: 'medium', label: 'Normal' },
  { id: 'strong', label: 'Marqué' },
];
const IMPACT = { light: ImpactStyle.Light, medium: ImpactStyle.Medium, strong: ImpactStyle.Heavy };
export const MUSIC_DETAILS = [
  { id: 'full', label: 'Tout' },
  { id: 'beat', label: 'Rythme seul' },
];
export const MUSIC_DELAY = { min: 0, max: 400, neutral: 0, step: 10 };
const DEFAULTS = { enabled: true, sliders: true, strength: 'medium', music: false, musicDetail: 'full', musicDelay: MUSIC_DELAY.neutral };
const BEAT_IMPACT = { strong: ImpactStyle.Heavy, medium: ImpactStyle.Medium, light: ImpactStyle.Light };
// Les graves tenus arrivent toutes les 10 ms : une secousse légère tous les 60 ms donne une vibration continue sans saturer le moteur.
const BASS_GAP_MS = 60;
const PRESSABLE = 'button, [role="button"], [role="switch"], [role="tab"], [role="menuitem"], a[href]';
const SLIDER = '.scale, [role="slider"], input[type="range"]';
const MIN_GAP_MS = 40;
const SLIDER_STEP_PX = 14;

let prefs = null;
let lastPulse = 0;
let drag = null;
let started = false;
let musicPlayer = null;
let lastBass = 0;

function sanitize(raw) {
  const stored = raw && typeof raw === 'object' ? raw : {};
  return {
    enabled: typeof stored.enabled === 'boolean' ? stored.enabled : DEFAULTS.enabled,
    sliders: typeof stored.sliders === 'boolean' ? stored.sliders : DEFAULTS.sliders,
    strength: HAPTIC_STRENGTHS.some((entry) => entry.id === stored.strength) ? stored.strength : DEFAULTS.strength,
    music: typeof stored.music === 'boolean' ? stored.music : DEFAULTS.music,
    musicDetail: MUSIC_DETAILS.some((entry) => entry.id === stored.musicDetail) ? stored.musicDetail : DEFAULTS.musicDetail,
    musicDelay: Number.isFinite(stored.musicDelay) ? Math.min(MUSIC_DELAY.max, Math.max(MUSIC_DELAY.min, Math.round(stored.musicDelay))) : DEFAULTS.musicDelay,
  };
}

export function readHapticPrefs() {
  if (prefs) return prefs;
  try {
    prefs = sanitize(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null'));
  } catch {
    prefs = { ...DEFAULTS };
  }
  return prefs;
}

export function writeHapticPrefs(patch) {
  prefs = sanitize({ ...readHapticPrefs(), ...patch });
  localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  pushMusic();
  return prefs;
}

function pushMusic() {
  const current = readHapticPrefs();
  musicPlayer?.setMusicHaptics({ on: current.music, full: current.musicDetail === 'full' });
}

// La musique vibre même sans toucher l'écran : les coups ne passent pas par le délai minimal des boutons.
function onBeat({ detail }) {
  const current = readHapticPrefs();
  if (!current.music || document.hidden || appleHapticsPlaying()) return;
  if (detail.kind === 'bass') {
    const now = performance.now();
    if (now - lastBass < BASS_GAP_MS) return;
    lastBass = now;
  }
  const fire = () => Haptics.impact({ style: BEAT_IMPACT[detail.haptic] ?? ImpactStyle.Light }).catch(report);
  if (current.musicDelay) setTimeout(fire, current.musicDelay);
  else fire();
}

const report = (error) => console.warn('Retour haptique indisponible', error);

function impact(strength) {
  const now = performance.now();
  if (now - lastPulse < MIN_GAP_MS) return;
  lastPulse = now;
  Haptics.impact({ style: IMPACT[strength] }).catch(report);
}

function tick() {
  const now = performance.now();
  if (now - lastPulse < MIN_GAP_MS) return;
  lastPulse = now;
  Haptics.selectionChanged().catch(report);
}

export const previewHaptic = () => impact(readHapticPrefs().strength);

// Pour les gestes faits à la main (glisser pour changer de titre, fermer le lecteur) : même réglage que les boutons.
export function hapticTap(strength) {
  const current = readHapticPrefs();
  if (current.enabled) impact(strength ?? current.strength);
}

export function hapticSuccess() {
  if (readHapticPrefs().enabled) Haptics.notification({ type: 'SUCCESS' }).catch(report);
}

// Le clic plutôt que le contact : un doigt posé pour faire défiler une liste ne doit pas vibrer.
function onClick(event) {
  const current = readHapticPrefs();
  if (!current.enabled || event.target.closest?.(SLIDER)) return;
  const control = event.target.closest?.(PRESSABLE);
  if (control && control.getAttribute('aria-disabled') !== 'true' && !control.disabled) impact(current.strength);
}

function onPointerDown(event) {
  const current = readHapticPrefs();
  drag = current.enabled && current.sliders && event.target.closest?.(SLIDER) ? { x: event.clientX, y: event.clientY, moved: false } : null;
}

function onPointerMove(event) {
  if (!drag || Math.abs(event.clientX - drag.x) < SLIDER_STEP_PX) return;
  drag.x = event.clientX;
  drag.moved = true;
  tick();
}

function endDrag() {
  if (drag && !drag.moved) tick();
  drag = null;
}

export function initHaptics(player) {
  if (started) return;
  started = true;
  musicPlayer = player;
  player.addEventListener('beat', onBeat);
  initAppleHaptics(player).catch((error) => console.warn('Musique tactile', error));
  pushMusic();
  document.addEventListener('click', onClick, { capture: true, passive: true });
  document.addEventListener('pointerdown', onPointerDown, { capture: true, passive: true });
  document.addEventListener('pointermove', onPointerMove, { capture: true, passive: true });
  document.addEventListener('pointerup', endDrag, { capture: true, passive: true });
  document.addEventListener('pointercancel', () => { drag = null; }, { capture: true, passive: true });
}
