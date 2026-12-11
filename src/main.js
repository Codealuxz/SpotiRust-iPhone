import './styles/base.css';
import './styles/app.css';
import './styles/fx.css';
import './styles/now-playing.css';
import './styles/features.css';
import './styles/boot.css';
import { Preferences } from '@capacitor/preferences';
import { h, icon, logo, cover, toast, formatTime } from './ui.js';
import { spotifyAuth, likedStates, setLiked } from './lib/spotify.js';
import { importSessions as importPastedSessions } from './lib/session-import.js';
import { openErrorDetail } from './views/errors.js';
import { sbmAuth, SBM_SECRET_KEY, matchSuggestions, chooseMatch } from './lib/sbm.js';
import { readSecret, writeSecret } from './lib/secure.js';
import { Player } from './lib/player.js';
import { sanitizeSettings, presetSettings } from './lib/fx.js';
import { AccountSync } from './lib/sync.js';
import { startPresence } from './lib/presence.js';
import { loadTheme, loadStage, initCoverTheme } from './lib/theme.js';
import { createFxView, createFxQuick } from './views/fx-view.js';
import { createNowPlaying } from './views/now-playing.js';
import { Connect } from './lib/devices.js';
import { openDevicesSheet, bindMiniRemote, runCommand } from './views/devices.js';
import { renderHome } from './views/home.js';
import { renderSearch } from './views/search.js';
import { renderLibrary } from './views/library.js';
import { renderCollection } from './views/collection.js';
import { renderSettings, syncBadge, logoutSpotify } from './views/settings.js';
import { initHaptics } from './lib/haptics.js';
import { pageHeader } from './views/common.js';
import { NativePlayer, nativePlayback } from './lib/native-audio.js';
import { trackMenu as openTrackMenu, itemMenu } from './views/menus.js';
import { menu } from './views/sheet.js';
import { renderStats, renderRetro } from './views/stats.js';
import { renderRewind, renderRecent } from './views/pages.js';
import { initSleepTimer } from './lib/sleep-timer.js';
import { initSmartShuffle } from './lib/smart-shuffle.js';
import { trackListening } from './lib/history.js';
import { initListenbrainz, sendLike } from './lib/listenbrainz.js';
import { showBoot } from './views/boot.js';
import { openJam } from './views/jam.js';
import { saveButton, refreshSaveButtons } from './views/save.js';
import { mountNativeTabBar, selectNativeTab } from './lib/native-tabbar.js';
import { initWatch } from './lib/watch.js';
import { createFlowBackground } from './lib/flow-bg.js';

const FX_KEY = 'fx.settings.v2';
const SYNC_KEY = 'sync.enabled';
const SAVE_DELAY_MS = 300;
const REMOTE_TOAST_GAP_MS = 8000;
const TABS = [
  { id: 'home', label: 'Accueil', icon: 'home', activeIcon: 'homeFill', render: renderHome },
  { id: 'search', label: 'Recherche', icon: 'search', render: renderSearch },
  { id: 'library', label: 'Bibliothèque', icon: 'library', render: renderLibrary },
  { id: 'fx', label: 'Effets', icon: 'sliders', render: renderFxTab },
];

const app = document.getElementById('app');
const player = new Player();
// Spotify Connect : lecture sur un autre appareil, affichée et pilotée d'ici.
const connect = new Connect({ player, playLocal: (tracks, index, source) => play(tracks, index, source) });

// iOS : quand la musique joue sur un autre appareil (PC), l'écran verrouillé affiche ce titre et le pilote.
let lockScreenRemote = false;
// Le natif relit /me/player app verrouillée (WebView gelée) : il lui faut un jeton encore valide un bon moment.
const LOCK_TOKEN_MIN_MS = 45 * 60 * 1000;
async function lockToken({ fresh = false } = {}) {
  try {
    if (fresh && spotifyAuth.session && spotifyAuth.session.expiresAt - Date.now() < LOCK_TOKEN_MIN_MS) await spotifyAuth.refresh();
    const token = await spotifyAuth.accessToken();
    return { token, tokenExpiresAt: spotifyAuth.session.expiresAt };
  } catch (error) {
    console.warn('Jeton pour l’écran verrouillé indisponible', error);
    return {};
  }
}

