import { resolveTrack, downloadStream } from './sbm.js';
import { getAudio, putAudio } from './cache.js';
import { PREFETCH_AHEAD } from './config.js';
import { neutralSettings, engineParams } from './fx.js';
import { createFxChain, engineStatus, needsPcm, toPcmWav, DECODE_LIMIT_BYTES } from './fx-chain.js';
import { NativeAudio, NativePlayer, nativePlayback, nativeReady, prepareNative, downloadNative } from './native-audio.js';
import { isrcOf } from './apple-haptics.js';
import { crossfade } from './crossfade.js';

const SEEK_STEP_S = 10;
const RESTART_AFTER_S = 3;
// Titres prêts d'avance côté natif : iOS peut endormir le JS en arrière-plan, le natif enchaîne seul.
const NATIVE_AHEAD = 3;
// La recherche SB'Music est gardée en cache : la faire tôt pour les titres suivants rend chaque saut plus rapide.
const RESOLVE_AHEAD = 10;
// Au-delà, le titre demandé n'est visiblement pas prêt : on coupe l'ancien pour que le son colle à la pochette.
const SWITCH_PAUSE_MS = 150;

function shuffled(items) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export class Player extends EventTarget {
  constructor() {
    super();
    this.native = nativePlayback;
    this.startAt = 0;
    this.ahead = this.native ? NATIVE_AHEAD : PREFETCH_AHEAD;
    this.queue = [];
    this.original = [];
    this.index = -1;
    this.source = null;
    this.shuffle = false;
    this.repeat = 'off';
    this.blobs = new Map();
    this.ctx = null;
    this.graph = null;
    this.fx = neutralSettings();
    this.musicHaptics = { on: false, full: false };
    this.loadToken = 0;
    if (this.native) {
      this.initNative();
      return;
    }
    // iOS coupe Web Audio quand l'app passe en arrière-plan : on bascule alors sur un lecteur direct, sans effets.
    this.fxAudio = new Audio();
    this.plainAudio = new Audio();
    for (const element of [this.fxAudio, this.plainAudio]) element.preload = 'auto';
    this.audio = this.fxAudio;
    this.swapping = false;

    for (const element of [this.fxAudio, this.plainAudio]) {
      element.addEventListener('ended', () => { if (element === this.audio) this.onEnded(); });
      for (const type of ['play', 'pause', 'timeupdate', 'loadedmetadata']) {
        element.addEventListener(type, () => {
          if (element !== this.audio || this.swapping) return;
          this.emit('state');
          if (type === 'play') this.emit('localplay');
          if (type !== 'timeupdate') this.updatePositionState();
        });
      }
    }
    document.addEventListener('visibilitychange', () => this.followVisibility());
    this.bindMediaSession();
  }

  // Lecture tenue par iOS : écran verrouillé, Musique tactile et arrière-plan marchent, les effets attendent le moteur natif.
  initNative() {
    this.audio = new NativeAudio();
    this.audio.addEventListener('ended', () => this.onEnded());
    for (const type of ['play', 'pause', 'timeupdate', 'loadedmetadata']) {
      this.audio.addEventListener(type, () => {
        this.emit('state');
        if (type === 'play') this.emit('localplay');
      });
    }
    this.audio.addEventListener('advance', ({ detail }) => this.followNative(detail).catch((error) => console.warn('Recalage sur le lecteur natif impossible', error)));
    this.audio.addEventListener('command', ({ detail }) => (detail === 'next' ? this.next() : this.previous()));
    engineStatus.update({ mode: 'engine', reason: null, context: null, signal: null, source: null, sampleRate: null });
    this.pushEffects();
    crossfade.addEventListener('change', () => this.pushCrossfade());
    this.pushCrossfade();
  }

  // Le natif enchaîne seul, même JS endormi : il lui faut la durée du fondu d'avance.
  pushCrossfade() {
    NativePlayer.setCrossfade({ seconds: crossfade.seconds }).catch((error) => console.warn('Fondu enchaîné refusé', error));
  }

  emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
    if (type === 'queue' && this.native && this.index >= 0) this.prefetchAround(this.index);
  }

  // iOS exige un geste utilisateur pour créer et démarrer le contexte audio : on le relance avant de charger le moteur.
  async ensureGraph() {
    if (this.native) return;
    if (!this.ctx) {
      this.ctx = new AudioContext({ latencyHint: 'playback' });
      this.ctx.addEventListener('statechange', () => engineStatus.update({ context: this.ctx.state }));
      engineStatus.update({ context: this.ctx.state, sampleRate: this.ctx.sampleRate });
    }
    this.wake();
    if (this.graph) return;
    if (this.building) return this.building;
    this.building = this.buildGraph();
    try {
      await this.building;
    } finally {
      this.building = null;
    }
  }

  async buildGraph() {
    const source = this.ctx.createMediaElementSource(this.fxAudio);
    const chain = await createFxChain(this.ctx, source, () => !this.audio.paused, (beat) => {
      if (!this.audio.paused) this.emit('beat', beat);
    });
    this.graph = { source, chain };
    chain.apply(this.fx);
    chain.setHaptics(this.musicHaptics.on, this.musicHaptics.full);
  }

  followVisibility() {
    if (document.hidden) return this.useElement(this.plainAudio);
    this.wake();
    if (this.audio === this.fxAudio) return;
    this.useElement(this.fxAudio).then(() => {
      // Contexte audio pas relancé après l'interruption : mieux vaut rester sans effets que sans son.
      setTimeout(() => { if (this.ctx?.state !== 'running' && !this.fxAudio.paused) this.useElement(this.plainAudio); }, 600);
    });
  }

  async useElement(next) {
    const previous = this.audio;
    if (next === previous || !previous.src) { this.audio = next; return; }
    const wasPlaying = !previous.paused;
    this.swapping = true;
    try {
      if (next.src !== previous.src) next.src = previous.src;
      next.playbackRate = previous.playbackRate;
      next.preservesPitch = previous.preservesPitch;
      next.webkitPreservesPitch = previous.preservesPitch;
      next.currentTime = previous.currentTime;
      this.audio = next;
      if (wasPlaying) {
        await next.play();
        previous.pause();
      }
    } catch (error) {
      console.warn('Bascule du lecteur impossible', error);
      this.audio = previous;
    } finally {
      this.swapping = false;
      this.emit('state');
    }
  }

  wake() {
    if (this.ctx && this.ctx.state !== 'running') this.ctx.resume().catch((error) => engineStatus.update({ context: `${this.ctx.state} (${error.message})` }));
  }

  // Son haptique : événement « beat », detail { kind: 'kick'|'snare'|'hihat'|'bass', strength: 0..1, haptic: 'strong'|'medium'|'light' }.
  // Coupé, l'analyse ne tourne plus dans le moteur.
  setMusicHaptics({ on = false, full = false } = {}) {
    this.musicHaptics = { on: Boolean(on), full: Boolean(full) };
    this.graph?.chain.setHaptics(this.musicHaptics.on, this.musicHaptics.full);
  }

  get hasColor() { return Boolean(this.graph?.chain.processing); }

  // Le moteur d'effets du bureau (dsp.rs) tourne dans le lecteur natif.
  pushEffects() {
    NativePlayer.setEffects(engineParams(this.fx)).catch((error) => console.warn('Effets refusés par le lecteur natif', error));
  }

  setSettings(settings) {
    this.fx = settings;
    if (this.native) this.pushEffects();
    this.audio.playbackRate = settings.rate;
    this.audio.preservesPitch = settings.preservePitch;
    this.audio.webkitPreservesPitch = settings.preservePitch;
    this.graph?.chain.apply(settings);
    this.updatePositionState();
  }

  // La page a été rechargée (iOS libère la WebView en arrière-plan) alors que le natif garde le titre en pause :
  // on reprend sa file au lieu de tout relancer depuis le début.
  adoptNative(tracks, index, source = null) {
    this.source = source;
    this.original = tracks;
    this.queue = [...tracks];
    this.index = index;
    this.loadToken++;
    this.emit('queue');
    this.emit('track', { track: this.queue[index], status: 'playing', match: { id: this.audio.src } });
    this.prefetchAround(index);
  }

  async playQueue(tracks, startIndex, source = null) {
    await this.ensureGraph();
    this.source = source;
    this.original = tracks;
    const start = tracks[startIndex];
    this.queue = this.shuffle ? [start, ...shuffled(tracks.filter((_, i) => i !== startIndex))] : [...tracks];
    this.emit('queue');
    await this.load(this.shuffle ? 0 : startIndex);
  }

  setShuffle(enabled) {
    this.shuffle = enabled;
    const current = this.current;
    if (current) {
      const rest = this.original.filter((t) => t.id !== current.id);
      this.queue = enabled ? [current, ...shuffled(rest)] : [...this.original];
      this.index = this.queue.findIndex((t) => t.id === current.id);
      this.emit('queue');
    }
    this.emit('state');
  }

  cycleRepeat() {
    this.repeat = { off: 'all', all: 'one', one: 'off' }[this.repeat];
    this.syncRepeat();
    if (this.native && this.index >= 0) this.prefetchAround(this.index);
    this.emit('state');
  }

  syncRepeat() {
    if (this.native) NativePlayer.setRepeatOne({ on: this.repeat === 'one' }).catch((error) => console.warn('Répétition refusée', error));
  }

  playNext(track) {
    this.queue.splice(this.index + 1, 0, track);
    this.emit('queue');
  }

  addToQueue(track) {
    this.queue.push(track);
    this.emit('queue');
  }

  moveInQueue(from, to) {
    if (from <= this.index || to <= this.index) return;
    const [track] = this.queue.splice(from, 1);
    this.queue.splice(to, 0, track);
    this.emit('queue');
  }

  removeFromQueue(position) {
    if (position <= this.index) return;
    this.queue.splice(position, 1);
    this.emit('queue');
  }

  async fetchAudio(track) {
    if (this.blobs.has(track.id)) return this.blobs.get(track.id);
    const job = (async () => {
      const match = await resolveTrack(track);
      if (!match) return null;
      if (this.native) {
        const ready = await nativeReady(match.id);
        const duration = ready ?? await this.prepareOnDevice(match.id);
        return { match, note: null, id: match.id, duration };
      }
      const blob = await this.download(match.id);
      const { playable, note } = await this.playable(blob);
      return { match, note, url: URL.createObjectURL(playable) };
    })();
    this.blobs.set(track.id, job);
    job.then((value) => { if (!value) this.blobs.delete(track.id); }, () => this.blobs.delete(track.id));
    return job;
  }

  // Un flux déjà gardé hors ligne sert tel quel, sinon le natif le télécharge sans passer par le JS.
  async prepareOnDevice(sbmId) {
    const cached = await getAudio(sbmId).catch(() => null);
    return cached ? prepareNative(sbmId, cached) : downloadNative(sbmId);
  }

  async download(sbmId) {
    const cached = await getAudio(sbmId);
    if (cached) return cached;
    const blob = await downloadStream(sbmId);
    putAudio(sbmId, blob).catch((error) => console.warn('Flux non gardé en cache', error));
    return blob;
  }

  // Sans cette conversion, iOS joue le WebM hors de Web Audio : aucun effet ne s'entend, seule la vitesse agit.
  async playable(blob) {
    if (!needsPcm(blob)) return { playable: blob, note: null };
    if (blob.size > DECODE_LIMIT_BYTES) return { playable: blob, note: 'titre trop long pour être décodé : effets coupés sur ce titre' };
    try {
      return { playable: await toPcmWav(blob), note: null };
    } catch (error) {
      console.warn('Décodage pour les effets impossible', error);
      return { playable: blob, note: `décodage impossible (${error.message}) : effets coupés sur ce titre` };
    }
  }

  releaseFar() {
    const keep = new Set(this.queue.slice(Math.max(0, this.index - 1), this.index + this.ahead + 1).map((t) => t.id));
    for (let i = 1; i <= this.ahead; i++) { const track = this.trackAt(this.index + i); if (track) keep.add(track.id); }
    for (const [id, job] of this.blobs) {
      if (keep.has(id)) continue;
      job.then((value) => value?.url && URL.revokeObjectURL(value.url)).catch(() => {});
      this.blobs.delete(id);
    }
  }

  async load(index, direction = 1) {
    const track = this.queue[index];
    if (!track) return;
    const token = ++this.loadToken;
    this.index = index;
    this.emit('track', { track, status: 'loading' });
    this.updateMetadata(track);
    try {
      const job = this.fetchAudio(track);
      const settled = await Promise.race([job.then(() => true, () => true), new Promise((resolve) => setTimeout(resolve, SWITCH_PAUSE_MS, false))]);
      if (!settled && token === this.loadToken && !this.audio.paused) this.audio.pause();
      const audio = await job;
      if (token !== this.loadToken) return;
      if (!audio) {
        this.emit('track', { track, status: 'missing' });
        return this.skip(index + direction, direction);
      }
      if (this.native) {
        this.audio.playbackRate = this.fx.rate;
        this.audio.preservesPitch = this.fx.preservePitch;
        this.syncRepeat();
        const position = this.startAt;
        this.startAt = 0;
        await this.audio.open(this.nativeItem(track, audio.id), { autoplay: true, position });
      } else {
        for (const element of [this.fxAudio, this.plainAudio]) if (element !== this.audio) element.pause();
        this.audio.src = audio.url;
        engineStatus.update({ source: audio.note });
        this.audio.playbackRate = this.fx.rate;
        this.audio.preservesPitch = this.fx.preservePitch;
        this.audio.webkitPreservesPitch = this.fx.preservePitch;
        this.wake();
        await this.audio.play();
        if (this.startAt > 0) this.audio.currentTime = this.startAt;
        this.startAt = 0;
      }
      this.emit('track', { track, status: 'playing', match: audio.match });
      this.releaseFar();
      this.prefetchAround(index);
    } catch (error) {
      if (token !== this.loadToken) return;
      this.emit('track', { track, status: 'error', error: error.message });
    }
  }

  trackAt(position) {
    if (position >= this.queue.length && this.repeat === 'all' && this.queue.length) return this.queue[position % this.queue.length];
    return this.queue[position] ?? null;
  }

  nativeItem(track, id) {
    return { id, key: track.id, title: track.name, artist: track.artists.join(', '), album: track.album ?? '', artwork: track.cover ?? null, isrc: track.isrc ?? null };
  }

  prefetchAround(index) {
    const jobs = [];
    for (let i = 1; i <= this.ahead; i++) {
      const track = this.trackAt(index + i);
      if (!track) break;
      jobs.push(this.fetchAudio(track).then((audio) => (audio ? { track, audio } : null)).catch((error) => {
        console.warn('Préchargement impossible', error);
        return null;
      }));
    }
    if (this.native) Promise.all(jobs).then((ready) => this.pushUpcoming(index, ready)).catch((error) => console.warn('File native non transmise', error));
    this.resolveAhead(index);
  }

  // Une recherche à la fois : SB'Music limite le rythme, et le son des titres proches passe avant.
  async resolveAhead(index) {
    const token = this.loadToken;
    const targets = [this.trackAt(index - 1)];
    for (let i = this.ahead + 1; i <= RESOLVE_AHEAD; i++) targets.push(this.trackAt(index + i));
    for (const track of targets) {
      if (!track || token !== this.loadToken) continue;
      await resolveTrack(track).catch((error) => console.warn('Recherche anticipée impossible', error));
    }
  }

  // Seuls les titres déjà préparés, à la suite et sans trou, partent côté natif.
  async pushUpcoming(index, ready) {
    const items = [];
    for (const entry of ready) {
      if (!entry) break;
      items.push(this.nativeItem({ ...entry.track, isrc: entry.track.isrc ?? await isrcOf(entry.track) }, entry.audio.id));
    }
    if (index !== this.index) return;
    await NativePlayer.setUpcoming({ items });
  }

  async followNative({ item, direction }) {
    const guess = this.index + direction;
    const wrapped = this.queue.length ? (guess + this.queue.length) % this.queue.length : -1;
    const index = this.queue[wrapped]?.id === item.key ? wrapped : this.queue.findIndex((t) => t.id === item.key);
    if (index < 0) return;
    this.loadToken++;
    this.index = index;
    const track = this.queue[index];
    // Le son a déjà changé côté natif : l'interface suit tout de suite, sans attendre une recherche SB'Music.
    this.emit('track', { track, status: 'playing', match: { id: item.id } });
    this.updateMetadata(track);
    this.releaseFar();
    this.prefetchAround(index);
  }

  skip(index, direction) {
    if (index >= this.queue.length && this.repeat === 'all') index = 0;
    if (index < 0 || index >= this.queue.length) return;
    return this.load(index, direction);
  }

  onEnded() {
    if (this.repeat === 'one') {
      this.audio.currentTime = 0;
      this.wake();
      this.audio.play().catch((error) => console.warn('Relecture impossible', error));
      return;
    }
    this.next();
  }

  toggle() {
    if (!this.audio.src) return;
    if (!this.audio.paused) return this.audio.pause();
    this.wake();
    this.audio.play().catch((error) => console.warn('Lecture impossible', error));
  }

  // Après le choix d'une version proposée : on oublie l'échec et on joue ce titre.
  replay(track) {
    const index = this.queue.findIndex((entry) => entry?.id === track.id);
    if (index < 0) return;
    this.blobs.delete(track.id);
    return this.load(index);
  }

  // Version changée pour un titre à venir : le flux déjà préparé et la suite native ne valent plus.
  forget(track) {
    const job = this.blobs.get(track.id);
    if (!job) return;
    this.blobs.delete(track.id);
    job.then((value) => value?.url && URL.revokeObjectURL(value.url)).catch(() => {});
    if (this.index >= 0) this.prefetchAround(this.index);
  }

  next() { return this.skip(this.index + 1, 1); }

  previous() {
    if (this.audio.currentTime > RESTART_AFTER_S) this.audio.currentTime = 0;
    else return this.skip(this.index - 1, -1);
  }

  jumpTo(position) { return this.load(position); }

  seek(seconds) {
    if (Number.isFinite(seconds)) this.audio.currentTime = Math.max(0, Math.min(seconds, this.audio.duration || 0));
  }

  get current() { return this.queue[this.index] ?? null; }
  get upcoming() { return this.queue.slice(this.index + 1); }

  bindMediaSession() {
    if (this.native || !('mediaSession' in navigator)) return;
    const handlers = {
      play: () => this.toggle(),
      pause: () => this.audio.pause(),
      nexttrack: () => this.next(),
      previoustrack: () => this.previous(),
      seekto: ({ seekTime }) => this.seek(seekTime),
      seekforward: () => this.seek(this.audio.currentTime + SEEK_STEP_S),
      seekbackward: () => this.seek(this.audio.currentTime - SEEK_STEP_S),
    };
    for (const [action, handler] of Object.entries(handlers)) {
      try {
        navigator.mediaSession.setActionHandler(action, handler);
      } catch (error) {
        console.warn(`Media Session : action ${action} non gérée`, error);
      }
    }
  }

  updateMetadata(track) {
    if (this.native || !('mediaSession' in navigator)) return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.name,
      artist: track.artists.join(', '),
      album: track.album,
      artwork: track.cover ? [{ src: track.cover, sizes: '640x640', type: 'image/jpeg' }] : [],
    });
  }

  updatePositionState() {
    if (this.native || !('mediaSession' in navigator) || !Number.isFinite(this.audio.duration)) return;
    navigator.mediaSession.playbackState = this.audio.paused ? 'paused' : 'playing';
    try {
      navigator.mediaSession.setPositionState({ duration: this.audio.duration, playbackRate: this.fx.rate, position: Math.min(this.audio.currentTime, this.audio.duration) });
    } catch (error) {
      console.warn('Media Session : position refusée', error);
    }
  }
}
