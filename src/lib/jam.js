import { SYNC_ENDPOINT } from './config.js';
import { fetchTrack } from './spotify.js';

// Même protocole que le Jam de SpotiRust bureau (app/ui/js/jam.js, jam-server/server.js) : le serveur relaie
// le titre, la position et la vitesse de celui qui contrôle ; chaque participant lit le son de son côté.
export const TRACK_URI = /^spotify:track:[A-Za-z0-9]{22}$/;
export const CODE_LENGTH = 6;
export const NAME_LIMIT = 24;
const CLOCK_SAMPLES = 5;
const CLOCK_SAMPLE_MS = 350;
const DRIFT_MS = 1200;
const SETTLE_MS = 1500;
// Le mobile télécharge le titre avant de le jouer : plus lent que le bureau, d'où des délais plus longs.
const RECHECK_MS = [2500, 6000];
const START_TIMEOUT_MS = 20000;
const PAUSE_CONFIRM_MS = 700;
const CONNECT_TIMEOUT_MS = 8000;
const WATCH_MS = 1000;
const SERVER_RATE = { min: 0.5, max: 2 };

export const JAM_IDLE = 'idle';
export const JAM_CONNECTING = 'connecting';
export const JAM_ON = 'on';

const listeners = new Set();
const jam = { status: JAM_IDLE, code: null, you: null, host: null, open: false, members: [], error: null, notice: null };
let bound = null;
let socket = null;
let clockOffset = 0;
let bestTrip = Infinity;
let lastSent = null;
let lastRemote = null;
let settlingUntil = 0;
let aligning = Promise.resolve();
let loading = false;
let watchTimer = 0;
let lastJoin = null;
let rejoining = false;

const serverNow = () => Date.now() + clockOffset;
const canControl = () => jam.status === JAM_ON && (jam.open || jam.host === jam.you);
const expected = (state, at = serverNow()) => (state.paused ? state.position : state.position + (at - state.at) * state.rate);
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export function getJam() {
  return { ...jam, members: jam.members.map((member) => ({ ...member })), isHost: jam.host !== null && jam.host === jam.you };
}

function notify() {
  const snapshot = getJam();
  for (const listener of listeners) listener(snapshot);
}

export function onJam(listener) {
  listeners.add(listener);
  listener(getJam());
  return () => listeners.delete(listener);
}

// Branche le Jam sur le lecteur local. `setFx(partial)` applique vitesse et hauteur en passant par les réglages de l'app.
export function bindJam({ player, getFx, setFx, onPlay }) {
  if (bound) return;
  bound = { player, getFx, setFx, onPlay };
  player.addEventListener('track', ({ detail }) => {
    loading = detail?.status === 'loading';
    if (!loading) publish();
  });
  player.addEventListener('state', () => publish());
}

function say(message) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}

function reset(error = null) {
  socket = null;
  lastSent = null;
  lastRemote = null;
  bestTrip = Infinity;
  settlingUntil = 0;
  clearInterval(watchTimer);
  Object.assign(jam, { status: JAM_IDLE, code: null, you: null, host: null, open: false, members: [], error, notice: null });
  notify();
}

function fx() {
  const settings = bound?.getFx() ?? {};
  return { rate: clamp(Number(settings.rate) || 1, SERVER_RATE.min, SERVER_RATE.max), pitch: Boolean(settings.preservePitch) };
}

function snapshot() {
  const player = bound?.player;
  const uri = player?.current?.uri;
  if (!uri || loading || !TRACK_URI.test(uri) || !player.audio?.src) return null;
  const position = Math.max(0, Math.round((player.audio.currentTime || 0) * 1000));
  return { uri, position, paused: Boolean(player.audio.paused), ...fx() };
}

const sameMoment = (left, right) => left.uri === right.uri && left.paused === right.paused && left.rate === right.rate && left.pitch === right.pitch && Math.abs(expected(left) - expected(right)) < DRIFT_MS;

