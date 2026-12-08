import {
  RANGES, GAIN, EQ_PRESETS, PRESETS, BAND_COUNTS, NORMALIZE_LEVELS, neutralSettings, neutralEffects, curveGains, presetSettings, mixSettings,
  matchesPreset, activeGains, bandFrequencies, withCurve, describe, generateMix, listMixes, canSaveMix, saveMix, overwriteMix, removeMix,
  listEqPresets, canSaveEqPreset, saveEqPreset, removeEqPreset,
} from '../lib/fx.js';
import { h, icon, toast, actionSheet } from '../ui.js';
import { engineStatus } from '../lib/fx-chain.js';

const NBSP = ' ';
const MINUS = '−';
const PERCENT = 100;
const MS_PER_SECOND = 1000;
const KILO = 1000;
const SECTION_STAGGER_MS = 50;
const DOUBLE_TAP_MS = 300;
const TAP_SLOP_PX = 6;
const EQ_DRAG_PX = 140;
const PULSE_MS = 220;
const PULSE_EASING = 'cubic-bezier(.34, 1.56, .64, 1)';
const EPSILON = 1e-6;
const NO_EFFECT = 'Aucun effet';
const SPEED_STEPS = [0.75, 1, 1.25, 1.5];
const QUICK_KEYS = ['rate', 'bass', 'reverb'];
const NAME_MAX = 32;

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

const compact = (value, digits) => String(Number(value.toFixed(digits))).replace('.', ',');
const signed = (value) => (value > 0 ? `+${compact(value, 1)}` : value < 0 ? `${MINUS}${compact(-value, 1)}` : '0');
const formatRate = (value) => `${value.toFixed(2).replace('.', ',')}×`;
const formatDecibels = (value) => `${signed(value)}${NBSP}dB`;
const formatPercent = (value) => `${Math.round(value * PERCENT)}${NBSP}%`;
const formatSeconds = (value) => `${compact(value, 1)}${NBSP}s`;
const formatMilliseconds = (value) => `${Math.round(value * MS_PER_SECOND)}${NBSP}ms`;
const formatWidth = (value) => (value === 0 ? 'Normal' : value <= -1 ? 'Mono' : `${value > 0 ? '+' : MINUS}${Math.round(Math.abs(value) * PERCENT)}${NBSP}%`);
const formatBalance = (value) => (value === 0 ? 'Centre' : `${Math.round(Math.abs(value) * PERCENT)}${NBSP}% ${value < 0 ? 'à gauche' : 'à droite'}`);
const formatBand = (hertz) => (hertz >= KILO ? `${compact(hertz / KILO, 1)}k` : String(hertz));
const formatFrequency = (hertz) => (hertz >= KILO ? `${compact(hertz / KILO, 1)}${NBSP}kHz` : `${hertz}${NBSP}Hz`);
const summarize = (settings) => describe(settings).replace(/ (%|dB)/g, `${NBSP}$1`);

// Libellés, formats et « tag » de résumé repris du bureau (fx-ui.js, KNOBS).
const KNOBS = {
  rate: { label: 'Vitesse', format: formatRate, tag: '' },
  bass: { label: 'Graves', format: formatDecibels, tag: 'graves' },
  reverb: { label: 'Réverb', format: formatPercent, tag: 'réverb' },
  reverbSize: { label: 'Taille', ariaLabel: 'Taille de la réverb', format: formatSeconds },
  echo: { label: 'Écho', format: formatPercent, tag: 'écho' },
  echoTime: { label: 'Délai', ariaLabel: 'Délai de l’écho', format: formatMilliseconds },
  pan8d: { label: '8D', format: formatPercent, tag: '8D' },
  pan8dPeriod: { label: 'Tour', ariaLabel: 'Durée d’un tour 8D', format: formatSeconds },
  lowpass: { label: 'Filtre', format: formatPercent, tag: 'filtre' },
  punch: { label: 'Punch', format: formatPercent, tag: 'punch' },
  karaoke: { label: 'Voix retirée', ariaLabel: 'Karaoké', format: formatPercent, tag: 'karaoké' },
  lofi: { label: 'Écrasement', ariaLabel: 'Lo-fi', format: formatPercent, tag: 'lo-fi' },
  width: { label: 'Largeur', ariaLabel: 'Largeur stéréo', format: formatWidth, tag: 'largeur' },
  vinyl: { label: 'Grain', ariaLabel: 'Grain du vinyle', format: formatPercent, tag: 'vinyle' },
  balance: { label: 'Balance', ariaLabel: 'Balance gauche-droite', format: formatBalance },
};

