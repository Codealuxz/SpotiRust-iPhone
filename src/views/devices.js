import { h, icon, logo, cover, toast, createScale } from '../ui.js';
import { audioRoute, describeError, LOCAL_DEVICE } from '../lib/devices.js';
import { trackSwipe } from './swipe.js';

// Volet « Appareils » du bureau (app/ui/js/sidepanel.js : createDevicesPane, createOutputBlock), en feuille du bas.
const DEVICES_POLL_MS = 10000;
const MINI_PROGRESS_MS = 500;
const ICON_DEVICE = 22;
const THIS_PHONE = 'Cet iPhone';
const STATUS_CONNECTING = 'Connexion…';
const STATUS_RESTRICTED = 'Non pilotable depuis cette app';
const STATUS_ACTIVE = 'Lecture sur cet appareil';
const STATUS_PLAYING = 'En lecture';
const STATUS_PAUSED = 'En pause';
const STATUS_OPEN = 'SpotiRust ouvert';
const LOCAL_HINT = 'Lecture ici, effets compris';
const DEVICES_SEARCHING = 'Recherche';
const DEVICES_ERROR = 'Liste des appareils indisponible pour le moment.';
const DEVICES_EMPTY = 'Ouvre Spotify sur l’appareil voulu (ordinateur, enceinte, téléviseur) : il apparaîtra ici.';
const OUTPUT_HEADING = 'Sortie audio de l’iPhone';
const OUTPUT_ERROR = 'Impossible d’ouvrir le choix de la sortie audio.';
const DEFAULT_KIND = { icon: 'speaker', label: 'Appareil audio' };
const DEVICE_KINDS = new Map([
  ['computer', { icon: 'computer', label: 'Ordinateur' }],
  ['smartphone', { icon: 'smartphone', label: 'Téléphone' }],
  ['tablet', { icon: 'smartphone', label: 'Tablette' }],
  ['speaker', { icon: 'speaker', label: 'Enceinte' }],
  ['tv', { icon: 'tv', label: 'Téléviseur' }],
  ['castvideo', { icon: 'tv', label: 'Téléviseur' }],
  ['gameconsole', { icon: 'tv', label: 'Console' }],
]);
// Types renvoyés par le plugin natif AudioRoute.
const OUTPUT_KINDS = {
  phone: { icon: 'smartphone', label: 'Haut-parleur intégré' },
  headphones: { icon: 'headphones', label: 'Bluetooth' },
  airplay: { icon: 'speaker', label: 'AirPlay' },
  display: { icon: 'tv', label: 'Écran' },
  car: { icon: 'speaker', label: 'Voiture' },
  wired: { icon: 'cable', label: 'Sortie filaire' },
};
const outputKind = (kind) => OUTPUT_KINDS[kind] ?? OUTPUT_KINDS.wired;
export const deviceKind = (type) => DEVICE_KINDS.get(String(type ?? '').toLowerCase()) ?? DEFAULT_KIND;

// Les commandes locales ne renvoient pas toujours de promesse : tout passe par ici pour un seul message d'erreur.
export const runCommand = (task) => Promise.resolve().then(task).catch((error) => toast(describeError(error), 'error'));

