import { Capacitor, registerPlugin } from '@capacitor/core';
import { streamAccess, refreshSbmToken } from './sbm.js';

const RATE_LIMIT_WAIT_MS = 10_000;
const DOWNLOAD_ATTEMPTS = 3;

export const NativePlayer = registerPlugin('NativePlayer');
export const nativePlayback = Capacitor.getPlatform() === 'ios';

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',', 2)[1] ?? '');
    reader.onerror = () => reject(reader.error ?? new Error('lecture du flux impossible'));
    reader.readAsDataURL(blob);
  });
}

export async function nativeReady(id) {
  const { ready, duration } = await NativePlayer.has({ id });
  return ready ? duration : null;
}

export async function prepareNative(id, blob) {
  const { duration } = await NativePlayer.prepare({ id, data: await blobToBase64(blob) });
  return duration;
}

export async function downloadNative(id) {
  for (let attempt = 1; ; attempt++) {
    try {
      const { duration } = await NativePlayer.prepare({ id, ...(await streamAccess(id)) });
      return duration;
    } catch (error) {
      if (attempt >= DOWNLOAD_ATTEMPTS) throw error;
      if (error.code === '401') await refreshSbmToken();
      else if (error.code === '429') await new Promise((resolve) => setTimeout(resolve, RATE_LIMIT_WAIT_MS));
      else throw error;
    }
  }
}

// Imite le strict nécessaire d'un <audio> : le reste de l'app lit paused, currentTime, duration et écoute play/pause/timeupdate/ended.
export class NativeAudio extends EventTarget {
  constructor() {
    super();
    this.src = '';
    this.paused = true;
    this.duration = NaN;
    this.position = 0;
    this.syncedAt = performance.now();
    this.rate = 1;
    this.keepPitch = true;
    NativePlayer.addListener('state', (state) => this.sync(state));
    NativePlayer.addListener('ended', (state) => {
      this.sync(state);
      this.fire('ended');
    });
    NativePlayer.addListener('advance', ({ item, direction }) => {
      this.src = item.id;
      this.position = 0;
      this.syncedAt = performance.now();
      this.dispatchEvent(new CustomEvent('advance', { detail: { item, direction } }));
    });
    NativePlayer.addListener('command', ({ action }) => this.dispatchEvent(new CustomEvent('command', { detail: action })));
    NativePlayer.addListener('error', ({ message }) => console.warn('Lecteur natif :', message));
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) NativePlayer.getState().then((state) => this.sync(state)).catch((error) => console.warn('État du lecteur natif illisible', error));
    });
  }

  fire(type) {
    this.dispatchEvent(new Event(type));
  }

  sync({ playing, position, duration, item }) {
    const wasPaused = this.paused;
    if (item?.id) this.src = item.id;
    this.paused = !playing;
    if (Number.isFinite(position)) this.position = position;
    this.syncedAt = performance.now();
    if (duration > 0 && duration !== this.duration) {
      this.duration = duration;
      this.fire('loadedmetadata');
    }
    if (wasPaused !== this.paused) this.fire(this.paused ? 'pause' : 'play');
    this.fire('timeupdate');
  }

  get currentTime() {
    if (this.paused) return this.position;
    const moved = this.position + ((performance.now() - this.syncedAt) / 1000) * this.rate;
    return Number.isFinite(this.duration) ? Math.min(moved, this.duration) : moved;
  }

  set currentTime(seconds) {
    this.position = seconds;
    this.syncedAt = performance.now();
    NativePlayer.seek({ position: seconds }).then((state) => this.sync(state)).catch((error) => console.warn('Saut impossible', error));
  }

  get playbackRate() { return this.rate; }
  set playbackRate(value) {
    if (value === this.rate) return;
    this.position = this.currentTime;
    this.syncedAt = performance.now();
    this.rate = value;
    this.pushRate();
  }

  get preservesPitch() { return this.keepPitch; }
  set preservesPitch(value) {
    if (Boolean(value) === this.keepPitch) return;
    this.keepPitch = Boolean(value);
    this.pushRate();
  }

  pushRate() {
    NativePlayer.setRate({ rate: this.rate, preservePitch: this.keepPitch }).catch((error) => console.warn('Vitesse refusée', error));
  }

  async open(item, { autoplay = true, position = 0 } = {}) {
    this.src = item.id;
    this.position = position;
    this.duration = NaN;
    this.sync(await NativePlayer.load({ item, autoplay, position }));
  }

  async play() {
    this.sync(await NativePlayer.play());
  }

  pause() {
    if (!this.paused) {
      this.position = this.currentTime;
      this.paused = true;
      this.fire('pause');
    }
    NativePlayer.pause().then((state) => this.sync(state)).catch((error) => console.warn('Pause impossible', error));
  }
}
