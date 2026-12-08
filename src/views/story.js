import '../styles/story.css';
import { h, icon, cover, formatTime } from '../ui.js';
import { localStats } from '../lib/history.js';
import { knownGenres } from '../lib/genres.js';
import { digest, genresOf } from './stats.js';

// Rétrospective en plein écran, à la façon d'une story : reprend la suite de diapositives du bureau, sans extraits audio.
const RANGES = [
  { id: 'short_term', label: '4 semaines' },
  { id: 'medium_term', label: '6 mois' },
  { id: 'long_term', label: '1 an' },
];
const SLIDE_MS = 7000;
const TOP = 5;
const TAP_MS = 260;
const HOLD_MS = 200;
const DRAG_START_PX = 12;
const CLOSE_DRAG_PX = 120;
const BACK_ZONE = 0.3;
const LEAVE_MS = 300;
const SCENES = 3;
const RECENT_YEARS = 2;
const POPULAR_FROM = 60;
const NICHE_UNDER = 35;
const MS_PER_MINUTE = 60000;
const HOURS_FROM_MINUTES = 600;
const COUNT_MS = 1100;
const SCRAMBLE_GLYPHS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789#%&/+';
const SCRAMBLE_MS = 620;
const SCRAMBLE_FRAME_MS = 45;
const SCRAMBLE_WINDOW = 6;
const LABEL = 'Rétrospective en story';

const number = (value) => Math.round(value).toLocaleString('fr-FR');
const percent = (share) => `${Math.round(share * 100)} %`;
const yearOf = (track) => Number.parseInt(track.released ?? '', 10);
const plural = (count, word) => `${count} ${word}${count > 1 ? 's' : ''}`;
const capitalize = (text) => text.charAt(0).toUpperCase() + text.slice(1);
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

function line(className, text, order, extra = {}) {
  return h('span', { class: `story-line ${className}`, style: `--order:${order}`, ...extra }, text);
}

function rankList(kind, rows) {
  return [
    line('story-kind', kind, 0),
    h('ol', { class: 'story-ranks' }, rows.map((row, index) => h('li', { class: 'story-rank', style: `--order:${index + 1}` },
      h('span', { class: 'story-rank-number' }, String(index + 1)),
      cover(row.image, { round: row.round, className: 'story-rank-cover' }),
      h('span', { class: 'story-rank-text' }, h('span', { class: 'story-rank-name' }, row.name), row.sub ? h('span', { class: 'story-rank-sub' }, row.sub) : null)))),
  ];
}

function loyalty(ranges) {
  const recent = ranges.short_term?.tracks ?? [];
  const yearly = new Set((ranges.long_term?.tracks ?? []).map((track) => track.id));
  return recent.length && yearly.size ? recent.filter((track) => yearly.has(track.id)).length / recent.length : null;
}

function durationOf(ms) {
  const minutes = ms / MS_PER_MINUTE;
  return minutes >= HOURS_FROM_MINUTES ? { value: minutes / 60, unit: 'heures' } : { value: minutes, unit: 'minutes' };
}

function recap({ artists, tracks, genres, local, range, onListen }) {
  const column = (title, names) => h('div', { class: 'story-recap-column' },
    h('span', { class: 'story-recap-label' }, title),
    h('ol', { class: 'story-recap-list' }, names.map((name, index) => h('li', {}, h('span', { class: 'story-recap-rank' }, String(index + 1)), h('span', { class: 'story-recap-name' }, name)))));
  const art = tracks[0]?.cover ?? artists[0]?.cover;
  return h('div', { class: 'story-line story-recap', style: '--order:0' },
    h('div', { class: 'story-recap-top' }, art ? cover(art, { className: 'story-recap-cover' }) : null),
    h('div', { class: 'story-recap-body' },
      artists.length ? column('Top artistes', artists.slice(0, TOP).map((artist) => artist.name)) : null,
      tracks.length ? column('Top titres', tracks.slice(0, TOP).map((track) => track.name)) : null,
      genres.length ? column('Top styles', genres.slice(0, TOP).map((genre) => capitalize(genre.label))) : null,
      local.ms >= MS_PER_MINUTE ? h('div', { class: 'story-recap-column' }, h('span', { class: 'story-recap-label' }, 'Minutes dans SpotiRust'), h('span', { class: 'story-recap-figure' }, number(local.ms / MS_PER_MINUTE))) : null),
    h('div', { class: 'story-recap-foot' }, h('span', { class: 'story-recap-mark' }, 'SpotiRust'), h('span', {}, `Rétrospective · ${range.label}`)),
    tracks.length ? h('button', { class: 'btn story-listen', type: 'button', onclick: onListen }, icon('play', 18), 'Écouter ton top') : null);
}