const bars = () => h('span', { class: 'dev-bars', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'));

// Ce que joue un appareil SpotiRust (ordinateur, autre iPhone), annoncé par la synchro du compte.
function spotiRustStatus(info) {
  if (!info.track) return STATUS_OPEN;
  const what = [info.track.name, info.track.artists].filter(Boolean).join(' · ');
  return `${info.paused ? STATUS_PAUSED : STATUS_PLAYING} · ${what}`;
}

function deviceRow({ name, sub, iconName, spotiRust = false, active, pending, selectable, index, onPick }) {
  const classes = ['dev-row', active && 'is-active', pending && 'is-pending', !selectable && !active && 'is-off', spotiRust && 'is-spotirust'].filter(Boolean).join(' ');
  return h(selectable ? 'button' : 'div', {
    class: classes,
    style: `--i:${index}`,
    'aria-current': active ? 'true' : null,
    onclick: selectable ? onPick : null,
  },
  h('span', { class: 'dev-icon' }, spotiRust ? logo(ICON_DEVICE) : icon(iconName, ICON_DEVICE)),
  h('span', { class: 'dev-text' }, h('span', { class: 'dev-name' }, name), h('span', { class: 'dev-sub' }, sub)),
  active && !pending ? bars() : null);
}

function createOutputBlock() {
  const button = h('button', { class: 'dev-row dev-output', onclick: () => pick() });
  const node = h('div', { class: 'dev-block', hidden: true }, h('p', { class: 'dev-label' }, OUTPUT_HEADING), button);
  let listener = null;

  function paint(route) {
    const kind = outputKind(route?.kind);
    node.hidden = !route?.name;
    button.setAttribute('aria-label', `${route?.name ?? ''} : changer de sortie audio`);
    button.replaceChildren(
      h('span', { class: 'dev-icon' }, icon(kind.icon, ICON_DEVICE)),
      h('span', { class: 'dev-text' }, h('span', { class: 'dev-name' }, route?.name ?? ''), h('span', { class: 'dev-sub' }, kind.label)),
      h('span', { class: 'dev-chevron' }, icon('chevron', 18)));
  }

  async function pick() {
    try {
      await audioRoute.show();
    } catch (error) {
      console.warn('Sélecteur de sortie audio indisponible', error);
      toast(OUTPUT_ERROR, 'error');
    }
  }

  async function start() {
    if (!audioRoute.supported) return;
    try {
      paint(await audioRoute.current());
      listener = await audioRoute.onChange(paint);
    } catch (error) {
      console.warn('Sortie audio illisible (plugin AudioRoute absent ?)', error);
    }
  }

  return { node, start, stop: () => listener?.remove() };
}

function createVolumeBlock(connect) {
  const label = h('p', { class: 'dev-label' });
  const scale = createScale({ value: 1, min: 0, max: 1, label: 'Volume de l’appareil', className: 'dev-volume-scale', onChange: (value) => connect.setVolume(value) });
  const node = h('div', { class: 'dev-block dev-volume', hidden: true }, label,
    h('div', { class: 'dev-volume-row' }, icon('volumeMuted', 18), scale.node, icon('volume', 18)));
  function paint() {
    const remote = connect.remote;
    node.hidden = !remote?.supportsVolume;
    if (!remote?.supportsVolume) return;
    label.textContent = `Volume sur ${remote.name}`;
    scale.set(remote.volume);
  }
  return { node, paint };
}

export function openDevicesSheet({ connect, player, sync }) {
  const count = h('span', { class: 'dev-count' }, DEVICES_SEARCHING);
  const refreshBtn = h('button', { class: 'icon-btn dev-refresh', 'aria-label': 'Actualiser', onclick: () => refresh() }, icon('refresh', 20));
  const list = h('div', { class: 'dev-list' });
  const output = createOutputBlock();
  const volume = createVolumeBlock(connect);
  const panel = h('div', { class: 'action-panel dev-panel', role: 'dialog', 'aria-label': 'Appareils' },
    h('div', { class: 'grip' }),
    h('div', { class: 'dev-head' }, h('h2', { class: 'dev-title' }, 'Appareils'), count, refreshBtn),
    output.node,
    volume.node,
    list);
  const root = h('div', { class: 'action-sheet dev-sheet' }, h('div', { class: 'action-backdrop', onclick: () => close() }), panel);
  let devices = null;
  let failed = false;
  let token = 0;
  let shownIds = null;
  let timer = 0;
  let closed = false;

  function phoneRow(index) {
    const remote = connect.remote;
    const pending = connect.pendingId === LOCAL_DEVICE;
    const active = !remote && Boolean(player.current);
    return deviceRow({
      name: THIS_PHONE,
      sub: pending ? STATUS_CONNECTING : active ? STATUS_ACTIVE : LOCAL_HINT,
      iconName: 'smartphone',
      spotiRust: true,
      active,
      pending,
      selectable: Boolean(remote) && !connect.pendingId,
      index,
      onPick: () => {
        // iOS veut un geste pour démarrer l'audio : le contexte est créé ici, avant les appels réseau.
        player.ensureGraph().catch((error) => console.warn('Contexte audio non créé', error));
        runCommand(() => connect.takeOver());
      },
    });
  }

  function connectRow(device, index) {
    const info = device.spotiRust;
    const pending = connect.pendingId === device.id;
    const active = connect.remote ? connect.remote.id === device.id : Boolean(device.is_active) && !player.current;
    const kind = deviceKind(device.type);
    const sub = pending ? STATUS_CONNECTING : device.is_restricted ? STATUS_RESTRICTED : info ? spotiRustStatus(info) : active ? STATUS_PLAYING : kind.label;
    return deviceRow({
      name: info?.name ?? device.name,
      sub,
      iconName: kind.icon,
      spotiRust: Boolean(info),
      active,
      pending,
      selectable: Boolean(device.id) && !device.is_restricted && !active && !connect.pendingId,
      index,
      onPick: () => runCommand(() => connect.transferTo(device)),
    });
  }

  // Appareil SpotiRust hors de Spotify Connect (un autre iPhone) : affiché, pas pilotable d'ici.
  function spotiRustRow(info, index) {
    return deviceRow({
      name: info.name,
      sub: spotiRustStatus(info),
      iconName: deviceKind(info.kind).icon,
      spotiRust: true,
      active: Boolean(info.track && !info.paused),
      pending: false,
      selectable: false,
      index,
    });
  }

  // L'ordinateur est à la fois Spotify Connect et SpotiRust : une seule ligne, sous son nom SpotiRust.
  function merged() {
    const extra = sync?.devices ?? [];
    const byConnect = new Map(extra.filter((info) => info.connectId).map((info) => [info.connectId, info]));
    const known = new Set((devices ?? []).map((device) => device.id));
    return {
      connected: (devices ?? []).map((device) => (byConnect.has(device.id) ? { ...device, spotiRust: byConnect.get(device.id) } : device)),
      alone: extra.filter((info) => !info.connectId || !known.has(info.connectId)),
    };
  }

  function render() {
    if (closed) return;
    volume.paint();
    const { connected, alone } = merged();
    const total = connected.length + alone.length;
    count.textContent = devices === null && alone.length === 0 ? DEVICES_SEARCHING : `${total} appareil${total > 1 ? 's' : ''}`;
    const ordered = connected.sort((a, b) => Number(Boolean(b.is_active)) - Number(Boolean(a.is_active)));
    const ids = [...ordered.map((device) => device.id), ...alone.map((info) => info.id)].join(' ');
    list.classList.toggle('is-settled', ids === shownIds);
    shownIds = ids;
    list.replaceChildren(
      phoneRow(0),
      ...alone.map((info, index) => spotiRustRow(info, index + 1)),
      ...ordered.map((device, index) => connectRow(device, index + 1 + alone.length)),
      failed ? h('p', { class: 'dev-note', role: 'status' }, DEVICES_ERROR) : null,
      total === 0 && devices !== null && !failed ? h('p', { class: 'dev-note' }, DEVICES_EMPTY) : null);
  }

  async function refresh() {
    const mine = ++token;
    refreshBtn.classList.add('is-loading');
    try {
      const found = await connect.fetchDevices();
      if (mine !== token) return;
      devices = found;
      failed = false;
    } catch (error) {
      if (mine !== token) return;
      console.warn('Appareils illisibles', error);
      failed = true;
      if (error.status === 401 || error.status === 403) toast(describeError(error), 'error');
    } finally {
      if (mine === token) refreshBtn.classList.remove('is-loading');
    }
    render();
  }

  function close() {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    connect.removeEventListener('change', render);
    sync?.removeEventListener('devices', render);
    output.stop();
    root.classList.remove('is-open');
    panel.addEventListener('transitionend', () => root.remove(), { once: true });
    setTimeout(() => root.remove(), 600);
  }

  connect.addEventListener('change', render);
  sync?.addEventListener('devices', render);
  document.body.append(root);
  render();
  output.start();
  refresh();
  timer = setInterval(() => { if (!document.hidden) refresh(); }, DEVICES_POLL_MS);
  requestAnimationFrame(() => requestAnimationFrame(() => root.classList.add('is-open')));
  return { close };
}

// Mini-lecteur pendant une lecture distante : titre de l'autre appareil, « Lecture sur … » et commandes routées vers lui.
export function bindMiniRemote({ mini, connect, player, onTrack }) {
  const deviceLine = h('span', { class: 'mini-device' }, icon('speaker', 12), h('span'));
  mini.artist.after(deviceLine);
  let progressTimer = 0;
  let shownRemote = false;

  function paintCover(track) {
    if (mini.art.dataset.id === track.id) return;
    mini.art.dataset.id = track.id;
    mini.art.replaceChildren(cover(track.cover, { size: 42 }));
    onTrack(track);
  }

  function paintProgress() {
    const total = connect.duration();
    mini.progress.style.transform = `scaleX(${total ? Math.min(1, connect.position() / total) : 0})`;
  }

  function paintToggle(paused) {
    mini.toggle.replaceChildren(icon(paused ? 'play' : 'pause', 24));
    mini.toggle.setAttribute('aria-label', paused ? 'Lecture' : 'Pause');
  }

  function paint() {
    const remote = connect.remote;
    mini.el.classList.toggle('is-remote', Boolean(remote));
    deviceLine.hidden = !remote;
    clearInterval(progressTimer);
    if (!remote) {
      if (!shownRemote) return;
      shownRemote = false;
      const local = player.current;
      if (!local) {
        mini.el.hidden = true;
        document.body.classList.remove('has-mini');
        return;
      }
      mini.title.textContent = local.name;
      mini.artist.textContent = local.artists.join(', ');
      paintCover(local);
      paintToggle(player.audio.paused);
      paintProgress();
      return;
    }
    shownRemote = true;
    mini.el.hidden = false;
    document.body.classList.add('has-mini');
    deviceLine.lastChild.textContent = `Lecture sur ${remote.name}`;
    mini.title.textContent = remote.track.name;
    mini.artist.textContent = remote.track.artists.join(', ');
    paintCover(remote.track);
    paintToggle(!remote.playing);
    paintProgress();
    if (remote.playing) progressTimer = setInterval(() => { if (!document.hidden) paintProgress(); }, MINI_PROGRESS_MS);
  }

  connect.addEventListener('change', paint);
  // Les événements du lecteur local (pause après un transfert) arrivent après coup : l'état distant reste affiché.
  player.addEventListener('state', () => { if (connect.remote) paint(); });
  trackSwipe(mini.el, {
    visual: mini.art,
    onNext: () => runCommand(() => connect.next()),
    onPrevious: () => runCommand(() => connect.previous()),
    enabled: () => Boolean(connect.nowTrack),
  });
}
