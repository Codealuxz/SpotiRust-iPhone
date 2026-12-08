import { Capacitor } from '@capacitor/core';
import { NativePlayer as MusicHaptics } from './native-audio.js';
import { fetchTrack } from './spotify.js';

// « Musique tactile » d'iOS 18 (Réglages › Accessibilité) : Apple vibre avec ses propres pistes haptiques,
// à condition de connaître l'ISRC du titre qui joue.
const native = Capacitor.isNativePlatform();
const isrcCache = new Map();

const state = { supported: false, active: false, available: false, playing: false, isrc: null };
const listeners = new Set();
const notify = () => listeners.forEach((listener) => listener({ ...state }));

export const appleHapticsState = () => ({ ...state });
export function onAppleHaptics(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// Apple vibre déjà sur ce titre : nos propres coups feraient doublon.
export const appleHapticsPlaying = () => state.active && (state.playing || state.available);

export async function isrcOf(track) {
  if (track.isrc) return track.isrc;
  if (!track.id) return null;
  if (!isrcCache.has(track.id)) {
    isrcCache.set(track.id, fetchTrack(track.id).then((full) => full?.isrc ?? null).catch((error) => {
      console.warn('ISRC introuvable', error);
      isrcCache.delete(track.id);
      return null;
    }));
  }
  return isrcCache.get(track.id);
}

async function announce(track, sbmId) {
  const isrc = await isrcOf(track);
  if (track !== currentTrack) return;
  state.isrc = isrc;
  state.playing = false;
  state.available = false;
  notify();
  if (sbmId) await MusicHaptics.setIsrc({ id: sbmId, isrc });
}

let currentTrack = null;
let currentId = null;

export async function initAppleHaptics(player) {
  if (!native) return;
  try {
    Object.assign(state, await MusicHaptics.hapticsStatus());
  } catch (error) {
    console.warn('Musique tactile indisponible', error);
    return;
  }
  notify();
  if (!state.supported) return;
  MusicHaptics.addListener('hapticsStatus', ({ active }) => {
    state.active = Boolean(active);
    notify();
    if (currentTrack) announce(currentTrack, currentId).catch((error) => console.warn('Musique tactile', error));
  });
  MusicHaptics.addListener('hapticsTrack', ({ isrc, active }) => {
    if (isrc && state.isrc && isrc.toUpperCase() !== state.isrc.toUpperCase()) return;
    state.playing = Boolean(active);
    notify();
  });
  MusicHaptics.addListener('hapticsTrackAvailable', ({ available, isrc }) => {
    if (isrc && state.isrc && isrc.toUpperCase() !== state.isrc.toUpperCase()) return;
    state.available = Boolean(available);
    notify();
  });
  player.addEventListener('track', ({ detail }) => {
    if (detail.status !== 'playing') return;
    currentTrack = detail.track;
    currentId = detail.match?.id ?? null;
    announce(detail.track, currentId).catch((error) => console.warn('Musique tactile', error));
  });
}
