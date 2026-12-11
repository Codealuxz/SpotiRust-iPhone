import { h, icon, cover, toast, actionSheet, createScale } from '../ui.js';
import { spotifyAuth, clearSpotifyCache, fetchMe } from '../lib/spotify.js';
import { sbmAuth, SBM_SECRET_KEY } from '../lib/sbm.js';
import { readSecret, writeSecret } from '../lib/secure.js';
import { cacheUsage, clearCache } from '../lib/cache.js';
import { SYNC_STATUS } from '../lib/sync.js';
import {
  ACCENTS, BASES, CUSTOM_BASE, readTheme, writeTheme, onThemeChange,
  BACKDROPS, BACKDROP_COVER, TEXT_SIZES, DIM_RANGE, readStage, writeStage, resetStage,
} from '../lib/theme.js';
import { pageHeader, section } from './common.js';
import { promptSheet } from './sheet.js';
import { openErrorLog } from './errors.js';
import { importSessions } from '../lib/session-import.js';
import { HAPTIC_STRENGTHS, MUSIC_DETAILS, MUSIC_DELAY, readHapticPrefs, writeHapticPrefs, previewHaptic } from '../lib/haptics.js';
import { appleHapticsState, onAppleHaptics } from '../lib/apple-haptics.js';
import { crossfade, CROSSFADE_RANGE, formatCrossfade } from '../lib/crossfade.js';

const PERCENT = 100;
const FLASH_MS = 2400;
const PLAN_LABELS = { premium: 'Premium', free: 'Gratuit', open: 'Gratuit' };

const STATUS_TEXTS = {
  [SYNC_STATUS.off]: { badge: 'Synchro coupée', title: 'Coupée', detail: 'Les réglages de cet iPhone ne partent vers aucun autre appareil.' },
  [SYNC_STATUS.connecting]: { badge: 'Connexion…', title: 'Connexion…', detail: 'Vérification de ton compte Spotify auprès du serveur de SpotiRust.' },
  [SYNC_STATUS.on]: { badge: 'Synchro active', title: 'Active', detail: 'Relié aux autres appareils de ton compte Spotify.' },
  [SYNC_STATUS.error]: { badge: 'Synchro hors ligne', title: 'Hors ligne', detail: 'Serveur injoignable : nouvel essai automatique. Tes changements partiront à la reconnexion.' },
  [SYNC_STATUS.auth]: { badge: 'Synchro en attente', title: 'En attente', detail: 'Session Spotify indisponible sur cet iPhone : reconnecte Spotify plus bas, la synchro reprendra seule.' },
  [SYNC_STATUS.refused]: { badge: 'Synchro refusée', title: 'Refusée', detail: 'Le serveur n’a pas reconnu ton compte Spotify. Reconnecte Spotify plus bas.' },
};

// Pastille d'état de la synchro, aussi affichée hors des réglages (page Effets).
export function syncBadge(sync, { onOpen } = {}) {
  const label = h('span', { class: 'sync-badge-label' });
  const node = h('button', { type: 'button', class: 'sync-badge is-small pressable', onclick: () => onOpen?.() }, h('span', { class: 'sync-dot', 'aria-hidden': 'true' }), label);
  let flashTimer = null;
  const paint = () => {
    node.dataset.status = sync.status;
    label.textContent = STATUS_TEXTS[sync.status].badge;
    node.setAttribute('aria-label', `${STATUS_TEXTS[sync.status].badge}. Ouvrir les réglages de synchro`);
  };
  const onActivity = ({ detail }) => {
    if (!detail.changed) return;
    clearTimeout(flashTimer);
    label.textContent = detail.direction === 'in' ? 'Reçu d’un autre appareil' : 'Envoyé';
    node.classList.remove('is-flash');
    void node.offsetWidth;
    node.classList.add('is-flash');
    flashTimer = setTimeout(() => { node.classList.remove('is-flash'); paint(); }, FLASH_MS);
  };
  sync.addEventListener('status', paint);
  sync.addEventListener('activity', onActivity);
  paint();
  return {
    node,
    dispose() {
      clearTimeout(flashTimer);
      sync.removeEventListener('status', paint);
      sync.removeEventListener('activity', onActivity);
    },
  };
}

