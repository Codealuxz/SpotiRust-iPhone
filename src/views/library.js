import { h, icon } from '../ui.js';
import { fetchPlaylists, fetchSavedAlbums, fetchFollowedArtists, fetchRecent } from '../lib/spotify.js';
import { listRow, skeletonRows, errorState, emptyState, pageHeader } from './common.js';
import { menu } from './sheet.js';
import { createWith } from './menus.js';

const FILTERS = [
  { id: 'playlists', label: 'Playlists', load: fetchPlaylists },
  { id: 'albums', label: 'Albums', load: fetchSavedAlbums },
  { id: 'artists', label: 'Artistes', load: fetchFollowedArtists },
];
const SORTS = {
  recent: { label: 'Écoutés récemment' },
  added: { label: 'Ajout récent' },
  name: { label: 'Ordre alphabétique' },
  owner: { label: 'Créateur', only: 'playlists' },
};
const SORT_KEY = 'spotirust.librarySort';
const LIKED_TITLE = 'Titres likés';

function subtitleOf(item) {
  if (item.kind === 'playlist') return `Playlist · ${item.owner}`;
  if (item.kind === 'album') return `Album · ${item.artists.join(', ')}`;
  return 'Artiste';
}

const byName = (a, b) => a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' });

// Ordre « écoutés récemment » : ce qui a été lancé dernièrement d'abord, le reste dans l'ordre de Spotify.
async function recentOrder(items) {
  const recent = await fetchRecent().catch((error) => {
    console.warn('Écoutes récentes indisponibles', error);
    return [];
  });
  const rank = new Map();
  for (const entry of recent) {
    const albumUri = entry.track.albumId ? `spotify:album:${entry.track.albumId}` : null;
    const artistUris = (entry.track.artistIds ?? []).map((id) => `spotify:artist:${id}`);
    for (const key of [entry.context?.uri, albumUri, ...artistUris]) if (key && !rank.has(key)) rank.set(key, rank.size);
  }
  const uriOf = (item) => `spotify:${item.kind}:${item.id}`;
  return [...items].sort((a, b) => (rank.get(uriOf(a)) ?? Infinity) - (rank.get(uriOf(b)) ?? Infinity));
}

function readSort() {
  try {
    const stored = localStorage.getItem(SORT_KEY);
    return SORTS[stored] ? stored : 'recent';
  } catch {
    return 'recent';
  }
}

export function renderLibrary(container, ctx) {
  let seq = 0;
  let current = ctx.state.libraryFilter ?? 'playlists';
  let sort = readSort();
  let query = '';
  let items = [];
  const list = h('div', { class: 'list' });
  const chips = FILTERS.map((f) => h('button', { class: `chip ${f.id === current ? 'is-on' : ''}`, onclick: () => select(f.id) }, f.label));
  const sortLabel = h('span', {}, SORTS[sort].label);
  const sortButton = h('button', { class: 'chip list-sort', onclick: openSort }, icon('sort', 16), sortLabel);
  const input = h('input', {
    class: 'list-filter-input', type: 'search', placeholder: 'Rechercher', 'aria-label': 'Rechercher dans la bibliothèque', autocomplete: 'off', spellcheck: false,
    oninput: () => { query = input.value.trim().toLowerCase(); paint(); },
  });
  const create = h('button', { class: 'icon-btn pressable', 'aria-label': 'Nouvelle playlist', onclick: async () => {
    const playlist = await createWith(ctx);
    if (playlist) select('playlists', true);
  } }, icon('plus', 24));

  function openSort() {
    menu('Trier par', Object.entries(SORTS)
      .filter(([, def]) => !def.only || def.only === current)
      .map(([key, def]) => ({ label: def.label, icon: 'sort', checked: sort === key, run: () => setSort(key) })));
  }

  function setSort(key, reload = true) {
    sort = key;
    sortLabel.textContent = SORTS[key].label;
    try {
      localStorage.setItem(SORT_KEY, key);
    } catch (error) {
      console.warn('Tri non gardé', error);
    }
    if (reload) select(current, true);
  }

  function paint() {
    const shown = query ? items.filter((item) => `${item.name} ${subtitleOf(item)}`.toLowerCase().includes(query)) : items;
    const rows = shown.map((item, i) => listRow({ image: item.cover, title: item.name, subtitle: subtitleOf(item), round: item.kind === 'artist', onclick: () => ctx.open(item), onmenu: () => ctx.itemMenu(item) }, i + 1));
    if (current === 'playlists' && (!query || LIKED_TITLE.toLowerCase().includes(query))) {
      rows.unshift(listRow({ title: LIKED_TITLE, subtitle: 'Playlist · tes likes', liked: true, onclick: () => ctx.open({ kind: 'liked' }), onmenu: () => ctx.itemMenu({ kind: 'liked' }) }, 0));
    }
    list.replaceChildren(...(rows.length ? rows : [emptyState(query ? `Rien ne correspond à « ${input.value.trim()} ».` : 'Rien ici pour le moment.')]));
  }

  async function select(id, force = false) {
    if (id === current && !force) return;
    current = id;
    ctx.state.libraryFilter = id;
    if (SORTS[sort].only && SORTS[sort].only !== id) setSort('recent', false);
    chips.forEach((chip, i) => chip.classList.toggle('is-on', FILTERS[i].id === id));
    create.hidden = id !== 'playlists';
    const mine = ++seq;
    list.replaceChildren(skeletonRows());
    try {
      let loaded = await FILTERS.find((f) => f.id === id).load();
      if (sort === 'recent') loaded = await recentOrder(loaded);
      else if (sort === 'name') loaded = [...loaded].sort(byName);
      else if (sort === 'owner') loaded = [...loaded].sort((a, b) => (a.owner ?? '').localeCompare(b.owner ?? '', 'fr') || byName(a, b));
      if (mine !== seq) return;
      items = loaded;
      paint();
    } catch (error) {
      if (mine === seq) list.replaceChildren(errorState(error, () => select(id, true)));
    }
  }

  container.append(
    pageHeader('Bibliothèque', { aside: create }),
    h('div', { class: 'chips chips-page' }, chips),
    h('div', { class: 'list-tools' }, h('label', { class: 'list-filter' }, icon('search', 16), input), sortButton),
    list);
  select(current, true);
  return () => { seq++; };
}
