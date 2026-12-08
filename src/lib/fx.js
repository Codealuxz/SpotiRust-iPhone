// Mêmes bornes, préréglages, mix et égaliseur que SpotiRust bureau (app/ui/js/fx.js), pour que la synchro de compte reste cohérente.
export const RANGES = {
  rate: { min: 0.75, max: 1.5, neutral: 1, step: 0.01 },
  bass: { min: 0, max: 15, neutral: 0, step: 0.5 },
  reverb: { min: 0, max: 1, neutral: 0, step: 0.01 },
  reverbSize: { min: 0.5, max: 6, neutral: 2.5, step: 0.1 },
  echo: { min: 0, max: 1, neutral: 0, step: 0.01 },
  echoTime: { min: 0.08, max: 0.8, neutral: 0.3, step: 0.01 },
  pan8d: { min: 0, max: 1, neutral: 0, step: 0.01 },
  pan8dPeriod: { min: 3, max: 20, neutral: 9, step: 0.5 },
  lowpass: { min: 0, max: 1, neutral: 0, step: 0.01 },
  punch: { min: 0, max: 1, neutral: 0, step: 0.01 },
  karaoke: { min: 0, max: 1, neutral: 0, step: 0.01 },
  lofi: { min: 0, max: 1, neutral: 0, step: 0.01 },
  width: { min: -1, max: 1, neutral: 0, step: 0.01 },
  vinyl: { min: 0, max: 1, neutral: 0, step: 0.01 },
  balance: { min: -1, max: 1, neutral: 0, step: 0.01 },
};
export const GAIN = { min: -12, max: 12, neutral: 0, step: 0.5 };

export const SHARED_KEYS = ['rate', 'preservePitch', 'bass', 'reverb', 'reverbSize', 'echo', 'echoTime', 'pan8d', 'pan8dPeriod', 'lowpass', 'punch', 'karaoke', 'lofi', 'width', 'vinyl'];
export const EFFECT_KEYS = SHARED_KEYS.filter((key) => key !== 'preservePitch');

export const BAND_COUNTS = [4, 8, 12];
const BAND_LAYOUTS = {
  4: [80, 400, 2000, 10000],
  8: [60, 150, 400, 1000, 2400, 6000, 12000, 16000],
  12: [30, 60, 120, 250, 500, 1000, 2000, 4000, 6000, 8000, 12000, 16000],
};
const DEFAULT_BAND_COUNT = 8;

export const NORMALIZE_LEVELS = [
  { id: 'off', label: 'Désactivée', strength: 0 },
  { id: 'low', label: 'Faible', strength: 0.33 },
  { id: 'medium', label: 'Moyenne', strength: 0.66 },
  { id: 'high', label: 'Forte', strength: 1 },
];
// Le bureau n'applique la normalisation qu'une fois son moteur audio allumé, éteint par défaut : on part donc coupé.
const DEFAULT_NORMALIZE = 'off';
// La réverbération du moteur est dix fois trop forte à pleine course : le curseur n'en envoie qu'un dixième, comme au bureau.
const REVERB_SCALE = 0.1;

export const EQ_PRESETS = [
  { id: 'flat', name: 'Plat', curve: [] },
  { id: 'bass', name: 'Graves', curve: [[30, 7], [60, 6], [120, 4], [250, 1.5], [500, 0], [16000, 0]] },
  { id: 'treble', name: 'Aigus', curve: [[30, 0], [2000, 0], [4000, 2], [8000, 4.5], [16000, 6]] },
  { id: 'vocal', name: 'Voix', curve: [[30, -3], [120, -2], [500, 1.5], [1000, 3.5], [3000, 4], [6000, 1.5], [16000, -1]] },
  { id: 'v', name: 'En V', curve: [[30, 6], [120, 3.5], [500, -1], [1000, -2.5], [3000, -1], [8000, 3.5], [16000, 6]] },
  { id: 'rock', name: 'Rock', curve: [[30, 4], [120, 2.5], [500, -1.5], [1000, -0.5], [3000, 2], [8000, 3.5], [16000, 4]] },
  { id: 'electro', name: 'Électro', curve: [[30, 6], [60, 5], [250, 0], [1000, -1], [4000, 2], [16000, 4.5]] },
];