// Les diapositives sont construites à partir de ce que la page a déjà chargé : aucun appel de plus à Spotify.
function buildSlides({ ranges, range, chips, onListen }) {
  const { artists = [], tracks = [] } = ranges[range.id] ?? {};
  const slides = [];
  const add = (...children) => slides.push(children.flat().filter(Boolean));
  add(
    line('story-kind', `Sur ${range.label}`, 0),
    line('story-big', 'Ta musique en chiffres', 1, { 'data-scramble': '' }),
    line('story-sub', artists.length || tracks.length ? 'Voici ce que tu as le plus écouté.' : 'Pas encore assez d’écoutes sur cette période.', 2),
    h('div', { class: 'story-line story-ranges', style: '--order:3', role: 'group', 'aria-label': 'Période' }, chips),
  );
  if (!artists.length && !tracks.length) return slides;

  const facts = digest(tracks);
  const genres = genresOf(artists);
  const shareOf = new Map(facts.artists.map((entry) => [entry.key, entry]));
  const [firstArtist] = artists;
  const [firstTrack] = tracks;

  if (firstArtist) {
    const share = shareOf.get(firstArtist.id);
    const genre = (knownGenres(firstArtist.name) ?? firstArtist.genres ?? [])[0];
    add(
      line('story-kind', 'Ton artiste n°1', 0),
      h('div', { class: 'story-line story-art', style: '--order:1' }, cover(firstArtist.cover, { round: true, className: 'story-cover story-cover-round' })),
      line('story-big', firstArtist.name, 2, { 'data-scramble': '' }),
      share ? line('story-sub', `${plural(share.count, 'titre')} dans ton top ${tracks.length}, soit ${percent(share.share)}.`, 3) : genre ? line('story-sub', capitalize(genre), 3) : null,
    );
    add(rankList(`Tes ${Math.min(TOP, artists.length)} artistes`, artists.slice(0, TOP).map((artist) => ({ image: artist.cover, name: artist.name, sub: (knownGenres(artist.name) ?? artist.genres ?? [])[0] ?? null, round: true }))));
  }
  if (firstTrack) {
    add(
      line('story-kind', 'Ton titre n°1', 0),
      h('div', { class: 'story-line story-art', style: '--order:1' }, cover(firstTrack.cover, { className: 'story-cover' })),
      line('story-big', firstTrack.name, 2, { 'data-scramble': '' }),
      line('story-sub', [firstTrack.artists.join(', '), Number.isFinite(yearOf(firstTrack)) ? yearOf(firstTrack) : null].filter(Boolean).join(' · '), 3),
    );
    add(rankList(`Tes ${Math.min(TOP, tracks.length)} titres`, tracks.slice(0, TOP).map((track) => ({ image: track.cover, name: track.name, sub: track.artists.join(', ') }))));
  }
  if (genres[0]) {
    add(
      line('story-kind', 'Ton genre dominant', 0),
      line('story-big', capitalize(genres[0].label), 1, { 'data-scramble': '' }),
      genres.length > 1 ? line('story-sub', `Puis ${genres.slice(1, 4).map((genre) => genre.label).join(', ')}.`, 2) : null,
    );
  }
  const decade = facts.decades.slice().sort((a, b) => b.count - a.count)[0];
  if (decade) {
    const taste = facts.popularity === null ? null : facts.popularity >= POPULAR_FROM ? 'plutôt grand public' : facts.popularity < NICHE_UNDER ? 'plutôt confidentiels' : 'entre les deux';
    add(
      line('story-kind', 'Ta décennie', 0),
      line('story-huge', `${decade.key}`, 1, { 'data-scramble': '' }),
      line('story-sub', `${percent(decade.share)} de tes titres préférés en viennent.`, 2),
      taste ? line('story-sub', `Tes goûts sont ${taste}.`, 3) : null,
    );
  }
  if (facts.recent !== null) {
    add(
      line('story-kind', 'Nouveautés', 0),
      line('story-huge', percent(facts.recent), 1, { 'data-scramble': '' }),
      line('story-sub', `de tes titres préférés sont sortis depuis ${new Date().getFullYear() - RECENT_YEARS + 1}.`, 2),
      facts.oldest !== null ? line('story-sub', `Le plus ancien date de ${facts.oldest}.`, 3) : null,
    );
  }
  const loyal = loyalty(ranges);
  if (loyal !== null) {
    add(
      line('story-kind', 'Fidélité', 0),
      line('story-huge', percent(loyal), 1, { 'data-scramble': '' }),
      line('story-sub', 'de tes titres du mois étaient déjà dans ton année.', 2),
    );
  }
  if (tracks.length) {
    add(
      line('story-kind', 'Variété', 0),
      line('story-huge', '0', 1, { 'data-count': String(facts.artists.length) }),
      line('story-sub', `artistes différents dans tes ${tracks.length} titres préférés.`, 2),
      facts.meanLength !== null ? line('story-sub', `Durée moyenne d’un titre : ${formatTime(facts.meanLength / 1000)}.`, 3) : null,
    );
  }
  const local = localStats(1);
  if (local.ms >= MS_PER_MINUTE) {
    const total = durationOf(local.ms);
    add(
      line('story-kind', 'Dans SpotiRust', 0),
      line('story-huge', '0', 1, { 'data-count': String(total.value) }),
      line('story-sub', `${total.unit} d’écoute, en ${plural(local.plays, 'écoute')}.`, 2),
    );
  }
  add(recap({ artists, tracks, genres, local, range, onListen }));
  return slides;
}

