import { h, icon, cover, toast } from '../ui.js';
import { fetchPlaylist, fetchPlaylistTracks, fetchLikedTracks, fetchAlbum, fetchArtist, fetchMe, isEditable } from '../lib/spotify.js';
import { cycleShuffle, onSmartShuffle, isSmartShuffle, shuffleLabel } from '../lib/smart-shuffle.js';
import { recommend } from '../lib/recommend.js';
import { addTracks } from '../lib/playlist-tools.js';
import { section, shelf, card, trackRow, errorState, emptyState, likedCover, backdrop, progressive, skeletonRows, skeletonCollection } from './common.js';
import { playlistMenu, likedMenu, albumMenu, artistMenu } from './menus.js';
import { menu } from './sheet.js';
import { swipeActions } from './save.js';
import { stylesOf, styleLabel, fetchGenres, STYLES } from '../lib/genres.js';

const HERO_COVER = 200;
const RECO_COUNT = 10;
const FILTER_LABEL = 'Rechercher';
const SORT_LABELS = { custom: 'Tri personnalisé', title: 'Titre', artist: 'Artiste', album: 'Album', added: 'Date d’ajout', duration: 'Durée' };
const COLLATOR = new Intl.Collator('fr', { sensitivity: 'base', numeric: true });
const SORTERS = {
  title: (a, b) => COLLATOR.compare(a.name, b.name),
  artist: (a, b) => COLLATOR.compare(a.artists[0] ?? '', b.artists[0] ?? ''),
  album: (a, b) => COLLATOR.compare(a.album, b.album),
  added: (a, b) => String(a.addedAt ?? '').localeCompare(String(b.addedAt ?? '')),
  duration: (a, b) => a.durationMs - b.durationMs,
};

function runtime(tracks) {
  const minutes = Math.round(tracks.reduce((sum, t) => sum + t.durationMs, 0) / 60000);
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return rest ? `${Math.floor(minutes / 60)} h ${rest} min` : `${Math.floor(minutes / 60)} h`;
}

// Spotify renvoie la description en HTML échappé : seul le texte est gardé.
const plainText = (html) => new DOMParser().parseFromString(html, 'text/html').body.textContent ?? '';

export const countOf = (tracks) => (tracks.length ? [`${tracks.length} titre${tracks.length > 1 ? 's' : ''}`, runtime(tracks)] : []);

// Mêmes trois états que la barre de lecture du bureau : coupé, aléatoire, aléatoire avec recommandations.
function shuffleButton(ctx, cleanups) {
  const button = h('button', { class: 'bar-button has-spark', onclick: () => { cycleShuffle(); paint(); } }, icon('shuffle', 22), h('span', { class: 'control-spark', 'aria-hidden': 'true' }, icon('sparkle', 10)));
  function paint() {
    button.classList.toggle('is-on', ctx.player.shuffle);
    button.classList.toggle('is-smart', isSmartShuffle());
    button.setAttribute('aria-pressed', String(ctx.player.shuffle));
    button.setAttribute('aria-label', shuffleLabel());
  }
  paint();
  ctx.player.addEventListener('state', paint);
  cleanups.push(onSmartShuffle(paint), () => ctx.player.removeEventListener('state', paint));
  return button;
}

export function hero(container, ctx, { kind, image, title, meta, round = false, liked = false, tracks, source, onMore, tools = [], cleanups = [] }) {
  const layer = backdrop(image, { liked });
  if (layer) container.prepend(layer);
  const playBtn = h('button', { class: 'bar-play', 'aria-label': `Lire ${title}`, disabled: !tracks.length, onclick: () => ctx.play(tracks, ctx.player.shuffle ? Math.floor(Math.random() * tracks.length) : 0, source) }, icon('play', 26));
  const more = onMore ? h('button', { class: 'bar-button', 'aria-label': 'Plus d’options', onclick: onMore }, icon('more', 22)) : null;
  const art = liked ? likedCover({ size: HERO_COVER, className: 'hero-cover' }) : cover(image, { size: HERO_COVER, round, className: 'hero-cover' });
  return h('header', { class: 'hero' },
    art,
    h('div', { class: 'hero-text' },
      h('div', { class: 'view-kind' }, kind),
      h('h1', { class: 'view-title' }, title),
      h('div', { class: 'view-meta' }, meta.filter(Boolean).join(' · '))),
    h('div', { class: 'view-bar' }, playBtn, shuffleButton(ctx, cleanups), more, tools.length ? h('span', { class: 'bar-tools' }, tools) : null));
}

