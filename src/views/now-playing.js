import { h, icon, formatTime, actionSheet, toast, createScale } from '../ui.js';
import { fetchLyrics, activeIndex } from '../lib/lyrics.js';
import { trackSwipe } from './swipe.js';
import { runCommand } from './devices.js';
import { hapticTap } from '../lib/haptics.js';
import { cycleShuffle, isSmartShuffle, shuffleLabel, onSmartShuffle } from '../lib/smart-shuffle.js';
import { openSleepMenu, wrongTrackItem } from './menus.js';

const TABS = [
  { id: 'now', label: 'Lecture' },
  { id: 'lyrics', label: 'Paroles' },
  { id: 'queue', label: 'File' },
];
const CLOSE_DISTANCE = 120;
const CLOSE_VELOCITY = 0.6;
const DRAG_SLOP = 8;
// Réglages des paroles repris du bureau (app/ui/js/lyrics.js).
const LYRICS_LEAD_S = 0.2;
const LYRICS_FOCUS_RATIO = 0.35;
const LYRICS_HOLD_MS = 3500;
const LYRICS_MAX_DISTANCE = 5;
const PLAIN_LEAD_RATIO = 0.06;
const PLAIN_TAIL_RATIO = 0.06;
// L'enregistrement SB'Music peut différer un peu de celui de Spotify : au-delà d'une seconde, les paroles suivent le son réel.
const LYRICS_DURATION_GAP_S = 1;
const QUEUE_LIMIT = 100;
const STAGGER_MAX = 12;
const EMPTY_LINE = '· · ·';
const REPEAT_FROM_REMOTE = { off: 'off', context: 'all', track: 'one' };
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
// Téléphone couché : le lecteur passe en mode scène (pochette + paroles côte à côte).
const stageQuery = matchMedia('(orientation: landscape) and (max-height: 600px)');
const clamp01 = (value) => Math.min(Math.max(value, 0), 1);

function artistLinks(track, openArtist, className) {
  return track.artists.flatMap((name, i) => {
    const id = track.artistIds?.[i];
    const node = id
      ? h('button', { class: `${className} np-artist-link`, onclick: () => openArtist(id) }, name)
      : h('span', { class: className }, name);
    return i === 0 ? [node] : [', ', node];
  });
}

function crossfadeBackground(layers, url) {
  const [current, next] = layers.front === 0 ? [layers.imgs[0], layers.imgs[1]] : [layers.imgs[1], layers.imgs[0]];
  if (!url) {
    current.classList.remove('is-on');
    return;
  }
  if (current.dataset.src === url) return;
  next.onload = () => {
    next.classList.add('is-on');
    current.classList.remove('is-on');
    layers.front = 1 - layers.front;
  };
  next.onerror = () => current.classList.remove('is-on');
  next.dataset.src = url;
  next.src = url;
}

