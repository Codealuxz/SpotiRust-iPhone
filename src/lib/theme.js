import { Preferences } from '@capacitor/preferences';
import { CapacitorHttp, Capacitor } from '@capacitor/core';

// Mêmes couleurs, mêmes calculs et mêmes clés que SpotiRust bureau (app/ui/js/theme.js, cover-theme.js, stage-prefs.js).
const THEME_KEY = 'spotirust.theme';
const LEGACY_THEME_KEY = 'ui.theme';
const STAGE_KEY = 'spotirust.stage';
const HEX = /^#[0-9a-f]{6}$/i;
const DARK_INK = '#14171a';
const LIGHT_INK = '#f4f6f1';
const INK_SWITCH = 0.45;
const LUMA = [0.2126, 0.7152, 0.0722];

export const ACCENTS = [
  { label: 'Vert acide', color: '#c6f04d' },
  { label: 'Corail', color: '#ff7a59' },
  { label: 'Moutarde', color: '#f2c14e' },
  { label: 'Bleu canard', color: '#4fb3bf' },
  { label: 'Ciel', color: '#7cc4ff' },
  { label: 'Rose', color: '#f0a6b8' },
  { label: 'Papier', color: '#eef1ea' },
];

export const BASES = [
  { id: 'nuit', label: 'Nuit', bg: '#0d0f11', panel: '#181b1f', raised: '#21252a', line: '#2c3137' },
  { id: 'encre', label: 'Encre', bg: '#0b0e14', panel: '#141926', raised: '#1c2333', line: '#283044' },
  { id: 'foret', label: 'Forêt', bg: '#0b100d', panel: '#141c17', raised: '#1c2620', line: '#28352d' },
  { id: 'braise', label: 'Braise', bg: '#110d0c', panel: '#1d1614', raised: '#281e1b', line: '#382b27' },
  { id: 'noir', label: 'Noir pur', bg: '#000000', panel: '#0f0f10', raised: '#191a1b', line: '#262729' },
];

export const CUSTOM_BASE = 'custom';
// Le texte reste clair : une couleur de fond libre est ramenée à cette luminance, seule sa teinte est gardée.
const CUSTOM_BG_LUMA = 0.03;
const CUSTOM_LIFTS = { bg: 0, panel: 0.05, raised: 0.09, line: 0.14 };
const CUSTOM_TINT_SHARE = 0.45;

const DEFAULT_THEME = { accent: ACCENTS[0].color, base: BASES[0].id, baseColor: null, fromCover: false };

let theme = { ...DEFAULT_THEME };
let coverColors = null;
const listeners = new Set();

const isBase = (id, baseColor) => BASES.some((base) => base.id === id) || (id === CUSTOM_BASE && Boolean(baseColor));
export const channelsOf = (hex) => [1, 3, 5].map((start) => parseInt(hex.slice(start, start + 2), 16) / 255);
const luminanceOf = (channels) => channels.reduce((sum, channel, index) => sum + channel * LUMA[index], 0);
const toHex = (channels) => `#${channels.map((channel) => Math.round(Math.min(Math.max(channel, 0), 1) * 255).toString(16).padStart(2, '0')).join('')}`;

function sanitizeTheme(stored) {
  const baseColor = HEX.test(stored?.baseColor ?? '') ? stored.baseColor.toLowerCase() : null;
  return {
    accent: HEX.test(stored?.accent ?? '') ? stored.accent.toLowerCase() : DEFAULT_THEME.accent,
    base: isBase(stored?.base, baseColor) ? stored.base : DEFAULT_THEME.base,
    baseColor,
    fromCover: stored?.fromCover === true,
  };
}

function customBase(color) {
  const channels = channelsOf(color);
  const luminance = luminanceOf(channels);
  const dark = channels.map((channel) => channel * (luminance > CUSTOM_BG_LUMA ? CUSTOM_BG_LUMA / luminance : 1));
  const peak = Math.max(...channels, 0.001);
  const shade = (lift) => toHex(dark.map((channel, index) => channel + lift * (1 - CUSTOM_TINT_SHARE + CUSTOM_TINT_SHARE * channels[index] / peak)));
  return { id: CUSTOM_BASE, label: 'Autre couleur', bg: shade(CUSTOM_LIFTS.bg), panel: shade(CUSTOM_LIFTS.panel), raised: shade(CUSTOM_LIFTS.raised), line: shade(CUSTOM_LIFTS.line) };
}

export const baseOf = (value) => (value.base === CUSTOM_BASE && value.baseColor ? customBase(value.baseColor) : BASES.find((base) => base.id === value.base) ?? BASES[0]);

export const readTheme = () => ({ ...theme });
export const coverColorsShown = () => Boolean(theme.fromCover && coverColors);

