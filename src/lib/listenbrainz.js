import { CapacitorHttp } from '@capacitor/core';
import { readSecret, writeSecret, forgetSecret } from './secure.js';
import { readJson, writeJson, wait } from './prefs.js';
import { onScrobble, setExternalHistory, dayOf } from './history.js';

// ListenBrainz : écoutes envoyées pendant la lecture, et historique importé puis fusionné avec celui de l'app.
// Chaque utilisateur relie son propre compte avec le jeton de son profil : rien ne passe par un compte commun.
const API_URL = 'https://api.listenbrainz.org/1';
export const TOKEN_PAGE = 'https://listenbrainz.org/settings/';
export const EMAIL_PAGE = 'https://musicbrainz.org/account/edit';
const TOKEN_KEY = 'listenbrainz.token';
const ACCOUNT_KEY = 'listenbrainz.account';
const HISTORY_KEY = 'listenbrainz.history';
const AGENT = 'SpotiRust-mobile/0.1';
const CALL_GAP_MS = 1000;
const RESET_MAX_S = 60;
const LISTENS_PER_PAGE = 1000;
const IMPORT_PAGES = 20;
const MAX_TRACKS = 5000;
const MAX_TEXT = 160;
const PENDING_LIMIT = 500;
const FEEDBACK_MAX = 100;
// Avant le lancement de Last.fm : une date plus ancienne est forcément fausse.
const OLDEST_LISTEN = 1_033_430_400;
const TOKEN_PATTERN = /^[A-Za-z0-9-]{1,64}$/;
const USER_PATTERN = /^[A-Za-z0-9._-]+$/;
const MBID_PATTERN = /^[0-9a-f-]{36}$/i;

const clip = (value) => (typeof value === 'string' ? value.slice(0, MAX_TEXT) : '');
const keyOf = (artist, name) => `${artist.split(', ')[0].toLowerCase()}\u0001${name.toLowerCase()}`;

let account = { user: null, problem: null, scrobble: true };
let token = null;
let history = { tracks: {}, days: {}, first: 0, newest: 0 };
let nextCall = 0;
const pending = [];
const listeners = new Set();

export const listenbrainzAccount = () => account;
export function onListenbrainzChange(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function remember(patch) {
  account = { ...account, ...patch };
  writeJson(ACCOUNT_KEY, account);
  for (const listener of listeners) listener(account);
}

class ListenbrainzError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function call(method, path, { params, data, auth = true } = {}) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const delay = nextCall - Date.now();
    if (delay > 0) await wait(delay);
    nextCall = Date.now() + CALL_GAP_MS;
    const res = await CapacitorHttp.request({
      method,
      url: `${API_URL}${path}`,
      params: params && Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])),
      data,
      headers: { 'User-Agent': AGENT, ...(auth && token ? { Authorization: `Token ${token}` } : {}), ...(data ? { 'Content-Type': 'application/json' } : {}) },
    });
    const header = (name) => Number(res.headers?.[name] ?? res.headers?.[name.toLowerCase()]);
    const reset = Math.min(Number.isFinite(header('X-RateLimit-Reset-In')) ? header('X-RateLimit-Reset-In') : 1, RESET_MAX_S);
    if (header('X-RateLimit-Remaining') === 0 || res.status === 429) nextCall = Date.now() + reset * 1000;
    if (res.status === 429 && attempt === 0) continue;
    const body = typeof res.data === 'string' ? (() => { try { return JSON.parse(res.data); } catch { return null; } })() : res.data;
    if (res.status >= 400) throw new ListenbrainzError(res.status, body?.error ?? 'erreur');
    return body;
  }
  throw new ListenbrainzError(429, 'trop de requêtes');
}

export const listenbrainzReady = (async () => {
  const [stored, saved, storedHistory] = await Promise.all([readSecret(TOKEN_KEY).catch(() => null), readJson(ACCOUNT_KEY), readJson(HISTORY_KEY)]);
  token = typeof stored === 'string' ? stored : null;
  if (saved && token) account = { user: saved.user ?? null, problem: saved.problem ?? null, scrobble: saved.scrobble !== false };
  if (storedHistory?.tracks && storedHistory?.days) history = { first: 0, newest: 0, ...storedHistory };
  setExternalHistory(history);
})().catch((error) => console.warn('ListenBrainz : état illisible', error));

