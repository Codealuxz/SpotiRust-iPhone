import { fetchLikedTracks, fetchPlaylists, fetchPlaylistTracks } from './spotify.js';
import { readJson, writeJson } from './prefs.js';

// Rewind Machine : ce que tu écoutais un mois donné, d'après tes titres likés et ajoutés à tes playlists ce mois-là.
const STORAGE_KEY = 'rewind.period';
export const MONTHS = ['Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin', 'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre'];

const monthKey = (year, month) => `${year}-${String(month + 1).padStart(2, '0')}`;

export async function readPeriod() {
  const stored = await readJson(STORAGE_KEY);
  if (Number.isInteger(stored?.year) && Number.isInteger(stored?.month)) return stored;
  // Par défaut : il y a un an, jour pour jour.
  const now = new Date();
  return { year: now.getFullYear() - 1, month: now.getMonth() };
}

export const writePeriod = (period) => writeJson(STORAGE_KEY, period);
export const periodLabel = ({ year, month }) => `${MONTHS[month]} ${year}`;

export function isFuture({ year, month }) {
  const now = new Date();
  return year > now.getFullYear() || (year === now.getFullYear() && month > now.getMonth());
}

// Le contenu des playlists est lu une fois par session : il sert à tous les mois consultés.
let index = null;

function playlistIndex(onStep) {
  index ??= (async () => {
    const playlists = await fetchPlaylists();
    const entries = [];
    for (const [position, playlist] of playlists.entries()) {
      onStep?.(position, playlists.length);
      try {
        entries.push(...await fetchPlaylistTracks(playlist.id));
      } catch (error) {
        console.warn(`Rewind Machine : playlist ${playlist.name} illisible`, error);
      }
    }
    return entries;
  })().catch((error) => {
    index = null;
    throw error;
  });
  return index;
}

// Titres du mois, du plus ancien ajout au plus récent, sans doublon ; et l'année du plus ancien ajout connu.
export async function rewindTracks({ year, month }, onStep) {
  const key = monthKey(year, month);
  const [liked, listed] = await Promise.all([fetchLikedTracks().catch(() => []), playlistIndex(onStep)]);
  const found = new Map();
  let firstYear = year;
  for (const track of [...liked, ...listed]) {
    const added = track.addedAt?.slice(0, 7);
    if (!added) continue;
    firstYear = Math.min(firstYear, Number(added.slice(0, 4)) || firstYear);
    if (added === key && !found.has(track.id)) found.set(track.id, track);
  }
  const tracks = [...found.values()].sort((a, b) => (a.addedAt < b.addedAt ? -1 : a.addedAt > b.addedAt ? 1 : 0));
  return { tracks, firstYear };
}