async function syncLockScreen({ fresh = false } = {}) {
  const remote = connect.remote;
  if (!remote?.track) {
    if (lockScreenRemote) NativePlayer.clearRemote().catch((error) => console.warn('Écran verrouillé non rendu au lecteur local', error));
    lockScreenRemote = false;
    return;
  }
  lockScreenRemote = true;
  const { track } = remote;
  const auth = await lockToken({ fresh });
  if (connect.remote?.track?.id !== track.id) return;
  NativePlayer.setRemote({
    item: { id: track.id, title: track.name, artist: track.artists.join(', '), album: track.album ?? '', artwork: track.cover ?? null },
    duration: connect.duration(),
    position: connect.position(),
    playing: connect.remote.playing,
    ...auth,
  }).catch((error) => console.warn('Écran verrouillé non mis à jour', error));
}

function remoteCommand({ action, position }) {
  const remote = connect.remote;
  if (!remote) return;
  const run = {
    play: () => (remote.playing ? null : connect.toggle()),
    pause: () => (remote.playing ? connect.toggle() : null),
    next: () => connect.next(),
    previous: () => connect.previous(),
    seek: () => connect.seek(position ?? 0),
  }[action];
  Promise.resolve(run?.()).catch((error) => console.warn('Commande de l’écran verrouillé refusée', error));
}

if (nativePlayback) {
  connect.pollHidden = true;
  connect.addEventListener('change', () => syncLockScreen());
  document.addEventListener('visibilitychange', () => { if (document.hidden) syncLockScreen({ fresh: true }); });
  NativePlayer.addListener('remoteCommand', remoteCommand);
}
const state = {
  fx: sanitizeSettings(null),
  me: null,
  playlists: null,
  libraryFilter: null,
  source: '',
  liked: new Map(),
  connected: { spotify: false, sbm: false },
};

let saveTimer = null;
const sync = new AccountSync({
  getSettings: () => state.fx,
  applyRemote: (shared) => {
    updateSettings({ ...state.fx, ...shared }, { fromRemote: true });
    fxView.refresh();
    fxQuick.refresh();
  },
});

document.addEventListener('visibilitychange', () => { if (document.hidden) sync.flush(); });
startPresence({ sync, player, connect });

function setSyncEnabled(enabled) {
  sync.setEnabled(enabled);
  Preferences.set({ key: SYNC_KEY, value: enabled ? '1' : '0' }).catch((error) => console.warn('Réglage de synchro non sauvegardé', error));
}

let remoteToastAt = 0;
sync.addEventListener('activity', ({ detail }) => {
  if (detail.direction !== 'in' || !detail.changed || detail.at - remoteToastAt < REMOTE_TOAST_GAP_MS) return;
  remoteToastAt = detail.at;
  toast('Réglages reçus d’un autre appareil');
});

function updateSettings(next, { fromRemote = false } = {}) {
  state.fx = sanitizeSettings(next);
  player.setSettings(state.fx);
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    Preferences.set({ key: FX_KEY, value: JSON.stringify(state.fx) }).catch((error) => console.warn('Effets non sauvegardés', error));
  }, SAVE_DELAY_MS);
  if (!fromRemote) sync.changed();
}

// Tant que le graphe audio n'existe pas, on ne sait pas encore si l'AudioWorklet se chargera : on suppose que oui.
const fxBindings = {
  getSettings: () => state.fx,
  setSettings: (next) => {
    updateSettings(next);
    fxView.refresh();
    fxQuick.refresh();
  },
  hasColor: () => (player.graph ? player.hasColor : true),
};
const fxView = createFxView(fxBindings);
const fxQuick = createFxQuick(fxBindings);

function renderFxTab(container) {
  const badge = syncBadge(sync, { onOpen: () => ctx.openSettings() });
  container.append(pageHeader('Effets', { aside: badge.node }), fxView.el);
  fxView.refresh();
}

