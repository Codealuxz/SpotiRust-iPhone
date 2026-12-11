import { CapacitorHttp } from '@capacitor/core';
import { OAuthClient } from './oauth.js';
import { SPOTIFY } from './config.js';
import { cachedApi, invalidateApi, clearCache } from './cache.js';
import { ApiError, detailOf } from './api-error.js';

const PAGE_SIZE = 50;
// Spotify plafonne la recherche à 10 résultats par type pour les apps en mode développement.
const SEARCH_LIMIT = 10;
const TOP_LIMIT = 20;
const RECENT_LIMIT = 50;
const CONTAINS_MAX = 40;
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const LIKED_PATH = '/me/tracks';
// Durée de vie par route, calquée sur le bureau ; le premier préfixe reconnu l'emporte.
const LIFETIMES = [
  ['/me/player/recently-played', MINUTE],
  ['/me/player', 0],
  ['/me/top/', 6 * HOUR],
  ['/me/playlists', 15 * MINUTE],
  ['/me/', 5 * MINUTE],
  ['/me', 6 * HOUR],
  ['/playlists/', 5 * MINUTE],
  ['/search', 30 * MINUTE],
];
// Catalogue (albums, artistes) : il ne change pour ainsi dire jamais.
const DEFAULT_LIFETIME = 24 * HOUR;
// Budget de lectures sous le quota glissant de Spotify : au-delà, une copie un peu ancienne vaut mieux qu'un refus.
const BUDGET_WINDOW_MS = 30 * 1000;
const BUDGET_READS = 40;

export const spotifyAuth = new OAuthClient({ name: 'Spotify', ...SPOTIFY });

const cache = new Map();

// Le HTTP natif de Capacitor plante (cast Swift) si une valeur de paramètre n'est pas une chaîne.
const stringParams = (params) => params && Object.fromEntries(Object.entries(params).map(([key, value]) => [key, String(value)]));

async function call(method, path, { params, data, retried = false } = {}) {
  const url = path.startsWith('http') ? path : SPOTIFY.api + path;
  const route = url.startsWith(SPOTIFY.api) ? url.slice(SPOTIFY.api.length) : path;
  let res;
  try {
    res = await CapacitorHttp.request({
      method,
      url,
      params: stringParams(params),
      data,
      headers: { Authorization: `Bearer ${await spotifyAuth.accessToken()}`, ...(data ? { 'Content-Type': 'application/json' } : {}) },
    });
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError({ service: 'Spotify', path: route, status: 0, detail: error.message });
  }
  if (res.status === 401 && !retried) {
    await spotifyAuth.refresh();
    return call(method, path, { params, data, retried: true });
  }
  if (res.status === 429 && !retried) {
    await new Promise((r) => setTimeout(r, Number(res.headers['Retry-After'] ?? res.headers['retry-after'] ?? 2) * 1000));
    return call(method, path, { params, data, retried: true });
  }
  if (res.status < 200 || res.status >= 300) {
    const retryAfter = res.headers?.['Retry-After'] ?? res.headers?.['retry-after'] ?? null;
    throw new ApiError({ service: 'Spotify', path: route, status: res.status, detail: detailOf(res.data), retryAfter });
  }
  return res.data;
}

const refreshListeners = new Set();
const recentReads = [];

export function onApiRefresh(listener) {
  refreshListeners.add(listener);
  return () => refreshListeners.delete(listener);
}

const lifetimeOf = (path) => LIFETIMES.find(([prefix]) => path.startsWith(prefix))?.[1] ?? DEFAULT_LIFETIME;

function budgetSpent() {
  const now = Date.now();
  while (recentReads.length && now - recentReads[0] >= BUDGET_WINDOW_MS) recentReads.shift();
  return recentReads.length >= BUDGET_READS;
}

// Les pages suivantes arrivent en URL absolue : on les ramène au chemin pour que clés et durées concordent.
async function get(path, params) {
  const route = path.startsWith(SPOTIFY.api) ? path.slice(SPOTIFY.api.length) : path;
  const ttl = lifetimeOf(route);
  if (ttl === 0) return call('GET', route, { params });
  const key = route + JSON.stringify(params ?? {});
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.value;
  const loader = () => {
    recentReads.push(Date.now());
    return call('GET', route, { params });
  };
  const onFresh = (fresh) => {
    cache.set(key, { at: Date.now(), value: fresh });
    for (const listener of refreshListeners) listener(key);
  };
  const revalidate = !budgetSpent();
  const value = await cachedApi(key, ttl, loader, { onFresh, revalidate });
  // Copie servie sans relecture faute de budget : on ne la tient pas pour fraîche, l'appel suivant retentera.
  if (revalidate) cache.set(key, { at: Date.now(), value });
  return value;
}

