// Erreur d'API lisible : quel service, quelle action, quel code et pourquoi, au lieu d'un « Spotify 403 » muet.
const HISTORY_MAX = 30;
const history = [];

// Du plus précis au plus général : le premier préfixe qui colle donne le nom de l'action.
const SPOTIFY_ACTIONS = [
  ['/me/player/devices', 'liste des appareils'],
  ['/me/player/recently-played', 'écoutes récentes'],
  ['/me/player/queue', 'file d’attente'],
  ['/me/player/play', 'lancement de la lecture'],
  ['/me/player/pause', 'pause'],
  ['/me/player/next', 'titre suivant'],
  ['/me/player/previous', 'titre précédent'],
  ['/me/player/seek', 'déplacement dans le titre'],
  ['/me/player/volume', 'volume'],
  ['/me/player/shuffle', 'lecture aléatoire'],
  ['/me/player/repeat', 'répétition'],
  ['/me/player', 'lecture en cours'],
  ['/me/tracks/contains', 'état des likes'],
  ['/me/tracks', 'titres likés'],
  ['/me/library', 'like'],
  ['/me/albums', 'albums enregistrés'],
  ['/me/following', 'artistes suivis'],
  ['/me/playlists', 'tes playlists'],
  ['/me/top', 'tes tops'],
  ['/me', 'profil'],
  ['/playlists', 'playlist'],
  ['/albums', 'album'],
  ['/artists', 'artiste'],
  ['/tracks', 'titre'],
  ['/search', 'recherche'],
  ['/browse', 'découverte'],
  ['/recommendations', 'recommandations'],
];

const SBM_ACTIONS = [
  ['/streams', 'téléchargement du son'],
  ['/search', 'recherche du titre'],
  ['/tracks', 'fiche du titre'],
];

export function actionOf(service, path) {
  const route = String(path ?? '').split('?')[0];
  const table = service === 'Spotify' ? SPOTIFY_ACTIONS : service === "SB'Music" ? SBM_ACTIONS : [];
  return table.find(([prefix]) => route.startsWith(prefix))?.[1] ?? (route || 'requête');
}

function reasonOf(status, detail, retryAfter, service) {
  if (status === 0) return 'réseau injoignable, vérifie ta connexion';
  if (status === 400) return detail || 'requête refusée';
  if (status === 401) return `session expirée, reconnecte ${service} dans les Réglages`;
  if (status === 403) {
    if (/premium/i.test(detail ?? '')) return 'Spotify Premium requis';
    if (/scope/i.test(detail ?? '')) return 'autorisation manquante, reconnecte-toi';
    return detail ? `accès refusé : ${detail}` : 'accès refusé';
  }
  if (/no active device/i.test(detail ?? '')) return 'aucun appareil Spotify actif, ouvre Spotify sur un appareil';
  if (status === 404) return detail && !/not found/i.test(detail) ? `introuvable : ${detail}` : 'introuvable (aucun appareil actif, ou élément supprimé)';
  if (status === 429) return retryAfter ? `trop de requêtes, réessaie dans ${retryAfter} s` : 'trop de requêtes, réessaie dans un moment';
  if (status >= 500) return `${service} est en panne pour le moment`;
  return detail || 'réponse inattendue';
}

// Le message d'erreur que renvoie l'API elle-même (Spotify : {error:{message}}, OAuth : {error, error_description}).
export function detailOf(data) {
  const body = typeof data === 'string' ? (() => { try { return JSON.parse(data); } catch { return null; } })() : data;
  const error = body?.error;
  if (typeof error === 'string') return body.error_description || error;
  return error?.message || body?.message || null;
}

export class ApiError extends Error {
  constructor({ service, path = '', action = actionOf(service, path), status = 0, detail = null, retryAfter = null }) {
    super(`${service} · ${action} : ${reasonOf(status, detail, retryAfter, service)}`);
    this.name = 'ApiError';
    Object.assign(this, { service, action, path: String(path).split('?')[0], status, detail, retryAfter, at: new Date() });
    history.unshift(this);
    history.length = Math.min(history.length, HISTORY_MAX);
  }
}

export const recentApiErrors = () => [...history];
export const apiErrorFor = (message) => history.find((error) => error.message === message) ?? null;
