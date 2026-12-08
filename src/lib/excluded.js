import { readJson, writeJson } from './prefs.js';
import { sendFeedback } from './listenbrainz.js';

// Titres sortis des recommandations : ni leur artiste ni eux ne nourrissent plus les Découvertes,
// et ListenBrainz reçoit un « je n'aime pas » (score −1). Spotify n'offre aucune API pour son propre profil de goût.
const STORE_KEY = 'recommend.excluded';

let excluded = {};
const ready = readJson(STORE_KEY, {}).then((stored) => { excluded = stored && typeof stored === 'object' ? stored : {}; });

export const isExcluded = (uri) => Boolean(uri && excluded[uri]);

export async function excludedArtists() {
  await ready;
  return new Set(Object.values(excluded).map((entry) => entry.artist).filter(Boolean));
}

export async function excludedUris() {
  await ready;
  return new Set(Object.keys(excluded));
}

// Renvoie vrai si ListenBrainz a pris l'avis en compte.
export async function setExcluded(track, value) {
  await ready;
  if (!track?.uri) return false;
  const entry = { artist: track.artists?.[0] ?? '', title: track.name ?? '', at: Date.now() };
  if (value) excluded[track.uri] = entry;
  else delete excluded[track.uri];
  writeJson(STORE_KEY, excluded);
  return sendFeedback([{ artist: entry.artist, track: entry.title }], value ? -1 : 0).then((reply) => reply.sent > 0, () => false);
}