// Lecteur Spotify Connect (/me/player…) : jamais en cache, mais chaque lecture compte dans le budget des autres.
export function playerRequest(method, path, { params, data } = {}) {
  if (method === 'GET') recentReads.push(Date.now());
  // Sans corps, Spotify peut refuser un PUT/POST (411) : un objet vide suffit.
  return call(method, path, { params, data: method === 'GET' ? undefined : (data ?? {}) });
}

export const playerBudgetSpent = () => budgetSpent();

export async function clearSpotifyCache() {
  cache.clear();
  await clearCache('api');
}

async function collect(firstPath, max = Infinity) {
  const items = [];
  let next = firstPath;
  while (next && items.length < max) {
    const page = await get(next);
    items.push(...(page.items ?? []));
    next = page.next;
  }
  return items.slice(0, max);
}

const bestImage = (images) => images?.[0]?.url ?? null;

export function toTrack(raw, albumOverride) {
  if (!raw || raw.type !== 'track' || raw.is_local) return null;
  const album = albumOverride ?? raw.album;
  return {
    id: raw.id,
    uri: raw.uri,
    name: raw.name,
    artists: raw.artists.map((a) => a.name),
    artistIds: raw.artists.map((a) => a.id),
    album: album?.name ?? '',
    albumId: album?.id ?? null,
    durationMs: raw.duration_ms,
    explicit: Boolean(raw.explicit),
    cover: bestImage(album?.images),
    released: album?.release_date ?? '',
    popularity: Number.isFinite(raw.popularity) ? raw.popularity : null,
    isrc: raw.external_ids?.isrc ?? null,
  };
}

const toPlaylist = (p) => p && ({
  kind: 'playlist',
  id: p.id,
  name: p.name,
  owner: p.owner?.display_name ?? '',
  ownerId: p.owner?.id ?? '',
  public: p.public ?? null,
  collaborative: Boolean(p.collaborative),
  description: p.description ?? '',
  count: p.items?.total ?? p.tracks?.total ?? 0,
  cover: bestImage(p.images),
});

const toAlbum = (a) => a && ({
  kind: 'album',
  id: a.id,
  name: a.name,
  artists: (a.artists ?? []).map((x) => x.name),
  year: a.release_date?.slice(0, 4) ?? '',
  type: a.album_group ?? a.album_type ?? 'album',
  cover: bestImage(a.images),
});

const toArtist = (a) => a && ({ kind: 'artist', id: a.id, name: a.name, cover: bestImage(a.images), genres: a.genres ?? [] });

const withAdded = (track, entry) => track && { ...track, addedAt: entry?.added_at ?? null };

export async function fetchMe() {
  return get('/me');
}

export async function fetchPlaylists() {
  const items = await collect(`/me/playlists?limit=${PAGE_SIZE}`);
  return items.map(toPlaylist).filter(Boolean);
}

export async function fetchPlaylist(id) {
  return toPlaylist(await get(`/playlists/${encodeURIComponent(id)}`, { fields: 'id,name,description,public,collaborative,owner(id,display_name),images,items(total),tracks(total)' }));
}

export async function fetchPlaylistTracks(playlistId) {
  const entries = await collect(`/playlists/${encodeURIComponent(playlistId)}/items?limit=${PAGE_SIZE}`);
  return entries.map((e) => withAdded(toTrack(e?.item ?? e?.track), e)).filter(Boolean);
}

export async function fetchLikedTracks() {
  const entries = await collect(`/me/tracks?limit=${PAGE_SIZE}`);
  return entries.map((e) => withAdded(toTrack(e?.track), e)).filter(Boolean);
}

export async function fetchRecent() {
  const page = await get('/me/player/recently-played', { limit: RECENT_LIMIT });
  return (page.items ?? []).map((entry) => ({ track: toTrack(entry.track), context: entry.context, playedAt: entry.played_at })).filter((e) => e.track);
}