const MODULES = [
  { title: 'Graves', hint: 'Renforce le bas du spectre.', iconName: 'speaker', keys: ['bass'] },
  { title: 'Filtre', hint: 'Étouffe les aigus, façon son lointain.', iconName: 'sliders', keys: ['lowpass'] },
  { title: 'Réverbération', hint: 'Place le son dans une salle.', iconName: 'disc', keys: ['reverb', 'reverbSize'] },
  { title: 'Écho', hint: 'Répète le son après un délai.', iconName: 'repeat', keys: ['echo', 'echoTime'] },
  { title: '8D', hint: 'Fait tourner le son autour de toi. À écouter au casque.', iconName: 'refresh', keys: ['pan8d', 'pan8dPeriod'] },
  { title: 'Punch', hint: 'Compresseur qui fait claquer les kicks et resserre les graves.', iconName: 'speaker', keys: ['punch'] },
  { title: 'Largeur stéréo', hint: 'À gauche, le son se resserre jusqu’au mono. À droite, il s’élargit autour de toi.', iconName: 'mix', keys: ['width'] },
  { title: 'Karaoké', hint: 'Retire ce qui est au centre du mixage, la voix en général, en gardant les graves.', iconName: 'lyrics', keys: ['karaoke'] },
  { title: 'Lo-fi', hint: 'Son granuleux et numérique, façon vieille console 8-bit.', iconName: 'mixer', keys: ['lofi'] },
  { title: 'Vinyle', hint: 'Craquements, souffle et son adouci, comme un vieux disque.', iconName: 'disc', keys: ['vinyl'] },
];

const SIGNATURE_BARS = [
  { label: 'Vitesse', level: (v) => Math.abs((v.rate ?? 1) - 1) / ((v.rate ?? 1) < 1 ? 1 - RANGES.rate.min : RANGES.rate.max - 1) },
  { label: 'Graves', level: (v) => (v.bass ?? 0) / RANGES.bass.max },
  { label: 'Réverb', level: (v) => v.reverb ?? 0 },
  { label: 'Écho', level: (v) => v.echo ?? 0 },
  { label: '8D', level: (v) => v.pan8d ?? 0 },
  { label: 'Filtre', level: (v) => v.lowpass ?? 0 },
  { label: 'Punch', level: (v) => v.punch ?? 0 },
  { label: 'Largeur', level: (v) => Math.abs(v.width ?? 0) },
  { label: 'Karaoké', level: (v) => v.karaoke ?? 0 },
  { label: 'Lo-fi', level: (v) => v.lofi ?? 0 },
  { label: 'Vinyle', level: (v) => v.vinyl ?? 0 },
];

function pulse(node) {
  if (reducedMotion.matches) return;
  node.getAnimations().forEach((animation) => animation.cancel());
  node.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.1)' }, { transform: 'scale(1)' }], { duration: PULSE_MS, easing: PULSE_EASING });
}

function replay(node, className) {
  node.classList.remove(className);
  void node.offsetWidth;
  node.classList.add(className);
}

function setText(node, text) {
  if (node.textContent === text) return;
  const first = node.textContent === '';
  node.textContent = text;
  if (!first) pulse(node);
}

// Comme au bureau : la remise à zéro touche aux effets et à l'égaliseur, pas à l'écoute (mono, balance, normalisation).
const resetSound = (store) => store.replace({ ...store.current(), ...neutralEffects(), gains: neutralSettings().gains });

const sameGains = (a, b) => a.length === b.length && a.every((gain, i) => Math.abs(gain - b[i]) < EPSILON);

function createStore({ getSettings, setSettings }) {
  const controls = [];
  const render = () => {
    const settings = getSettings();
    for (const control of controls) control.sync(settings);
  };
  const commit = (patch) => {
    setSettings({ ...getSettings(), ...patch });
    render();
  };
  const replace = (next) => {
    setSettings(next);
    render();
  };
  return { controls, render, commit, replace, current: getSettings };
}