function publish({ force = false } = {}) {
  if (!canControl() || performance.now() < settlingUntil) return;
  const now = snapshot();
  if (!now) return;
  const stamped = { ...now, at: serverNow() };
  // Ce que le Jam joue déjà ne repart pas : sinon deux participants se répondraient sans fin.
  if (!force && [lastSent, lastRemote].some((known) => known && sameMoment(known, stamped))) return;
  lastSent = stamped;
  say({ t: 'state', ...now });
}

const positionMs = () => (bound.player.audio.currentTime || 0) * 1000;
const isPaused = () => Boolean(bound.player.audio.paused);
const playsUri = (uri) => bound.player.current?.uri === uri && !loading;

function startsPlaying(uri) {
  const { player } = bound;
  return new Promise((resolve) => {
    const timeout = setTimeout(() => finish(false), START_TIMEOUT_MS);
    const onTrack = ({ detail }) => {
      if (detail?.track?.uri !== uri) return;
      if (detail.status === 'missing' || detail.status === 'error') finish(false);
      else if (detail.status === 'playing') finish(true);
    };
    function finish(started) {
      clearTimeout(timeout);
      player.removeEventListener('track', onTrack);
      resolve(started);
    }
    player.addEventListener('track', onTrack);
  });
}

function setNotice(notice) {
  if (jam.notice === notice) return;
  jam.notice = notice;
  notify();
}

async function loadRemote(remote) {
  const id = remote.uri.split(':')[2];
  const track = await fetchTrack(id);
  if (!track) throw new Error('titre introuvable');
  if (remote !== lastRemote) return;
  const started = startsPlaying(remote.uri);
  await bound.onPlay(track);
  if (!(await started)) {
    setNotice('missing');
    return;
  }
  setNotice(null);
  if (remote !== lastRemote) return;
  bound.player.seek(expected(remote) / 1000);
  if (remote.paused && !isPaused()) bound.player.toggle();
}

async function realign(remote) {
  if (remote !== lastRemote || !bound) return;
  if (!playsUri(remote.uri)) {
    if (bound.player.current?.uri === remote.uri && loading) return;
    await loadRemote(remote);
    return;
  }
  if (Math.abs(positionMs() - expected(remote)) > DRIFT_MS) bound.player.seek(expected(remote) / 1000);
  // Juste après un saut, le lecteur passe parfois par « en pause » : l'écart doit durer pour compter.
  if (isPaused() === remote.paused) return;
  await new Promise((done) => setTimeout(done, PAUSE_CONFIRM_MS));
  if (remote === lastRemote && isPaused() !== remote.paused) bound.player.toggle();
}

function applyRemoteFx(remote) {
  const mine = fx();
  if (remote.rate === mine.rate && remote.pitch === mine.pitch) return;
  bound.setFx?.({ rate: remote.rate, preservePitch: remote.pitch });
}

function follow(remote) {
  if (!bound) return;
  lastRemote = remote;
  settlingUntil = Infinity;
  applyRemoteFx(remote);
  // Un seul alignement à la fois, dans l'ordre d'arrivée : deux chargements lancés de front se marcheraient dessus.
  const run = () => {
    aligning = aligning
      .then(() => realign(remote))
      .catch((error) => {
        console.warn('Jam : synchro en échec', error);
        if (remote === lastRemote) setNotice('failed');
      })
      .then(() => {
        if (remote === lastRemote) settlingUntil = performance.now() + SETTLE_MS;
      });
  };
  run();
  for (const delay of RECHECK_MS) setTimeout(() => remote === lastRemote && run(), delay);
}

function sampleClock() {
  say({ t: 'ping', at: performance.now() });
}

function sampleClockSeries() {
  sampleClock();
  for (let sample = 1; sample < CLOCK_SAMPLES; sample += 1) setTimeout(sampleClock, sample * CLOCK_SAMPLE_MS);
}

function onPong(message) {
  const trip = performance.now() - message.at;
  if (!(trip >= 0) || trip > bestTrip || !Number.isFinite(message.now)) return;
  // L'aller-retour le plus court donne la mesure la plus juste de l'heure du serveur.
  bestTrip = trip;
  clockOffset = message.now + trip / 2 - Date.now();
}

