import { Capacitor, registerPlugin } from '@capacitor/core';
import { playerRequest, playerBudgetSpent, toTrack } from './spotify.js';

// Spotify Connect, calqué sur le bureau (app/ui/js/player.js : followRemote, mirrorRemote, remoteCommand ; sidepanel.js : transfer).
// Une lecture sur un autre appareil est affichée ici et pilotée d'ici, sans jouer sur l'iPhone.
const POLL_REMOTE_MS = 5000;
const POLL_IDLE_MS = 20000;
const SETTLE_MS = 700;
const TRANSFER_SETTLE_MS = 1500;
const HOLD_MS = 6000;
const VOLUME_DELAY_MS = 250;
const QUEUE_MIN_INTERVAL_MS = 4000;
const URIS_BEFORE = 20;
const URIS_MAX = 100;
const RESUME_MIN_S = 1;
const REPEAT_CYCLE = { off: 'context', context: 'track', track: 'off' };
const UNKNOWN_DEVICE = 'un autre appareil';
export const LOCAL_DEVICE = 'local';

const ERROR_TEXTS = {
  401: 'Reconnecte Spotify pour piloter tes appareils.',
  403: 'Spotify refuse cette commande (Premium requis ou appareil non pilotable).',
  404: 'Appareil introuvable : il s’est peut-être déconnecté.',
};

// Le message de l'API dit déjà quoi et pourquoi ; les textes maison ne servent qu'aux erreurs sans détail.
export const describeError = (error) => (error?.name === 'ApiError' ? error.message : ERROR_TEXTS[error?.status] ?? `Commande refusée par Spotify${error?.message ? ` : ${error.message}` : ''}.`);

function uriWindow(tracks, index) {
  const start = Math.max(0, index - URIS_BEFORE);
  const list = tracks.slice(start, start + URIS_MAX).filter((track) => track?.uri);
  const current = tracks[index];
  return { uris: list.map((track) => track.uri), offset: { position: Math.max(0, list.indexOf(current)) } };
}

export class Connect extends EventTarget {
  constructor({ player, playLocal }) {
    super();
    this.player = player;
    this.playLocal = playLocal;
    this.remote = null;
    this.pendingId = null;
    this.adoptId = null;
    this.holdUntil = -Infinity;
    this.commandAt = -Infinity;
    this.turn = 0;
    this.timer = null;
    this.volumeTimer = null;
    this.started = false;
    this.queue = { at: -Infinity, uri: null, value: null };
    // iOS : l'écran verrouillé suit l'autre appareil, il faut donc continuer à le sonder app en arrière-plan.
    this.pollHidden = false;
    player.addEventListener('localplay', () => this.onLocalPlay());
  }

  get nowTrack() { return this.remote?.track ?? this.player.current; }

  emitChange() { this.dispatchEvent(new Event('change')); }

  localPlaying() { return !this.player.audio.paused; }