// Curseur du bureau (.dial) : rail épais, remplissage depuis le neutre, repère à la couleur d'accent.
// Au doigt : toute la ligne se saisit, double toucher pour revenir au neutre.
function sliderRow(key, store, available = () => true) {
  const { label, ariaLabel, format } = KNOBS[key];
  const range = RANGES[key];
  const ratio = (value) => (value - range.min) / (range.max - range.min);
  const valueText = h('span', { class: 'dial-value' });
  const track = h('div', {
    class: `dial-track${range.neutral > range.min ? ' has-neutral' : ''}`, role: 'slider', tabindex: '0',
    'aria-label': ariaLabel ?? label, 'aria-valuemin': range.min, 'aria-valuemax': range.max,
    style: `--dial-neutral:${ratio(range.neutral).toFixed(4)}`,
  }, h('span', { class: 'dial-fill' }), h('span', { class: 'dial-neutral' }), h('span', { class: 'dial-thumb' }));
  const node = h('div', { class: 'dial' }, h('div', { class: 'dial-head' }, h('span', { class: 'dial-label' }, label), valueText), track);
  const state = { value: null, gesture: null, lastTap: 0, disabled: false };

  function show(value) {
    state.value = value;
    track.style.setProperty('--dial-pos', ratio(value).toFixed(4));
    track.setAttribute('aria-valuenow', value);
    track.setAttribute('aria-valuetext', format(value));
    valueText.classList.toggle('is-set', value !== range.neutral);
    setText(valueText, format(value));
  }

  function commit(raw) {
    const snapped = Number(Math.min(range.max, Math.max(range.min, Math.round(raw / range.step) * range.step)).toFixed(4));
    if (snapped === state.value) return;
    show(snapped);
    store.commit({ [key]: snapped });
  }

  const valueAt = (clientX) => {
    const box = track.getBoundingClientRect();
    return box.width ? range.min + Math.min(1, Math.max(0, (clientX - box.left) / box.width)) * (range.max - range.min) : range.neutral;
  };
  // Toute la ligne (libellé compris) attrape le doigt et bloque le défilement pendant le glissé.
  node.addEventListener('pointerdown', (event) => {
    if (state.disabled || event.button > 0) return;
    state.gesture = { id: event.pointerId, x: event.clientX, moved: false };
    node.setPointerCapture(event.pointerId);
    node.classList.add('is-dragging');
    commit(valueAt(event.clientX));
  });
  node.addEventListener('pointermove', (event) => {
    const gesture = state.gesture;
    if (!gesture || gesture.id !== event.pointerId) return;
    event.preventDefault();
    if (Math.abs(event.clientX - gesture.x) > TAP_SLOP_PX) gesture.moved = true;
    commit(valueAt(event.clientX));
  });
  node.addEventListener('touchmove', (event) => { if (state.gesture) event.preventDefault(); }, { passive: false });
  const finish = (event) => {
    const gesture = state.gesture;
    if (!gesture || gesture.id !== event.pointerId) return;
    state.gesture = null;
    node.classList.remove('is-dragging');
    if (gesture.moved || event.type !== 'pointerup') return;
    const now = performance.now();
    if (now - state.lastTap < DOUBLE_TAP_MS) {
      state.lastTap = 0;
      commit(range.neutral);
    } else state.lastTap = now;
  };
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) node.addEventListener(type, finish);
  track.addEventListener('dblclick', () => {
    if (!state.disabled) commit(range.neutral);
  });
  track.addEventListener('keydown', (event) => {
    if (state.disabled) return;
    const steps = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: 10, PageDown: -10 }[event.key];
    if (steps) commit(state.value + steps * range.step);
    else if (event.key === 'Home') commit(range.min);
    else if (event.key === 'End') commit(range.max);
    else if (event.key === 'Delete' || event.key === 'Backspace') commit(range.neutral);
    else return;
    event.preventDefault();
  });

  return {
    node,
    sync(settings) {
      if (!state.gesture?.active && settings[key] !== state.value) show(settings[key]);
      state.disabled = !available(key);
      node.classList.toggle('is-disabled', state.disabled);
      track.setAttribute('aria-disabled', String(state.disabled));
    },
  };
}

function switchRow(key, label, hint, store, available = () => true) {
  const knob = h('span', { class: 'switch' });
  const button = h('button', {
    type: 'button', class: 'fx-switch-row pressable', role: 'switch',
    onclick: () => store.commit({ [key]: !store.current()[key] }),
  }, h('span', { class: 'fx-switch-text' }, h('span', { class: 'fx-label' }, label), hint ? h('span', { class: 'fx-hint' }, hint) : null), knob);
  return {
    node: button,
    sync(settings) {
      const on = Boolean(settings[key]);
      knob.classList.toggle('is-on', on);
      button.setAttribute('aria-checked', String(on));
      button.disabled = !available();
    },
  };
}