export async function linkListenbrainz(raw) {
  const candidate = raw.trim();
  if (!TOKEN_PATTERN.test(candidate)) throw new Error('Le jeton est une suite de lettres, de chiffres et de tirets.');
  let body;
  try {
    const res = await CapacitorHttp.get({ url: `${API_URL}/validate-token`, headers: { 'User-Agent': AGENT, Authorization: `Token ${candidate}` } });
    body = typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
  } catch (error) {
    throw new Error(`ListenBrainz ne répond pas : ${error.message}`);
  }
  const user = body?.valid === true && typeof body.user_name === 'string' ? body.user_name : null;
  if (!user) throw new Error('Jeton refusé par ListenBrainz.');
  token = candidate;
  await writeSecret(TOKEN_KEY, candidate);
  remember({ user, problem: null });
  return user;
}

export async function logoutListenbrainz() {
  token = null;
  await forgetSecret(TOKEN_KEY).catch((error) => console.warn('Jeton ListenBrainz non effacé', error));
  remember({ user: null, problem: null });
}

export function setScrobbling(enabled) {
  remember({ scrobble: enabled });
}

// Message commun aux réglages et à l'alerte : ListenBrainz refuse les écoutes tant que l'adresse e-mail n'est pas vérifiée.
export function problemText(problem) {
  if (!problem) return '';
  if (/email/i.test(problem)) return 'ListenBrainz refuse tes écoutes : l’adresse e-mail de ton compte n’est pas vérifiée. Vérifie-la sur musicbrainz.org/account/edit ; si le mail n’arrive pas, écris à support@metabrainz.org.';
  return `ListenBrainz refuse tes écoutes : ${problem}`;
}

function listen(track, timestamp) {
  const id = track.uri?.split(':').pop();
  const metadata = {
    artist_name: clip(track.artists[0] ?? ''),
    track_name: clip(track.name),
    additional_info: { submission_client: 'SpotiRust', music_service: 'spotify.com', duration_ms: track.durationMs, ...(id ? { spotify_id: `https://open.spotify.com/track/${id}` } : {}) },
  };
  if (track.album) metadata.release_name = clip(track.album);
  return timestamp ? { listened_at: timestamp, track_metadata: metadata } : { track_metadata: metadata };
}

// Un 401 peut venir d'autre chose que le jeton (adresse e-mail non vérifiée) : le compte n'est délié que si le jeton ne vaut plus rien.
async function submit(kind, payload) {
  if (!token) return;
  try {
    await call('POST', '/submit-listens', { data: { listen_type: kind, payload } });
    if (account.problem) remember({ problem: null });
  } catch (error) {
    if (error.status === 401) {
      const check = await call('GET', '/validate-token').catch(() => null);
      if (check?.valid === false) await logoutListenbrainz();
      else remember({ problem: clip(error.message) });
    }
    throw error;
  }
}

const ready = (track) => token && account.user && account.scrobble && track?.artists?.[0] && track?.name;

export function announcePlaying(track) {
  if (!ready(track)) return;
  submit('playing_now', [listen(track, 0)]).catch((error) => console.warn('ListenBrainz : lecture en cours non transmise', error));
}

async function scrobble(track, startedAt) {
  if (!ready(track) || startedAt < OLDEST_LISTEN) return;
  pending.push({ track, startedAt });
  const batch = pending.splice(0, pending.length);
  try {
    await submit(batch.length === 1 ? 'single' : 'import', batch.map((entry) => listen(entry.track, entry.startedAt)));
  } catch (error) {
    console.warn('ListenBrainz : écoute non transmise', error);
    // Seules les pannes de réseau et les limites valent un nouvel essai ; un refus se répéterait.
    if (!error.status || error.status === 429 || error.status >= 500) pending.unshift(...batch.slice(0, PENDING_LIMIT));
  }
}

// ListenBrainz ne reconnaît un titre que par son identifiant MusicBrainz : il est d'abord cherché par nom.
async function recordingId({ artist, track }) {
  const body = await call('GET', '/metadata/lookup/', { params: { artist_name: clip(artist), recording_name: clip(track) } });
  return MBID_PATTERN.test(body?.recording_mbid ?? '') ? body.recording_mbid : null;
}