// Navigation : une pile d'écrans par onglet, conservée quand on change d'onglet.
const tabs = new Map();
let activeTab = null;
const stage = h('main', { class: 'stage' });
const tabbar = h('nav', { class: 'tabbar', 'aria-label': 'Navigation' });

function makePage(render, ...args) {
  const el = h('div', { class: 'page' });
  const cleanup = render(el, ctx, ...args);
  return { el, cleanup: typeof cleanup === 'function' ? cleanup : null };
}

function tabState(id) {
  if (!tabs.has(id)) {
    const def = TABS.find((t) => t.id === id);
    const screen = h('section', { class: 'screen', 'data-tab': id });
    stage.append(screen);
    const tab = { screen, stack: [] };
    tabs.set(id, tab);
    const root = makePage(def.render);
    screen.append(root.el);
    tab.stack.push(root);
  }
  return tabs.get(id);
}

function selectTab(id) {
  if (activeTab === id) {
    const tab = tabs.get(id);
    while (tab.stack.length > 1) popPage(false);
    tab.stack[0].el.scrollTo({ top: 0, behavior: 'smooth' });
    return;
  }
  activeTab = id;
  const current = tabState(id);
  for (const [tabId, tab] of tabs) tab.screen.classList.toggle('is-active', tabId === id);
  current.screen.classList.remove('screen-in');
  void current.screen.offsetWidth;
  current.screen.classList.add('screen-in');
  for (const button of tabbar.children) {
    const def = TABS.find((t) => t.id === button.dataset.tab);
    const on = def.id === id;
    button.classList.toggle('is-on', on);
    button.firstChild.replaceWith(icon(on && def.activeIcon ? def.activeIcon : def.icon, 24));
  }
  selectNativeTab(id);
  markCurrent();
}

function pushPage(render, ...args) {
  const tab = tabs.get(activeTab);
  const page = makePage(render, ...args);
  page.el.classList.add('page-pushed');
  tab.stack.at(-1).el.classList.add('page-covered');
  tab.screen.append(page.el);
  tab.stack.push(page);
  requestAnimationFrame(() => requestAnimationFrame(() => page.el.classList.add('is-in')));
}

function popPage(animated = true) {
  const tab = tabs.get(activeTab);
  if (tab.stack.length < 2) return;
  const page = tab.stack.pop();
  page.cleanup?.();
  tab.stack.at(-1).el.classList.remove('page-covered');
  if (!animated) {
    page.el.remove();
    return;
  }
  page.el.classList.remove('is-in');
  page.el.addEventListener('transitionend', () => page.el.remove(), { once: true });
}

// Retour par glissé depuis le bord gauche, comme une app iOS : la page suit le doigt.
const EDGE_PX = 32;
const BACK_RATIO = 0.33;
const BACK_SPEED = 0.45;
const COVER_SHIFT = 0.22;
function edgeSwipeBack() {
  let swipe = null;
  const reset = (page, under) => {
    for (const el of [page, under]) { el.style.transition = ''; el.style.transform = ''; el.style.opacity = ''; }
  };
  stage.addEventListener('touchstart', (event) => {
    const tab = tabs.get(activeTab);
    const touch = event.touches[0];
    if (event.touches.length !== 1 || !tab || tab.stack.length < 2 || touch.clientX > EDGE_PX || nowPlaying.isOpen()) return;
    swipe = { x: touch.clientX, y: touch.clientY, t: performance.now(), dx: 0, active: false, page: tab.stack.at(-1).el, under: tab.stack.at(-2).el };
  }, { passive: true });
  stage.addEventListener('touchmove', (event) => {
    if (!swipe) return;
    const touch = event.touches[0];
    const dx = touch.clientX - swipe.x;
    if (!swipe.active) {
      if (Math.abs(touch.clientY - swipe.y) > Math.abs(dx) && Math.abs(touch.clientY - swipe.y) > 8) { swipe = null; return; }
      if (dx < 8) return;
      swipe.active = true;
      for (const el of [swipe.page, swipe.under]) el.style.transition = 'none';
    }
    event.preventDefault();
    const width = stage.clientWidth;
    swipe.dx = Math.max(0, dx);
    swipe.speed = swipe.dx / Math.max(1, performance.now() - swipe.t);
    const progress = swipe.dx / width;
    swipe.page.style.transform = `translateX(${swipe.dx}px)`;
    swipe.under.style.transform = `translateX(${(-COVER_SHIFT + COVER_SHIFT * progress) * 100}%)`;
    swipe.under.style.opacity = String(0.5 + 0.5 * progress);
  }, { passive: false });
  const end = () => {
    if (!swipe) return;
    const { page, under, dx, active, speed = 0 } = swipe;
    swipe = null;
    if (!active) return;
    const back = dx > stage.clientWidth * BACK_RATIO || speed > BACK_SPEED;
    void page.offsetWidth;
    reset(page, under);
    if (back) popPage();
  };
  stage.addEventListener('touchend', end);
  stage.addEventListener('touchcancel', end);
}