function countUp(node, target) {
  if (reducedMotion() || target === 0) {
    node.textContent = number(target);
    return;
  }
  const start = performance.now();
  const step = (now) => {
    if (!node.isConnected) return;
    const progress = Math.min(1, (now - start) / COUNT_MS);
    node.textContent = number(target * (1 - (1 - progress) ** 3));
    if (progress < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// Le texte se « décode » de gauche à droite : chaque lettre tourne sur des signes au hasard avant de se poser.
function scramble(node, delay) {
  const final = node.dataset.final ?? node.textContent;
  node.dataset.final = final;
  node.setAttribute('aria-label', final);
  if (reducedMotion() || !final) {
    node.textContent = final;
    return;
  }
  // La hauteur finale est gardée pendant le décodage : le texte qui s'allonge ne fait pas sauter la mise en page.
  node.textContent = final;
  node.style.minHeight = `${node.offsetHeight}px`;
  const start = performance.now() + delay;
  let lastDraw = 0;
  const step = (now) => {
    if (!node.isConnected) return;
    const settled = Math.floor(Math.max(0, (now - start) / SCRAMBLE_MS) * final.length);
    if (settled >= final.length) {
      node.textContent = final;
      node.style.minHeight = '';
      return;
    }
    if (now - lastDraw >= SCRAMBLE_FRAME_MS) {
      lastDraw = now;
      const noisy = [...final.slice(settled, settled + SCRAMBLE_WINDOW)].map((letter) => (letter === ' ' ? ' ' : SCRAMBLE_GLYPHS[Math.floor(Math.random() * SCRAMBLE_GLYPHS.length)])).join('');
      node.textContent = final.slice(0, settled) + noisy;
    }
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function field() {
  const blob = (index) => h('span', { class: `story-blob story-blob-${index}` }, h('i', {}, h('i', {}, h('i', {}, h('i', {})))));
  return h('div', { class: 'story-field', 'aria-hidden': 'true' }, blob(1), blob(2), blob(3));
}

export function openStory({ ranges, rangeId, ctx, returnFocus = null }) {
  let range = RANGES.find((entry) => entry.id === rangeId) ?? RANGES[RANGES.length - 1];
  let slides = [];
  let current = 0;
  let progress = null;
  let held = false;
  let closed = false;
  let gesture = null;
  let holdTimer = null;

  const chips = RANGES.map((entry) => h('button', { class: 'chip story-chip', type: 'button', onclick: () => pickRange(entry) }, entry.label));
  const progressBar = h('div', { class: 'story-progress' });
  const closeButton = h('button', { class: 'story-close', type: 'button', 'aria-label': 'Fermer la story', onclick: () => close() }, icon('close', 20));
  const deck = h('div', { class: 'story-deck', 'aria-live': 'polite' });
  const sheet = h('div', { class: 'story-sheet' }, field(), h('div', { class: 'story-scrim' }), deck, h('div', { class: 'story-chrome' }, progressBar, closeButton));
  const root = h('div', { class: 'story', role: 'dialog', 'aria-modal': 'true', 'aria-label': LABEL }, sheet);

  function onListen() {
    const tracks = ranges[range.id]?.tracks ?? [];
    if (!tracks.length) return;
    ctx.play(tracks, 0, 'Rétrospective');
    close();
  }

  function build() {
    const pages = buildSlides({ ranges, range, chips, onListen });
    chips.forEach((chip, index) => chip.setAttribute('aria-pressed', String(RANGES[index] === range)));
    slides = pages.map((children) => h('section', { class: 'story-slide', 'aria-hidden': 'true' }, h('div', { class: 'story-content' }, children)));
    deck.replaceChildren(...slides);
    progressBar.replaceChildren(...slides.map(() => h('i', { class: 'story-segment' }, h('b', {}))));
  }

  function pickRange(entry) {
    if (entry === range) return;
    range = entry;
    build();
    go(0);
  }

  function go(index) {
    if (closed) return;
    if (index >= slides.length) {
      close();
      return;
    }
    current = Math.max(0, index);
    progress?.cancel();
    sheet.dataset.scene = String(current % SCENES);
    slides.forEach((slide, position) => {
      slide.classList.toggle('is-active', position === current);
      slide.setAttribute('aria-hidden', String(position !== current));
    });
    const fills = [...progressBar.children].map((segment) => segment.firstChild);
    fills.forEach((fill, position) => { fill.style.transform = `scaleX(${position < current ? 1 : 0})`; });
    // Web Animations plutôt qu'une animation CSS : le réglage « réduire les animations » ne doit pas faire filer les diapositives.
    progress = fills[current].animate([{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], { duration: SLIDE_MS, fill: 'forwards' });
    progress.onfinish = () => { if (!held) go(current + 1); };
    if (held || document.hidden) progress.pause();
    const slide = slides[current];
    slide.querySelectorAll('[data-scramble]').forEach((node, order) => scramble(node, 160 + order * 90));
    slide.querySelectorAll('[data-count]').forEach((node) => countUp(node, Number(node.dataset.count)));
  }

  function pause() {
    held = true;
    progress?.pause();
    root.classList.add('is-paused');
  }

  function resume() {
    held = false;
    root.classList.remove('is-paused', 'is-held');
    if (progress?.playState === 'finished') go(current + 1);
    else if (!document.hidden) progress?.play();
  }

  function onPointerDown(event) {
    if (closed || event.target.closest('button') || !event.isPrimary) return;
    gesture = { x: event.clientX, y: event.clientY, t: performance.now(), dy: 0, dragging: false };
    root.setPointerCapture?.(event.pointerId);
    pause();
    holdTimer = setTimeout(() => root.classList.add('is-held'), HOLD_MS);
  }

  function onPointerMove(event) {
    if (!gesture) return;
    const dx = event.clientX - gesture.x;
    const dy = event.clientY - gesture.y;
    if (!gesture.dragging && dy > DRAG_START_PX && dy > Math.abs(dx)) {
      gesture.dragging = true;
      root.classList.add('is-dragging');
    }
    if (!gesture.dragging) return;
    gesture.dy = Math.max(0, dy);
    sheet.style.transform = `translateY(${gesture.dy}px) scale(${1 - Math.min(gesture.dy / 2400, 0.08)})`;
    root.style.setProperty('--drag', String(Math.min(gesture.dy / (CLOSE_DRAG_PX * 3), 1)));
  }

  function onPointerUp(event) {
    if (!gesture) return;
    clearTimeout(holdTimer);
    const { x, y, t, dy, dragging } = gesture;
    gesture = null;
    root.classList.remove('is-dragging');
    if (dragging) {
      sheet.style.transform = '';
      root.style.removeProperty('--drag');
      if (dy > CLOSE_DRAG_PX) {
        close();
        return;
      }
      resume();
      return;
    }
    const quick = performance.now() - t < TAP_MS && Math.hypot(event.clientX - x, event.clientY - y) < DRAG_START_PX;
    resume();
    if (quick && event.type === 'pointerup') go(event.clientX - root.getBoundingClientRect().left < root.clientWidth * BACK_ZONE ? current - 1 : current + 1);
  }

  function onKey(event) {
    if (event.key === 'Escape') close();
    else if (event.key === 'ArrowLeft') go(current - 1);
    else if (event.key === 'ArrowRight') go(current + 1);
    else return;
    event.preventDefault();
    event.stopPropagation();
  }

  function onVisibility() {
    if (document.hidden) progress?.pause();
    else if (!held) progress?.play();
  }

  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(holdTimer);
    progress?.cancel();
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('visibilitychange', onVisibility);
    root.classList.add('is-leaving');
    setTimeout(() => root.remove(), reducedMotion() ? 0 : LEAVE_MS);
    returnFocus?.focus({ preventScroll: true });
  }

  root.addEventListener('pointerdown', onPointerDown);
  root.addEventListener('pointermove', onPointerMove);
  root.addEventListener('pointerup', onPointerUp);
  root.addEventListener('pointercancel', onPointerUp);
  root.addEventListener('contextmenu', (event) => event.preventDefault());
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('visibilitychange', onVisibility);

  build();
  document.body.append(root);
  requestAnimationFrame(() => {
    root.classList.add('is-open');
    go(0);
    closeButton.focus({ preventScroll: true });
  });
  return close;
}