export function trackList(ctx, tracks, source, { numbered = false, context = null, playFrom = tracks } = {}) {
  if (!tracks.length) return emptyState('Aucun titre lisible ici.');
  return progressive(h('div', { class: 'list' }), tracks, (t, i) => trackRow(t, {
    onplay: () => ctx.play(playFrom, playFrom.indexOf(t), source),
    onmenu: () => ctx.trackMenu(t, context),
    swipe: swipeActions(ctx, t),
    showCover: !numbered,
    number: i + 1,
  }, i), { onChunk: () => ctx.markCurrent() });
}

// Recherche et tri de la liste, comme la barre d'outils d'une playlist du bureau.
const STYLE_MIN_TRACKS = 3;

// Puces de style au-dessus de la liste, comme au bureau. Les styles manquants arrivent de Deezer en fond.
function styleChips(tracks, state, onChange) {
  const row = h('div', { class: 'chips style-chips', hidden: true });
  function paint() {
    const counts = new Map();
    for (const track of tracks) for (const id of stylesOf(track)) counts.set(id, (counts.get(id) ?? 0) + 1);
    const shown = STYLES.map((style) => style.id).filter((id) => (counts.get(id) ?? 0) >= STYLE_MIN_TRACKS).sort((a, b) => counts.get(b) - counts.get(a));
    row.hidden = shown.length < 2;
    row.replaceChildren(...[null, ...shown].map((id) => h('button', {
      class: `chip ${state.style === id ? 'is-on' : ''}`,
      onclick: () => { state.style = state.style === id ? null : id; paint(); onChange(); },
    }, id ? `${styleLabel(id)} · ${counts.get(id)}` : 'Tous les styles')));
  }
  paint();
  const names = [...new Set(tracks.flatMap((track) => track.artists))];
  fetchGenres(names, () => !row.isConnected && row.dataset.mounted === '1').then((gained) => { if (gained && row.isConnected) paint(); }, (error) => console.warn('Styles indisponibles', error));
  requestAnimationFrame(() => { row.dataset.mounted = '1'; });
  return row;
}

function filteredList(ctx, tracks, source, options) {
  const state = { query: '', sort: 'custom', desc: false, style: null };
  const holder = h('div', { class: 'list-holder' });
  const sortButton = h('button', { class: 'chip list-sort', onclick: () => menu('Trier par', [
    ...Object.entries(SORT_LABELS).map(([key, label]) => ({ label, icon: 'sort', checked: state.sort === key, run: () => { state.sort = key; paint(); } })),
    state.sort === 'custom' ? null : { label: 'Ordre inversé', icon: 'refresh', checked: state.desc, run: () => { state.desc = !state.desc; paint(); } },
  ]) }, icon('sort', 16), h('span', {}, SORT_LABELS.custom));
  const input = h('input', { class: 'list-filter-input', type: 'search', placeholder: FILTER_LABEL, 'aria-label': FILTER_LABEL, autocomplete: 'off', spellcheck: false, oninput: () => { state.query = input.value.trim().toLowerCase(); paint(); } });
  function paint() {
    let shown = tracks;
    if (state.query) shown = shown.filter((t) => `${t.name} ${t.artists.join(' ')} ${t.album}`.toLowerCase().includes(state.query));
    if (state.style) shown = shown.filter((t) => stylesOf(t).has(state.style));
    if (state.sort !== 'custom') {
      shown = [...shown].sort(SORTERS[state.sort]);
      if (state.desc) shown.reverse();
    }
    sortButton.lastChild.textContent = state.sort === 'custom' ? SORT_LABELS.custom : `${SORT_LABELS[state.sort]}${state.desc ? ' ↓' : ''}`;
    holder.replaceChildren(shown.length ? trackList(ctx, shown, source, { ...options, playFrom: shown }) : emptyState(`Aucun titre pour « ${input.value.trim()} ».`, 'search'));
    ctx.markCurrent();
  }
  paint();
  return h('div', { class: 'list-tools-wrap' }, h('div', { class: 'list-tools' }, h('label', { class: 'list-filter' }, icon('search', 16), input), sortButton), styleChips(tracks, state, paint), holder);
}