function toggleRow(label, hint, isOn, onToggle) {
  const knob = h('span', { class: 'switch', 'aria-hidden': 'true' });
  const node = h('button', { type: 'button', class: 'setting setting-toggle', role: 'switch' },
    h('span', { class: 'setting-text' }, h('span', { class: 'setting-label' }, label), hint ? h('span', { class: 'setting-detail' }, hint) : null), knob);
  const show = () => {
    const on = isOn();
    knob.classList.toggle('is-on', on);
    node.setAttribute('aria-checked', String(on));
  };
  node.addEventListener('click', () => { onToggle(); show(); });
  show();
  return { node, show };
}

function settingRow(label, detail, control) {
  return h('div', { class: 'setting' },
    h('span', { class: 'setting-text' }, h('span', { class: 'setting-label' }, label), detail ? h('span', { class: 'setting-detail' }, detail) : null),
    control ?? null);
}

function chipChoice(label, options, onPick) {
  const buttons = options.map((option) => h('button', { type: 'button', class: 'chip', 'aria-pressed': 'false', onclick: () => onPick(option.id) }, option.label));
  return {
    node: h('div', { class: 'fx-chips settings-chips', role: 'group', 'aria-label': label }, buttons),
    show: (id) => buttons.forEach((button, index) => button.setAttribute('aria-pressed', String(options[index].id === id))),
  };
}

// Synchro réduite à une ligne : interrupteur et capsule d'état.
function syncSection(ctx) {
  const { sync } = ctx;
  const label = h('span', { class: 'sync-badge-label' });
  const capsule = h('span', { class: 'sync-badge is-small', role: 'status', 'aria-live': 'polite' }, h('span', { class: 'sync-dot', 'aria-hidden': 'true' }), label);
  const retry = h('button', { type: 'button', class: 'chip', onclick: () => sync.retryNow() }, 'Réessayer');
  const toggle = toggleRow('Synchro entre appareils', null, () => sync.enabled, () => ctx.setSyncEnabled(!sync.enabled));
  const paint = () => {
    capsule.dataset.status = sync.status;
    label.textContent = STATUS_TEXTS[sync.status].badge;
    capsule.title = STATUS_TEXTS[sync.status].detail;
    retry.hidden = sync.status !== SYNC_STATUS.error && sync.status !== SYNC_STATUS.auth;
    toggle.show();
  };
  sync.addEventListener('status', paint);
  paint();
  const node = h('div', { class: 'settings-group sync-line' }, toggle.node, h('div', { class: 'sync-line-state' }, capsule, retry));
  return { node, dispose: () => sync.removeEventListener('status', paint) };
}

function themePreview() {
  return h('div', { class: 'theme-preview', 'aria-hidden': 'true' },
    h('div', { class: 'theme-preview-card' },
      h('span', { class: 'theme-preview-art' }),
      h('span', { class: 'theme-preview-lines' }, h('i'), h('i')),
      h('span', { class: 'theme-preview-play' }, icon('play', 14))),
    h('span', { class: 'theme-preview-bar' }, h('i')),
    h('div', { class: 'theme-preview-tabs' }, h('i', { class: 'is-on' }), h('i'), h('i'), h('i')));
}

function colorPicker(label, onPick) {
  const input = h('input', { type: 'color', class: 'theme-picker', 'aria-label': label });
  input.addEventListener('input', () => onPick(input.value.toLowerCase()));
  const node = h('label', { class: 'chip theme-custom' }, h('span', { class: 'theme-custom-dot', 'aria-hidden': 'true' }), 'Autre couleur', input);
  return {
    node,
    show(on, color) {
      node.classList.toggle('is-on', on);
      if (color) {
        input.value = color;
        node.style.setProperty('--tint', color);
      }
    },
  };
}

