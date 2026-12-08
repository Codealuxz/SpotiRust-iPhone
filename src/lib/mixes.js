import { fetchFollowedArtists, fetchTopArtists, fetchRecent, fetchLikedTracks, searchTracks } from './spotify.js';
import { deezerReleases, deezerDiscover } from './deezer.js';
import { wasHeard } from './history.js';
import { excludedArtists, excludedUris } from './excluded.js';
import { readJson, writeJson, plain, shuffled, wait } from './prefs.js';

// Playlists maison de SpotiRust : « Nouveautés du … » (sorties récentes des artistes écoutés) et « Découvertes du <jour> »
// (artistes proches, encore jamais écoutés). Deezer trouve les titres ; Spotify n'est appelé que pour les retrouver.
// L'app bureau en fait de vraies playlists Spotify (avec pochette) : l'iPhone reprend celles-là (desktopMix).
// La génération locale ci-dessous ne sert qu'en repli, quand le bureau n'en a encore créé aucune.
const STORE_KEY = 'mixes.local';
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;
const RELEASE_DAYS = 14;
const RELEASES_MAX = 30;
const TRACKS_PER_RELEASE = 3;
const DISCOVER_MAX = 40;
const SEARCH_GAP_MS = 300;
const LIKED_ARTISTS = 40;
const RECENT_LIKES = 50;
const DATE_FORMAT = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long' });
const WEEKDAY_FORMAT = new Intl.DateTimeFormat('fr-FR', { weekday: 'long' });

export const MIXES = {
  releases: {
    name: () => `Nouveautés du ${DATE_FORMAT.format(new Date())}`,
    description: `Les sorties des ${RELEASE_DAYS} derniers jours de tes artistes. Refaite chaque semaine.`,
    every: WEEK_MS,
  },
  discover: {
    name: () => `Découvertes du ${WEEKDAY_FORMAT.format(new Date())}`,
    description: 'Des artistes proches de ceux que tu écoutes, encore jamais écoutés. Refaite chaque jour.',
    every: DAY_MS,
  },
};

const quoted = (text) => String(text).replaceAll('"', '');

// Le bureau ne garde l'id de ses playlists que sur l'ordinateur : on les reconnaît à la description qu'il leur pose
// (« Playlist SpotiRust : … »), sinon au nom, pour celles créées avant que la description porte la marque.
const DESKTOP_MARK = plain('Playlist SpotiRust');
const DESKTOP_HINTS = { releases: plain('les sorties des'), discover: plain('des artistes proches') };
const DESKTOP_NAMES = {
  releases: /^nouveautés du \d{1,2} \p{L}+$/iu,
  discover: /^découvertes du (lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)$/iu,
};

export function desktopMix(kind, playlists, ownerId = null) {
  const owned = (playlists ?? []).filter((playlist) => playlist?.id && (!ownerId || !playlist.ownerId || playlist.ownerId === ownerId));
  const described = (playlist) => {
    const text = plain(playlist.description);
    return text.startsWith(DESKTOP_MARK) && text.includes(DESKTOP_HINTS[kind]);
  };
  const named = (playlist) => DESKTOP_NAMES[kind].test(String(playlist.name ?? '').normalize('NFC').trim());
  return owned.find(described) ?? owned.find(named) ?? null;
}

let stored = null;
const readMixes = () => (stored ??= readJson(STORE_KEY, {}).then((value) => (value && typeof value === 'object' ? value : {})));

export async function mixOf(kind) {
  const entry = (await readMixes())[kind];
  return entry && Array.isArray(entry.tracks) ? entry : null;
}

export const isFresh = (kind, entry) => Boolean(entry && Date.now() - entry.at < MIXES[kind].every);

// Les Découvertes partent des goûts récents : les 50 derniers titres écoutés et les 50 derniers likés.
// Suivis, likés et écoutés restent « connus », jamais reproposés.
async function listenedArtists() {
  const [followed, top, recent, liked, banned, bannedUris] = await Promise.all([
    fetchFollowedArtists().catch(() => []),
    fetchTopArtists().catch(() => []),
    fetchRecent().then((entries) => entries.map((entry) => entry.track).filter(wasHeard), () => []),
    fetchLikedTracks().catch(() => []),
    excludedArtists(),
    excludedUris(),
  ]);
  const kept = (track) => track?.uri && !bannedUris.has(track.uri);
  const latestLiked = [...liked].sort((a, b) => String(b.addedAt ?? '').localeCompare(String(a.addedAt ?? ''))).slice(0, RECENT_LIKES);
  const tally = (tracks) => {
    const counts = new Map();
    for (const track of tracks.filter(kept)) for (const name of track.artists) if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
    return counts;
  };
  const recentCounts = tally([...recent, ...latestLiked]);
  const seeds = [...recentCounts].sort((a, b) => b[1] - a[1]).map(([name]) => name).filter((name) => !banned.has(name));
  const likedCounts = tally(liked);
  const likedTop = [...likedCounts].sort((a, b) => b[1] - a[1]).slice(0, LIKED_ARTISTS).map(([name]) => name);
  return {
    seeds,
    all: [...new Set([...followed.map((a) => a.name), ...top.map((a) => a.name), ...likedTop, ...recentCounts.keys()])],
    known: [...new Set([...followed.map((a) => a.name), ...likedCounts.keys(), ...recentCounts.keys()])],
  };
}

