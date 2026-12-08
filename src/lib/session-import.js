import { spotifyAuth, clearSpotifyCache, fetchMe } from './spotify.js';
import { sbmAuth, SBM_SECRET_KEY } from './sbm.js';
import { writeSecret } from './secure.js';

const CLIENT_ID_PATTERN = /^[0-9a-f]{32}$/i;

const isSession = (value) => value && typeof value === 'object'
  && typeof value.accessToken === 'string' && typeof value.refreshToken === 'string' && value.refreshToken.length > 0
  && Number.isFinite(value.expiresAt)
  && (value.clientId === undefined || (typeof value.clientId === 'string' && CLIENT_ID_PATTERN.test(value.clientId)));

const pick = ({ accessToken, refreshToken, expiresAt, clientId }) => ({ accessToken, refreshToken, expiresAt, ...(clientId ? { clientId } : {}) });

// Texte copié depuis le PC (ou lien dev-import#…) : {"spotify":{accessToken, refreshToken, expiresAt, clientId?}, "sbm"?, "sbmSecret"?}
export function parseSessions(raw) {
  const text = String(raw ?? '').trim();
  const encoded = text.includes('#') ? text.slice(text.indexOf('#') + 1) : text;
  let payload;
  try {
    payload = JSON.parse(encoded.startsWith('{') ? encoded : decodeURIComponent(encoded));
  } catch {
    throw new Error('Texte collé illisible : copie-le en entier');
  }
  if (!payload || typeof payload !== 'object') throw new Error('Texte collé illisible : copie-le en entier');
  if (payload.spotify && !isSession(payload.spotify)) throw new Error('Session Spotify invalide : réexporte-la depuis le PC');
  if (payload.sbm && !isSession(payload.sbm)) throw new Error("Session SB'Music invalide");
  if (payload.sbmSecret && typeof payload.sbmSecret !== 'string') throw new Error("Secret SB'Music invalide");
  if (!payload.spotify && !payload.sbm) throw new Error('Aucune session dans le texte collé');
  return payload;
}

// La session n'est gardée que si Spotify l'accepte vraiment ; sinon l'ancienne reste en place.
async function importSpotify(session) {
  const previous = spotifyAuth.session;
  await spotifyAuth.importSession(pick(session));
  try {
    await clearSpotifyCache();
    await fetchMe();
  } catch (error) {
    if (previous) await spotifyAuth.importSession(previous).catch((restoreError) => console.warn('Ancienne session Spotify non restaurée', restoreError));
    else await spotifyAuth.logout();
    throw new Error(`Spotify refuse cette session (${error.message}) : réexporte-la depuis le PC`);
  }
}

export async function importSessions(raw) {
  const payload = parseSessions(raw);
  if (payload.spotify) await importSpotify(payload.spotify);
  if (payload.sbmSecret) await writeSecret(SBM_SECRET_KEY, payload.sbmSecret);
  if (payload.sbm) {
    await writeSecret(sbmAuth.storageKey, pick(payload.sbm));
    await sbmAuth.load();
  }
  return { spotify: Boolean(payload.spotify), sbm: Boolean(payload.sbm) };
}
