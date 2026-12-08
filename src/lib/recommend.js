import { fetchTopArtists, fetchArtistAlbums, fetchAlbum, fetchArtistInfo, searchTracks } from './spotify.js';
import { shuffled } from './prefs.js';

// Recommandations maison : la route officielle de Spotify est fermée aux nouvelles apps. Tirage parmi les albums
// des artistes les plus présents de la liste, comme le tirage de secours du bureau.
const CANDIDATE_ARTISTS = 5;
const DRAWN_ARTISTS = 3;
const ALBUMS_PER_ARTIST = 2;
// Intros, interludes et versions dépouillées détonnent au milieu d'une playlist : ils ne sont pas proposés.
const FILLER_NAME = /\b(?:intro|outro|interlude|skit|instrumental|a ?cappella|acapella)\b/i;
const MIN_SONG_MS = 90_000;
// « Titre - Remastered 2011 » et « Titre (Live) » comptent pour le même morceau que « Titre ».
const VERSION_SUFFIX = /\s+(?:-\s|\(|\[).*$/;
const RADIO_SIZE = 40;
const RADIO_GENRES = 2;

const pools = new Map();
const shown = new Map();

const keyOf = (track) => `${(track.name ?? '').toLowerCase().replace(VERSION_SUFFIX, '')} ${track.artistIds?.[0] ?? track.artists?.[0] ?? ''}`;
const isSong = (track) => !FILLER_NAME.test(track.name ?? '') && !(track.durationMs < MIN_SONG_MS);

// Les artistes les plus présents, tirés au sort avec leur nombre de titres pour poids : le tirage varie à chaque appel.
function drawArtists(tracks) {
  const counts = new Map();
  for (const id of tracks.flatMap((track) => track.artistIds ?? [])) if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  const candidates = [...counts].sort((a, b) => b[1] - a[1]).slice(0, CANDIDATE_ARTISTS);
  const drawn = [];
  while (drawn.length < DRAWN_ARTISTS && candidates.length) {
    let ticket = Math.random() * candidates.reduce((sum, [, count]) => sum + count, 0);
    const index = candidates.findIndex(([, count]) => (ticket -= count) < 0);
    drawn.push(candidates.splice(Math.max(0, index), 1)[0][0]);
  }
  return drawn;
}

// Neuf appels au plus, l'un après l'autre : trois artistes, puis deux albums chacun.
async function homemade(tracks) {
  let artists = drawArtists(tracks);
  if (artists.length === 0) artists = shuffled((await fetchTopArtists()).map((artist) => artist.id)).slice(0, DRAWN_ARTISTS);
  const found = [];
  for (const artistId of artists) {
    for (const album of shuffled(await fetchArtistAlbums(artistId)).slice(0, ALBUMS_PER_ARTIST)) {
      found.push(...(await fetchAlbum(album.id)).tracks.filter(isSong));
    }
  }
  return found;
}

// Jusqu'à « count » titres absents de la liste (par URI, et par titre + artiste pour écarter les rééditions)
// et pas encore proposés. La réserve est gardée en mémoire : « Actualiser » ne relance des appels que quand elle est vide.
export async function recommend(key, tracks, count, { exclude = [] } = {}) {
  const seen = shown.get(key) ?? new Set();
  shown.set(key, seen);
  const taken = new Set([...tracks, ...exclude].flatMap((track) => [track.uri, keyOf(track)]));
  const fits = (track) => !taken.has(track.uri) && !taken.has(keyOf(track)) && !seen.has(track.uri) && !seen.has(keyOf(track));
  const pool = (pools.get(key) ?? []).filter(fits);
  if (pool.length < count) {
    const known = new Set(pool.flatMap((track) => [track.uri, keyOf(track)]));
    for (const track of shuffled(await homemade(tracks))) {
      if (!fits(track) || known.has(track.uri) || known.has(keyOf(track))) continue;
      known.add(track.uri).add(keyOf(track));
      pool.push(track);
    }
  }
  const batch = pool.splice(0, count);
  for (const track of batch) seen.add(track.uri).add(keyOf(track));
  pools.set(key, pool);
  return batch;
}

// Titres du même genre que l'artiste, par la recherche. Sans genre connu ou en cas de refus : rien, la radio s'en passe.
async function sameGenre(track) {
  const artistId = track.artistIds?.[0];
  if (!artistId) return [];
  try {
    const artist = await fetchArtistInfo(artistId);
    const found = [];
    for (const genre of shuffled(artist.genres.filter((g) => typeof g === 'string')).slice(0, RADIO_GENRES)) {
      found.push(...await searchTracks(`genre:"${genre.replaceAll('"', '')}"`));
    }
    return found;
  } catch (error) {
    console.warn('Radio : genres indisponibles', error);
    return [];
  }
}

let lastRadio = null;

// Radio d'un titre : lui d'abord, puis les mêmes recommandations qu'en fin de playlist, complétées par son genre s'il en manque.
export async function radioFor(track) {
  const nearby = await recommend(`radio ${track.uri}`, [track], RADIO_SIZE - 1);
  const filler = nearby.length < RADIO_SIZE - 1 ? shuffled(await sameGenre(track)) : [];
  const picked = [track];
  const keys = new Set([track.uri, keyOf(track)]);
  for (const candidate of [...nearby, ...filler]) {
    if (picked.length >= RADIO_SIZE) break;
    if (keys.has(candidate.uri) || keys.has(keyOf(candidate))) continue;
    keys.add(candidate.uri).add(keyOf(candidate));
    picked.push(candidate);
  }
  lastRadio = { seed: track, tracks: picked };
  return lastRadio;
}

export const currentRadio = () => lastRadio;