// Mélange sans jamais mettre deux fois de suite le même artiste : un titre de chaque artiste dans un ordre
// tiré au hasard, puis le deuxième de chacun dans un autre ordre, etc.
function spread(tracks) {
  const groups = new Map();
  for (const track of tracks) {
    const key = plain(track.artist);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(track);
  }
  const lists = [...groups.values()];
  const result = [];
  for (let round = 0; lists.some((list) => list.length > round); round += 1) {
    let turn = shuffled(lists.filter((list) => list.length > round));
    if (turn.length > 1 && result.length && plain(turn[0][round].artist) === plain(result.at(-1).artist)) turn = [...turn.slice(1), turn[0]];
    result.push(...turn.map((list) => list[round]));
  }
  return result;
}

const isRateLimit = (error) => /Spotify 429/.test(error.message);

// Retrouve sur Spotify des titres proposés par Deezer ; un titre dont l'artiste ne correspond pas est écarté.
async function findOnSpotify(tracks, step = () => {}) {
  const found = [];
  for (const [index, track] of tracks.entries()) {
    step('Recherche des titres sur Spotify', index, tracks.length);
    try {
      const [match] = await searchTracks(`track:"${quoted(track.title)}" artist:"${quoted(track.artist)}"`, 1);
      if (match && match.artists.some((name) => plain(name) === plain(track.artist))) found.push(match);
    } catch (error) {
      console.warn('Découvertes : recherche refusée', error);
      if (isRateLimit(error)) break;
    }
    await wait(SEARCH_GAP_MS);
  }
  return found;
}

async function releaseTracks(releases, step) {
  const found = [];
  for (const [index, release] of releases.entries()) {
    step('Recherche des sorties sur Spotify', index, releases.length);
    try {
      const tracks = await searchTracks(`album:"${quoted(release.title)}" artist:"${quoted(release.artist)}"`, TRACKS_PER_RELEASE);
      found.push(...tracks.slice(0, TRACKS_PER_RELEASE).filter((track) => plain(track.album).startsWith(plain(release.title).slice(0, 12))));
    } catch (error) {
      console.warn('Nouveautés : recherche refusée', error);
      if (isRateLimit(error)) break;
    }
    await wait(SEARCH_GAP_MS);
  }
  return found;
}

const running = new Map();

// `step(texte, fait, total)` suit l'avancée ; la liste finie est gardée et renvoyée.
export function buildMix(kind, step = () => {}) {
  if (running.has(kind)) return running.get(kind);
  const job = (async () => {
    step('Lecture de tes artistes');
    const artists = await listenedArtists();
    let tracks;
    if (kind === 'releases') {
      step('Recherche des sorties récentes sur Deezer');
      tracks = await releaseTracks((await deezerReleases(artists.all, RELEASE_DAYS)).slice(0, RELEASES_MAX), step);
    } else {
      step('Recherche d’artistes proches sur Deezer');
      tracks = await findOnSpotify(spread((await deezerDiscover(artists.seeds, artists.known)).slice(0, DISCOVER_MAX)), step);
    }
    const banned = await excludedUris();
    const seen = new Set();
    tracks = tracks.filter((track) => !banned.has(track.uri) && !seen.has(track.id) && seen.add(track.id));
    const entry = { name: MIXES[kind].name(), at: Date.now(), tracks };
    const mixes = await readMixes();
    mixes[kind] = entry;
    writeJson(STORE_KEY, mixes);
    return entry;
  })().finally(() => running.delete(kind));
  running.set(kind, job);
  return job;
}

// Recommandations de l'accueil : la même source que les Découvertes, cherchées sur Spotify par petits lots, à la demande.
let suggestions = null;

async function suggestionPool() {
  suggestions ??= (async () => {
    const artists = await listenedArtists();
    const found = await deezerDiscover(artists.seeds, artists.known);
    return { waiting: spread(found), shown: [], banned: await excludedUris() };
  })().catch((error) => {
    suggestions = null;
    throw error;
  });
  return suggestions;
}

export async function moreSuggestions(count) {
  const pool = await suggestionPool();
  const batch = pool.waiting.splice(0, count);
  const found = (await findOnSpotify(batch)).filter((track) => !pool.banned.has(track.uri) && !pool.shown.some((known) => known.id === track.id));
  pool.shown.push(...found);
  return { tracks: found, done: pool.waiting.length === 0 };
}

export const shownSuggestions = async () => (suggestions ? (await suggestions).shown : []);