const WARM_EQ = [[30, 2], [120, 2.5], [500, 0.5], [2000, -1], [6000, -2.5], [16000, -4]];
const BRIGHT_EQ = [[30, 0], [500, -1], [2000, 1], [6000, 3], [16000, 4]];
const MUFFLED_EQ = [[30, 3], [250, 2], [1000, -3], [4000, -8], [16000, -12]];

export const PRESETS = [
  { id: 'normal', name: 'Normal', values: {} },
  { id: 'slowed', name: 'Slowed + Reverb', values: { rate: 0.85, preservePitch: false, reverb: 0.38, reverbSize: 3.8, bass: 4, lowpass: 0.15 } },
  { id: 'spedup', name: 'Sped up', values: { rate: 1.2, preservePitch: false, punch: 0.35, width: 0.2 }, eq: BRIGHT_EQ },
  { id: 'nightcore', name: 'Nightcore', values: { rate: 1.3, preservePitch: false, punch: 0.3, width: 0.35, reverb: 0.08, reverbSize: 1.4 }, eq: [[30, 2], [120, 1.5], [1000, 0], [4000, 2.5], [16000, 3.5]] },
  { id: 'bass', name: 'Bass boosté', values: { bass: 8, punch: 0.45 }, eq: [[30, 4], [60, 3.5], [120, 1.5], [250, -1], [500, -1.5], [2000, 0], [16000, 1]] },
  { id: 'club', name: 'Club', values: { punch: 0.75, bass: 4, width: 0.35, reverb: 0.07, reverbSize: 1.5 }, eq: [[30, 5], [120, 3], [500, -1.5], [1000, -2], [3000, -0.5], [8000, 3], [16000, 4.5]] },
  { id: 'lofi', name: 'Lo-fi chill', values: { rate: 0.92, preservePitch: false, lofi: 0.3, vinyl: 0.45, lowpass: 0.3, reverb: 0.16, reverbSize: 2.6, width: -0.2 }, eq: WARM_EQ },
  { id: 'vinyl', name: 'Vieux vinyle', values: { vinyl: 0.65, lowpass: 0.12, width: -0.3 }, eq: WARM_EQ },
  { id: 'concert', name: 'En concert', values: { reverb: 0.42, reverbSize: 4.2, width: 0.5, echo: 0.05, echoTime: 0.09, punch: 0.25 }, eq: [[30, 2], [250, 0], [2000, 1], [8000, 1.5], [16000, 0]] },
  { id: 'nextdoor', name: 'Soirée d’à côté', values: { lowpass: 0.72, bass: 6, reverb: 0.25, reverbSize: 2.2, width: -0.6 }, eq: MUFFLED_EQ },
  { id: 'underwater', name: 'Sous l’eau', values: { rate: 0.95, preservePitch: false, lowpass: 0.88, reverb: 0.32, reverbSize: 3.2, bass: 3, pan8d: 0.25, pan8dPeriod: 14 }, eq: MUFFLED_EQ },
  { id: '8d', name: '8D', values: { pan8d: 0.9, pan8dPeriod: 8, reverb: 0.18, reverbSize: 2.8, width: 0.2 } },
  { id: 'karaoke', name: 'Karaoké', values: { karaoke: 1, reverb: 0.12, reverbSize: 2 } },
  { id: 'gameboy', name: '8-bit', values: { lofi: 0.8, width: -0.5, punch: 0.2 }, eq: [[30, -4], [250, 0], [1000, 3], [4000, 2], [16000, -3]] },
  { id: 'radio', name: 'Vieille radio', values: { lowpass: 0.5, width: -1, lofi: 0.15, echo: 0.06, echoTime: 0.11 }, eq: [[30, -12], [250, -5], [1000, 4], [3000, 3.5], [5000, -5], [16000, -12]] },
];