function markCurrent() {
  const id = player.current?.id;
  for (const row of document.querySelectorAll('.track-row')) row.classList.toggle('is-current', row.dataset.track === id);
}

async function play(tracks, index, source) {
  state.source = source;
  try {
    if (connect.remote) await connect.playTracks(tracks, index);
    else await player.playQueue(tracks, index, source);
  } catch (error) {
    console.error(error);
    toast(error.message, 'error');
  }
}

function isLiked(track) { return state.liked.get(track?.id) === true; }

function rememberLikes(states) {
  for (const [id, value] of states) state.liked.set(id, value);
}

async function toggleLike(track) {
  const next = !isLiked(track);
  state.liked.set(track.id, next);
  refreshLikeButtons();
  try {
    await setLiked(track, next);
    sendLike(track, next);
    toast(next ? 'Ajouté aux titres likés' : 'Retiré des titres likés');
  } catch (error) {
    state.liked.set(track.id, !next);
    toast(error.message, 'error');
  }
  refreshLikeButtons();
  return isLiked(track);
}

function trackMenu(track, context) {
  openTrackMenu(ctx, track, context);
}

function push(render, ...args) {
  if (nowPlaying.isOpen()) nowPlaying.close();
  if (activeTab === 'fx') selectTab('home');
  pushPage(render, ...args);
}

function open(target) {
  if (nowPlaying.isOpen()) nowPlaying.close();
  if (activeTab === 'fx') selectTab('home');
  pushPage(renderCollection, target);
}

// Menu du compte, comme la photo de profil du bureau.
function accountMenu() {
  menu(state.me?.display_name ?? 'Compte', [
    { label: 'Compte', icon: 'user', run: () => pushPage(renderSettings, 'accounts') },
    { label: 'Statistiques d’écoute', icon: 'chart', run: () => push(renderStats) },
    { label: 'Rétrospective', icon: 'sparkle', run: () => push(renderRetro) },
    { label: 'Rewind Machine', icon: 'clock', run: () => push(renderRewind) },
    { label: 'Contenu récent', icon: 'queue', run: () => push(renderRecent) },
    { label: 'Jam', icon: 'headphones', run: () => openJam(ctx) },
    { label: 'Préférences', icon: 'sliders', run: () => pushPage(renderSettings) },
    { label: 'Déconnexion', icon: 'logout', run: () => logoutSpotify() },
  ]);
}

function applyPreset(preset) {
  updateSettings(presetSettings(preset, state.fx));
  fxView.refresh();
  fxQuick.refresh();
  toast(`Mix « ${preset.name} » appliqué`);
}

const ctx = {
  player,
  connect,
  state,
  play,
  open,
  back: () => popPage(),
  trackMenu,
  push,
  isLiked,
  toggleLike,
  applyPreset,
  markCurrent,
  openSettings: () => pushPage(renderSettings),
  accountMenu,
  itemMenu: (item) => itemMenu(ctx, item),
  sync,
  setSyncEnabled,
  refreshConnections,
  setFx: (partial) => fxBindings.setSettings({ ...state.fx, ...partial }),
};

const mini = buildMini();
const LAST_KEY = 'spotirust.last';
const LAST_WINDOW = 50;
const LAST_SAVE_MS = 5000;
let pendingResume = null;
let lastSavedAt = 0;

