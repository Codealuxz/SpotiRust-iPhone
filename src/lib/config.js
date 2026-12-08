const SCHEME = 'fr.codealuxz.spotirust';

export const SPOTIFY = {
  clientId: import.meta.env.VITE_SPOTIFY_CLIENT_ID,
  authorizeUrl: 'https://accounts.spotify.com/authorize',
  tokenUrl: 'https://accounts.spotify.com/api/token',
  api: 'https://api.spotify.com/v1',
  redirectUri: `${SCHEME}://spotify-callback`,
  scopes: 'user-read-private user-read-email user-read-recently-played user-top-read user-library-read user-library-modify user-follow-read playlist-read-private playlist-read-collaborative playlist-modify-private playlist-modify-public user-read-playback-state user-modify-playback-state',
};

export const SBM = {
  clientId: import.meta.env.VITE_SBM_CLIENT_ID,
  authorizeUrl: 'https://sb-music.com/oauth/authorize',
  tokenUrl: 'https://sb-music.com/oauth/token',
  api: 'https://sb-music.com/api/v1',
  redirectUri: `${SCHEME}://sbm-callback`,
  scopes: 'streaming user-read-profile',
  rateLimit: { requests: 36, windowMs: 30_000 },
};

export const PREFETCH_AHEAD = 1;
export const MATCH_RETRY_AFTER_MS = 7 * 24 * 3600 * 1000;

export const SYNC_ENDPOINT = 'wss://jam.codealuxz.fr/jam';
