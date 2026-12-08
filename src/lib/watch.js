import { Capacitor, registerPlugin } from '@capacitor/core';
import { LOCAL_DEVICE } from './devices.js';
import { fetchMe, fetchPlaylists, fetchPlaylistTracks, fetchLikedTracks, fetchRecent, fetchTopTracks, fetchSavedAlbums, fetchAlbum } from './spotify.js';
import { desktopMix } from './mixes.js';

// Relais de l'Apple Watch (ios/App/App/WatchPlugin.swift) : app ouverte, c'est la page qui exécute ses commandes.
const Watch = registerPlugin('Watch');
const enabled = Capacitor.getPlatform() === 'ios' && Capacitor.isPluginAvailable('Watch');
const LOCAL_NAME = 'Cet iPhone';
const WATCH_DEVICE = 'watch';
const WATCH_QUEUE = 8;
const SHELF_MAX = 12;
const LIBRARY_FIRST_MS = 4000;
const LIST_MAX = 60;
// Les pochettes Spotify existent en 64 px : la montre charge celles-là, pas les 640 px.
const THUMBS = [[/ab67616d0000b273|ab67616d00001e02/, 'ab67616d00004851'], [/mosaic\.scdn\.co\/(640|300)\//, 'mosaic.scdn.co/60/']];
const thumb = (url) => (url ? THUMBS.reduce((value, [from, to]) => value.replace(from, to), url) : null);
const settled = (promise) => promise.catch((error) => { console.warn('Montre : bibliothèque partielle', error); return null; });

function trackEntry(track) {
  return { kind: 'track', id: track.id, uri: `spotify:track:${track.id}`, name: track.name, subtitle: track.artists.join(', '), ...(track.cover ? { image: thumb(track.cover) } : {}) };
}

function collectionEntry(item) {
  const subtitle = item.kind === 'album' ? item.artists.join(', ') : `${item.count} titres`;
  return { kind: item.kind, id: item.id, uri: `spotify:${item.kind}:${item.id}`, name: item.name, subtitle, ...(item.cover ? { image: thumb(item.cover) } : {}) };
}

// Tout vient du cache de l'app (mêmes appels que l'accueil) : la montre ne coûte aucune requête Spotify de plus.
async function buildLibrary() {
  const [me, playlists, recent, tops, albums] = await Promise.all([fetchMe(), fetchPlaylists(), fetchRecent(), fetchTopTracks(), fetchSavedAlbums()].map(settled));
  const recentTracks = [...new Map((recent ?? []).map((entry) => [entry.track.id, entry.track])).values()].slice(0, SHELF_MAX);
  const mixes = ['releases', 'discover'].map((kind) => desktopMix(kind, playlists, me?.id)).filter(Boolean);
  const tracks = { recent: recentTracks, tops: (tops ?? []).slice(0, SHELF_MAX) };
  const home = [
    { id: 'recent', title: 'Écoutés récemment', items: tracks.recent.map(trackEntry) },
    { id: 'mixes', title: 'Créés par SpotiRust', items: mixes.map(collectionEntry) },
    { id: 'tops', title: 'Tes titres du moment', items: tracks.tops.map(trackEntry) },
  ].filter((shelf) => shelf.items.length);
  const liked = { kind: 'liked', id: 'liked', uri: me?.id ? `spotify:user:${me.id}:collection` : '', name: 'Titres likés', subtitle: 'Playlist' };
  const library = [liked, ...(playlists ?? []).slice(0, LIST_MAX).map(collectionEntry), ...(albums ?? []).slice(0, LIST_MAX).map(collectionEntry)];
  return { payload: { home, library }, tracks };
}

export function initWatch({ connect, player, isLiked, toggleLike, lockToken, play }) {
  if (!enabled) return () => {};
  let shelves = { recent: [], tops: [] };
  let sentToWatch = [];

  const watchItem = (track, key) => ({ key, id: track.id, title: track.name, artist: track.artists.join(', '), artwork: track.cover ?? '', duration: (track.durationMs ?? 0) / 1000 });

  // L'iPhone garde les titres déjà prêts : le premier part tout de suite, la suite se prépare et suit.
  async function sendToWatch() {
    if (connect.remote) await connect.takeOver();
    const start = player.index;
    if (start < 0 || !player.current) return { error: 'Aucun titre à envoyer' };
    const position = player.audio.currentTime || 0;
    if (!player.audio.paused) player.toggle();
    sentToWatch = player.queue.slice(start, start + WATCH_QUEUE);
    const [first, ...rest] = sentToWatch;
    const audio = await player.fetchAudio(first);
    if (!audio?.id) return { error: 'Titre introuvable' };
    await Watch.sendQueue({ items: [watchItem(first, audio.id)], position, replace: true });
    (async () => {
      for (const track of rest) {
        const next = await player.fetchAudio(track).catch((error) => { console.warn('Montre : titre non préparé', error); return null; });
        if (next?.id) await Watch.sendQueue({ items: [watchItem(track, next.id)], position: 0, replace: false }).catch((error) => console.warn('Montre : titre non envoyé', error));
      }
    })();
    return {};
  }

  async function resumeFromWatch({ target, trackId, position }) {
    const index = Math.max(0, sentToWatch.findIndex((track) => track.id === trackId));
    if (!sentToWatch.length) return { error: 'Plus rien à reprendre' };
    await player.playQueue(sentToWatch, index, 'Apple Watch');
    if (position > 0) player.seek(Number(position));
    if (target && target !== LOCAL_DEVICE) {
      const device = (await connect.fetchDevices()).find((entry) => entry.id === target);
      if (device) await connect.transferTo(device);
    }
    return {};
  }

  async function refreshLibrary() {
    const { payload, tracks } = await buildLibrary();
    shelves = tracks;
    Watch.update({ library: payload }).catch((error) => console.warn('Montre : bibliothèque non transmise', error));
    return payload;
  }

  async function tracksOf({ kind, id, shelf }) {
    if (kind === 'track') return { tracks: shelves[shelf] ?? [], source: shelf === 'tops' ? 'Tes titres du moment' : 'Écoutés récemment' };
    if (kind === 'liked') return { tracks: await fetchLikedTracks(), source: 'Titres likés' };
    if (kind === 'album') {
      const album = await fetchAlbum(id);
      return { tracks: album.tracks, source: album.name };
    }
    const playlist = (await fetchPlaylists()).find((entry) => entry.id === id);
    return { tracks: await fetchPlaylistTracks(id), source: playlist?.name ?? 'Playlist' };
  }

  async function push({ fresh = false } = {}) {
    const track = connect.nowTrack;
    const remote = connect.remote;
    const auth = await lockToken({ fresh });
    Watch.update({
      trackId: track?.id ?? null,
      liked: track ? isLiked(track) : null,
      device: remote?.name ?? LOCAL_NAME,
      volume: remote?.supportsVolume ? remote.volume : null,
      canVolume: Boolean(remote?.supportsVolume),
      ...auth,
    }).catch((error) => console.warn('Montre : état non transmis', error));
  }

  async function run({ cmd, value, id, liked, kind, shelf, target, trackId, position }) {
    const track = trackId ? (sentToWatch.find((entry) => entry.id === trackId) ?? connect.nowTrack) : connect.nowTrack;
    switch (cmd) {
      case 'library':
        await refreshLibrary();
        return {};
      case 'playItem': {
        const { tracks, source } = await tracksOf({ kind, id, shelf });
        if (!tracks.length) return { error: 'Rien à lire ici' };
        const index = kind === 'track' ? Math.max(0, tracks.findIndex((entry) => entry.id === id)) : 0;
        await play(tracks, index, source);
        return {};
      }
      case 'like': {
        if (!track) return { error: 'Aucun titre' };
        if (Boolean(liked) !== isLiked(track) && liked !== undefined) return { liked: isLiked(track) };
        return { liked: await toggleLike(track) };
      }
      case 'volume':
        if (!connect.remote?.supportsVolume) return { error: 'Volume réglable avec les boutons de l’iPhone' };
        connect.setVolume(Number(value));
        return { volume: connect.remote.volume };
      case 'devices': {
        const devices = await connect.fetchDevices();
        const list = devices.filter((device) => device.id).map((device) => ({ id: device.id, name: device.name || 'Appareil', type: device.type ?? '', active: Boolean(device.is_active) }));
        return { devices: [{ id: LOCAL_DEVICE, name: LOCAL_NAME, type: 'Smartphone', active: !connect.remote }, ...list.filter((device) => device.id !== connect.remote?.id || device.active)] };
      }
      case 'resumeFromWatch':
        return resumeFromWatch({ target, trackId, position });
      case 'transfer': {
        if (id === WATCH_DEVICE) return sendToWatch();
        if (id === LOCAL_DEVICE) {
          if (connect.remote) await connect.takeOver();
          return {};
        }
        const device = (await connect.fetchDevices()).find((entry) => entry.id === id);
        if (!device) return { error: 'Appareil introuvable' };
        await connect.transferTo(device);
        return {};
      }
      default:
        return { error: 'Commande inconnue' };
    }
  }

  Watch.addListener('command', async (message) => {
    let result;
    try {
      result = await run(message);
    } catch (error) {
      console.warn('Montre : commande en échec', error);
      result = { error: error.message || 'Commande refusée' };
    }
    Watch.respond({ requestId: message.requestId, result }).catch((error) => console.warn('Montre : réponse perdue', error));
    push();
  });

  connect.addEventListener('change', () => push());
  window.addEventListener('spotirust:home-ready', () => settled(refreshLibrary()), { once: true });
  setTimeout(() => settled(refreshLibrary()), LIBRARY_FIRST_MS);
  document.addEventListener('visibilitychange', () => { if (document.hidden) push({ fresh: true }); });
  push();
  return () => push();
}