  start() {
    if (this.started) return;
    this.started = true;
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) this.poll();
      else if (!this.hiddenAllowed()) clearTimeout(this.timer);
    });
    this.poll();
  }

  hiddenAllowed() { return this.pollHidden && Boolean(this.remote); }

  schedule() {
    clearTimeout(this.timer);
    if (!this.started || (document.hidden && !this.hiddenAllowed())) return;
    this.timer = setTimeout(() => this.poll(), this.remote ? POLL_REMOTE_MS : POLL_IDLE_MS);
  }

  // Comme au bureau : pas de sondage tant que la musique joue ici, ni juste après l'avoir reprise.
  async poll({ force = false } = {}) {
    const quiet = () => this.localPlaying() || performance.now() < this.holdUntil;
    if (!force && (quiet() || playerBudgetSpent())) return this.schedule();
    const turn = ++this.turn;
    let data;
    try {
      data = await playerRequest('GET', '/me/player');
    } catch (error) {
      console.warn('Lecture distante illisible', error);
      if (turn === this.turn) this.schedule();
      return;
    }
    if (turn !== this.turn) return;
    if (!force && quiet()) return this.schedule();
    const device = data && typeof data === 'object' ? data.device : null;
    const track = device ? toTrack(data.item) : null;
    // Un appareil resté en pause depuis longtemps n'est pas repris d'office : seulement s'il joue ou s'il vient d'être choisi.
    if (device && track && (this.remote || data.is_playing || this.adoptId === device.id)) this.mirror(data, track);
    else if (this.remote) this.leave();
    this.schedule();
  }

  mirror(data, track) {
    const { device } = data;
    const previous = this.remote;
    // Juste après une commande, Spotify renvoie parfois encore l'ancien état : la bascule affichée est gardée.
    const settling = Boolean(previous) && performance.now() - this.commandAt < SETTLE_MS * 2;
    const volume = Number.isFinite(device.volume_percent) ? device.volume_percent / 100 : previous?.volume ?? 1;
    this.adoptId = null;
    this.remote = {
      id: device.id ?? null,
      name: device.name || UNKNOWN_DEVICE,
      type: device.type ?? '',
      supportsVolume: device.supports_volume !== false && Number.isFinite(device.volume_percent),
      volume: this.volumeTimer && previous ? previous.volume : volume,
      track,
      contextUri: data.context?.uri ?? null,
      playing: settling ? previous.playing : Boolean(data.is_playing),
      positionMs: settling ? this.position() * 1000 : data.progress_ms ?? 0,
      at: performance.now(),
      shuffle: Boolean(data.shuffle_state),
      repeat: REPEAT_CYCLE[data.repeat_state] ? data.repeat_state : 'off',
    };
    this.emitChange();
  }

  leave() {
    if (!this.remote) return;
    this.remote = null;
    clearTimeout(this.volumeTimer);
    this.volumeTimer = null;
    this.emitChange();
    this.schedule();
  }

  position() {
    const remote = this.remote;
    if (!remote) return this.player.audio.currentTime || 0;
    const ms = remote.positionMs + (remote.playing ? performance.now() - remote.at : 0);
    return Math.max(0, Math.min(ms, remote.track.durationMs || ms)) / 1000;
  }

  duration() {
    if (this.remote) return (this.remote.track.durationMs ?? 0) / 1000;
    const d = this.player.audio.duration;
    return Number.isFinite(d) && d > 0 ? d : (this.player.current?.durationMs ?? 0) / 1000;
  }

  isPaused() { return this.remote ? !this.remote.playing : this.player.audio.paused; }

  async command(method, path, options) {
    this.commandAt = performance.now();
    try {
      await playerRequest(method, path, options);
    } finally {
      setTimeout(() => this.poll({ force: true }), SETTLE_MS);
    }
  }

  freezePosition() {
    this.remote.positionMs = this.position() * 1000;
    this.remote.at = performance.now();
  }

  async toggle() {
    if (!this.remote) return this.player.toggle();
    this.freezePosition();
    this.remote.playing = !this.remote.playing;
    this.emitChange();
    await this.command('PUT', this.remote.playing ? '/me/player/play' : '/me/player/pause');
  }

  next() { return this.remote ? this.command('POST', '/me/player/next') : this.player.next(); }

  previous() { return this.remote ? this.command('POST', '/me/player/previous') : this.player.previous(); }

  async seek(seconds) {
    if (!this.remote) return this.player.seek(seconds);
    this.remote.positionMs = Math.max(0, seconds * 1000);
    this.remote.at = performance.now();
    this.emitChange();
    await this.command('PUT', '/me/player/seek', { params: { position_ms: Math.round(seconds * 1000) } });
  }

  // Le volume réglé ici part vers l'autre appareil, regroupé pour ne pas inonder Spotify pendant le glisser.
  setVolume(volume) {
    const remote = this.remote;
    if (!remote?.supportsVolume) return;
    remote.volume = Math.min(1, Math.max(0, volume));
    this.emitChange();
    clearTimeout(this.volumeTimer);
    this.volumeTimer = setTimeout(() => {
      this.volumeTimer = null;
      this.commandAt = performance.now();
      playerRequest('PUT', '/me/player/volume', { params: { volume_percent: Math.round(remote.volume * 100) } })
        .catch((error) => this.dispatchEvent(new CustomEvent('error', { detail: describeError(error) })));
    }, VOLUME_DELAY_MS);
  }

  async setShuffle(enabled) {
    if (!this.remote) return this.player.setShuffle(enabled);
    this.remote.shuffle = enabled;
    this.emitChange();
    await this.command('PUT', '/me/player/shuffle', { params: { state: enabled } });
  }

  async cycleRepeat() {
    if (!this.remote) return this.player.cycleRepeat();
    this.remote.repeat = REPEAT_CYCLE[this.remote.repeat] ?? 'off';
    this.emitChange();
    await this.command('PUT', '/me/player/repeat', { params: { state: this.remote.repeat } });
  }

  // Un titre choisi pendant une lecture distante part sur cet appareil, comme depuis l'app Spotify.
  async playTracks(tracks, index) {
    const remote = this.remote;
    const { uris, offset } = uriWindow(tracks, index);
    remote.track = tracks[index];
    remote.positionMs = 0;
    remote.at = performance.now();
    remote.playing = true;
    this.emitChange();
    try {
      await this.command('PUT', '/me/player/play', { params: remote.id ? { device_id: remote.id } : undefined, data: { uris, offset } });
    } catch (error) {
      if (error.status !== 404) throw error;
      // L'autre appareil n'est plus joignable : le titre est joué ici.
      this.leave();
      return this.playLocal(tracks, index);
    }
  }

  async fetchDevices() {
    const data = await playerRequest('GET', '/me/player/devices');
    return (Array.isArray(data?.devices) ? data.devices : []).filter(Boolean);
  }

  async fetchQueue(force = false) {
    const uri = this.remote?.track.uri ?? null;
    if (!force && this.queue.uri === uri && performance.now() - this.queue.at < QUEUE_MIN_INTERVAL_MS) return this.queue.value;
    const data = await playerRequest('GET', '/me/player/queue');
    const value = { current: toTrack(data?.currently_playing), next: (Array.isArray(data?.queue) ? data.queue : []).map((item) => toTrack(item)).filter(Boolean) };
    this.queue = { at: performance.now(), uri, value };
    return value;
  }

  // Depuis l'iPhone, la file locale n'existe pas chez Spotify : elle est envoyée telle quelle, à la bonne position.
  async transferTo(device) {
    if (!device?.id || this.pendingId) return;
    this.pendingId = device.id;
    this.emitChange();
    const local = !this.remote && this.player.current;
    try {
      if (local) {
        const { uris, offset } = uriWindow(this.player.queue, this.player.index);
        const positionMs = Math.round((this.player.audio.currentTime || 0) * 1000);
        await playerRequest('PUT', '/me/player/play', { params: { device_id: device.id }, data: { uris, offset, position_ms: positionMs } });
        this.player.audio.pause();
        this.remote = {
          id: device.id, name: device.name || UNKNOWN_DEVICE, type: device.type ?? '',
          supportsVolume: device.supports_volume !== false && Number.isFinite(device.volume_percent),
          volume: Number.isFinite(device.volume_percent) ? device.volume_percent / 100 : 1,
          track: this.player.current, contextUri: null, playing: true, positionMs, at: performance.now(),
          shuffle: false, repeat: 'off',
        };
      } else {
        await playerRequest('PUT', '/me/player', { data: { device_ids: [device.id], play: true } });
        if (this.remote) Object.assign(this.remote, { id: device.id, name: device.name || UNKNOWN_DEVICE, type: device.type ?? '' });
      }
      this.adoptId = device.id;
      this.commandAt = performance.now();
    } finally {
      setTimeout(() => {
        this.pendingId = null;
        this.emitChange();
        this.poll({ force: true });
      }, TRANSFER_SETTLE_MS);
      this.emitChange();
    }
  }

  // « Cet iPhone » : l'autre appareil se met en pause et la lecture reprend ici, au même endroit, effets compris.
  async takeOver() {
    const remote = this.remote;
    if (!remote || this.pendingId) return;
    this.pendingId = LOCAL_DEVICE;
    this.emitChange();
    const at = this.position();
    try {
      let upcoming = [];
      try {
        const queue = await this.fetchQueue(true);
        if (queue.current?.uri === remote.track.uri) upcoming = queue.next;
      } catch (error) {
        console.warn('File d’attente distante illisible', error);
      }
      this.holdUntil = performance.now() + HOLD_MS;
      if (remote.playing) await playerRequest('PUT', '/me/player/pause').catch((error) => console.warn('Pause de l’autre appareil refusée', error));
      this.leave();
      const seen = new Set([remote.track.id]);
      const tracks = [remote.track, ...upcoming.filter((track) => !seen.has(track.id) && seen.add(track.id))];
      await this.playLocal(tracks, 0, `Repris de ${remote.name}`);
      if (at > RESUME_MIN_S && this.player.current?.id === remote.track.id) this.player.seek(at);
    } finally {
      this.pendingId = null;
      this.emitChange();
    }
  }

  // Lecture relancée ici (écran verrouillé, Centre de contrôle) : un seul appareil joue à la fois, comme chez Spotify.
  onLocalPlay() {
    const remote = this.remote;
    if (!remote || this.pendingId) return;
    this.holdUntil = performance.now() + HOLD_MS;
    if (remote.playing) playerRequest('PUT', '/me/player/pause').catch((error) => console.warn('Pause de l’autre appareil refusée', error));
    this.leave();
  }
}

// Sortie audio de l'iPhone (haut-parleur, AirPods, AirPlay) : plugin natif local, ios/App/App/AudioRoutePlugin.swift.
const AudioRoutePlugin = registerPlugin('AudioRoute');

export const audioRoute = {
  supported: Capacitor.getPlatform() === 'ios',
  current: () => AudioRoutePlugin.current(),
  show: () => AudioRoutePlugin.show(),
  onChange: (listener) => AudioRoutePlugin.addListener('routeChange', listener),
};