// « Recommandés » sous une playlist : basés sur son contenu, avec l'ajout direct quand elle est modifiable.
function recommendations(ctx, playlist, tracks, editable, alive) {
  const list = h('div', { class: 'list' }, skeletonRows(4));
  const refresh = h('button', { class: 'chip reco-refresh', onclick: () => load() }, icon('refresh', 16), h('span', {}, 'Actualiser'));
  const known = [...tracks];
  async function load() {
    refresh.disabled = true;
    list.replaceChildren(skeletonRows(4));
    try {
      const found = await recommend(playlist.id, known, RECO_COUNT);
      if (!alive()) return;
      list.replaceChildren(...(found.length ? found.map((track, i) => {
        const add = editable ? h('button', { class: 'chip reco-add', onclick: async () => {
          add.disabled = true;
          try {
            await addTracks(playlist, [track.uri]);
            known.push(track);
            add.textContent = 'Ajouté';
            toast(`Ajouté à « ${playlist.name} »`);
          } catch (error) {
            add.disabled = false;
            toast(error.message, 'error');
          }
        } }, 'Ajouter') : null;
        const row = trackRow(track, { onplay: () => ctx.play(found, i, `Recommandés · ${playlist.name}`), onmenu: () => ctx.trackMenu(track), swipe: swipeActions(ctx, track) }, i);
        if (add) row.insertBefore(add, row.lastChild);
        return row;
      }) : [emptyState('Pas de recommandation pour l’instant.')]));
      ctx.markCurrent();
    } catch (error) {
      if (alive()) list.replaceChildren(errorState(error, load));
    } finally {
      refresh.disabled = false;
    }
  }
  load();
  return h('section', { class: 'section reco-section' },
    h('div', { class: 'section-head' }, h('div', {}, h('h2', { class: 'section-title' }, 'Recommandés'), h('p', { class: 'reco-sub' }, 'Basés sur le contenu de cette playlist')), refresh),
    list);
}

async function renderPlaylist(body, ctx, target, { reload, fresh, alive, cleanups }) {
  if (target.kind === 'liked') {
    const tracks = await fetchLikedTracks();
    // Liste des likés : leur état est connu, le menu et le glisser n'ont pas à le redemander.
    for (const track of tracks) if (!ctx.state.liked.has(track.id)) ctx.state.liked.set(track.id, true);
    const source = 'Titres likés';
    return [
      hero(body.parentElement, ctx, { kind: 'Bibliothèque', liked: true, title: 'Titres likés', meta: countOf(tracks), tracks, source, cleanups, onMore: () => likedMenu(ctx, tracks, { reload }) }),
      filteredList(ctx, tracks, source, {}),
    ];
  }
  const [info, tracks, me] = await Promise.all([
    target.name && !fresh ? target : fetchPlaylist(target.id),
    fetchPlaylistTracks(target.id),
    ctx.state.me ?? fetchMe().catch(() => null),
  ]);
  ctx.state.me = me;
  const editable = isEditable(info, me);
  const source = `Playlist · ${info.name}`;
  return [
    hero(body.parentElement, ctx, { kind: 'Playlist', image: info.cover, title: info.name, meta: [info.owner, ...countOf(tracks)], tracks, source, cleanups, onMore: () => playlistMenu(ctx, info, tracks, { reload }) }),
    info.description ? h('p', { class: 'hero-description' }, plainText(info.description)) : null,
    filteredList(ctx, tracks, source, { context: editable ? { playlist: info, onRemoved: reload } : null }),
    recommendations(ctx, info, tracks, editable, alive),
  ].filter(Boolean);
}

async function renderAlbum(body, ctx, target, { cleanups }) {
  const album = await fetchAlbum(target.id);
  const source = `Album · ${album.name}`;
  return [
    hero(body.parentElement, ctx, { kind: 'Album', image: album.cover, title: album.name, meta: [album.artists.join(', '), album.year, ...countOf(album.tracks)], tracks: album.tracks, source, cleanups, onMore: () => albumMenu(ctx, album) }),
    trackList(ctx, album.tracks, source, { numbered: true }),
  ];
}