function appearanceSection() {
  // Choisir une couleur à la main reprend la main sur la pochette, comme au bureau.
  const change = (patch) => show(writeTheme({ fromCover: false, ...patch }));
  const swatch = (label, tint, onClick, extra = '') => h('button', { type: 'button', class: `swatch pressable ${extra}`.trim(), style: `--tint:${tint}`, 'aria-label': label, 'aria-pressed': 'false', title: label, onclick: onClick });
  const accents = ACCENTS.map(({ label, color }) => swatch(label, color, () => change({ accent: color })));
  const customAccent = colorPicker('Couleur d’accent personnalisée', (accent) => change({ accent }));
  const bases = BASES.map((base) => swatch(base.label, base.raised, () => change({ base: base.id }), 'is-base'));
  const customBase = colorPicker('Couleur de fond personnalisée', (baseColor) => change({ base: CUSTOM_BASE, baseColor }));
  const fromCover = toggleRow('Couleurs de la pochette', 'L’accent et la teinte du fond suivent la pochette du titre en cours, en douceur à chaque changement. Les couleurs choisies plus bas reviennent dès que tu coupes l’option.',
    () => readTheme().fromCover, () => show(writeTheme({ fromCover: !readTheme().fromCover })));

  function show(theme) {
    fromCover.show();
    accents.forEach((button, index) => button.setAttribute('aria-pressed', String(!theme.fromCover && ACCENTS[index].color === theme.accent)));
    bases.forEach((button, index) => button.setAttribute('aria-pressed', String(!theme.fromCover && BASES[index].id === theme.base)));
    customAccent.show(!theme.fromCover && !ACCENTS.some((accent) => accent.color === theme.accent), theme.accent);
    customBase.show(!theme.fromCover && theme.base === CUSTOM_BASE, theme.baseColor);
  }
  show(readTheme());

  const stop = onThemeChange(() => show(readTheme()));
  return {
    node: section('Couleurs', h('div', { class: 'settings-group' },
      themePreview(),
      fromCover.node,
      h('div', { class: 'setting-block' },
        h('span', { class: 'setting-label' }, 'Couleur d’accent'),
        h('span', { class: 'setting-detail' }, 'Boutons, lecture en cours et éléments actifs.'),
        h('div', { class: 'swatches', role: 'group', 'aria-label': 'Couleur d’accent' }, ...accents, customAccent.node)),
      h('div', { class: 'setting-block' },
        h('span', { class: 'setting-label' }, 'Ambiance du fond'),
        h('span', { class: 'setting-detail' }, 'La teinte sombre des panneaux et du fond. Une couleur libre est assombrie pour garder le texte lisible.'),
        h('div', { class: 'swatches', role: 'group', 'aria-label': 'Ambiance du fond' }, ...bases, customBase.node)))),
    dispose: stop,
  };
}

function stageSection() {
  const change = (patch) => show(writeStage(patch));
  const backdrops = chipChoice('Fond', BACKDROPS, (backdrop) => change({ backdrop }));
  const sizes = chipChoice('Taille des paroles', TEXT_SIZES, (textSize) => change({ textSize }));
  const dimValue = h('span', { class: 'setting-value' });
  const dim = createScale({ ...DIM_RANGE, value: readStage().dim, label: 'Assombrissement du fond', onChange: (value) => change({ dim: value }) });
  const restore = h('button', { type: 'button', class: 'chip settings-reset', onclick: () => show(resetStage()) }, icon('reset', 16), 'Réglages d’origine');

  function show(prefs) {
    backdrops.show(prefs.backdrop);
    sizes.show(prefs.textSize);
    dim.set(prefs.dim);
    dimValue.textContent = `${Math.round(prefs.dim * PERCENT)} %`;
    dim.setDisabled(prefs.backdrop !== BACKDROP_COVER);
  }
  show(readStage());

  return section('Lecteur', h('div', { class: 'settings-group' },
    h('div', { class: 'setting-block' },
      h('span', { class: 'setting-label' }, 'Fond'),
      h('span', { class: 'setting-detail' }, 'Le fond uni est le plus léger : pas d’image floutée à composer. Plus le fond est sombre, plus les paroles sont lisibles.'),
      backdrops.node,
      h('div', { class: 'setting-range' }, h('span', { class: 'setting-range-head' }, h('span', {}, 'Assombrissement'), dimValue), dim.node)),
    h('div', { class: 'setting-block' },
      h('span', { class: 'setting-label' }, 'Paroles'),
      h('span', { class: 'setting-detail' }, 'Taille du texte des paroles dans le lecteur.'),
      sizes.node),
    h('div', { class: 'setting-block' }, restore)));
}

