import { readJson, writeJson } from './prefs.js';
import { recommend } from './recommend.js';
import { fetchLikedTracks } from './spotify.js';

// Aléatoire avec recommandations : tous les deux titres de la liste, un titre proche de la liste en cours
// est glissé juste après celui qui démarre. Trois états, comme chez Spotify : coupé, aléatoire, avec recommandations.
const STORAGE_KEY = 'shuffle.smart';
const EVERY = 2;
// Poids des deux titres autour de l'emplacement dans le tirage des artistes de la liste.
const NEIGHBOUR_WEIGHT = 3;
export const RECO_LABEL = 'Recommandé par l’aléatoire';

let player = null;
let smart = false;
let sinceInsert = 0;
let busy = false;
let lastId = null;
const inserted = new Set();
const listeners = new Set();

export const isSmartShuffle = () => smart && Boolean(player?.shuffle);
export const isRecommended = (id) => inserted.has(id);

export function onSmartShuffle(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function setSmart(enabled) {
  if (smart === enabled) return;
  smart = enabled;
  sinceInsert = 0;
  writeJson(STORAGE_KEY, enabled);
  for (const listener of listeners) listener(enabled);
}

export function cycleShuffle() {
  if (!player.shuffle) {
    setSmart(false);
    player.setShuffle(true);
  } else if (!smart) {
    setSmart(true);
  } else {
    setSmart(false);
    player.setShuffle(false);
  }
}

export const shuffleLabel = () => (isSmartShuffle() ? 'Aléatoire avec recommandations' : player?.shuffle ? 'Lecture aléatoire' : 'Lecture aléatoire coupée');

async function insertAfterCurrent(current) {
  busy = true;
  try {
    const next = player.queue[player.index + 1];
    const liked = await fetchLikedTracks().catch(() => []);
    const neighbours = [current, next].filter(Boolean);
    const context = player.original.filter((track) => !inserted.has(track.id));
    // Les artistes sont tirés parmi ceux de la liste ; les deux titres voisins font juste pencher le tirage.
    const seeds = context.length ? [...context, ...Array.from({ length: NEIGHBOUR_WEIGHT }, () => neighbours).flat()] : neighbours;
    const exclude = [...liked, ...player.queue];
    const [picked] = await recommend(`smart ${player.source ?? ''}`, seeds, 1, { exclude });
    if (!picked || !isSmartShuffle() || player.current?.id !== current.id) return;
    inserted.add(picked.id);
    player.playNext(picked);
  } catch (error) {
    console.warn('Aléatoire avec recommandations : ajout refusé', error);
  } finally {
    busy = false;
  }
}

function onTrack({ detail }) {
  const { track, status } = detail;
  if (status !== 'playing' || track.id === lastId) return;
  lastId = track.id;
  if (!isSmartShuffle() || inserted.has(track.id)) return;
  sinceInsert += 1;
  const next = player.queue[player.index + 1];
  if (sinceInsert < EVERY || busy || (next && inserted.has(next.id))) return;
  sinceInsert = 0;
  insertAfterCurrent(track);
}

export async function initSmartShuffle(target) {
  player = target;
  smart = (await readJson(STORAGE_KEY, false)) === true;
  player.addEventListener('track', onTrack);
  for (const listener of listeners) listener(smart);
}