// Avis sur des titres : 1 aimé, −1 à écarter des recommandations, 0 sans avis.
export async function sendFeedback(tracks, score) {
  await listenbrainzReady;
  if (!token || !account.user) return { sent: 0, unknown: 0 };
  let sent = 0;
  let unknown = 0;
  for (const entry of tracks.slice(0, FEEDBACK_MAX).filter((t) => t.artist && t.track)) {
    const id = await recordingId(entry);
    if (!id) {
      unknown += 1;
      continue;
    }
    await call('POST', '/feedback/recording-feedback', { data: { recording_mbid: id, score: Math.max(-1, Math.min(1, score)) } });
    sent += 1;
  }
  return { sent, unknown };
}

export function sendLike(track, liked) {
  if (!track?.name) return;
  sendFeedback([{ artist: track.artists[0] ?? '', track: track.name }], liked ? 1 : 0)
    .catch((error) => console.warn('ListenBrainz : like non transmis', error));
}

function addPlays(plays) {
  for (const play of plays) {
    const artist = clip(play.artist);
    const name = clip(play.name);
    if (!artist || !name || !Number.isFinite(play.at)) continue;
    const entry = history.tracks[keyOf(artist, name)] ??= { n: 0, last: 0, name, artist };
    entry.n += 1;
    entry.last = Math.max(entry.last, play.at);
    const day = dayOf(new Date(play.at * 1000));
    history.days[day] = (history.days[day] ?? 0) + 1;
    history.first = history.first ? Math.min(history.first, play.at) : play.at;
  }
  const keys = Object.keys(history.tracks);
  if (keys.length > MAX_TRACKS) {
    for (const key of keys.sort((a, b) => history.tracks[a].n - history.tracks[b].n).slice(0, keys.length - MAX_TRACKS)) delete history.tracks[key];
  }
}

async function recent(before) {
  if (!USER_PATTERN.test(account.user ?? '')) throw new Error('nom de compte inattendu');
  const body = await call('GET', `/user/${account.user}/listens`, { params: { count: LISTENS_PER_PAGE, ...(before > 0 ? { max_ts: before } : {}) } });
  return (body?.payload?.listens ?? []).map((entry) => ({
    artist: clip(entry?.track_metadata?.artist_name),
    name: clip(entry?.track_metadata?.track_name),
    at: entry?.listened_at,
  })).filter((play) => play.artist && play.name && Number.isFinite(play.at));
}

let syncing = null;

// Remonte le temps page par page jusqu'à la dernière écoute déjà importée ; la première fois, 20 000 au plus.
export function syncListenbrainz(onProgress = () => {}) {
  syncing ??= (async () => {
    await listenbrainzReady;
    if (!account.user) throw new Error('compte ListenBrainz non relié');
    const known = history.newest;
    let before = 0;
    let newest = known;
    let added = 0;
    for (let page = 1; page <= IMPORT_PAGES; page++) {
      const tracks = await recent(before);
      const fresh = tracks.filter((play) => play.at > known);
      addPlays(fresh);
      added += fresh.length;
      for (const play of fresh) newest = Math.max(newest, play.at);
      onProgress(added, page);
      if (tracks.length === 0 || fresh.length < tracks.length) break;
      before = Math.min(...tracks.map((play) => play.at));
    }
    history.newest = newest;
    history.syncedAt = Date.now();
    writeJson(HISTORY_KEY, history);
    setExternalHistory(history);
    return added;
  })().finally(() => { syncing = null; });
  return syncing;
}

export function forgetListenbrainzHistory() {
  history = { tracks: {}, days: {}, first: 0, newest: 0 };
  writeJson(HISTORY_KEY, null);
  setExternalHistory(history);
}

export const listenbrainzSyncedAt = () => history.syncedAt ?? 0;
export const listenbrainzHistorySize = () => Object.values(history.tracks).reduce((sum, entry) => sum + entry.n, 0);

const SYNC_EVERY_MS = 6 * 60 * 60 * 1000;
const SYNC_DELAY_MS = 30000;

export async function initListenbrainz(player) {
  await listenbrainzReady;
  let announced = null;
  player.addEventListener('track', ({ detail }) => {
    if (detail.status !== 'playing' || detail.track.uri === announced) return;
    announced = detail.track.uri;
    announcePlaying(detail.track);
  });
  onScrobble((track, startedAt) => { scrobble(track, startedAt); });
  const sync = () => { if (account.user) syncListenbrainz().catch((error) => console.warn('ListenBrainz : import en échec', error)); };
  setTimeout(sync, SYNC_DELAY_MS);
  setInterval(sync, SYNC_EVERY_MS);
}