function chipGroup(label, items, { onPick, isOn, available = () => true }) {
  const chips = items.map((item) => h('button', { type: 'button', class: 'chip', 'aria-pressed': 'false', onclick: () => onPick(item) }, item.label));
  return {
    node: h('div', { class: 'fx-chips', role: 'group', 'aria-label': label }, chips),
    sync(settings) {
      chips.forEach((chip, i) => {
        const on = isOn(items[i], settings);
        chip.classList.toggle('is-on', on);
        chip.setAttribute('aria-pressed', String(on));
        chip.disabled = !available();
      });
    },
  };
}

function section(title, children, { hint, iconName, className = '', flag } = {}) {
  return h('section', { class: `fx-section ${className}`.trim() },
    h('div', { class: 'fx-section-head' }, iconName ? icon(iconName, 18) : null, h('h2', { class: 'fx-section-title' }, title), flag ?? null),
    hint ? h('p', { class: 'fx-hint' }, hint) : null,
    children);
}

function blockedFlag(available) {
  const node = h('span', { class: 'fx-flag', hidden: true }, 'Indisponible');
  return { node, sync: () => { node.hidden = available(); } };
}

function speedSection(store) {
  const rate = sliderRow('rate', store);
  const steps = chipGroup('Vitesses courantes', SPEED_STEPS.map((value) => ({ value, label: formatRate(value) })), {
    onPick: ({ value }) => store.commit({ rate: value }),
    isOn: ({ value }, settings) => Math.abs(settings.rate - value) < EPSILON,
  });
  const pitch = switchRow('preservePitch', 'Garder la hauteur', 'Activé, seule la vitesse change. Désactivé, la hauteur suit la vitesse, façon slowed ou nightcore.', store);
  store.controls.push(rate, steps, pitch);
  return section('Vitesse', [rate.node, steps.node, pitch.node], { className: 'fx-speed is-big-dial' });
}

function effectCard(module, store, availableKey) {
  const main = module.keys[0];
  const available = () => availableKey(main);
  const rows = module.keys.map((key) => sliderRow(key, store, availableKey));
  const flag = blockedFlag(available);
  const node = section(module.title, rows.map((row) => row.node), { hint: module.hint, iconName: module.iconName, className: 'fx-unit', flag: flag.node });
  store.controls.push(...rows, flag, {
    sync(settings) {
      node.classList.toggle('is-on', settings[main] !== RANGES[main].neutral);
      node.classList.toggle('is-blocked', !available());
    },
  });
  return node;
}

function eqBand(index, frequency, store, available) {
  const span = GAIN.max - GAIN.min;
  const value = h('span', { class: 'fx-eq-value' });
  const slider = h('div', {
    class: 'fx-eq-slider', role: 'slider', tabindex: '0',
    'aria-label': `Bande ${formatFrequency(frequency)}`, 'aria-orientation': 'vertical',
    'aria-valuemin': GAIN.min, 'aria-valuemax': GAIN.max,
  }, h('span', { class: 'fx-eq-rail' }), h('span', { class: 'fx-eq-fill' }), h('span', { class: 'fx-eq-thumb' }));
  const node = h('div', { class: 'fx-eq-band', style: `--i:${index}` }, value, slider, h('span', { class: 'fx-eq-freq' }, formatBand(frequency)));
  const gainNow = () => activeGains(store.current())[index];

  const setGain = (gain) => {
    if (!available()) return;
    const snapped = Math.min(GAIN.max, Math.max(GAIN.min, Math.round(gain / GAIN.step) * GAIN.step));
    const settings = store.current();
    const gains = [...activeGains(settings)];
    if (gains[index] === snapped) return;
    gains[index] = snapped;
    store.commit({ gains: { ...settings.gains, [settings.bandCount]: gains } });
  };

  let drag = null;
  let lastTap = 0;
  slider.addEventListener('pointerdown', (event) => {
    if (!available()) return;
    event.preventDefault();
    slider.setPointerCapture(event.pointerId);
    drag = { y: event.clientY, gain: gainNow(), moved: false };
    slider.classList.add('is-dragging');
  });
  slider.addEventListener('pointermove', (event) => {
    if (!drag) return;
    const delta = drag.y - event.clientY;
    if (Math.abs(delta) > TAP_SLOP_PX) drag.moved = true;
    if (drag.moved) setGain(drag.gain + (delta / EQ_DRAG_PX) * span);
  });
  const release = () => {
    if (!drag) return;
    const tapped = !drag.moved;
    drag = null;
    slider.classList.remove('is-dragging');
    if (!tapped) return;
    const now = performance.now();
    if (now - lastTap < DOUBLE_TAP_MS) {
      setGain(GAIN.neutral);
      lastTap = 0;
    } else lastTap = now;
  };
  slider.addEventListener('pointerup', release);
  slider.addEventListener('pointercancel', release);
  slider.addEventListener('keydown', (event) => {
    const steps = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: 6, PageDown: -6 }[event.key];
    if (steps) setGain(gainNow() + steps * GAIN.step);
    else if (event.key === 'Home') setGain(GAIN.min);
    else if (event.key === 'End') setGain(GAIN.max);
    else if (event.key === 'Delete' || event.key === 'Backspace') setGain(GAIN.neutral);
    else return;
    event.preventDefault();
  });

  return {
    node,
    sync(settings) {
      const gain = activeGains(settings)[index];
      slider.style.setProperty('--lvl', gain / GAIN.max);
      slider.setAttribute('aria-valuenow', gain);
      slider.setAttribute('aria-valuetext', formatDecibels(gain));
      slider.setAttribute('aria-disabled', String(!available()));
      setText(value, signed(gain));
      value.classList.toggle('is-set', gain !== GAIN.neutral);
    },
  };
}