async function renderArtist(body, ctx, target, { cleanups }) {
  const artist = await fetchArtist(target.id);
  const source = `Artiste · ${artist.name}`;
  const followers = artist.followers != null ? `${new Intl.NumberFormat('fr-FR').format(artist.followers)} abonnés` : null;
  const likedSlot = h('div');
  fetchLikedTracks().then((all) => {
    const liked = all.filter((track) => track.artistIds?.includes(artist.id));
    if (!liked.length || !likedSlot.isConnected) return;
    likedSlot.replaceWith(section(`${liked.length} titre${liked.length > 1 ? 's' : ''} liké${liked.length > 1 ? 's' : ''}`, trackList(ctx, liked.slice(0, LIKED_PREVIEW), `Titres likés · ${artist.name}`, { playFrom: liked })));
    ctx.markCurrent();
  }, (error) => console.warn('Titres likés de l’artiste indisponibles', error));
  const blocks = [
    hero(body.parentElement, ctx, { kind: 'Artiste', image: artist.cover, title: artist.name, meta: [followers], round: true, tracks: artist.tracks, source, cleanups, onMore: () => artistMenu(ctx, artist) }),
    section('Populaires', trackList(ctx, artist.tracks, source)),
    likedSlot,
  ];
  if (artist.albums.length) blocks.push(discography(ctx, artist.albums));
  if (artist.genres?.length) blocks.push(section('À propos', h('div', { class: 'artist-about' }, h('p', {}, [followers, artist.genres.slice(0, 4).join(', ')].filter(Boolean).join(' · ')))));
  return blocks;
}

const LIKED_PREVIEW = 5;
const DISCO_FILTERS = [
  { id: 'all', label: 'Tout' },
  { id: 'album', label: 'Albums' },
  { id: 'single', label: 'Singles et EP' },
];

function discography(ctx, albums) {
  let filter = 'all';
  const holder = h('div');
  const has = (id) => id === 'all' || albums.some((a) => a.type === id);
  const chips = DISCO_FILTERS.filter((f) => has(f.id)).map((f) => h('button', { class: `chip ${f.id === filter ? 'is-on' : ''}`, 'data-id': f.id, onclick: () => { filter = f.id; paint(); } }, f.label));
  function paint() {
    chips.forEach((chip) => chip.classList.toggle('is-on', chip.dataset.id === filter));
    const shown = filter === 'all' ? albums : albums.filter((a) => a.type === filter);
    holder.replaceChildren(shelf(shown.map((a, i) => card({ image: a.cover, title: a.name, subtitle: `${a.year}${a.type === 'single' ? ' · Single' : ''}`, onclick: () => ctx.open(a), onmenu: () => ctx.itemMenu(a) }, i))));
  }
  paint();
  return section('Discographie', h('div', {}, chips.length > 2 ? h('div', { class: 'chips chips-page' }, chips) : null, holder));
}

const RENDERERS = { playlist: renderPlaylist, liked: renderPlaylist, album: renderAlbum, artist: renderArtist };

export function renderCollection(container, ctx, target) {
  let alive = true;
  let cleanups = [];
  const back = h('button', { class: 'icon-btn page-back floating-back', 'aria-label': 'Retour', onclick: () => ctx.back() }, icon('back'));
  const body = h('div', { class: 'collection' }, skeletonCollection({ round: target.kind === 'artist' }));
  container.append(back, body);
  const clean = () => {
    cleanups.forEach((cleanup) => cleanup());
    cleanups = [];
  };
  const load = (fresh = false) => {
    body.replaceChildren(skeletonCollection({ round: target.kind === 'artist' }));
    clean();
    container.querySelector(':scope > .view-backdrop')?.remove();
    RENDERERS[target.kind](body, ctx, target, { reload: () => load(true), fresh, alive: () => alive, cleanups }).then((blocks) => {
      if (!alive) return;
      body.replaceChildren(...blocks);
      ctx.markCurrent();
    }, (error) => {
      if (alive) body.replaceChildren(errorState(error, () => load(fresh)));
    });
  };
  load();
  return () => {
    alive = false;
    clean();
  };
}
