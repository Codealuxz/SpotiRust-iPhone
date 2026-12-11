import { CapacitorHttp } from '@capacitor/core';
import { ApiError } from './api-error.js';
import { plain, wait } from './prefs.js';

// Deezer (gratuit, sans compte) remplace ce que Spotify ne donne plus : styles des artistes, artistes proches, sorties.
const API = 'https://api.deezer.com';
const GAP_MS = 120;
const COOLDOWN_MS = 90_000;
const SEARCH_LIMIT = 5;
const ALBUMS_LIMIT = 15;
const GENRES_KEPT = 2;
const NAME_LIMIT = 120;
const ARTISTS_MAX = 80;
// Deezer ne trie pas les sorties par date : 100 couvrent tout ce qu'un artiste a publié récemment.
const RELEASES_READ = 100;
const DAYS_MAX = 60;
const SEEDS_MAX = 16;
const RELATED_READ = 15;
const DISCOVER_ARTISTS = 20;
const TOP_READ = 2;
const DAY_MS = 86_400_000;

// Les 26 genres de Deezer, traduits dans les mots que l'interface range en familles. Les autres n'en forment pas.
const GENRE_WORDS = {
  132: ['pop'], 116: ['rap', 'hip hop'], 152: ['rock'], 113: ['dance'], 165: ['r&b'], 85: ['alternative rock'],
  106: ['electronic'], 466: ['folk'], 144: ['reggae'], 129: ['jazz'], 84: ['country'], 52: ['chanson'], 98: ['classical'],
  173: ['soundtrack'], 464: ['metal'], 169: ['soul', 'funk'], 2: ['afro'], 153: ['blues'], 197: ['latin'],
};

let queue = Promise.resolve();
let restingUntil = 0;
const ids = new Map();

const cleanName = (raw) => String(raw ?? '').trim().replace(/[\p{Cc}"\\]/gu, '').slice(0, NAME_LIMIT);

// Un appel à la fois, espacés : Deezer limite le rythme et signale un quota dépassé dans un corps 200.
function fetchData(path, params) {
  const job = queue.then(async () => {
    if (Date.now() < restingUntil) throw new Error('Deezer au repos');
    const res = await CapacitorHttp.get({ url: `${API}${path}`, params: Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])) });
    await wait(GAP_MS);
    if (res.status < 200 || res.status >= 300) throw new ApiError({ service: 'Deezer', action: 'infos du titre', path, status: res.status });
    const body = typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
    if (body?.error) {
      restingUntil = Date.now() + COOLDOWN_MS;
      throw new Error(`Deezer refuse : ${body.error.message ?? 'erreur'}`);
    }
    return Array.isArray(body?.data) ? body.data : [];
  });
  queue = job.catch(() => {});
  return job;
}

export async function deezerArtist(name) {
  const wanted = plain(name);
  if (ids.has(wanted)) return ids.get(wanted);
  const found = (await fetchData('/search/artist', { q: name, limit: SEARCH_LIMIT })).find((artist) => plain(artist.name) === wanted)?.id ?? null;
  ids.set(wanted, found);
  return found;
}

// Le genre le plus fréquent parmi ses albums : un artiste n'en porte pas dans sa fiche Deezer.
export async function deezerGenres(rawName) {
  const name = cleanName(rawName);
  if (!name) throw new Error('demande invalide');
  const id = await deezerArtist(name);
  if (!id) return [];
  const counts = new Map();
  for (const album of await fetchData(`/artist/${id}/albums`, { limit: ALBUMS_LIMIT })) {
    if (GENRE_WORDS[album.genre_id]) counts.set(album.genre_id, (counts.get(album.genre_id) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, GENRES_KEPT).flatMap(([genre]) => GENRE_WORDS[genre]);
}

function names(raw) {
  const seen = new Set();
  return raw.map(cleanName).filter((name) => name && !seen.has(plain(name)) && seen.add(plain(name))).slice(0, ARTISTS_MAX);
}

const isoDay = (date) => date.toISOString().slice(0, 10);

// Sorties parues depuis `days` jours chez ces artistes, de la plus récente à la plus ancienne.
export async function deezerReleases(artists, days) {
  const since = isoDay(new Date(Date.now() - Math.min(days, DAYS_MAX) * DAY_MS));
  const found = [];
  for (const name of names(artists)) {
    try {
      const id = await deezerArtist(name);
      if (!id) continue;
      const list = await fetchData(`/artist/${id}/albums`, { limit: RELEASES_READ });
      found.push(...list.filter((release) => (release.release_date ?? '') >= since).map((release) => ({ artist: name, title: release.title ?? '', date: release.release_date, kind: release.record_type ?? '' })));
    } catch (error) {
      console.warn('Nouveautés : Deezer interrompu', error);
      break;
    }
  }
  return found.sort((a, b) => b.date.localeCompare(a.date));
}

// Titres phares d'artistes proches de ceux écoutés, sans ceux déjà connus. Un artiste cité par plusieurs passe devant.
export async function deezerDiscover(seeds, known) {
  const knownNames = new Set([...known, ...seeds].map(plain));
  const score = new Map();
  for (const name of names(seeds).slice(0, SEEDS_MAX)) {
    let related;
    try {
      const id = await deezerArtist(name);
      if (!id) continue;
      related = await fetchData(`/artist/${id}/related`, { limit: RELATED_READ });
    } catch (error) {
      console.warn('Découvertes : Deezer interrompu', error);
      break;
    }
    for (const artist of related.filter((entry) => !knownNames.has(plain(entry.name)))) {
      const entry = score.get(artist.id) ?? { name: artist.name, count: 0 };
      entry.count += 1;
      score.set(artist.id, entry);
    }
  }
  const ranked = [...score].sort((a, b) => b[1].count - a[1].count || a[1].name.localeCompare(b[1].name)).slice(0, DISCOVER_ARTISTS);
  const tracks = [];
  for (const [id, { name }] of ranked) {
    try {
      const top = await fetchData(`/artist/${id}/top`, { limit: TOP_READ });
      tracks.push(...top.map((track) => ({ title: track.title ?? '', artist: track.artist?.name ?? name })));
    } catch (error) {
      console.warn('Découvertes : titres phares interrompus', error);
      break;
    }
  }
  return tracks;
}