function nameForm(placeholder, onSave) {
  const input = h('input', { type: 'text', class: 'fx-name', maxLength: NAME_MAX, placeholder, 'aria-label': placeholder, enterKeyHint: 'done' });
  const node = h('form', { class: 'fx-name-form', novalidate: true },
    input,
    h('button', { type: 'submit', class: 'btn fx-name-save' }, icon('plus', 18), 'Enregistrer'));
  node.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!onSave(input.value)) {
      replay(input, 'is-shaking');
      input.focus();
      return;
    }
    input.value = '';
    input.blur();
  });
  return { node, input };
}

function confirmRemoval(name, what, onConfirm) {
  actionSheet(`Supprimer « ${name} » ?`, [{ icon: 'trash', label: `Supprimer ${what}`, run: onConfirm }]);
}

function equalizerSection(store, availableKey) {
  const available = () => availableKey('eq');
  const flag = blockedFlag(available);
  const thumb = h('span', { class: 'fx-segmented-thumb' });
  const counts = BAND_COUNTS.map((count) => h('button', {
    type: 'button', class: 'fx-segment', 'aria-pressed': 'false', 'aria-label': `${count} bandes`,
    onclick: () => store.commit({ bandCount: count }),
  }, String(count)));
  const segmented = h('div', { class: 'fx-segmented', role: 'group', 'aria-label': 'Nombre de bandes', style: `--fx-segments:${BAND_COUNTS.length}` }, thumb, counts);
  const flatten = h('button', { type: 'button', class: 'fx-ghost pressable', onclick: () => store.replace(withCurve(store.current(), [])) }, 'Remettre à plat');
  const bandsNode = h('div', { class: 'fx-eq-bands' });
  const graph = h('div', { class: 'fx-eq' },
    h('div', { class: 'fx-eq-axis', 'aria-hidden': 'true' }, h('span', {}, signed(GAIN.max)), h('span', {}, `0${NBSP}dB`), h('span', {}, signed(GAIN.min))),
    h('div', { class: 'fx-eq-plot' }, h('div', { class: 'fx-eq-lines', 'aria-hidden': 'true' }, h('i'), h('i', { class: 'fx-eq-zero' }), h('i')), bandsNode));
  const presets = chipGroup('Courbes d’égaliseur', EQ_PRESETS.map((preset) => ({ ...preset, label: preset.name })), {
    onPick: (preset) => store.replace(withCurve(store.current(), preset.curve)),
    isOn: (preset, settings) => sameGains(curveGains(preset.curve, settings.bandCount), activeGains(settings)),
    available,
  });

  const mine = h('div', { class: 'fx-chips', role: 'group', 'aria-label': 'Mes courbes' });
  const saveChip = h('button', { type: 'button', class: 'chip fx-chip-add', 'aria-expanded': 'false', onclick: () => toggleForm() }, icon('plus', 14), 'Enregistrer');
  const form = nameForm('Nom de la courbe', (name) => {
    if (!canSaveEqPreset()) {
      toast('Trop de courbes enregistrées : supprimes-en une.', 'error');
      return true;
    }
    const preset = saveEqPreset(name, store.current());
    if (!preset) return false;
    toast(`Courbe « ${preset.name} » enregistrée`);
    toggleForm(false);
    renderMine();
    return true;
  });
  form.node.hidden = true;
  let mineChips = [];

  function toggleForm(open = form.node.hidden) {
    form.node.hidden = !open;
    saveChip.setAttribute('aria-expanded', String(open));
    if (open) form.input.focus();
  }

  function renderMine() {
    const list = listEqPresets();
    mineChips = list.map((preset) => {
      const apply = h('button', { type: 'button', class: 'chip', onclick: () => store.replace(withCurve(store.current(), preset.curve)) }, preset.name);
      const remove = h('button', {
        type: 'button', class: 'fx-chip-remove', 'aria-label': `Supprimer la courbe ${preset.name}`,
        onclick: () => confirmRemoval(preset.name, 'la courbe', () => {
          removeEqPreset(preset.id);
          renderMine();
          store.render();
        }),
      }, icon('close', 12));
      return { preset, apply, node: h('span', { class: 'fx-chip-item' }, apply, remove) };
    });
    mine.replaceChildren(...mineChips.map((chip) => chip.node), saveChip);
  }
  renderMine();

  let shownCount = null;
  let bands = [];
  store.controls.push(flag, presets, {
    sync(settings) {
      if (settings.bandCount !== shownCount) {
        shownCount = settings.bandCount;
        bands = bandFrequencies(settings.bandCount).map((frequency, i) => eqBand(i, frequency, store, available));
        bandsNode.style.setProperty('--bands', settings.bandCount);
        bandsNode.replaceChildren(...bands.map((band) => band.node));
      }
      for (const band of bands) band.sync(settings);
      const active = BAND_COUNTS.indexOf(settings.bandCount);
      segmented.style.setProperty('--fx-segment', active);
      counts.forEach((button, i) => {
        button.setAttribute('aria-pressed', String(i === active));
        button.disabled = !available();
      });
      flatten.disabled = !available();
      saveChip.disabled = !available();
      for (const chip of mineChips) {
        const on = sameGains(curveGains(chip.preset.curve, settings.bandCount), activeGains(settings));
        chip.apply.classList.toggle('is-on', on);
        chip.apply.disabled = !available();
      }
    },
  });

  return section('Égaliseur', [
    h('div', { class: 'fx-eq-toolbar' }, segmented, h('span', { class: 'fx-eq-toolbar-label' }, 'bandes'), flatten),
    graph,
    h('p', { class: 'fx-hint fx-eq-hint' }, 'Glisse une bande vers le haut ou le bas. Double-tap pour la remettre à zéro.'),
    presets.node,
    h('span', { class: 'fx-subhead' }, 'Mes courbes'),
    mine,
    form.node,
  ], { flag: flag.node, className: 'fx-equalizer' });
}