export async function fetchTopTracks(range = 'short_term') {
  const page = await get('/me/top/tracks', { limit: TOP_LIMIT, time_range: range });
  return (page.items ?? []).map((t) => toTrack(t)).filter(Boolean);
}

export async function fetchTopArtists(range = 'short_term') {
  const page = await get('/me/top/artists', { limit: TOP_LIMIT, time_range: range });
  return (page.items ?? []).map(toArtist).filter(Boolean);
}

export async function fetchSavedAlbums() {
  const items = await collect(`/me/albums?limit=${PAGE_SIZE}`, 200);
  return items.map((e) => toAlbum(e.album)).filter(Boolean);
}

export async function fetchFollowedArtists() {
  const artists = [];
  let next = `/me/following?type=artist&limit=${PAGE_SIZE}`;
  while (next && artists.length < 200) {
    const page = await get(next);
    artists.push(...(page.artists?.items ?? []));
    next = page.artists?.next;
  }
  return artists.map(toArtist).filter(Boolean);
}

export async function fetchAlbum(id) {
  const album = await get(`/albums/${encodeURIComponent(id)}`);
  const tracks = (album.tracks?.items ?? []).map((t) => toTrack({ ...t, type: 'track' }, album)).filter(Boolean);
  return { ...toAlbum(album), tracks };
}

export async function fetchArtist(id) {
  const [artist, albums] = await Promise.all([
    get(`/artists/${encodeURIComponent(id)}`),
    get(`/artists/${encodeURIComponent(id)}/albums`, { include_groups: 'album,single', limit: 10 }).catch(() => ({ items: [] })),
  ]);
  const found = await get('/search', { q: `artist:"${artist.name.replaceAll('"', '')}"`, type: 'track', limit: SEARCH_LIMIT });
  const tracks = (found.tracks?.items ?? []).filter((t) => t.artists.some((a) => a.id === id)).map((t) => toTrack(t)).filter(Boolean);
  return { ...toArtist(artist), followers: artist.followers?.total ?? null, tracks, albums: (albums.items ?? []).map(toAlbum).filter(Boolean) };
}

export async function search(query) {
  const page = await get('/search', { q: query, type: 'track,artist,album,playlist', limit: SEARCH_LIMIT });
  return {
    tracks: (page.tracks?.items ?? []).map((t) => toTrack(t)).filter(Boolean),
    artists: (page.artists?.items ?? []).map(toArtist).filter(Boolean),
    albums: (page.albums?.items ?? []).map(toAlbum).filter(Boolean),
    playlists: (page.playlists?.items ?? []).map(toPlaylist).filter(Boolean),
  };
}

const SEARCH_KINDS = {
  track: { key: 'tracks', map: (t) => toTrack(t) },
  artist: { key: 'artists', map: (a) => toArtist(a) },
  album: { key: 'albums', map: (a) => toAlbum(a) },
  playlist: { key: 'playlists', map: (p) => toPlaylist(p) },
};

// Une seule catégorie, page par page : sert aux onglets de la recherche.
export async function searchKind(query, type, offset = 0) {
  const kind = SEARCH_KINDS[type];
  const page = await get('/search', { q: query, type, limit: SEARCH_LIMIT, offset });
  const block = page[kind.key] ?? {};
  return { items: (block.items ?? []).map(kind.map).filter(Boolean), more: Boolean(block.next) };
}

export async function likedStates(tracks) {
  const states = new Map();
  for (let i = 0; i < tracks.length; i += CONTAINS_MAX) {
    const chunk = tracks.slice(i, i + CONTAINS_MAX);
    const values = await call('GET', '/me/library/contains', { params: { uris: chunk.map((t) => t.uri).join(',') } });
    chunk.forEach((t, j) => states.set(t.id, Boolean(values?.[j])));
  }
  return states;
}

export async function setLiked(track, liked) {
  await call(liked ? 'PUT' : 'DELETE', '/me/library', { params: { uris: track.uri } });
  for (const key of cache.keys()) if (key.startsWith(LIKED_PATH)) cache.delete(key);
  await invalidateApi(LIKED_PATH).catch((error) => console.warn('Invalidation des titres likés impossible', error));
}

const TOP_FULL = 50;
const WRITE_BATCH = 100;
const MARKET = 'from_token';