function saveLast(position = player.audio?.currentTime ?? 0) {
  const { queue, index } = player;
  if (!queue[index]) return;
  const from = Math.max(0, index - LAST_WINDOW);
  const value = JSON.stringify({ queue: queue.slice(from, index + LAST_WINDOW), index: index - from, source: state.source, position });
  Preferences.set({ key: LAST_KEY, value }).catch((error) => console.warn('Dernier titre non gardé', error));
}

// Après une relance, le dernier titre réapparaît en pause : un appui le reprend là où il s'était arrêté.
async function offerResume() {
  if (player.current || connect.remote) return;
  const last = await loadSaved(LAST_KEY);
  const track = last?.queue?.[last.index];
  if (!track) return;
  const native = player.native ? await NativePlayer.getState().catch(() => null) : null;
  if (native?.item?.key === track.id) {
    state.source = last.source;
    player.adoptNative(last.queue, last.index, last.source);
    return;
  }
  pendingResume = last;
  showMiniTrack(track);
  mini.progress.style.transform = `scaleX(${track.durationMs ? Math.min(1, last.position / (track.durationMs / 1000)) : 0})`;
}

async function resumeLast() {
  const last = pendingResume;
  pendingResume = null;
  player.startAt = last.position > 1 ? last.position : 0;
  await play(last.queue, last.index, last.source);
}
function buildMini() {
  const art = h('div', { class: 'mini-cover' });
  const title = h('span', { class: 'mini-title' });
  const artist = h('span', { class: 'mini-sub' });
  const like = saveButton(ctx, () => connect.nowTrack, { className: 'mini-like', size: 22 });
  const toggle = h('button', { class: 'icon-btn', 'aria-label': 'Lecture', onclick: (e) => { e.stopPropagation(); if (pendingResume) return resumeLast(); runCommand(() => connect.toggle()); } }, icon('play', 24));
  const progress = h('div', { class: 'mini-progress' });
  const el = h('div', { class: 'mini', hidden: true, role: 'button', 'aria-label': 'Ouvrir le lecteur', onclick: () => { if (pendingResume) resumeLast(); nowPlaying.open(); } },
    art, h('span', { class: 'mini-text' }, title, artist), like, toggle, progress);
  return { el, art, title, artist, like, toggle, progress };
}

const nowPlaying = createNowPlaying({
  player,
  connect,
  openDevices: () => openDevicesSheet({ connect, player, sync }),
  saveButton: (source, options) => saveButton(ctx, source, options),
  openArtist: (id) => open({ kind: 'artist', id }),
  openAlbum: (id) => open({ kind: 'album', id }),
  fxQuick,
  sourceLabel: () => state.source,
  openJam: () => openJam(ctx),
});

let pushWatch = () => {};
function refreshLikeButtons() {
  refreshSaveButtons(ctx);
  pushWatch();
}

function showMiniTrack(track) {
  mini.el.hidden = false;
  document.body.classList.add('has-mini');
  mini.title.textContent = track.name;
  mini.artist.textContent = track.artists.join(', ');
  if (mini.art.dataset.id !== track.id) {
    mini.art.dataset.id = track.id;
    mini.art.replaceChildren(cover(track.cover, { size: 42 }));
    refreshLikeButtons();
    likedStates([track]).then((states) => { rememberLikes(states); refreshLikeButtons(); }, (error) => console.warn('État du like indisponible', error));
  }
}

window.addEventListener('spotirust:error-detail', ({ detail }) => openErrorDetail(detail));

player.addEventListener('track', ({ detail }) => {
  const { track, status } = detail;
  pendingResume = null;
  showMiniTrack(track);
  if (status === 'playing') saveLast(0);
  mini.el.classList.toggle('is-loading', status === 'loading');
  markCurrent();
  if (status === 'missing') offerVersions(track);
  if (status === 'error') toast(detail.error, 'error');
});