export function onThemeChange(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function applyTheme() {
  const shown = theme.fromCover && coverColors ? { ...theme, accent: coverColors.accent, base: CUSTOM_BASE, baseColor: coverColors.base } : theme;
  const base = baseOf(shown);
  const style = document.documentElement.style;
  style.setProperty('--accent', shown.accent);
  style.setProperty('--accent-ink', luminanceOf(channelsOf(shown.accent)) > INK_SWITCH ? DARK_INK : LIGHT_INK);
  for (const name of ['bg', 'panel', 'raised', 'line']) style.setProperty(`--${name}`, base[name]);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', base.bg);
  for (const listener of listeners) listener(readTheme());
}

async function loadJson(key) {
  const { value } = await Preferences.get({ key });
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch (error) {
    console.warn(`Réglage ${key} illisible`, error);
    return null;
  }
}

// Ancien format du mobile ({ accent, ambiance }) repris une seule fois.
export async function loadTheme() {
  let stored = await loadJson(THEME_KEY);
  if (!stored) {
    const legacy = await loadJson(LEGACY_THEME_KEY);
    if (legacy) stored = { accent: legacy.accent, base: legacy.ambiance };
  }
  theme = sanitizeTheme(stored);
  applyTheme();
}

export function writeTheme(patch) {
  const next = { ...theme, ...patch };
  if (!HEX.test(next.accent) || !isBase(next.base, HEX.test(next.baseColor ?? '') ? next.baseColor : null)) return readTheme();
  theme = sanitizeTheme(next);
  Preferences.set({ key: THEME_KEY, value: JSON.stringify(theme) }).catch((error) => console.warn('Thème non sauvegardé', error));
  applyTheme();
  return readTheme();
}

/* Couleurs tirées de la pochette en cours : une teinte vive pour l'accent, la teinte dominante pour le fond. */
const SAMPLE = 32;
const BUCKET_SHIFT = 5;
const MIN_BRIGHTNESS = 0.18;
const ACCENT_MIN_LIGHTNESS = 0.6;
const ACCENT_MAX_LIGHTNESS = 0.78;
const ACCENT_MIN_SATURATION = 0.45;
const CACHE_MAX = 60;
const PURE_WHITE = '#ffffff';
const GREY_FALLBACK = { accent: PURE_WHITE, base: '#20242a' };

const paletteCache = new Map();
let shownUrl = null;

function toHsl([r, g, b]) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const lightness = (max + min) / 2;
  const delta = max - min;
  if (delta === 0) return [0, 0, lightness];
  const saturation = delta / (1 - Math.abs(2 * lightness - 1));
  const hue = max === r ? ((g - b) / delta) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
  return [hue * 60, saturation, lightness];
}

function fromHsl([hue, saturation, lightness]) {
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const second = chroma * (1 - Math.abs(((hue / 60) % 2) - 1));
  const match = lightness - chroma / 2;
  const sector = Math.floor(((hue % 360) + 360) % 360 / 60);
  const [r, g, b] = [[chroma, second, 0], [second, chroma, 0], [0, chroma, second], [0, second, chroma], [second, 0, chroma], [chroma, 0, second]][sector];
  return [r + match, g + match, b + match];
}

