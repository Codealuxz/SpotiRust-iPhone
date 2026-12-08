import { Preferences } from '@capacitor/preferences';

const STORE_KEY = 'crossfade';
export const CROSSFADE_RANGE = { min: 1, max: 12, step: 0.5, initial: 1.5 };

const clampLength = (value) => {
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  const snapped = Math.round(number / CROSSFADE_RANGE.step) * CROSSFADE_RANGE.step;
  return Math.min(CROSSFADE_RANGE.max, Math.max(CROSSFADE_RANGE.min, snapped));
};

export const formatCrossfade = (seconds) => `${String(seconds).replace('.', ',')} s`;

// Même forme que le bureau (crossfade + crossfadeLength en texte) pour passer tel quel dans la synchro de compte.
class CrossfadePrefs extends EventTarget {
  constructor() {
    super();
    this.on = false;
    this.length = CROSSFADE_RANGE.initial;
    this.touched = false;
    Preferences.get({ key: STORE_KEY }).then(({ value }) => {
      if (!value || this.touched) return;
      const stored = JSON.parse(value);
      this.apply({ on: stored.on, length: stored.length }, { fromRemote: true, persist: false });
    }).catch((error) => console.warn('Réglage du fondu illisible', error));
  }

  get seconds() { return this.on ? this.length : 0; }

  extras() { return { crossfade: this.on, crossfadeLength: String(this.length) }; }

  set(patch) { this.apply(patch); }

  applyRemote(prefs) {
    if (!prefs || typeof prefs !== 'object') return;
    const patch = {};
    if (typeof prefs.crossfade === 'boolean') patch.on = prefs.crossfade;
    if (typeof prefs.crossfadeLength === 'string') patch.length = prefs.crossfadeLength;
    this.apply(patch, { fromRemote: true });
  }

  apply({ on = this.on, length = this.length }, { fromRemote = false, persist = true } = {}) {
    this.touched = true;
    const nextLength = clampLength(length) ?? this.length;
    const nextOn = Boolean(on);
    if (nextOn === this.on && nextLength === this.length) return;
    this.on = nextOn;
    this.length = nextLength;
    if (persist) Preferences.set({ key: STORE_KEY, value: JSON.stringify({ on: this.on, length: this.length }) }).catch((error) => console.warn('Réglage du fondu non sauvegardé', error));
    this.dispatchEvent(new CustomEvent('change', { detail: { fromRemote } }));
  }
}

export const crossfade = new CrossfadePrefs();