// Titre introuvable : trois versions proches à choisir, le choix est gardé pour les prochaines fois.
let versionsOpen = false;
async function offerVersions(track) {
  if (versionsOpen) return toast(`Introuvable sur SB'Music : ${track.name}`, 'error');
  versionsOpen = true;
  try {
    const versions = await matchSuggestions(track);
    if (!versions.length) {
      versionsOpen = false;
      return toast(`Introuvable sur SB'Music : ${track.name}`, 'error');
    }
    menu(`Introuvable : ${track.name}. Une de ces versions ?`, versions.map((version) => ({
      label: `${version.title} · ${version.artist} · ${formatTime(version.duration)}`,
      icon: 'music',
      run: async () => {
        await chooseMatch(track, version);
        player.replay(track);
      },
    })), { onClose: () => { versionsOpen = false; } });
  } catch (error) {
    versionsOpen = false;
    console.warn('Propositions indisponibles', error);
    toast(`Introuvable sur SB'Music : ${track.name}`, 'error');
  }
}

player.addEventListener('state', () => {
  const { audio } = player;
  // Appelé ~4 fois par seconde : l'icône n'est refaite que si l'état change.
  if (mini.toggle.dataset.paused !== String(audio.paused)) {
    mini.toggle.dataset.paused = String(audio.paused);
    mini.toggle.replaceChildren(icon(audio.paused ? 'play' : 'pause', 24));
    mini.toggle.setAttribute('aria-label', audio.paused ? 'Lecture' : 'Pause');
  }
  mini.progress.style.transform = `scaleX(${audio.duration ? audio.currentTime / audio.duration : 0})`;
  const now = Date.now();
  if (audio.currentTime > 0 && now - lastSavedAt > LAST_SAVE_MS) {
    lastSavedAt = now;
    saveLast(audio.currentTime);
  }
});

bindMiniRemote({
  mini,
  connect,
  player,
  onTrack: (track) => {
    refreshLikeButtons();
    likedStates([track]).then((states) => { rememberLikes(states); refreshLikeButtons(); }, (error) => console.warn('État du like indisponible', error));
  },
});

async function refreshConnections() {
  state.connected.spotify = await spotifyAuth.load();
  state.connected.sbm = await sbmAuth.load();
}

function busy(button, task) {
  return async () => {
    if (button.disabled) return;
    button.disabled = true;
    button.classList.add('is-busy');
    try {
      await task();
    } catch (error) {
      console.error(error);
      toast(error.message, 'error');
    } finally {
      button.disabled = false;
      button.classList.remove('is-busy');
    }
  };
}

const LOGIN_POINTS = [
  'La connexion se fait sur la page de Spotify, dans une fenêtre sécurisée.',
  "SB'Music fournit le son : effets, vitesse et paroles passent par lui.",
  'Aucun mot de passe ne passe par cette app.',
];
const LOGIN_LOGO = 52;

function loginButton(label, done, onConnect) {
  const text = h('span', {}, done ? `${label} : connecté` : `Se connecter avec ${label}`);
  const button = h('button', { class: `login-button ${done ? 'is-done' : ''}` }, text, icon(done ? 'check' : 'play', 14));
  button.addEventListener('click', busy(button, onConnect));
  return button;
}

async function renderSetup() {
  closeBoot();
  const hasSecret = Boolean(await readSecret(SBM_SECRET_KEY));
  const secretInput = h('input', { class: 'field-input', type: 'password', autocomplete: 'off', autocapitalize: 'off', spellcheck: false, placeholder: 'Client secret SB\'Music' });
  const spotify = loginButton('Spotify', state.connected.spotify, async () => { await spotifyAuth.login(); await refreshConnections(); await boot(); });
  const sbm = loginButton("SB'Music", state.connected.sbm, async () => {
    if (!hasSecret) {
      const secret = secretInput.value.trim();
      if (!secret) throw new Error('Colle le client secret SB\'Music avant de te connecter');
      await writeSecret(SBM_SECRET_KEY, secret);
    }
    await sbmAuth.login();
    await refreshConnections();
    await boot();
  });
  const points = h('ul', { class: 'login-points' }, ...LOGIN_POINTS.map((text) => h('li', {}, icon('check', 16), h('span', {}, text))));
  app.replaceChildren(h('main', { class: 'login' },
    createFlowBackground('login-flow'),
    h('div', { class: 'login-card' },
      logo(LOGIN_LOGO),
      h('h1', {}, 'Spoti', h('span', {}, 'Rust')),
      h('p', {}, 'Ton Spotify, dans une app légère : effets audio, paroles mot par mot, radios et vitesse à ta façon.'),
      h('div', { class: 'login-step' }, spotify, hasSecret ? null : secretInput, sbm),
      points,
      importCard())));
}