function playbackSection() {
  const toggle = toggleRow('Fondu enchaîné', 'Sur les dernières secondes, le titre en cours s’efface pendant que le suivant monte. Passer un titre à la main reste immédiat.',
    () => crossfade.on, () => crossfade.set({ on: !crossfade.on }));
  const lengthValue = h('span', {});
  const length = createScale({ value: crossfade.length, ...CROSSFADE_RANGE, label: 'Durée du fondu',
    onChange: (value) => { lengthValue.textContent = formatCrossfade(value); },
    onCommit: (value) => crossfade.set({ length: value }) });
  const show = () => {
    toggle.show();
    length.set(crossfade.length);
    length.setDisabled(!crossfade.on);
    lengthValue.textContent = formatCrossfade(crossfade.length);
  };
  crossfade.addEventListener('change', show);
  show();
  return {
    node: section('Lecture', h('div', { class: 'settings-group' },
      toggle.node,
      h('div', { class: 'setting-block' },
        h('div', { class: 'setting-range' }, h('span', { class: 'setting-range-head' }, h('span', {}, 'Durée du fondu'), lengthValue), length.node)))),
    dispose: () => crossfade.removeEventListener('change', show),
  };
}

function regionName(code) {
  try {
    return new Intl.DisplayNames(['fr'], { type: 'region' }).of(code) ?? code;
  } catch {
    return code;
  }
}

function confirmLogout(label, run) {
  actionSheet(`Se déconnecter de ${label} ?`, [{ icon: 'logout', label: `Se déconnecter de ${label}`, run }]);
}

async function logoutFrom(auth, after) {
  try {
    await auth.logout();
    await after?.();
    location.reload();
  } catch (error) {
    toast(error.message, 'error');
  }
}

export const logoutSpotify = () => confirmLogout('Spotify', () => logoutFrom(spotifyAuth, clearSpotifyCache));

// Entré avec Spotify seul (session du PC) : le secret SB'Music n'a encore jamais été demandé.
async function askSbmSecret() {
  if (await readSecret(SBM_SECRET_KEY)) return true;
  const values = await promptSheet({
    title: "Connecter SB'Music",
    message: "SB'Music fournit le son. Colle son client secret pour continuer.",
    fields: [{ name: 'secret', label: 'Client secret', placeholder: "Client secret SB'Music", required: true }],
    confirmLabel: 'Continuer',
  });
  if (!values?.secret) return false;
  await writeSecret(SBM_SECRET_KEY, values.secret);
  return true;
}