function listeningSection(store, availableKey) {
  const available = () => availableKey('mono');
  const flag = blockedFlag(available);
  const normalize = chipGroup('Normalisation du volume', NORMALIZE_LEVELS.map((level) => ({ ...level })), {
    onPick: (level) => store.commit({ normalize: level.id }),
    isOn: (level, settings) => settings.normalize === level.id,
    available: () => availableKey('normalize'),
  });
  const mono = switchRow('mono', 'Son mono', 'Les deux oreilles reçoivent tout le morceau : rien ne se perd avec un seul écouteur.', store, available);
  const balance = sliderRow('balance', store, availableKey);
  store.controls.push(flag, normalize, mono, balance);
  return section('Écoute', [
    h('span', { class: 'fx-subhead' }, 'Normaliser le volume'),
    h('p', { class: 'fx-hint' }, 'Ramène chaque titre vers un même volume moyen, mesuré sur quelques secondes : les nuances d’un morceau restent intactes, seul l’écart d’un titre à l’autre se resserre.'),
    normalize.node,
    mono.node,
    balance.node,
  ], { flag: flag.node, hint: 'Pour un seul écouteur ou une oreille qui entend moins bien. Ces réglages ne font partie d’aucun mix.' });
}

function signature() {
  const bars = SIGNATURE_BARS.map(({ label }) => h('i', { title: label }));
  return {
    node: h('span', { class: 'mix-sig', 'aria-hidden': 'true' }, bars),
    set(values) {
      bars.forEach((bar, i) => bar.style.setProperty('--level', Math.min(1, Math.max(0, SIGNATURE_BARS[i].level(values))).toFixed(3)));
    },
  };
}

function presetSummary(values) {
  const parts = Object.keys(KNOBS)
    .filter((key) => key in values && KNOBS[key].tag !== undefined)
    .map((key) => `${KNOBS[key].tag}${NBSP}${KNOBS[key].format(values[key])}`.trim());
  return parts.length ? parts.join(' · ') : NO_EFFECT;
}

