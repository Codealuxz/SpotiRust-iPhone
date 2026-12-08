import { Preferences } from '@capacitor/preferences';
import { h, icon, toast } from '../ui.js';
import { search, searchKind } from '../lib/spotify.js';
import { section, listRow, trackRow, skeletonRows, emptyState, errorState, pageHeader } from './common.js';
import { swipeActions } from './save.js';

const DEBOUNCE_MS = 350;
const HISTORY_KEY = 'search.recent';
const HISTORY_MAX = 12;

async function readHistory() {
  const { value } = await Preferences.get({ key: HISTORY_KEY });
  try {
    return value ? JSON.parse(value) : [];
  } catch (error) {
    console.warn('Recherches récentes illisibles', error);
    return [];
  }
}

async function remember(query) {
  const history = (await readHistory()).filter((q) => q.toLowerCase() !== query.toLowerCase());
  history.unshift(query);
  await Preferences.set({ key: HISTORY_KEY, value: JSON.stringify(history.slice(0, HISTORY_MAX)) });
}

const TABS = [
  { id: 'all', label: 'Tout' },
  { id: 'track', label: 'Titres' },
  { id: 'artist', label: 'Artistes' },
  { id: 'album', label: 'Albums' },
  { id: 'playlist', label: 'Playlists' },
];
const ALL_PREVIEW = { track: 5, artist: 4, album: 4, playlist: 4 };
const BROWSE = ['Pop', 'Rap français', 'Hip-hop', 'Rock', 'Électro', 'House', 'Jazz', 'Lo-fi', 'R&B', 'Indie', 'Classique', 'Afro', 'Metal', 'Funk', 'Soul', 'Reggaeton'];

async function forget() {
  await Preferences.remove({ key: HISTORY_KEY });
}

export function renderSearch(container, ctx) {
  let timer = null;
  let seq = 0;
  let tab = 'all';
  const input = h('input', {
    class: 'search-input', type: 'search', placeholder: 'Titres, artistes, albums, playlists', autocomplete: 'off', autocapitalize: 'off', spellcheck: false, enterkeyhint: 'search',
    oninput: () => { clearTimeout(timer); timer = setTimeout(run, DEBOUNCE_MS); },
    onkeydown: (event) => { if (event.key === 'Enter') { clearTimeout(timer); input.blur(); run(); } },
  });
  const clear = h('button', { class: 'icon-btn search-clear', 'aria-label': 'Effacer', hidden: true, onclick: () => { input.value = ''; run(); input.focus(); } }, icon('close', 18));
  const chips = TABS.map((t) => h('button', { class: `chip ${t.id === tab ? 'is-on' : ''}`, onclick: () => selectTab(t.id) }, t.label));
  const tabsRow = h('div', { class: 'chips chips-page search-tabs', hidden: true }, chips);
  const results = h('div', { class: 'search-results' });

  function selectTab(id) {
    if (id === tab) return;
    tab = id;
    chips.forEach((chip, i) => chip.classList.toggle('is-on', TABS[i].id === id));
    container.closest('.page')?.scrollTo({ top: 0 });
    run();
  }

  const searchFor = (query) => { input.value = query; tab = 'all'; chips.forEach((chip, i) => chip.classList.toggle('is-on', i === 0)); run(); };

  async function showHistory() {
    const history = await readHistory();
    if (input.value.trim()) return;
    const blocks = [];
    if (history.length) {
      const wipe = h('button', { class: 'link-btn', onclick: async () => { await forget(); showHistory(); } }, 'Effacer');
      blocks.push(section('Recherches récentes', h('div', { class: 'list' }, history.map((q, i) => listRow({ image: null, title: q, onclick: () => searchFor(q) }, i))), { aside: wipe }));
    }
    blocks.push(section('Parcourir', h('div', { class: 'browse-grid' }, BROWSE.map((name, i) => h('button', { class: 'browse-tile pressable rise', style: `animation-delay:${i * 30}ms`, onclick: () => searchFor(`genre:"${name.toLowerCase()}"`) }, name)))));
    results.replaceChildren(...blocks);
  }

  const rowFor = (kind, items, query) => (item, i) => {
    if (kind === 'track') return trackRow(item, { onplay: () => ctx.play(items, i, `Recherche · ${query}`), onmenu: () => ctx.trackMenu(item), swipe: swipeActions(ctx, item) }, i);
    if (kind === 'artist') return listRow({ image: item.cover, title: item.name, subtitle: 'Artiste', round: true, onclick: () => ctx.open(item), onmenu: () => ctx.itemMenu(item) }, i);
    if (kind === 'album') return listRow({ image: item.cover, title: item.name, subtitle: `${item.year} · ${item.artists.join(', ')}`, onclick: () => ctx.open(item), onmenu: () => ctx.itemMenu(item) }, i);
    return listRow({ image: item.cover, title: item.name, subtitle: item.owner, onclick: () => ctx.open(item), onmenu: () => ctx.itemMenu(item) }, i);
  };

  async function runAll(query, mine) {
    const found = await search(query);
    if (mine !== seq) return;
    const groups = [['track', 'Titres', found.tracks], ['artist', 'Artistes', found.artists], ['album', 'Albums', found.albums], ['playlist', 'Playlists', found.playlists]];
    const blocks = groups.filter(([, , items]) => items.length).map(([kind, title, items]) => {
      const more = items.length > ALL_PREVIEW[kind] ? h('button', { class: 'link-btn', onclick: () => selectTab(kind) }, 'Voir plus') : null;
      return section(title, h('div', { class: 'list' }, items.slice(0, ALL_PREVIEW[kind]).map(rowFor(kind, items, query))), { aside: more });
    });
    results.replaceChildren(...(blocks.length ? blocks : [emptyState(`Aucun résultat pour « ${query} ».`, 'search')]));
  }

  async function runKind(query, kind, mine) {
    const items = [];
    const list = h('div', { class: 'list' });
    const more = h('button', { class: 'btn btn-ghost search-more' }, 'Afficher plus');
    const load = async () => {
      more.disabled = true;
      const page = await searchKind(query, kind, items.length);
      if (mine !== seq) return;
      const from = items.length;
      items.push(...page.items);
      list.append(...page.items.map((item, i) => rowFor(kind, items, query)(item, from + i)));
      more.hidden = !page.more;
      more.disabled = false;
      if (!items.length) results.replaceChildren(emptyState(`Aucun résultat pour « ${query} ».`, 'search'));
    };
    more.addEventListener('click', () => load().catch((error) => { more.disabled = false; toast(error.message, 'error'); }));
    await load();
    if (mine === seq && items.length) results.replaceChildren(list, more);
  }

  async function run() {
    const query = input.value.trim();
    clear.hidden = !query;
    tabsRow.hidden = !query;
    const mine = ++seq;
    if (!query) return showHistory();
    results.replaceChildren(skeletonRows(6));
    try {
      if (tab === 'all') await runAll(query, mine);
      else await runKind(query, tab, mine);
      if (mine === seq) remember(query).catch((error) => console.warn('Recherche non mémorisée', error));
    } catch (error) {
      if (mine === seq) results.replaceChildren(errorState(error, run));
    }
  }

  container.append(pageHeader('Recherche'), h('label', { class: 'search-box' }, icon('search', 20), input, clear), tabsRow, results);
  showHistory().catch((error) => console.warn('Historique de recherche indisponible', error));
  return () => { seq++; clearTimeout(timer); };
}