function accountsSection(ctx) {
  const { state } = ctx;
  const avatar = h('span', { class: 'profile-avatar' }, icon('user', 26));
  const name = h('span', { class: 'setting-label' }, 'Compte Spotify');
  const mail = h('span', { class: 'setting-detail' }, state.connected.spotify ? 'Chargement…' : 'Non connecté');
  const facts = h('div', { class: 'fact-list' });

  function fill(user) {
    name.textContent = user.display_name || user.id || 'Compte Spotify';
    mail.textContent = user.email || 'Adresse non communiquée par Spotify';
    const url = user.images?.find((image) => typeof image?.url === 'string' && image.url.startsWith('https://'))?.url;
    if (url) avatar.replaceChildren(cover(url, { round: true, size: 52 }));
    const rows = [
      ['Abonnement', PLAN_LABELS[user.product] ?? user.product],
      ['Pays', user.country ? regionName(user.country) : null],
      ['Abonnés', Number.isFinite(user.followers?.total) ? user.followers.total.toLocaleString('fr-FR') : null],
      ['Identifiant', user.id],
    ].filter(([, value]) => value);
    facts.replaceChildren(...rows.map(([label, value]) => h('div', { class: 'fact' }, h('span', { class: 'fact-label' }, label), h('span', { class: 'fact-value' }, value))));
  }

  if (state.connected.spotify) {
    (state.me ? Promise.resolve(state.me) : fetchMe()).then((user) => {
      state.me = user;
      fill(user);
    }, (error) => {
      console.warn('Profil Spotify indisponible', error);
      mail.textContent = 'Profil indisponible';
    });
  }

  const reconnect = (label, auth, after) => h('button', { type: 'button', class: 'chip', onclick: async () => {
    try {
      if (auth === sbmAuth && !(await askSbmSecret())) return;
      await auth.login();
      await ctx.refreshConnections();
      await after?.();
      toast(`${label} reconnecté`);
    } catch (error) {
      toast(error.message, 'error');
    }
  } }, 'Reconnecter');

  const paste = h('button', { type: 'button', class: 'chip', onclick: async () => {
    const values = await promptSheet({
      title: 'Coller une session',
      message: 'Sur le PC : Réglages > Session > Exporter vers le téléphone, puis colle le texte ici. Le PC devra peut-être se reconnecter ensuite.',
      fields: [{ name: 'session', label: 'Session du PC', placeholder: '{"spotify":{…}}', multiline: true, maxLength: 8000, required: true }],
      confirmLabel: 'Se connecter',
    });
    if (!values?.session) return;
    paste.disabled = true;
    try {
      await importSessions(values.session);
      toast('Session du PC importée');
      location.reload();
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      paste.disabled = false;
    }
  } }, 'Coller une session');

  const logout = (label, auth, after) => h('button', { type: 'button', class: 'chip is-danger', onclick: () => confirmLogout(label, () => logoutFrom(auth, after)) }, 'Se déconnecter');

  return section('Comptes', h('div', { class: 'settings-group' },
    h('div', { class: 'profile' }, avatar, h('span', { class: 'setting-text' }, name, mail)),
    facts,
    h('div', { class: 'setting-actions' }, reconnect('Spotify', spotifyAuth, clearSpotifyCache), paste, logout('Spotify', spotifyAuth, clearSpotifyCache)),
    settingRow("SB'Music", state.connected.sbm ? 'Connecté : source du son' : 'Non connecté', null),
    h('div', { class: 'setting-actions' }, reconnect("SB'Music", sbmAuth), logout("SB'Music", sbmAuth)),
    h('p', { class: 'setting-note' }, 'Se déconnecter efface la session de cet iPhone. Tes playlists, tes mix et tes réglages restent en place.')));
}

const formatBytes = (bytes) => `${new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 }).format(bytes / 1048576)} Mo`;

function storageRow(label, kind, field) {
  const detail = h('span', {}, 'Calcul…');
  const refresh = () => cacheUsage().then((usage) => { detail.textContent = formatBytes(usage[field]); }, (error) => { detail.textContent = error.message; });
  const button = h('button', { type: 'button', class: 'chip', onclick: async () => {
    try {
      await clearCache(kind);
      if (kind === 'api') await clearSpotifyCache();
      toast('Cache vidé');
    } catch (error) {
      toast(error.message, 'error');
    }
    refresh();
  } }, 'Vider');
  refresh();
  return settingRow(label, detail, button);
}