function mixCard(mix, index, { onApply, actions = [] }) {
  const sig = signature();
  sig.set(mix.values);
  const main = h('button', { type: 'button', class: 'mix-card-main', 'aria-pressed': 'false', onclick: onApply },
    sig.node,
    h('span', { class: 'mix-card-name' }, mix.name),
    h('span', { class: 'mix-card-detail' }, presetSummary(mix.values)));
  const node = h('div', { class: 'mix-card', style: `--i:${index}` }, main, actions.length ? h('div', { class: 'mix-card-actions' }, actions) : null);
  return { node, main, mix };
}

function mixSections(store) {
  const current = signature();
  const summary = h('p', { class: 'fx-summary', 'aria-live': 'polite' });
  const dice = icon('dice', 18);
  const generate = h('button', {
    type: 'button', class: 'btn fx-generate',
    onclick: () => {
      store.replace(generateMix(store.current()));
      replay(dice, 'is-rolling');
      replay(summary, 'is-fresh');
    },
  }, dice, 'Générer un mix');
  const reset = h('button', { type: 'button', class: 'btn btn-ghost fx-reset', onclick: () => resetSound(store) }, icon('reset', 18), 'Remettre à zéro');
  const form = nameForm('Nom du mix', (name) => {
    if (!canSaveMix()) {
      toast('Trop de mix enregistrés : supprimes-en un.', 'error');
      return true;
    }
    const mix = saveMix(name, store.current());
    if (!mix) return false;
    toast(`Mix « ${mix.name} » enregistré`);
    rebuildMine();
    store.render();
    return true;
  });

  const mineGrid = h('div', { class: 'mix-grid' });
  const mineEmpty = h('p', { class: 'fx-hint' }, 'Aucun mix enregistré. Règle tes effets ou génère un mix, donne-lui un nom, puis enregistre-le : il apparaîtra ici.');
  const mineHint = h('p', { class: 'fx-hint' }, 'Touche un mix pour l’appliquer. Pour le modifier : applique-le, change les effets, puis remplace-le.');
  const builtIn = PRESETS.map((preset, i) => mixCard(preset, i, { onApply: () => store.replace(presetSettings(preset, store.current())) }));
  let mine = [];

  function rebuildMine() {
    mine = listMixes().map((mix, i) => mixCard(mix, i, {
      onApply: () => store.replace(mixSettings(mix, store.current())),
      actions: [
        h('button', {
          type: 'button', class: 'mix-action', 'aria-label': `Remplacer ${mix.name} par les effets en cours`,
          onclick: () => {
            overwriteMix(mix.id, store.current());
            toast(`Mix « ${mix.name} » remplacé`);
            rebuildMine();
            store.render();
          },
        }, icon('refresh', 15)),
        h('button', {
          type: 'button', class: 'mix-action', 'aria-label': `Supprimer ${mix.name}`,
          onclick: () => confirmRemoval(mix.name, 'le mix', () => {
            removeMix(mix.id);
            rebuildMine();
            store.render();
          }),
        }, icon('trash', 15)),
      ],
    }));
    mineGrid.replaceChildren(...mine.map((card) => card.node));
    mineGrid.hidden = mine.length === 0;
    mineEmpty.hidden = mine.length > 0;
    mineHint.hidden = mine.length === 0;
  }
  rebuildMine();

  store.controls.push({
    sync(settings) {
      current.set(settings);
      setText(summary, summarize(settings));
      for (const card of [...builtIn, ...mine]) card.main.setAttribute('aria-pressed', String(matchesPreset(settings, card.mix)));
      form.node.classList.toggle('is-full', !canSaveMix());
    },
  });

  return [
    section('Mix en cours', [
      h('div', { class: 'mix-current' }, current.node, summary),
      h('div', { class: 'fx-mix-actions' }, generate, reset),
      form.node,
    ], { iconName: 'mix', hint: 'Règle les effets, ou tire un mix au hasard, puis garde-le sous un nom.', className: 'fx-mix' }),
    section('Mes mix', [mineHint, mineEmpty, mineGrid]),
    section('Préréglages', h('div', { class: 'mix-grid' }, builtIn.map((card) => card.node))),
  ];
}

const MODE_NAMES = { idle: 'pas encore lancé', starting: 'démarrage', engine: 'moteur complet', native: 'repli natif', none: 'aucun traitement' };
const MODE_TEXT = {
  native: 'Moteur simplifié : punch, lo-fi, vinyle et normalisation indisponibles, le reste marche.',
  none: 'Effets indisponibles : seule la vitesse agit.',
};