function importCard() {
  const field = h('textarea', { class: 'field-input field-area', rows: 3, autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', spellcheck: false, placeholder: 'Colle ici la session copiée depuis le PC' });
  const button = h('button', { class: 'btn' }, 'Importer');
  button.addEventListener('click', busy(button, async () => {
    if (!field.value.trim()) throw new Error('Colle d’abord les sessions');
    await importSessions(field.value);
    field.value = '';
  }));
  return h('details', { class: 'login-more' }, h('summary', {}, 'Reprendre la session du PC'), field, button);
}

function startShell() {
  for (const def of TABS) {
    tabbar.append(h('button', { class: 'tab', 'data-tab': def.id, 'aria-label': def.label, onclick: () => selectTab(def.id) }, icon(def.icon, 24), h('span', { class: 'tab-label' }, def.label)));
  }
  app.replaceChildren(stage, mini.el, tabbar);
  new ResizeObserver(() => {
    if (mini.el.offsetHeight) document.documentElement.style.setProperty('--mini-h', `${mini.el.offsetHeight}px`);
  }).observe(mini.el);
  edgeSwipeBack();
  document.body.append(nowPlaying.el);
  selectTab('home');
  mountNativeTabBar(TABS, 'home', selectTab);
  pushWatch = initWatch({ connect, player, isLiked, toggleLike, lockToken, play });
  connect.start();
}

async function boot() {
  initHaptics(player);
  // SB'Music se connecte plus tard depuis les réglages : Spotify seul suffit pour entrer.
  if (!state.connected.spotify) return renderSetup();
  if (!tabbar.childElementCount) {
    startShell();
    offerResume().catch((error) => console.warn('Reprise indisponible', error));
  }
  const { value } = await Preferences.get({ key: SYNC_KEY });
  if (!sync.enabled) sync.setEnabled(value !== '0');
}

async function importSessions(raw) {
  const { spotify, sbm } = await importPastedSessions(raw);
  await refreshConnections();
  toast(spotify && sbm ? 'Sessions importées' : spotify ? 'Session Spotify importée' : "Session SB'Music importée");
  await boot();
}

// Builds locaux uniquement (VITE_DEV_IMPORT=1) : le lien dev-import ouvre l'app avec les sessions du Mac.
async function listenDevImport() {
  if (import.meta.env.VITE_DEV_IMPORT !== '1') return;
  const { App } = await import('@capacitor/app');
  App.addListener('appUrlOpen', async ({ url }) => {
    if (!url.startsWith('fr.codealuxz.spotirust://dev-import#')) return;
    try {
      await importSessions(url);
    } catch (error) {
      toast(`Import impossible : ${error.message}`, 'error');
    }
  });
}

async function loadSaved(key) {
  const { value } = await Preferences.get({ key });
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch (error) {
    console.warn(`Réglage ${key} illisible`, error);
    return null;
  }
}

let closeBoot = () => {};

async function start() {
  closeBoot = showBoot();
  window.addEventListener('spotirust:home-ready', () => closeBoot(), { once: true });
  await listenDevImport();
  const [fx] = await Promise.all([loadSaved(FX_KEY), loadTheme(), loadStage()]);
  state.fx = sanitizeSettings(fx);
  player.setSettings(state.fx);
  initCoverTheme(player, connect);
  initSleepTimer(player);
  initSmartShuffle(player).catch((error) => console.warn('Aléatoire intelligent indisponible', error));
  trackListening(player);
  initListenbrainz(player).catch((error) => console.warn('ListenBrainz indisponible', error));
  await refreshConnections();
  await boot();
}

start().catch((error) => {
  closeBoot();
  console.error(error);
  toast(error.message, 'error');
});
