import { SYNC_ENDPOINT } from './config.js';
import { SHARED_KEYS } from './fx.js';
import { spotifyAuth } from './spotify.js';
import { crossfade } from './crossfade.js';

// Même protocole que la synchro de compte de SpotiRust bureau (account-sync.js) : réglages de lecture
// partagés entre tous les appareils d'un même compte Spotify. L'égaliseur, le mono et la balance restent locaux.
const SEND_DELAY_MS = 600;
const RETRY_MIN_MS = 5000;
const RETRY_MAX_MS = 120000;
// Champs du bureau que le mobile ne gère pas encore (Mix, aléatoire) : renvoyés tels que reçus pour ne pas les écraser.
// Le fondu enchaîné, lui, est appliqué (crossfade.js).
const DEFAULT_EXTRAS = { mix: false, mixFade: 'auto', crossfade: false, crossfadeLength: '1.5', smart: false, shuffle: [] };

export const SYNC_STATUS = {
  off: 'off',
  connecting: 'connecting',
  on: 'on',
  error: 'error',
  refused: 'refused',
  auth: 'auth',
};

export class AccountSync extends EventTarget {
  constructor({ getSettings, applyRemote }) {
    super();
    this.getSettings = getSettings;
    this.applyRemote = applyRemote;
    this.socket = null;
    this.enabled = false;
    this.ready = false;
    this.extras = { ...DEFAULT_EXTRAS };
    this.remoteFx = {};
    this.lastShared = null;
    // Changement local pas encore parti : il passe avant les réglages renvoyés par le serveur à la reconnexion.
    this.dirty = false;
    this.retryMs = RETRY_MIN_MS;
    this.retryTimer = null;
    this.sendTimer = null;
    this.status = SYNC_STATUS.off;
    this.connectedAt = null;
    this.lastActivity = null;
    // Autres appareils SpotiRust du compte (ordinateurs, autres iPhone) et ce qu'ils jouent.
    this.deviceId = null;
    this.devices = [];
    crossfade.addEventListener('change', ({ detail }) => { if (!detail.fromRemote) this.changed(); });
  }

  setDevices(list, serverNow) {
    const receivedAt = performance.now();
    const devices = (Array.isArray(list) ? list : []).filter((device) => device && typeof device.id === 'string' && device.id !== this.deviceId);
    // Position datée par le serveur, ramenée à l'horloge de l'app.
    this.devices = devices.map((device) => ({ ...device, seenAt: receivedAt - Math.max(0, (Number(serverNow) || 0) - (Number(device.at) || 0)) }));
    this.dispatchEvent(new CustomEvent('devices', { detail: this.devices }));
  }

  // Annonce cet appareil (nom, titre en cours) aux autres appareils du compte. Rien ne part tant que la synchro n'est pas prête.
  announce(device) {
    this.deviceId = device.id;
    if (!this.ready || this.socket?.readyState !== WebSocket.OPEN) return false;
    this.socket.send(JSON.stringify({ t: 'device', ...device }));
    return true;
  }

  setStatus(status) {
    if (status === this.status) return;
    this.status = status;
    this.connectedAt = status === SYNC_STATUS.on ? Date.now() : null;
    this.dispatchEvent(new CustomEvent('status', { detail: status }));
  }

  // direction : 'in' (reçu d'un autre appareil) ou 'out' (envoyé), pour l'affichage de l'état.
  activity(direction, changed) {
    this.lastActivity = { direction, at: Date.now(), changed };
    this.dispatchEvent(new CustomEvent('activity', { detail: this.lastActivity }));
  }

  setEnabled(enabled) {
    this.enabled = enabled;
    clearTimeout(this.retryTimer);
    clearTimeout(this.sendTimer);
    this.retryMs = RETRY_MIN_MS;
    if (enabled) this.connect();
    else {
      const socket = this.socket;
      this.socket = null;
      this.ready = false;
      socket?.close();
      this.setDevices([]);
      this.setStatus(SYNC_STATUS.off);
    }
  }

  retryNow() {
    if (!this.enabled || this.socket) return;
    clearTimeout(this.retryTimer);
    this.retryMs = RETRY_MIN_MS;
    this.connect();
  }