const MIXES_KEY = 'spotirust.mixes';
const EQ_PRESETS_KEY = 'spotirust.eq-presets';
const NAME_LIMIT = 32;
const MIX_LIMIT = 24;
const EQ_PRESET_LIMIT = 12;
const CURVE_POINTS_MAX = 32;

const zeros = (count) => new Array(count).fill(0);
const clamp = (value, range) => (Number.isFinite(value) ? Math.min(range.max, Math.max(range.min, value)) : range.neutral);
const snap = (value, step) => Math.round(value / step) * step;

export function neutralEffects() {
  return { ...Object.fromEntries(EFFECT_KEYS.map((key) => [key, RANGES[key].neutral])), preservePitch: false };
}

export function neutralSettings() {
  return {
    ...neutralEffects(),
    mono: false,
    balance: RANGES.balance.neutral,
    normalize: DEFAULT_NORMALIZE,
    bandCount: DEFAULT_BAND_COUNT,
    gains: Object.fromEntries(BAND_COUNTS.map((count) => [count, zeros(count)])),
  };
}

export const bandFrequencies = (count) => BAND_LAYOUTS[count].slice();
export const activeGains = (settings) => settings.gains[settings.bandCount];

function curveGain(curve, frequency) {
  if (!curve?.length) return 0;
  if (frequency <= curve[0][0]) return curve[0][1];
  for (let i = 1; i < curve.length; i++) {
    const [f0, g0] = curve[i - 1];
    const [f1, g1] = curve[i];
    if (frequency > f1) continue;
    return g0 + (g1 - g0) * (Math.log2(frequency / f0) / Math.log2(f1 / f0));
  }
  return curve.at(-1)[1];
}

// Une courbe vaut pour n'importe quel nombre de bandes : on la rejoue sur la disposition demandée.
export function curveGains(curve, count = DEFAULT_BAND_COUNT) {
  return BAND_LAYOUTS[count].map((frequency) => clamp(snap(curveGain(curve, frequency), GAIN.step), GAIN));
}

export function currentCurve(settings) {
  const gains = activeGains(settings);
  if (gains.every((gain) => gain === 0)) return [];
  return BAND_LAYOUTS[settings.bandCount].map((frequency, i) => [frequency, gains[i]]);
}

export function withCurve(settings, curve) {
  return { ...settings, gains: { ...settings.gains, [settings.bandCount]: curveGains(curve, settings.bandCount) } };
}

function cleanCurve(raw) {
  if (!Array.isArray(raw)) return null;
  return raw
    .filter((point) => Array.isArray(point) && Number.isFinite(Number(point[0])) && Number.isFinite(Number(point[1])))
    .map(([frequency, gain]) => [Math.min(20000, Math.max(20, Number(frequency))), clamp(Number(gain), GAIN)])
    .sort((a, b) => a[0] - b[0])
    .slice(0, CURVE_POINTS_MAX);
}

let lastSettings = neutralSettings();

export function sanitizeSettings(raw) {
  const settings = neutralSettings();
  if (raw && typeof raw === 'object') {
    for (const key of [...EFFECT_KEYS, 'balance']) if (key in raw) settings[key] = clamp(Number(raw[key]), RANGES[key]);
    if (typeof raw.preservePitch === 'boolean') settings.preservePitch = raw.preservePitch;
    if (typeof raw.mono === 'boolean') settings.mono = raw.mono;
    if (NORMALIZE_LEVELS.some((level) => level.id === raw.normalize)) settings.normalize = raw.normalize;
    if (BAND_COUNTS.includes(raw.bandCount)) settings.bandCount = raw.bandCount;
    // Avant les 4, 8 ou 12 bandes, l'app gardait seulement un tableau de 8 gains.
    const stored = raw.gains ?? (Array.isArray(raw.eq) ? { 8: raw.eq } : null);
    for (const count of BAND_COUNTS) {
      const gains = stored?.[count];
      if (Array.isArray(gains) && gains.length === count) settings.gains[count] = gains.map((gain) => clamp(Number(gain), GAIN));
    }
  }
  lastSettings = settings;
  return settings;
}

