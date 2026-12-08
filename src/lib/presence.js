import { Device } from '@capacitor/device';
import { Preferences } from '@capacitor/preferences';

// Cet iPhone vu des autres appareils SpotiRust du compte (bureau compris) : son nom de modèle et ce qu'il joue.
// Le bureau fait de même (app/ui/js/account-sync.js), le serveur du Jam relaie aux appareils du même compte.
const DEVICE_ID_KEY = 'device.id';
const SUFFIX = 'SpotiRust';
const MAX_NAME = 48;
const ANNOUNCE_DELAY_MS = 400;
const ANNOUNCE_REFRESH_MS = 30000;
const SEEK_TOLERANCE_MS = 2500;
const MEDIA_URI = /^spotify:(track|episode):[A-Za-z0-9]{22}$/;

// Identifiant renvoyé par iOS (hw.machine, ou SIMULATOR_MODEL_IDENTIFIER dans le simulateur) vers le nom commercial.
const MODELS = {
  'iPhone10,1': 'iPhone 8', 'iPhone10,4': 'iPhone 8', 'iPhone10,2': 'iPhone 8 Plus', 'iPhone10,5': 'iPhone 8 Plus',
  'iPhone10,3': 'iPhone X', 'iPhone10,6': 'iPhone X',
  'iPhone11,2': 'iPhone XS', 'iPhone11,4': 'iPhone XS Max', 'iPhone11,6': 'iPhone XS Max', 'iPhone11,8': 'iPhone XR',
  'iPhone12,1': 'iPhone 11', 'iPhone12,3': 'iPhone 11 Pro', 'iPhone12,5': 'iPhone 11 Pro Max', 'iPhone12,8': 'iPhone SE',
  'iPhone13,1': 'iPhone 12 mini', 'iPhone13,2': 'iPhone 12', 'iPhone13,3': 'iPhone 12 Pro', 'iPhone13,4': 'iPhone 12 Pro Max',
  'iPhone14,4': 'iPhone 13 mini', 'iPhone14,5': 'iPhone 13', 'iPhone14,2': 'iPhone 13 Pro', 'iPhone14,3': 'iPhone 13 Pro Max',
  'iPhone14,6': 'iPhone SE', 'iPhone14,7': 'iPhone 14', 'iPhone14,8': 'iPhone 14 Plus',
  'iPhone15,2': 'iPhone 14 Pro', 'iPhone15,3': 'iPhone 14 Pro Max', 'iPhone15,4': 'iPhone 15', 'iPhone15,5': 'iPhone 15 Plus',
  'iPhone16,1': 'iPhone 15 Pro', 'iPhone16,2': 'iPhone 15 Pro Max',
  'iPhone17,1': 'iPhone 16 Pro', 'iPhone17,2': 'iPhone 16 Pro Max', 'iPhone17,3': 'iPhone 16', 'iPhone17,4': 'iPhone 16 Plus', 'iPhone17,5': 'iPhone 16e',
  'iPhone18,1': 'iPhone 17 Pro', 'iPhone18,2': 'iPhone 17 Pro Max', 'iPhone18,3': 'iPhone 17', 'iPhone18,4': 'iPhone Air', 'iPhone18,5': 'iPhone 17e',
  'iPhone19,2': 'iPhone 18 Pro', 'iPhone19,3': 'iPhone 18 Pro Max', 'iPhone19,4': 'iPhone Duo',
};

function modelName(identifier) {
  if (MODELS[identifier]) return MODELS[identifier];
  if (/^iPad/.test(identifier)) return 'iPad';
  return 'iPhone';
}

async function readIdentity() {
  const saved = await Preferences.get({ key: DEVICE_ID_KEY }).catch(() => ({ value: null }));
  let id = saved.value;
  if (!id) {
    id = crypto.randomUUID();
    await Preferences.set({ key: DEVICE_ID_KEY, value: id }).catch((error) => console.warn('Identifiant d’appareil non sauvegardé', error));
  }
  let model = '';
  try {
    model = (await Device.getInfo()).model ?? '';
  } catch (error) {
    console.warn('Modèle de l’appareil illisible', error);
  }
  const name = `${modelName(model)} ${SUFFIX}`.slice(0, MAX_NAME);
  return { id, name, kind: /^iPad/.test(model) ? 'tablet' : 'smartphone' };
}

export function startPresence({ sync, player, connect }) {
  let identity = null;
  let timer = 0;
  let last = null;

  // Lecture sur un autre appareil (Spotify Connect) : cet iPhone ne joue rien lui-même.
  function nowPlaying() {
    const track = player.current;
    if (!track || connect.remote || !MEDIA_URI.test(track.uri ?? '')) return { track: null, paused: true, position: 0 };
    const duration = Number.isFinite(player.audio.duration) && player.audio.duration > 0 ? player.audio.duration * 1000 : track.durationMs ?? 0;
    return {
      track: {
        uri: track.uri,
        name: String(track.name ?? '').slice(0, 200),
        artists: (track.artists ?? []).join(', ').slice(0, 300),
        image: /^https:\/\//.test(track.cover ?? '') ? track.cover : null,
        duration: Math.max(0, Math.round(duration)),
      },
      paused: Boolean(player.audio.paused),
      position: Math.max(0, Math.round((player.audio.currentTime || 0) * 1000)),
    };
  }

  const keyOf = (playing) => JSON.stringify([playing.track?.uri ?? null, playing.paused, playing.track?.duration ?? 0]);
  const rateOf = (playing) => (playing.paused ? 1 : Math.min(4, Math.max(0.25, Number(player.fx?.rate) || 1)));

  function announce() {
    clearTimeout(timer);
    timer = 0;
    if (!identity) return;
    const playing = nowPlaying();
    const rate = rateOf(playing);
    if (!sync.announce({ ...identity, connectId: null, ...playing, rate })) return;
    last = { key: keyOf(playing), position: playing.position, rate, at: performance.now() };
    if (!playing.paused) timer = setTimeout(announce, ANNOUNCE_REFRESH_MS);
  }

  function changed() {
    if (!identity || !sync.ready) return;
    const playing = nowPlaying();
    let moved = !last || keyOf(playing) !== last.key;
    if (!moved && !playing.paused) moved = Math.abs(last.position + (performance.now() - last.at) * last.rate - playing.position) > SEEK_TOLERANCE_MS;
    if (!moved) return;
    clearTimeout(timer);
    timer = setTimeout(announce, ANNOUNCE_DELAY_MS);
  }

  sync.addEventListener('ready', () => {
    last = null;
    announce();
  });
  for (const type of ['state', 'track']) player.addEventListener(type, changed);
  connect.addEventListener('change', changed);
  readIdentity().then((value) => {
    identity = value;
    sync.deviceId = value.id;
    announce();
  }, (error) => console.warn('Présence SpotiRust désactivée', error));
}