  later() {
    clearTimeout(this.retryTimer);
    if (!this.enabled) return;
    this.retryTimer = setTimeout(() => this.connect(), this.retryMs);
    this.retryMs = Math.min(RETRY_MAX_MS, this.retryMs * 2);
  }

  async connect() {
    if (!this.enabled || this.socket) return;
    this.setStatus(SYNC_STATUS.connecting);
    let token;
    try {
      token = await spotifyAuth.accessToken();
    } catch (error) {
      console.warn('Synchro : jeton Spotify indisponible', error);
      this.setStatus(SYNC_STATUS.auth);
      return this.later();
    }
    if (!this.enabled || this.socket) return;
    const socket = new WebSocket(SYNC_ENDPOINT);
    this.socket = socket;
    this.ready = false;
    socket.addEventListener('open', () => socket.send(JSON.stringify({ t: 'account', token })));
    socket.addEventListener('message', (event) => this.onMessage(event));
    socket.addEventListener('close', () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.ready = false;
      this.setDevices([]);
      if (this.enabled) {
        if (this.status !== SYNC_STATUS.refused) this.setStatus(SYNC_STATUS.error);
        this.later();
      }
    });
  }

  onMessage(event) {
    let message;
    try {
      message = JSON.parse(event.data);
    } catch (error) {
      console.warn('Synchro : message illisible', error);
      return;
    }
    if (message.t === 'account') {
      this.ready = true;
      this.retryMs = RETRY_MIN_MS;
      this.setStatus(SYNC_STATUS.on);
      if (message.prefs && !this.dirty) this.receive(message.prefs);
      else {
        if (message.prefs) this.keepExtras(message.prefs);
        this.share(true);
      }
      this.setDevices(message.devices, message.now);
      this.dispatchEvent(new Event('ready'));
    } else if (message.t === 'devices') {
      this.setDevices(message.devices, message.now);
    } else if (message.t === 'prefs') {
      if (this.dirty) this.keepExtras(message.prefs);
      else this.receive(message.prefs);
    } else if (message.t === 'error') {
      console.warn('Synchro refusée', message.code);
      this.setStatus(SYNC_STATUS.refused);
      // Compte non vérifié (Spotify saturé, jeton périmé) : on referme pour retenter avec le délai croissant.
      if (!this.ready) this.socket?.close();
    }
  }

  keepExtras(prefs) {
    if (!prefs || typeof prefs !== 'object') return;
    const { fx: remoteFx, ...rest } = prefs;
    this.extras = { ...this.extras, ...rest };
    this.remoteFx = remoteFx && typeof remoteFx === 'object' ? { ...remoteFx } : {};
  }

  receive(prefs) {
    if (!prefs || typeof prefs !== 'object') return;
    const before = JSON.stringify(this.snapshot());
    this.keepExtras(prefs);
    crossfade.applyRemote(prefs);
    const fx = Object.fromEntries(SHARED_KEYS.filter((key) => key in this.remoteFx).map((key) => [key, this.remoteFx[key]]));
    this.applyRemote(fx);
    this.lastShared = JSON.stringify(this.snapshot());
    this.activity('in', this.lastShared !== before);
  }

  // Les clés inconnues (ajoutées par une version plus récente du bureau) repartent telles quelles.
  snapshot() {
    const settings = this.getSettings();
    return { ...this.extras, ...crossfade.extras(), fx: { ...this.remoteFx, ...Object.fromEntries(SHARED_KEYS.map((key) => [key, settings[key]])) } };
  }

  changed() {
    this.dirty = true;
    if (!this.ready) return;
    clearTimeout(this.sendTimer);
    this.sendTimer = setTimeout(() => this.share(), SEND_DELAY_MS);
  }

  // iOS coupe le WebSocket en arrière-plan : on envoie tout de suite au lieu d'attendre le délai.
  flush() {
    if (!this.dirty) return;
    clearTimeout(this.sendTimer);
    this.share();
  }

  share(force = false) {
    if (!this.ready || this.socket?.readyState !== WebSocket.OPEN) return;
    const prefs = this.snapshot();
    const serialized = JSON.stringify(prefs);
    this.dirty = false;
    if (!force && serialized === this.lastShared) return;
    this.lastShared = serialized;
    this.socket.send(JSON.stringify({ t: 'prefs', prefs }));
    this.activity('out', true);
  }
}
