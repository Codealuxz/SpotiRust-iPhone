import { CapacitorHttp } from '@capacitor/core';
import { Preferences } from '@capacitor/preferences';
import { OAuthClient } from './oauth.js';
import { ApiError, detailOf } from './api-error.js';
import { SBM, MATCH_RETRY_AFTER_MS } from './config.js';
import { pickMatch, searchQuery, rankCandidates } from './match.js';

export const SBM_SECRET_KEY = 'sbm.clientSecret';
export const sbmAuth = new OAuthClient({ name: "SB'Music", ...SBM, secretKey: SBM_SECRET_KEY });

const sent = [];
async function throttle() {
  for (;;) {
    const now = Date.now();
    while (sent.length && now - sent[0] > SBM.rateLimit.windowMs) sent.shift();
    if (sent.length < SBM.rateLimit.requests) {
      sent.push(now);
      return;
    }
    await new Promise((r) => setTimeout(r, SBM.rateLimit.windowMs - (now - sent[0]) + 50));
  }
}

async function request(path, options = {}, attempt = 0) {
  await throttle();
  let res;
  try {
    res = await CapacitorHttp.get({
      url: SBM.api + path,
      headers: { Authorization: `Bearer ${await sbmAuth.accessToken()}` },
      ...options,
    });
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError({ service: "SB'Music", path, status: 0, detail: error.message });
  }
  if (res.status === 401 && attempt === 0) {
    await sbmAuth.refresh();
    return request(path, options, 1);
  }
  if (res.status === 429 && attempt < 3) {
    const wait = Number(res.headers['Retry-After'] ?? res.headers['retry-after'] ?? res.data?.retryAfter ?? 10);
    await new Promise((r) => setTimeout(r, wait * 1000));
    return request(path, options, attempt + 1);
  }
  if (res.status !== 200) {
    const retryAfter = res.headers?.['Retry-After'] ?? res.headers?.['retry-after'] ?? null;
    throw new ApiError({ service: "SB'Music", path, status: res.status, detail: options.responseType ? null : detailOf(res.data), retryAfter });
  }
  return res.data;
}

const pending = new Map();
// Derniers résultats de recherche par titre : base des propositions quand aucun ne colle.
const lastResults = new Map();
const SUGGESTION_COUNT = 3;
const SEARCH_LIMIT = 20;

export async function resolveTrack(track) {
  const key = `match.${track.id}`;
  const { value } = await Preferences.get({ key });
  if (value) {
    const cached = JSON.parse(value);
    if (cached.match || Date.now() - cached.at < MATCH_RETRY_AFTER_MS) return cached.match;
  }
  if (pending.has(track.id)) return pending.get(track.id);
  const job = (async () => {
    // Le paramètre type, pourtant documenté, fait renvoyer un objet vide.
    const data = await request(`/search?q=${encodeURIComponent(searchQuery(track))}&limit=10`);
    const results = data?.tracks ?? [];
    lastResults.set(track.id, results);
    const match = pickMatch(track, results);
    await Preferences.set({ key, value: JSON.stringify({ match, at: Date.now() }) });
    return match;
  })().finally(() => pending.delete(track.id));
  pending.set(track.id, job);
  return job;
}

export async function matchSuggestions(track) {
  let results = lastResults.get(track.id);
  if (!results) {
    const data = await request(`/search?q=${encodeURIComponent(searchQuery(track))}&limit=10`);
    results = data?.tracks ?? [];
    if (!results.length) {
      const loose = await request(`/search?q=${encodeURIComponent(track.name)}&limit=10`);
      results = loose?.tracks ?? [];
    }
    lastResults.set(track.id, results);
  }
  return rankCandidates(track, results).slice(0, SUGGESTION_COUNT);
}

// Recherche libre, pour quand aucune des versions proposées n'est la bonne.
export async function searchVersions(query, limit = SEARCH_LIMIT) {
  const text = query.trim();
  if (!text) return [];
  const data = await request(`/search?q=${encodeURIComponent(text)}&limit=${limit}`);
  return data?.tracks ?? [];
}

export async function currentMatch(track) {
  const { value } = await Preferences.get({ key: `match.${track.id}` });
  if (!value) return null;
  try {
    return JSON.parse(value).match ?? null;
  } catch {
    return null;
  }
}

// Le choix de l'utilisateur remplace la correspondance enregistrée : plus de recherche pour ce titre.
export async function chooseMatch(track, candidate) {
  await Preferences.set({ key: `match.${track.id}`, value: JSON.stringify({ match: candidate, at: Date.now(), chosen: true }) });
}

function base64ToBytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

// Le lecteur natif télécharge lui-même le flux : 5 Mo qui ne transitent plus par le JS.
export async function streamAccess(sbmId) {
  await throttle();
  return { url: `${SBM.api}/streams/${encodeURIComponent(sbmId)}`, token: await sbmAuth.accessToken() };
}

export const refreshSbmToken = () => sbmAuth.refresh();

// Requête native obligatoire : la redirection de /streams renvoie 403 dès qu'un en-tête Origin étranger est présent.
export async function downloadStream(sbmId) {
  const data = await request(`/streams/${encodeURIComponent(sbmId)}`, { responseType: 'arraybuffer' });
  return new Blob([typeof data === 'string' ? base64ToBytes(data) : data], { type: 'audio/webm' });
}