export async function fetchTop(kind, range, limit = TOP_FULL) {
  const page = await get(`/me/top/${kind}`, { limit, time_range: range });
  return (page.items ?? []).map(kind === 'artists' ? toArtist : (t) => toTrack(t)).filter(Boolean);
}

export async function fetchArtistInfo(id) {
  return toArtist(await get(`/artists/${encodeURIComponent(id)}`));
}

export async function fetchArtistAlbums(id) {
  const page = await get(`/artists/${encodeURIComponent(id)}/albums`, { include_groups: 'album,single', limit: 10 });
  return (page.items ?? []).map(toAlbum).filter(Boolean);
}

export async function searchTracks(query, limit = SEARCH_LIMIT) {
  const page = await get('/search', { q: query, type: 'track', limit: Math.min(limit, SEARCH_LIMIT) });
  return (page.tracks?.items ?? []).map((t) => toTrack(t)).filter(Boolean);
}

// Lus avec le pays du compte : sans lui, Spotify ne dit pas quels titres sont grisés.
export async function fetchPlaylistAvailability(id) {
  const entries = await collect(`/playlists/${encodeURIComponent(id)}/items?limit=${PAGE_SIZE}&market=${MARKET}`, 1000);
  return entries.map((e, position) => {
    const raw = e?.item ?? e?.track;
    const track = toTrack(raw);
    return track && { track, position, playable: raw.is_playable !== false };
  }).filter(Boolean);
}

export async function searchPlayable(query) {
  const page = await get('/search', { q: query, type: 'track', limit: SEARCH_LIMIT, market: MARKET });
  return (page.tracks?.items ?? []).filter((t) => t?.is_playable !== false).map((t) => toTrack(t)).filter(Boolean);
}

export async function forgetCached(prefix) {
  for (const key of cache.keys()) if (key.startsWith(prefix)) cache.delete(key);
  await invalidateApi(prefix).catch((error) => console.warn(`Invalidation de ${prefix} impossible`, error));
}

// Une session ouverte avant l'ajout des droits d'écriture renvoie 403 : il faut se reconnecter à Spotify.
async function write(method, path, options) {
  try {
    return await call(method, path, options);
  } catch (error) {
    if (/Spotify 403/.test(error.message)) throw new Error('Spotify refuse la modification : reconnecte Spotify dans les réglages pour autoriser les playlists');
    throw error;
  }
}

async function touchedPlaylist(id) {
  await Promise.all([forgetCached(`/playlists/${encodeURIComponent(id)}`), forgetCached('/me/playlists')]);
}

export async function addToPlaylist(id, uris, position = null) {
  for (let start = 0; start < uris.length; start += WRITE_BATCH) {
    const data = { uris: uris.slice(start, start + WRITE_BATCH), ...(position === null ? {} : { position: position + start }) };
    await write('POST', `/playlists/${encodeURIComponent(id)}/items`, { data });
  }
  await touchedPlaylist(id);
}

export async function removeFromPlaylist(id, uris) {
  for (let start = 0; start < uris.length; start += WRITE_BATCH) {
    await write('DELETE', `/playlists/${encodeURIComponent(id)}/items`, { data: { items: uris.slice(start, start + WRITE_BATCH).map((uri) => ({ uri })) } });
  }
  await touchedPlaylist(id);
}

// Le premier lot remplace tout le contenu, les suivants s'ajoutent à la fin.
export async function replacePlaylist(id, uris) {
  await write('PUT', `/playlists/${encodeURIComponent(id)}/items`, { data: { uris: uris.slice(0, WRITE_BATCH) } });
  if (uris.length > WRITE_BATCH) await addToPlaylist(id, uris.slice(WRITE_BATCH));
  await touchedPlaylist(id);
}

export async function createPlaylist({ name, description = '', isPublic = false }) {
  const created = await write('POST', '/me/playlists', { data: { name, description, public: isPublic } });
  if (!created?.id) throw new Error('Spotify n’a pas créé la playlist.');
  await forgetCached('/me/playlists');
  return toPlaylist(created);
}

export async function updatePlaylist(id, details) {
  await write('PUT', `/playlists/${encodeURIComponent(id)}`, { data: details });
  await touchedPlaylist(id);
}

export const isEditable = (playlist, me) => Boolean(playlist && me && (playlist.ownerId === me.id || playlist.collaborative));

export async function fetchTrack(id) {
  return toTrack(await get(`/tracks/${encodeURIComponent(id)}`));
}