// fetch plutôt qu'une <img crossorigin> : WebKit peut resservir la pochette déjà affichée sans en-têtes CORS,
// ce qui bloque la lecture des pixels. i.scdn.co répond « Access-Control-Allow-Origin: * ».
async function coverBlob(url) {
  try {
    const response = await fetch(url, { mode: 'cors', cache: 'force-cache' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.blob();
  } catch (error) {
    if (!Capacitor.isNativePlatform()) throw error;
    const reply = await CapacitorHttp.get({ url, responseType: 'blob' });
    if (reply.status !== 200 || typeof reply.data !== 'string') throw new Error(`HTTP ${reply.status}`);
    const bytes = Uint8Array.from(atob(reply.data), (char) => char.charCodeAt(0));
    return new Blob([bytes], { type: 'image/jpeg' });
  }
}

async function readPixels(url) {
  const bitmap = await createImageBitmap(await coverBlob(url));
  const canvas = document.createElement('canvas');
  canvas.width = SAMPLE;
  canvas.height = SAMPLE;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(bitmap, 0, 0, SAMPLE, SAMPLE);
  bitmap.close?.();
  return context.getImageData(0, 0, SAMPLE, SAMPLE).data;
}

function paletteOf(data) {
  const buckets = new Map();
  for (let offset = 0; offset < data.length; offset += 4) {
    const key = ((data[offset] >> BUCKET_SHIFT) << 10) | ((data[offset + 1] >> BUCKET_SHIFT) << 5) | (data[offset + 2] >> BUCKET_SHIFT);
    const bucket = buckets.get(key) ?? { r: 0, g: 0, b: 0, count: 0 };
    bucket.r += data[offset];
    bucket.g += data[offset + 1];
    bucket.b += data[offset + 2];
    bucket.count += 1;
    buckets.set(key, bucket);
  }
  const colors = [...buckets.values()].map((bucket) => {
    const channels = [bucket.r, bucket.g, bucket.b].map((sum) => sum / bucket.count / 255);
    const max = Math.max(...channels);
    const saturation = max ? (max - Math.min(...channels)) / max : 0;
    return { channels, count: bucket.count, max, saturation };
  });
  const lit = colors.filter((color) => color.max >= MIN_BRIGHTNESS);
  if (lit.length === 0) return GREY_FALLBACK;
  const dominant = lit.reduce((best, color) => (color.count > best.count ? color : best));
  const vivid = lit.reduce((best, color) => (color.count * color.saturation ** 2 > best.count * best.saturation ** 2 ? color : best));
  if (vivid.saturation < 0.12) return { accent: PURE_WHITE, base: toHex(dominant.channels) };
  const [hue, saturation, lightness] = toHsl(vivid.channels);
  const accent = fromHsl([hue, Math.max(saturation, ACCENT_MIN_SATURATION), Math.min(Math.max(lightness, ACCENT_MIN_LIGHTNESS), ACCENT_MAX_LIGHTNESS)]);
  return { accent: toHex(accent), base: toHex(dominant.channels) };
}

function setCoverColors(colors) {
  coverColors = colors && HEX.test(colors.accent) && HEX.test(colors.base) ? colors : null;
  if (theme.fromCover) applyTheme();
}

async function followCover(url) {
  if (!url || url === shownUrl) return;
  shownUrl = url;
  try {
    if (!paletteCache.has(url)) {
      if (paletteCache.size >= CACHE_MAX) paletteCache.delete(paletteCache.keys().next().value);
      paletteCache.set(url, paletteOf(await readPixels(url)));
    }
    if (shownUrl === url) setCoverColors(paletteCache.get(url));
  } catch (error) {
    paletteCache.delete(url);
    if (shownUrl === url) shownUrl = null;
    console.warn('Couleurs de la pochette indisponibles', error);
  }
}

// Suit le titre affiché, qu'il joue ici ou sur un autre appareil (Spotify Connect).
export function initCoverTheme(player, connect) {
  player.addEventListener('track', ({ detail }) => { if (!connect.remote) followCover(detail?.track?.cover ?? null); });
  connect.addEventListener('change', () => followCover(connect.nowTrack?.cover ?? null));
}

/* Réglages du lecteur plein écran (fond et paroles), gardés sur cet appareil comme au bureau. */
export const BACKDROP_COVER = 'cover';
export const BACKDROPS = [
  { id: BACKDROP_COVER, label: 'Pochette floue' },
  { id: 'plain', label: 'Uni' },
];
export const TEXT_SIZES = [
  { id: 'small', label: 'Petit', scale: 0.82 },
  { id: 'normal', label: 'Normal', scale: 1 },
  { id: 'large', label: 'Grand', scale: 1.2 },
];
export const DIM_RANGE = { min: 0.3, max: 0.9, neutral: 0.6, step: 0.05 };
const STAGE_DEFAULTS = { backdrop: BACKDROP_COVER, dim: DIM_RANGE.neutral, textSize: 'normal' };

let stage = { ...STAGE_DEFAULTS };
// Les clés du bureau sans équivalent ici (pulsation, plein écran de la fenêtre) sont gardées telles quelles.
let stageExtra = {};

const oneOf = (value, list, fallback) => (list.some((entry) => entry.id === value) ? value : fallback);

function sanitizeStage(raw) {
  const stored = raw && typeof raw === 'object' ? raw : {};
  return {
    backdrop: oneOf(stored.backdrop, BACKDROPS, STAGE_DEFAULTS.backdrop),
    dim: Number.isFinite(stored.dim) ? Math.min(DIM_RANGE.max, Math.max(DIM_RANGE.min, stored.dim)) : STAGE_DEFAULTS.dim,
    textSize: oneOf(stored.textSize, TEXT_SIZES, STAGE_DEFAULTS.textSize),
  };
}

function applyStage() {
  const root = document.documentElement;
  root.dataset.npBackdrop = stage.backdrop;
  root.style.setProperty('--stage-dim', String(stage.dim));
  root.style.setProperty('--stage-text', String(TEXT_SIZES.find((size) => size.id === stage.textSize).scale));
}

export const readStage = () => ({ ...stage });

export async function loadStage() {
  const stored = await loadJson(STAGE_KEY);
  stageExtra = stored && typeof stored === 'object' ? stored : {};
  stage = sanitizeStage(stored);
  applyStage();
}

export function writeStage(patch) {
  stage = sanitizeStage({ ...stage, ...patch });
  Preferences.set({ key: STAGE_KEY, value: JSON.stringify({ ...stageExtra, ...stage }) }).catch((error) => console.warn('Réglages du lecteur non sauvegardés', error));
  applyStage();
  return readStage();
}

export const resetStage = () => writeStage(STAGE_DEFAULTS);