// Sans réglages de départ, on part des derniers connus : un mix ne touche ni au mono, ni à la balance, ni aux autres dispositions de bandes.
export function presetSettings(preset, base = lastSettings) {
  return withCurve({ ...base, ...neutralEffects(), ...preset.values }, preset.eq ?? []);
}

export function matchesPreset(settings, preset) {
  const values = preset.values ?? {};
  return settings.preservePitch === (values.preservePitch ?? false)
    && EFFECT_KEYS.every((key) => Math.abs(settings[key] - (values[key] ?? RANGES[key].neutral)) < 1e-6);
}

export function effectValues(settings) {
  const values = {};
  for (const key of EFFECT_KEYS) {
    const value = clamp(Number(settings?.[key] ?? RANGES[key].neutral), RANGES[key]);
    if (value !== RANGES[key].neutral) values[key] = value;
  }
  if (settings?.preservePitch === true) values.preservePitch = true;
  return values;
}

function readList(key, map) {
  try {
    const raw = JSON.parse(localStorage.getItem(key));
    return Array.isArray(raw) ? raw.filter((entry) => entry && typeof entry.id === 'string' && typeof entry.name === 'string').map(map) : [];
  } catch (error) {
    console.warn(`Liste ${key} illisible`, error);
    return [];
  }
}

const mixes = readList(MIXES_KEY, (mix) => ({ id: mix.id, name: mix.name.slice(0, NAME_LIMIT), values: effectValues(mix.values), eq: cleanCurve(mix.eq) ?? undefined })).slice(0, MIX_LIMIT);
const eqPresets = readList(EQ_PRESETS_KEY, (preset) => ({ id: preset.id, name: preset.name.slice(0, NAME_LIMIT), curve: cleanCurve(preset.curve) ?? [] })).slice(0, EQ_PRESET_LIMIT);

const storeMixes = () => localStorage.setItem(MIXES_KEY, JSON.stringify(mixes));
const storeEqPresets = () => localStorage.setItem(EQ_PRESETS_KEY, JSON.stringify(eqPresets));
const cleanName = (name) => String(name ?? '').trim().slice(0, NAME_LIMIT);

export const listMixes = () => mixes.map((mix) => ({ ...mix, values: { ...mix.values } }));
export const canSaveMix = () => mixes.length < MIX_LIMIT;

export function saveMix(name, settings) {
  const clean = cleanName(name);
  if (!clean || !canSaveMix()) return null;
  const mix = { id: crypto.randomUUID(), name: clean, values: effectValues(settings), eq: currentCurve(settings) };
  mixes.push(mix);
  storeMixes();
  return mix;
}

export function overwriteMix(id, settings) {
  const mix = mixes.find((entry) => entry.id === id);
  if (!mix) return;
  mix.values = effectValues(settings);
  mix.eq = currentCurve(settings);
  storeMixes();
}

export function removeMix(id) {
  const index = mixes.findIndex((entry) => entry.id === id);
  if (index < 0) return;
  mixes.splice(index, 1);
  storeMixes();
}

// Un mix enregistré avant l'égaliseur garde la courbe en cours.
export function mixSettings(mix, base = lastSettings) {
  const next = { ...base, ...neutralEffects(), ...mix.values };
  return mix.eq ? withCurve(next, mix.eq) : next;
}

export const listEqPresets = () => eqPresets.map((preset) => ({ ...preset }));
export const canSaveEqPreset = () => eqPresets.length < EQ_PRESET_LIMIT;

export function saveEqPreset(name, settings) {
  const clean = cleanName(name);
  if (!clean || !canSaveEqPreset()) return null;
  const preset = { id: crypto.randomUUID(), name: clean, curve: currentCurve(settings) };
  eqPresets.push(preset);
  storeEqPresets();
  return preset;
}

export function removeEqPreset(id) {
  const index = eqPresets.findIndex((entry) => entry.id === id);
  if (index < 0) return;
  eqPresets.splice(index, 1);
  storeEqPresets();
}