function hapticSection() {
  const enabled = toggleRow('Retour haptique', 'Une légère secousse sous le doigt quand tu touches un bouton, un interrupteur ou un onglet.',
    () => readHapticPrefs().enabled, () => { writeHapticPrefs({ enabled: !readHapticPrefs().enabled }); show(); });
  const sliders = toggleRow('Crans sur les curseurs', 'De petits crans pendant que tu glisses la progression, le volume ou un réglage.',
    () => readHapticPrefs().sliders, () => { writeHapticPrefs({ sliders: !readHapticPrefs().sliders }); show(); });
  const strength = chipChoice('Force', HAPTIC_STRENGTHS, (id) => { writeHapticPrefs({ strength: id }); show(); previewHaptic(); });
  const preview = h('button', { type: 'button', class: 'chip', onclick: previewHaptic }, icon('play', 15), ' Tester');
  const music = toggleRow('Son haptique', 'L’iPhone vibre avec la musique : grosse caisse, caisse claire, charleston, et une vibration continue sur les graves tenus. Seulement quand l’app est à l’écran.',
    () => readHapticPrefs().music, () => { writeHapticPrefs({ music: !readHapticPrefs().music }); show(); });
  const detail = chipChoice('Détail', MUSIC_DETAILS, (id) => { writeHapticPrefs({ musicDetail: id }); show(); });
  const delayValue = h('span', { class: 'setting-detail' });
  const delay = createScale({ value: readHapticPrefs().musicDelay, min: MUSIC_DELAY.min, max: MUSIC_DELAY.max, step: MUSIC_DELAY.step, label: 'Décalage des vibrations',
    onChange: (value) => { delayValue.textContent = `${value} ms`; },
    onCommit: (value) => { writeHapticPrefs({ musicDelay: value }); show(); } });
  function show() {
    const prefs = readHapticPrefs();
    enabled.show();
    sliders.show();
    music.show();
    strength.show(prefs.strength);
    detail.show(prefs.musicDetail);
    delay.set(prefs.musicDelay);
    delay.setDisabled(!prefs.music);
    delayValue.textContent = `${prefs.musicDelay} ms`;
  }
  show();
  const appleDetail = h('span', { class: 'setting-detail' });
  const appleRow = h('div', { class: 'setting' }, h('span', { class: 'setting-text' }, h('span', { class: 'setting-label' }, 'Musique tactile d’Apple'), appleDetail));
  const paintApple = (apple) => {
    appleRow.hidden = !apple.supported;
    appleDetail.textContent = !apple.active
      ? 'Coupée. Active-la dans Réglages › Accessibilité › Musique tactile : l’iPhone vibre alors avec les pistes haptiques d’Apple, même app fermée.'
      : apple.playing || apple.available
        ? 'Active sur ce titre : elle remplace le son haptique ci-dessous.'
        : 'Activée. Pas de piste Apple pour ce titre : le son haptique ci-dessous prend le relais.';
  };
  paintApple(appleHapticsState());
  onAppleHaptics(paintApple);
  return section('Haptique', h('div', { class: 'settings-group' },
    appleRow,
    enabled.node, sliders.node, settingRow('Force', null, null), strength.node, preview,
    music.node, settingRow('Détail', '« Rythme seul » ne garde que la grosse caisse.', null), detail.node,
    settingRow('Décalage', 'Avec des écouteurs sans fil le son arrive en retard : augmente jusqu’à ce que les vibrations tombent sur le rythme.', delayValue), delay.node));
}

export function renderSettings(container, ctx, focus = null) {
  const sync = syncSection(ctx);
  const appearance = appearanceSection();
  const playback = playbackSection();
  const accounts = accountsSection(ctx);
  if (focus === 'accounts') requestAnimationFrame(() => accounts.scrollIntoView({ block: 'start' }));
  container.append(
    pageHeader('Réglages', { onBack: () => ctx.back() }),
    h('div', { class: 'settings-stack' },
      sync.node,
      appearance.node,
      playback.node,
      stageSection(),
      hapticSection(),
      accounts,
      section('Stockage', h('div', { class: 'settings-group' }, storageRow('Titres SB\'Music gardés', 'audio', 'audioBytes'), storageRow('Données Spotify', 'api', 'apiBytes'))),
      section('Diagnostic', h('div', { class: 'settings-group' },
        settingRow('Erreurs récentes', 'Ce que Spotify ou SB\'Music ont refusé, avec le code et le message exact.', h('button', { type: 'button', class: 'chip', onclick: openErrorLog }, 'Voir'))))),
  );
  return () => {
    sync.dispose();
    appearance.dispose();
    playback.dispose();
  };
}