export function createNowPlaying({ player, connect, openDevices, saveButton, openArtist, openAlbum, fxQuick, sourceLabel, openJam }) {
  const state = {
    open: false,
    tab: 0,
    trackId: null,
    loading: false,
    seeking: false,
    raf: 0,
    lyrics: null,
    lyricsKey: null,
    lyricsToken: 0,
    activeLine: -1,
    activeWord: -1,
    lyricsHoldUntil: 0,
    queueToken: 0,
    stage: false,
    stageOpened: false,
    stageDismissed: false,
  };
  const current = () => connect.nowTrack;
  const isPaused = () => connect.isPaused();

  const bgImgs = [h('img', { class: 'np-bg-img', alt: '' }), h('img', { class: 'np-bg-img', alt: '' })];
  const bgLayers = { imgs: bgImgs, front: 0 };
  const bg = h('div', { class: 'np-bg', 'aria-hidden': 'true' }, ...bgImgs, h('div', { class: 'np-bg-shade' }));

  const from = h('p', { class: 'np-from' }, 'Lecture depuis');
  const source = h('p', { class: 'np-source' });
  const moreBtn = h('button', { class: 'icon-btn', 'aria-label': 'Plus d’options', onclick: () => openMore() }, icon('more'));
  const head = h('header', { class: 'np-head' },
    h('div', { class: 'grip np-grip' }),
    h('div', { class: 'np-head-row' },
      h('button', { class: 'icon-btn', 'aria-label': 'Fermer le lecteur', onclick: () => close() }, icon('down', 26)),
      h('div', { class: 'np-head-center' }, from, source),
      moreBtn));

  const tabIndicator = h('span', { class: 'np-tab-ind', 'aria-hidden': 'true' });
  const tabButtons = TABS.map((tab, i) => h('button', {
    class: 'np-tab', role: 'tab', 'aria-selected': String(i === 0), onclick: () => selectTab(i),
  }, tab.label));
  const tabs = h('div', { class: 'np-tabs', role: 'tablist' }, tabIndicator, ...tabButtons);

  // Lecture
  const artImg = h('img', { class: 'np-art-img', alt: '' });
  artImg.addEventListener('load', () => artImg.classList.add('is-loaded'));
  artImg.addEventListener('error', () => art.classList.add('is-empty'));
  const art = h('div', { class: 'np-art' }, h('div', { class: 'np-art-empty' }, icon('music', 64)), artImg);
  const artSlide = h('div', { class: 'np-art-slide' }, art);
  const title = h('h2', { class: 'np-title' });
  const artists = h('p', { class: 'np-artists' });
  const likeBtn = saveButton(() => current(), { className: 'np-like', size: 26 });
  const progress = createScale({
    value: 0, min: 0, max: 1, label: 'Position de lecture', className: 'np-scale',
    onChange: (ratio) => {
      state.seeking = true;
      paintTimes(ratio * connect.duration(), connect.duration());
    },
    onCommit: (ratio) => {
      state.seeking = false;
      runCommand(() => connect.seek(ratio * connect.duration()));
      tick();
    },
  });
  const elapsed = h('span', {}, '0:00');
  const remaining = h('span', {}, '-0:00');
  const shuffleBtn = h('button', { class: 'icon-btn', 'aria-label': 'Lecture aléatoire', onclick: () => (connect.remote ? runCommand(() => connect.setShuffle(!shuffleOn())) : cycleShuffle()) }, icon('shuffle'));
  const repeatBadge = h('span', { class: 'np-repeat-badge', 'aria-hidden': 'true' }, '1');
  const repeatBtn = h('button', { class: 'icon-btn np-repeat', 'aria-label': 'Répéter', onclick: () => runCommand(() => connect.cycleRepeat()) }, icon('repeat'), repeatBadge);
  const playBtn = h('button', { class: 'np-play', 'aria-label': 'Lecture', onclick: () => runCommand(() => connect.toggle()) }, icon('play', 34));
  const fxBox = h('section', { class: 'np-fx' }, h('h3', { class: 'np-section-title' }, 'Effets'), fxQuick?.el ?? null);

  const deviceLabel = h('span', { class: 'np-device-label' });
  const deviceBtn = h('button', { class: 'np-device', onclick: () => openDevices() }, icon('devices', 20), deviceLabel);

  const remoteName = h('h3', { class: 'np-section-title' });
  const remoteVolume = createScale({ value: 1, min: 0, max: 1, label: 'Volume de l’appareil', className: 'np-volume-scale', onChange: (value) => connect.setVolume(value) });
  const remoteVolumeRow = h('div', { class: 'np-volume' }, icon('volumeMuted', 18), remoteVolume.node, icon('volume', 18));
  const resumeBtn = h('button', { class: 'btn np-resume', onclick: () => resumeHere() }, icon('smartphone', 18), 'Reprendre sur cet iPhone');
  const remoteBox = h('section', { class: 'np-remote', hidden: true },
    remoteName,
    h('p', { class: 'np-remote-hint' }, 'Les effets SpotiRust ne s’appliquent qu’à la lecture sur cet iPhone.'),
    remoteVolumeRow,
    resumeBtn);

  const swipeZone = h('div', { class: 'np-swipe' },
    artSlide,
    h('div', { class: 'np-meta' },
      h('div', { class: 'np-meta-text' }, title, artists),
      likeBtn));

  const nowPane = h('div', { class: 'np-pane np-pane-now' },
    swipeZone,
    h('div', { class: 'np-progress' }, progress.node, h('div', { class: 'np-times' }, elapsed, remaining)),
    h('div', { class: 'np-transport' },
      shuffleBtn,
      h('button', { class: 'icon-btn np-skip', 'aria-label': 'Titre précédent', onclick: () => runCommand(() => connect.previous()) }, icon('prev', 30)),
      playBtn,
      h('button', { class: 'icon-btn np-skip', 'aria-label': 'Titre suivant', onclick: () => runCommand(() => connect.next()) }, icon('next', 30)),
      repeatBtn),
    h('div', { class: 'np-device-row' }, deviceBtn),
    remoteBox,
    fxBox);

  trackSwipe(swipeZone, {
    visual: artSlide,
    onNext: () => runCommand(() => connect.next()),
    onPrevious: () => runCommand(() => connect.previous()),
    enabled: () => Boolean(current()),
  });

  // Paroles
  const lyricsBody = h('div', { class: 'np-lyrics-body' });
  const lyricsPane = h('div', { class: 'np-pane np-pane-lyrics' }, lyricsBody);
  const holdLyrics = () => { state.lyricsHoldUntil = performance.now() + LYRICS_HOLD_MS; };
  lyricsPane.addEventListener('touchmove', holdLyrics, { passive: true });
  lyricsPane.addEventListener('wheel', holdLyrics, { passive: true });

  // File
  const queueBody = h('div', { class: 'np-queue-body' });
  const queuePane = h('div', { class: 'np-pane np-pane-queue' }, queueBody);

  const panes = [nowPane, lyricsPane, queuePane];
  const track = h('div', { class: 'np-track' }, ...panes);
  const stageClose = h('button', { class: 'icon-btn np-stage-close', 'aria-label': 'Fermer le lecteur', onclick: () => close() }, icon('down', 26));
  const root = h('div', { class: 'np', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Lecture en cours' },
    bg,
    stageClose,
    h('div', { class: 'np-sheet' }, head, tabs, h('div', { class: 'np-viewport' }, track)));

  function shuffleOn() { return connect.remote ? connect.remote.shuffle : player.shuffle; }
  function repeatMode() { return connect.remote ? REPEAT_FROM_REMOTE[connect.remote.repeat] ?? 'off' : player.repeat; }

  function resumeHere() {
    // iOS veut un geste pour démarrer l'audio : le contexte est créé ici, avant les appels réseau.
    player.ensureGraph().catch((error) => console.warn('Contexte audio non créé', error));
    runCommand(() => connect.takeOver());
  }

  function selectTab(index) {
    state.tab = index;
    root.style.setProperty('--np-tab', index);
    tabButtons.forEach((btn, i) => btn.setAttribute('aria-selected', String(i === index)));
    panes.forEach((pane, i) => { pane.inert = state.stage ? pane === queuePane : i !== index; });
    if (TABS[index].id === 'lyrics') {
      state.activeLine = -1;
      state.lyricsHoldUntil = 0;
      updateLyrics(true);
    }
    if (TABS[index].id === 'queue') renderQueue(true);
  }

  function paintTimes(position, total) {
    elapsed.textContent = formatTime(position);
    remaining.textContent = `-${formatTime(Math.max(0, total - position))}`;
  }

  function tick() {
    const total = connect.duration();
    const position = connect.position();
    if (!state.seeking) {
      progress.set(total ? clamp01(position / total) : 0);
      paintTimes(position, total);
    }
    if (lyricsShown()) updateLyrics(false);
  }

  function lyricsShown() { return state.stage || TABS[state.tab].id === 'lyrics'; }

  function applyStage() {
    state.stage = stageQuery.matches;
    state.stageDismissed = false;
    root.classList.toggle('np-stage', state.stage);
    selectTab(state.tab);
    if (state.stage && !state.open && current()) {
      state.stageOpened = true;
      open();
    } else if (!state.stage && state.stageOpened) {
      state.stageOpened = false;
      close();
    }
    if (state.open) requestAnimationFrame(() => updateLyrics(true));
  }

  function loop() {
    tick();
    state.raf = state.open && !isPaused() ? requestAnimationFrame(loop) : 0;
  }

  function ensureLoop() {
    if (state.open && !isPaused() && !state.raf) state.raf = requestAnimationFrame(loop);
  }

  function renderControls() {
    const paused = isPaused();
    root.classList.toggle('np-paused', paused && !state.loading);
    if (playBtn.dataset.paused !== String(paused)) {
      playBtn.dataset.paused = String(paused);
      playBtn.replaceChildren(icon(paused ? 'play' : 'pause', 34));
      playBtn.setAttribute('aria-label', paused ? 'Lecture' : 'Pause');
    }
    playBtn.classList.toggle('is-loading', state.loading && !connect.remote);
    const shuffle = shuffleOn();
    const repeat = repeatMode();
    shuffleBtn.classList.toggle('is-on', shuffle);
    shuffleBtn.setAttribute('aria-pressed', String(shuffle));
    const smart = !connect.remote && isSmartShuffle();
    shuffleBtn.classList.toggle('is-smart', smart);
    shuffleBtn.setAttribute('aria-label', connect.remote ? 'Lecture aléatoire' : shuffleLabel());
    repeatBtn.classList.toggle('is-on', repeat !== 'off');
    repeatBtn.classList.toggle('is-one', repeat === 'one');
    repeatBtn.setAttribute('aria-label', { off: 'Répéter : désactivé', all: 'Répéter : toute la file', one: 'Répéter : ce titre' }[repeat]);
  }

  function renderRemote() {
    const remote = connect.remote;
    root.classList.toggle('np-remote-on', Boolean(remote));
    deviceBtn.classList.toggle('is-remote', Boolean(remote));
    deviceLabel.textContent = remote ? `Lecture sur ${remote.name}` : 'Cet iPhone';
    deviceBtn.setAttribute('aria-label', remote ? `Lecture sur ${remote.name} : changer d’appareil` : 'Changer d’appareil de lecture');
    from.textContent = remote ? 'Lecture sur' : 'Lecture depuis';
    source.textContent = remote ? remote.name : sourceLabel() || 'Ta bibliothèque';
    remoteBox.hidden = !remote;
    fxBox.hidden = Boolean(remote);
    resumeBtn.disabled = Boolean(connect.pendingId);
    if (!remote) return;
    remoteName.textContent = `Lecture sur ${remote.name}`;
    remoteVolumeRow.hidden = !remote.supportsVolume;
    remoteVolume.set(remote.volume);
  }

  function refreshLike() {
    likeBtn.refresh();
  }

  function renderTrack(now) {
    state.trackId = now?.id ?? null;
    renderRemote();
    crossfadeBackground(bgLayers, now?.cover ?? null);
    art.classList.toggle('is-empty', !now?.cover);
    // Même pochette (titre suivant du même album) : pas de nouvel événement load, l'image reste affichée.
    const sameArt = now?.cover && artImg.getAttribute('src') === now.cover && artImg.complete;
    artImg.classList.toggle('is-loaded', Boolean(sameArt));
    if (now?.cover) { if (!sameArt) artImg.src = now.cover; }
    else artImg.removeAttribute('src');
    title.textContent = now?.name ?? 'Aucun titre';
    artists.replaceChildren(...(now ? artistLinks(now, openArtist, 'np-artist') : []));
    for (const el of [title, artists]) {
      el.classList.remove('np-swap');
      void el.offsetWidth;
      el.classList.add('np-swap');
    }
    moreBtn.disabled = !now;
    refreshLike();
    progress.set(0);
    paintTimes(0, connect.duration());
    loadLyrics(now);
    renderQueue(TABS[state.tab].id === 'queue');
    if (state.stage && !state.open && now && !state.stageDismissed) {
      state.stageOpened = true;
      open();
    }
  }

  // Les horodatages valent pour un enregistrement précis : on cherche celui de la durée réellement jouée.
  function lyricsDuration(now) {
    const spotify = (now?.durationMs ?? 0) / 1000;
    const heard = player.audio.duration;
    if (connect.remote || player.current?.id !== now?.id || !Number.isFinite(heard) || heard <= 0) return spotify;
    return Math.abs(heard - spotify) > LYRICS_DURATION_GAP_S ? heard : spotify;
  }

  function lyricsMessage(iconName, text, action = null) {
    root.classList.remove('np-has-lyrics');
    lyricsBody.replaceChildren(h('div', { class: 'np-empty' }, icon(iconName, 30), h('p', {}, text), action));
  }

  async function loadLyrics(now) {
    const duration = lyricsDuration(now);
    const key = now ? `${now.id}|${Math.round(duration)}` : null;
    if (key && key === state.lyricsKey) return;
    state.lyricsKey = key;
    const token = ++state.lyricsToken;
    state.lyrics = null;
    state.activeLine = -1;
    state.activeWord = -1;
    if (!now) return lyricsMessage('lyrics', 'Aucun titre en cours.');
    root.classList.remove('np-has-lyrics');
    lyricsBody.replaceChildren(h('p', { class: 'np-lyrics-loading' }, 'Chargement des paroles…'));
    let result;
    try {
      result = await fetchLyrics(now, duration);
    } catch (error) {
      if (token !== state.lyricsToken) return;
      state.lyricsKey = null;
      lyricsMessage('alert', error.message || 'Paroles indisponibles pour le moment.',
        h('button', { class: 'btn np-retry', onclick: () => loadLyrics(current()) }, 'Réessayer'));
      return;
    }
    if (token !== state.lyricsToken) return;
    renderLyrics(result);
  }

  function credit(result) {
    return h('p', { class: 'np-lyrics-credit' }, `Paroles fournies par ${result.source ?? 'LRCLIB'}${result.plain ? ', sans synchronisation' : ''}`);
  }

  function lyricsLine(line) {
    if (!line.text) return h('div', { class: 'np-line is-gap', 'aria-hidden': 'true' }, EMPTY_LINE);
    const words = line.words.flatMap((word, i) => [i ? ' ' : null, h('span', { class: 'np-word' }, word.text)]);
    return h('button', {
      class: 'np-line',
      onclick: () => {
        state.lyricsHoldUntil = 0;
        runCommand(() => connect.seek(line.time));
      },
    }, ...words);
  }

  function renderLyrics(result) {
    state.lyricsHoldUntil = 0;
    if (!result) return lyricsMessage('lyrics', 'Paroles introuvables pour ce titre.');
    if (result.instrumental) return lyricsMessage('music', 'Titre instrumental, rien à chanter sur celui-ci.');
    if (result.synced?.length) {
      const nodes = result.synced.map(lyricsLine);
      state.lyrics = { kind: 'synced', lines: result.synced, nodes };
      root.classList.add('np-has-lyrics');
      lyricsBody.replaceChildren(h('div', { class: 'np-lines' }, ...nodes), credit(result));
      placeLines(-1);
      updateLyrics(true);
      return;
    }
    if (result.plain) {
      const block = h('p', { class: 'np-plain' }, result.plain);
      state.lyrics = { kind: 'plain', block };
      root.classList.add('np-has-lyrics');
      lyricsBody.replaceChildren(block, credit(result));
      return;
    }
    lyricsMessage('lyrics', 'Paroles introuvables pour ce titre.');
  }

  function placeLines(index) {
    state.lyrics.nodes.forEach((node, position) => {
      node.classList.toggle('is-active', position === index);
      const distance = Math.min(Math.abs(position - index), LYRICS_MAX_DISTANCE);
      if (node.distance === distance) return;
      node.distance = distance;
      node.style.setProperty('--d', String(distance));
    });
  }

  function follow(node, instant) {
    if (performance.now() < state.lyricsHoldUntil) return;
    const top = lyricsPane.scrollTop + node.getBoundingClientRect().top - lyricsPane.getBoundingClientRect().top
      - lyricsPane.clientHeight * LYRICS_FOCUS_RATIO + node.offsetHeight / 2;
    lyricsPane.scrollTo({ top, behavior: instant || reducedMotion.matches ? 'auto' : 'smooth' });
  }

  function markWords(index, seconds) {
    const words = state.lyrics.lines[index].words;
    const spans = state.lyrics.nodes[index].querySelectorAll('.np-word');
    const word = activeIndex(words, seconds);
    if (word === state.activeWord) return;
    state.activeWord = word;
    spans.forEach((span, position) => {
      span.classList.toggle('is-sung', position < word);
      span.classList.toggle('is-singing', position === word);
    });
  }

  // Texte sans horodatage : il défile au prorata de la lecture, en laissant passer l'intro et la fin.
  function scrollPlain(block) {
    const total = connect.duration();
    if (!(total > 0) || performance.now() < state.lyricsHoldUntil) return;
    const ratio = clamp01((connect.position() / total - PLAIN_LEAD_RATIO) / (1 - PLAIN_LEAD_RATIO - PLAIN_TAIL_RATIO));
    const top = lyricsPane.scrollTop + block.getBoundingClientRect().top - lyricsPane.getBoundingClientRect().top;
    lyricsPane.scrollTop = top + ratio * block.offsetHeight - lyricsPane.clientHeight * LYRICS_FOCUS_RATIO;
  }

  function updateLyrics(instant) {
    const lyrics = state.lyrics;
    if (!lyrics || !state.open) return;
    if (lyrics.kind === 'plain') return scrollPlain(lyrics.block);
    // currentTime est la position dans le média : la vitesse de lecture ne décale pas les paroles.
    const seconds = connect.position() + LYRICS_LEAD_S;
    const index = activeIndex(lyrics.lines, seconds);
    if (index !== state.activeLine || instant) {
      state.activeLine = index;
      state.activeWord = -1;
      placeLines(index);
      if (index >= 0) follow(lyrics.nodes[index], instant);
      else if (instant) lyricsPane.scrollTo({ top: 0 });
    }
    if (index >= 0 && lyrics.lines[index].text) markWords(index, seconds);
  }

  function queueRow(item, position, { current: isCurrent = false, readonly = false, order = 0 } = {}) {
    const row = h('div', { class: `np-row${isCurrent ? ' is-current' : ''}`, style: `--i:${Math.min(order, STAGGER_MAX)}` });
    const thumb = item.cover
      ? h('img', { class: 'np-row-cover', src: item.cover, alt: '', loading: 'lazy', decoding: 'async' })
      : h('div', { class: 'np-row-cover np-row-cover-empty' }, icon('music', 18));
    const text = h('div', { class: 'np-row-text' },
      h('p', { class: 'np-row-title' }, item.name),
      h('p', { class: 'np-row-artists' }, item.artists.join(', ')));
    if (isCurrent || readonly) {
      row.append(h('div', { class: 'np-row-main' }, thumb, text));
      return row;
    }
    const resolve = () => (player.queue[position] === item ? position : player.queue.indexOf(item, player.index + 1));
    const removeBtn = h('button', {
      class: 'icon-btn np-row-remove',
      'aria-label': `Retirer ${item.name} de la file`,
      onclick: () => {
        removeBtn.disabled = true;
        row.classList.add('np-row-out');
        row.addEventListener('animationend', () => {
          const at = resolve();
          if (at > player.index) player.removeFromQueue(at);
        }, { once: true });
      },
    }, icon('trash', 20));
    const grip = h('span', { class: 'np-row-grip', 'aria-label': `Déplacer ${item.name}`, role: 'button' }, icon('grip', 20));
    grip.addEventListener('pointerdown', (event) => startDrag(event, row, resolve));
    row.dataset.queueRow = '';
    row.append(
      grip,
      h('button', {
        class: 'np-row-main pressable',
        onclick: () => {
          const at = resolve();
          if (at > player.index) player.jumpTo(at);
        },
      }, thumb, text),
      removeBtn);
    return row;
  }

  // Glisser la poignée : la ligne suit le doigt, les autres s'écartent, et la file est réordonnée au lâcher.
  function startDrag(event, row, resolve) {
    event.preventDefault();
    const rows = [...queueBody.querySelectorAll('[data-queue-row]')];
    const from = rows.indexOf(row);
    if (from < 0) return;
    const height = row.getBoundingClientRect().height;
    const startY = event.clientY;
    let target = from;
    const grip = event.currentTarget;
    grip.setPointerCapture(event.pointerId);
    row.classList.add('is-dragging');
    hapticTap('light');
    const move = (e) => {
      const dy = e.clientY - startY;
      row.style.transform = `translateY(${dy}px)`;
      const next = Math.max(0, Math.min(rows.length - 1, from + Math.round(dy / height)));
      if (next === target) return;
      target = next;
      hapticTap('light');
      rows.forEach((other, i) => {
        if (other === row) return;
        const shift = from < target && i > from && i <= target ? -height : from > target && i < from && i >= target ? height : 0;
        other.style.transform = shift ? `translateY(${shift}px)` : '';
      });
    };
    const end = () => {
      grip.removeEventListener('pointermove', move);
      row.classList.remove('is-dragging');
      rows.forEach((other) => { other.style.transform = ''; });
      if (target === from) return;
      const at = resolve();
      if (at > player.index) player.moveInQueue(at, at + (target - from));
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', end, { once: true });
    grip.addEventListener('pointercancel', end, { once: true });
  }

  function queueList(now, upcoming, rowFor) {
    const shown = upcoming.slice(0, QUEUE_LIMIT);
    queueBody.replaceChildren(
      h('h3', { class: 'np-section-title' }, 'En cours'),
      queueRow(now, -1, { current: true }),
      h('h3', { class: 'np-section-title' }, 'À suivre'),
      ...(shown.length ? shown.map(rowFor) : [h('p', { class: 'np-queue-note' }, 'Rien à suivre après ce titre.')]));
    if (upcoming.length > QUEUE_LIMIT) queueBody.append(h('p', { class: 'np-queue-note' }, `Et ${upcoming.length - QUEUE_LIMIT} autres titres.`));
  }

  // Lecture distante : la file vient de Spotify, en lecture seule comme au bureau.
  async function renderRemoteQueue(now) {
    const token = ++state.queueToken;
    try {
      const queue = await connect.fetchQueue();
      if (token !== state.queueToken || !connect.remote) return;
      queueList(now, queue.next, (item, i) => queueRow(item, -1, { readonly: true, order: i + 1 }));
    } catch (error) {
      if (token !== state.queueToken) return;
      console.warn('File distante illisible', error);
      queueBody.replaceChildren(h('div', { class: 'np-empty' }, icon('queue', 30), h('p', {}, 'File d’attente indisponible pour le moment.')));
    }
  }

  function renderQueue(animate) {
    const now = current();
    queueBody.classList.toggle('np-queue-enter', animate);
    if (!now) {
      queueBody.replaceChildren(h('div', { class: 'np-empty' }, icon('queue', 30), h('p', {}, 'La file est vide.')));
      return;
    }
    if (connect.remote) {
      if (TABS[state.tab].id === 'queue') renderRemoteQueue(now);
      return;
    }
    state.queueToken++;
    const base = player.index + 1;
    queueList(now, player.upcoming, (item, i) => queueRow(item, base + i, { order: i + 1 }));
  }

  function openMore() {
    const now = current();
    if (!now) return;
    const artistId = now.artistIds?.[0];
    actionSheet(now.name, [
      { icon: 'devices', label: 'Appareils', run: () => openDevices() },
      openJam && { icon: 'headphones', label: 'Jam', run: () => openJam() },
      { icon: 'moon', label: 'Minuteur de sommeil', run: () => openSleepMenu() },
      artistId && { icon: 'user', label: 'Aller à l’artiste', run: () => openArtist(artistId) },
      now.albumId && { icon: 'disc', label: 'Aller à l’album', run: () => openAlbum(now.albumId) },
      !connect.remote && wrongTrackItem(player, now),
    ]);
  }

  // Glisser vers le bas sur l'en-tête : le lecteur suit le doigt, puis se ferme ou revient.
  const drag = { id: null, startY: 0, startT: 0, dy: 0, active: false, suppressClick: false };
  head.addEventListener('pointerdown', (event) => {
    if (!state.open || drag.id !== null) return;
    Object.assign(drag, { id: event.pointerId, startY: event.clientY, startT: performance.now(), dy: 0, active: false });
  });
  head.addEventListener('pointermove', (event) => {
    if (event.pointerId !== drag.id) return;
    const dy = event.clientY - drag.startY;
    if (!drag.active) {
      if (dy < DRAG_SLOP) return;
      drag.active = true;
      head.setPointerCapture(event.pointerId);
      root.classList.add('np-dragging');
    }
    drag.dy = Math.max(0, dy);
    root.style.transform = `translateY(${drag.dy}px)`;
  });
  const endDrag = (event) => {
    if (event.pointerId !== drag.id) return;
    drag.id = null;
    if (!drag.active) return;
    drag.suppressClick = true;
    const velocity = drag.dy / Math.max(1, performance.now() - drag.startT);
    root.classList.remove('np-dragging');
    root.style.transform = '';
    if (drag.dy > CLOSE_DISTANCE || (velocity > CLOSE_VELOCITY && drag.dy > DRAG_SLOP * 2)) {
      hapticTap();
      close();
    }
  };
  head.addEventListener('pointerup', endDrag);
  head.addEventListener('pointercancel', endDrag);
  head.addEventListener('click', (event) => {
    if (!drag.suppressClick) return;
    drag.suppressClick = false;
    event.stopPropagation();
    event.preventDefault();
  }, true);
  head.addEventListener('pointerdown', () => { drag.suppressClick = false; }, true);

  player.addEventListener('track', ({ detail }) => {
    if (connect.remote) return;
    state.loading = detail.status === 'loading';
    if (detail.track?.id !== state.trackId) renderTrack(detail.track);
    else if (detail.status === 'playing') loadLyrics(detail.track);
    renderControls();
    ensureLoop();
  });
  onSmartShuffle(() => renderControls());
  player.addEventListener('state', () => {
    if (connect.remote) return;
    renderControls();
    if (state.open) tick();
    ensureLoop();
  });
  player.addEventListener('queue', () => {
    if (connect.remote) return;
    if (player.current?.id !== state.trackId) renderTrack(player.current);
    else renderQueue(false);
  });
  connect.addEventListener('change', () => {
    const now = current();
    if (now?.id !== state.trackId) renderTrack(now);
    else renderRemote();
    renderControls();
    if (state.open) tick();
    ensureLoop();
  });
  connect.addEventListener('error', ({ detail }) => toast(detail, 'error'));

  function open() {
    if (state.open) return;
    state.open = true;
    if (current()?.id !== state.trackId) renderTrack(current());
    renderRemote();
    fxQuick?.refresh();
    refreshLike();
    renderControls();
    tick();
    root.inert = false;
    root.classList.add('is-open');
    if (lyricsShown()) updateLyrics(true);
    ensureLoop();
  }

  function close() {
    if (!state.open) return;
    state.open = false;
    state.stageOpened = false;
    state.stageDismissed = state.stage;
    root.classList.remove('is-open');
    root.inert = true;
    cancelAnimationFrame(state.raf);
    state.raf = 0;
  }

  root.inert = true;
  selectTab(0);
  renderTrack(current());
  renderControls();
  stageQuery.addEventListener('change', applyStage);
  if (stageQuery.matches) applyStage();

  return { el: root, open, close, isOpen: () => state.open, refreshLike };
}