function onRoster(message) {
  if (!Array.isArray(message.members)) return;
  Object.assign(jam, {
    host: message.host ?? null,
    open: Boolean(message.open),
    members: message.members.filter((member) => member && typeof member.id === 'string').map((member) => ({ id: member.id, name: String(member.name ?? '') })),
  });
  notify();
}

const handlers = {
  room(message) {
    rejoining = false;
    Object.assign(jam, { status: JAM_ON, code: message.code, you: message.you, error: null, notice: null });
    lastJoin = { code: message.code, name: lastJoin?.name ?? null };
    onRoster(message);
    clearInterval(watchTimer);
    // Vitesse changée dans les effets : aucun événement du lecteur ne le signale, on la relit à intervalle court.
    watchTimer = setInterval(() => publish(), WATCH_MS);
    if (message.state && message.state.by !== jam.you && TRACK_URI.test(message.state.uri)) follow(message.state);
    else publish({ force: true });
  },
  members(message) {
    onRoster(message);
    // À la création, le serveur annonce l'hôte juste après la salle : rien n'a encore pu partir.
    if (!lastSent && !lastRemote) publish({ force: true });
  },
  state(message) {
    if (TRACK_URI.test(message.uri) && Number.isFinite(message.position) && Number.isFinite(message.at)) follow(message);
  },
  pong: onPong,
  sync() {
    sampleClock();
    if (jam.host === jam.you && bound && !isPaused()) publish({ force: true });
  },
  error(message) {
    if (jam.status === JAM_ON) {
      console.warn('Jam : refusé par le serveur', message.code);
      return;
    }
    jam.error = rejoining && message.code === 'unknown_code' ? 'ended' : message.code;
    socket?.close();
  },
  closed() {
    jam.error = 'idle';
  },
  left() {},
};

function connect(first) {
  if (socket) return;
  Object.assign(jam, { status: JAM_CONNECTING, error: null, notice: null });
  notify();
  const link = new WebSocket(SYNC_ENDPOINT);
  socket = link;
  const patience = setTimeout(() => link.readyState !== WebSocket.OPEN && link.close(), CONNECT_TIMEOUT_MS);
  link.addEventListener('open', () => {
    clearTimeout(patience);
    say(first);
    sampleClockSeries();
  });
  link.addEventListener('message', (event) => {
    let message;
    try {
      message = JSON.parse(event.data);
    } catch (error) {
      console.warn('Jam : message illisible', error);
      return;
    }
    if (socket === link) handlers[message?.t]?.(message);
  });
  link.addEventListener('close', () => {
    clearTimeout(patience);
    if (socket !== link) return;
    rejoining = false;
    reset(jam.error ?? (jam.status === JAM_ON ? 'lost' : 'unreachable'));
  });
}

export function cleanName(value) {
  return String(value ?? '').replace(/\p{C}/gu, '').trim().slice(0, NAME_LIMIT);
}

export function cleanCode(value) {
  return String(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, CODE_LENGTH);
}

export function createJam(name) {
  lastJoin = { code: null, name };
  connect({ t: 'create', name });
}

export function joinJam(code, name) {
  lastJoin = { code, name };
  connect({ t: 'join', code, name });
}

export function leaveJam() {
  lastJoin = null;
  if (!socket) return;
  const link = socket;
  say({ t: 'leave' });
  socket = null;
  link.close();
  reset();
}

export function setJamOpen(open) {
  say({ t: 'open', open: Boolean(open) });
}

export function rejoinJam() {
  if (socket || !lastJoin?.code || !lastJoin.name) return false;
  rejoining = true;
  joinJam(lastJoin.code, lastJoin.name);
  return true;
}

// iOS coupe le WebSocket quand l'app dort : au retour, on revient dans le même Jam et on recale l'horloge et la lecture.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  if (jam.status === JAM_IDLE && jam.error === 'lost') {
    rejoinJam();
    return;
  }
  if (jam.status !== JAM_ON) return;
  bestTrip = Infinity;
  sampleClockSeries();
  if (lastRemote && (!lastSent || lastRemote.at >= lastSent.at)) follow(lastRemote);
});