// Indicateur discret pour diagnostiquer sur le téléphone : il n'apparaît que si le moteur ne tourne pas normalement.
function engineProblem({ mode, reason, context, signal, source }) {
  if (MODE_TEXT[mode]) return { text: MODE_TEXT[mode], detail: reason };
  if (source) return { text: 'Effets coupés sur ce titre.', detail: source };
  if (mode === 'engine' && context && context !== 'running') return { text: 'Le moteur est en pause : iOS a suspendu l’audio.', detail: `état du contexte : ${context}` };
  if (signal === 'silence') return { text: 'Le moteur ne reçoit aucun son : les effets ne s’entendent pas.', detail: null };
  return null;
}

function engineIndicator() {
  const text = h('span', { class: 'fx-engine-text' });
  const detail = h('span', { class: 'fx-engine-detail' });
  const node = h('p', { class: 'fx-engine', role: 'status', hidden: true }, icon('alert', 16), h('span', { class: 'fx-engine-body' }, text, detail));
  return {
    node,
    sync() {
      const state = engineStatus.state;
      const problem = engineProblem(state);
      node.hidden = !problem;
      if (!problem) return;
      text.textContent = problem.text;
      const rate = state.sampleRate ? `${state.sampleRate / KILO}${NBSP}kHz` : null;
      detail.textContent = [problem.detail, MODE_NAMES[state.mode] ?? state.mode, rate, state.context].filter(Boolean).join(' · ');
    },
  };
}

export function createFxView({ getSettings, setSettings }) {
  const store = createStore({ getSettings, setSettings });
  const available = (key) => engineStatus.supports(key);
  const indicator = engineIndicator();
  const headSummary = h('p', { class: 'fx-head-summary', 'aria-live': 'polite' });
  const resetAll = h('button', {
    type: 'button', class: 'icon-btn fx-reset-all', 'aria-label': 'Tout réinitialiser', title: 'Tout réinitialiser',
    onclick: () => resetSound(store),
  }, icon('reset', 20));
  store.controls.push(indicator, {
    sync(settings) {
      setText(headSummary, summarize(settings));
      resetAll.disabled = summarize(settings) === NO_EFFECT;
    },
  });
  engineStatus.addEventListener('change', () => store.render());

  const sections = [
    speedSection(store),
    equalizerSection(store, available),
    ...MODULES.map((module) => effectCard(module, store, available)),
    listeningSection(store, available),
    h('h2', { class: 'fx-group-title' }, 'Mix'),
    ...mixSections(store),
  ];
  sections.forEach((node, i) => node.style.setProperty('--i', i));

  const el = h('div', { class: 'fx-view' },
    h('div', { class: 'fx-head' }, headSummary, resetAll),
    indicator.node,
    sections);
  el.style.setProperty('--fx-stagger', `${SECTION_STAGGER_MS}ms`);
  store.render();
  return { el, refresh: store.render };
}

export function createFxQuick({ getSettings, setSettings }) {
  const store = createStore({ getSettings, setSettings });
  const chips = h('div', { class: 'fx-chips fx-quick-mixes', role: 'group', 'aria-label': 'Mix' });
  let entries = [];
  let shownMixes = null;

  function renderChips() {
    const mine = listMixes();
    const key = JSON.stringify(mine);
    if (key === shownMixes) return;
    shownMixes = key;
    entries = [
      ...mine.map((mix) => ({ mix, apply: () => store.replace(mixSettings(mix, store.current())) })),
      ...PRESETS.map((preset) => ({ mix: preset, apply: () => store.replace(presetSettings(preset, store.current())) })),
    ].map((entry) => ({ ...entry, chip: h('button', { type: 'button', class: 'chip', 'aria-pressed': 'false', onclick: entry.apply }, entry.mix.name) }));
    chips.replaceChildren(...entries.map((entry) => entry.chip));
  }

  const sliders = QUICK_KEYS.map((key) => sliderRow(key, store, (name) => engineStatus.supports(name)));
  const pitch = switchRow('preservePitch', 'Garder la hauteur', null, store);
  store.controls.push(...sliders, pitch, {
    sync(settings) {
      renderChips();
      for (const { mix, chip } of entries) {
        const on = matchesPreset(settings, mix);
        chip.classList.toggle('is-on', on);
        chip.setAttribute('aria-pressed', String(on));
      }
    },
  });
  const el = h('div', { class: 'fx-quick' }, chips, sliders.map((slider) => slider.node), pitch.node);
  store.render();
  return { el, refresh: store.render };
}