const between = (min, max) => min + Math.random() * (max - min);
const chance = (probability) => Math.random() < probability;
const pick = (items) => items[Math.floor(Math.random() * items.length)];

// Tire un mélange d'effets cohérent : une allure (ralenti, accéléré ou normal), puis un habillage.
export function generateMix(base) {
  const values = neutralEffects();
  const pace = pick(['slow', 'fast', 'steady']);
  if (pace === 'slow') values.rate = snap(between(0.78, 0.92), 0.01);
  if (pace === 'fast') values.rate = snap(between(1.1, 1.3), 0.01);
  values.preservePitch = pace === 'steady' || chance(0.3);
  if (chance(pace === 'slow' ? 0.9 : 0.5)) {
    values.reverb = snap(between(0.15, 0.5), 0.01);
    values.reverbSize = snap(between(1.5, 5), 0.1);
  }
  if (chance(0.6)) values.bass = snap(between(3, 10), 0.5);
  if (chance(0.25)) {
    values.echo = snap(between(0.1, 0.3), 0.01);
    values.echoTime = snap(between(0.15, 0.45), 0.01);
  }
  if (chance(0.2)) {
    values.pan8d = snap(between(0.5, 0.95), 0.01);
    values.pan8dPeriod = snap(between(6, 14), 0.5);
  }
  if (pace === 'slow' && chance(0.5)) values.lowpass = snap(between(0.1, 0.35), 0.01);
  return withCurve({ ...base, ...values }, pick(EQ_PRESETS).curve);
}

const decimal = (value, digits) => value.toFixed(digits).replace('.', ',');
const percent = (value) => `${Math.round(value * 100)} %`;

export function describe(settings) {
  const parts = [];
  if (settings.rate !== RANGES.rate.neutral) parts.push(`${decimal(settings.rate, 2)}×${settings.preservePitch ? '' : ' avec la hauteur'}`);
  if (settings.bass > 0) parts.push(`graves +${decimal(settings.bass, 1)} dB`);
  if (settings.reverb > 0) parts.push(`réverb ${percent(settings.reverb)}`);
  if (settings.echo > 0) parts.push(`écho ${percent(settings.echo)}`);
  if (settings.pan8d > 0) parts.push(`8D ${percent(settings.pan8d)}`);
  if (settings.lowpass > 0) parts.push(`filtre ${percent(settings.lowpass)}`);
  if (settings.punch > 0) parts.push(`punch ${percent(settings.punch)}`);
  if (settings.width !== 0) parts.push(settings.width < 0 ? `stéréo resserrée ${percent(-settings.width)}` : `stéréo élargie ${percent(settings.width)}`);
  if (settings.karaoke > 0) parts.push(`karaoké ${percent(settings.karaoke)}`);
  if (settings.lofi > 0) parts.push(`lo-fi ${percent(settings.lofi)}`);
  if (settings.vinyl > 0) parts.push(`vinyle ${percent(settings.vinyl)}`);
  if (activeGains(settings).some((gain) => gain !== 0)) parts.push(`égaliseur ${settings.bandCount} bandes`);
  return parts.length ? parts.join(' · ') : 'Aucun effet';
}

// Réglages tels que le moteur du bureau les reçoit.
export function engineParams(settings) {
  const gains = activeGains(settings);
  return {
    bass: settings.bass,
    reverb: settings.reverb * REVERB_SCALE,
    reverbSize: settings.reverbSize,
    echo: settings.echo,
    echoTime: settings.echoTime,
    pan8d: settings.pan8d,
    pan8dPeriod: settings.pan8dPeriod,
    lowpass: settings.lowpass,
    punch: settings.punch,
    karaoke: settings.karaoke,
    lofi: settings.lofi,
    width: settings.width,
    vinyl: settings.vinyl,
    speed: settings.rate,
    normalize: NORMALIZE_LEVELS.find((level) => level.id === settings.normalize)?.strength ?? 0,
    mono: settings.mono ? 1 : 0,
    balance: settings.balance,
    bands: BAND_LAYOUTS[settings.bandCount].map((frequency, i) => ({ frequency, gain: gains[i] })),
  };
}
