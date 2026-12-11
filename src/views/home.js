import { h, cover, icon, toast } from '../ui.js';
import { fetchMe, fetchPlaylists, fetchRecent, fetchTopTracks, fetchTopArtists, fetchSavedAlbums, fetchFollowedArtists, fetchTop } from '../lib/spotify.js';
import { PRESETS } from '../lib/fx.js';
import { MIXES, mixOf, desktopMix, moreSuggestions, shownSuggestions } from '../lib/mixes.js';
import { shuffled } from '../lib/prefs.js';
import { section, shelf, card, tile, listRow, skeletonRows, skeletonShelves, errorState, greeting, stagger, backdrop, swapBackdrop } from './common.js';
import { renderMix, renderRewind, renderRecent } from './pages.js';
import { renderStats } from './stats.js';
import { openJackpot } from './jackpot.js';

const QUICK_TILES = 8;
const SHELF_MAX = 12;
const MOSAIC_TILES = 4;
const QUEUE_WINDOW = 200;
const SUGGESTION_BATCH = 12;
const FILTERS = [
  { id: 'all', label: 'Tout' },
  { id: 'playlists', label: 'Playlists' },
  { id: 'albums', label: 'Albums' },
  { id: 'artists', label: 'Artistes' },
];

// Une section qui manque ne bloque pas l'accueil, mais on dit laquelle et pourquoi (une seule fois par chargement).
let homeErrorShown = false;
const HOME_ERROR_QUIET_MS = 30_000;
const settle = (promise, what) => promise.catch((error) => {
  console.warn(`Accueil : ${what} indisponible`, error);
  if (!homeErrorShown) {
    homeErrorShown = true;
    toast(error?.name === 'ApiError' ? error.message : `Accueil : ${what} indisponibles (${error?.message ?? 'erreur inconnue'})`, 'error');
    setTimeout(() => { homeErrorShown = false; }, HOME_ERROR_QUIET_MS);
  }
  return null;
});

function uniqueBy(items, key) {
  const seen = new Set();
  return items.filter((item) => !seen.has(key(item)) && seen.add(key(item)));
}

function quickPicks(ctx, playlists, recent) {
  const byId = new Map(playlists.map((p) => [p.id, p]));
  const fromHistory = uniqueBy(recent.filter((e) => e.context?.type === 'playlist'), (e) => e.context.uri)
    .map((e) => byId.get(e.context.uri.split(':').pop()))
    .filter(Boolean);
  const picks = uniqueBy([...fromHistory, ...playlists], (p) => p.id).slice(0, QUICK_TILES - 1);
  return h('div', { class: 'quick-grid' },
    tile({ title: 'Titres likés', liked: true, onclick: () => ctx.open({ kind: 'liked' }), onmenu: () => ctx.itemMenu({ kind: 'liked' }) }, 0),
    picks.map((p, i) => tile({ image: p.cover, title: p.name, onclick: () => ctx.open(p), onmenu: () => ctx.itemMenu(p) }, i + 1)));
}

function madeBySpotirust(ctx, playlists) {
  const holder = h('div');
  const ownerId = ctx.state.me?.id ?? null;
  Promise.all(Object.keys(MIXES).map(async (kind) => {
    const playlist = desktopMix(kind, playlists, ownerId);
    return { kind, playlist, entry: playlist ? null : await mixOf(kind).catch(() => null) };
  })).then((entries) => {
    const items = entries.map(({ kind, playlist, entry }, i) => playlist ? card({
      image: playlist.cover,
      title: playlist.name,
      subtitle: 'Playlist SpotiRust',
      onclick: () => ctx.open(playlist),
      onmenu: () => ctx.itemMenu(playlist),
    }, i) : card({
      image: entry?.tracks?.[0]?.cover ?? null,
      title: entry?.name ?? MIXES[kind].name(),
      subtitle: entry ? `${entry.tracks.length} titres` : 'Créer la liste',
      onclick: () => ctx.push(renderMix, kind),
    }, i));
    items.push(card({ title: 'Rewind Machine', subtitle: 'Remonter le temps', onclick: () => ctx.push(renderRewind) }, items.length));
    items.push(card({ title: 'Statistiques d’écoute', subtitle: 'Tes chiffres', onclick: () => ctx.push(renderStats) }, items.length));
    holder.replaceWith(section('Fait par SpotiRust', shelf(items)));
  });
  return holder;
}

function shuffleTops(ctx, tracks) {
  if (!tracks.length) return null;
  const seen = new Set();
  const albums = tracks.filter((t) => t.cover && !seen.has(t.albumId) && seen.add(t.albumId)).slice(0, MOSAIC_TILES);
  const tiles = albums.length === MOSAIC_TILES ? albums : albums.slice(0, 1);
  const button = h('button', { class: 'shuffle-card pressable', onclick: () => ctx.play(shuffled(tracks).slice(0, QUEUE_WINDOW), 0, 'Tes tops en aléatoire') },
    h('div', { class: `mosaic ${tiles.length === 1 ? 'is-single' : ''}` }, tiles.map((t) => cover(t.cover))),
    h('div', { class: 'shuffle-text' },
      h('div', { class: 'shuffle-name' }, 'Lancer la lecture'),
      h('div', { class: 'shuffle-sub' }, `${tracks.length} titres parmi tes plus écoutés, dans le désordre`)),
    h('span', { class: 'shuffle-play' }, icon('play', 16)));
  return section('Tes tops en aléatoire', button);
}

// Recommandations de l'accueil : artistes proches jamais écoutés, par lots, à la demande.
function suggestionsSection(ctx, token) {
  const loaded = [];
  const list = h('div', { class: 'list' });
  const status = h('p', { class: 'reco-status' });
  const more = h('button', { class: 'chip reco-more' }, 'Afficher plus');
  const add = (tracks) => {
    for (const track of tracks) {
      loaded.push(track);
      const index = loaded.length - 1;
      list.append(listRow({ image: track.cover, title: track.name, subtitle: track.artists.join(', '), onclick: () => ctx.play(loaded, index, 'Recommandations'), onmenu: () => ctx.trackMenu(track), trailing: h('button', { class: 'icon-btn row-more', 'aria-label': `Actions pour ${track.name}`, onclick: () => ctx.trackMenu(track) }, icon('more', 20)) }, list.childElementCount));
    }
  };
  const load = async () => {
    more.disabled = true;
    status.textContent = 'Recherche de recommandations…';
    try {
      const batch = await moreSuggestions(SUGGESTION_BATCH);
      if (!token.alive) return;
      add(batch.tracks);
      status.textContent = batch.done && loaded.length === 0 ? 'Pas de recommandation pour l’instant.' : '';
      more.hidden = batch.done;
    } catch (error) {
      console.warn('Accueil : recommandations indisponibles', error);
      status.textContent = 'Recommandations indisponibles pour l’instant.';
      more.hidden = true;
    } finally {
      more.disabled = false;
    }
  };
  more.addEventListener('click', load);
  shownSuggestions().then((known) => {
    if (!token.alive) return;
    add(known);
    if (known.length === 0) load();
  }, load);
  return section('Recommandations', h('div', {}, list, status, more), {
    aside: h('button', { class: 'chip', onclick: () => ctx.push(renderRecent) }, 'Contenu récent'),
  });
}

function presetShelf(ctx) {
  return section('Ambiances SpotiRust', shelf(PRESETS.filter((p) => p.id !== 'normal').map((preset, i) => stagger(h('button', {
    class: 'mood pressable', onclick: () => ctx.applyPreset(preset),
  }, h('span', { class: 'mood-name' }, preset.name)), i))));
}

async function renderAll(body, ctx, token) {
  const pending = {
    playlists: settle(fetchPlaylists(), 'playlists'),
    recent: settle(fetchRecent(), 'écoutes récentes'),
    tops: settle(fetchTopTracks(), 'titres du moment'),
    artists: settle(fetchTopArtists(), 'artistes du moment'),
    albums: settle(fetchSavedAlbums(), 'albums'),
    favorites: settle(Promise.all([fetchTop('tracks', 'medium_term'), fetchTop('tracks', 'long_term')]), 'titres les plus écoutés'),
  };
  const [playlists, recent] = await Promise.all([pending.playlists, pending.recent]);
  if (!token.alive) return;
  body.replaceChildren(quickPicks(ctx, playlists ?? [], recent ?? []));
  ctx.state.playlists = playlists ?? ctx.state.playlists;
  window.dispatchEvent(new Event('spotirust:home-ready'));

  const recentTracks = uniqueBy((recent ?? []).map((e) => e.track), (t) => t.id).slice(0, SHELF_MAX);
  if (recentTracks.length) {
    body.append(section('Écoutés récemment', shelf(recentTracks.map((t, i) => card({
      image: t.cover, title: t.name, subtitle: t.artists.join(', '), onclick: () => ctx.play(recentTracks, i, 'Écoutés récemment'), onmenu: () => ctx.trackMenu(t),
    }, i)))));
  }
  body.append(madeBySpotirust(ctx, playlists), presetShelf(ctx));

  const tops = await pending.tops;
  if (!token.alive) return;
  if (tops?.length) {
    body.append(section('Tes titres du moment', shelf(tops.slice(0, SHELF_MAX).map((t, i) => card({
      image: t.cover, title: t.name, subtitle: t.artists.join(', '), onclick: () => ctx.play(tops, i, 'Tes titres du moment'), onmenu: () => ctx.trackMenu(t),
    }, i)))));
  }
  const favorites = await pending.favorites;
  if (!token.alive) return;
  if (favorites) {
    const seen = new Set();
    const block = shuffleTops(ctx, favorites.flat().filter((t) => !seen.has(t.id) && seen.add(t.id)));
    if (block) body.append(block);
  }
  const artists = await pending.artists;
  if (!token.alive) return;
  if (artists?.length) {
    body.append(section('Tes artistes du moment', shelf(artists.slice(0, SHELF_MAX).map((a, i) => card({
      image: a.cover, title: a.name, subtitle: 'Artiste', round: true, onclick: () => ctx.open(a), onmenu: () => ctx.itemMenu(a),
    }, i)))));
  }
  if (playlists?.length) {
    body.append(section('Tes playlists', shelf(playlists.slice(0, SHELF_MAX).map((p, i) => card({
      image: p.cover, title: p.name, subtitle: `${p.count} titres`, onclick: () => ctx.open(p), onmenu: () => ctx.itemMenu(p),
    }, i)))));
  }
  const albums = await pending.albums;
  if (!token.alive) return;
  if (albums?.length) {
    body.append(section('Tes albums', shelf(albums.slice(0, SHELF_MAX).map((a, i) => card({
      image: a.cover, title: a.name, subtitle: a.artists.join(', '), onclick: () => ctx.open(a), onmenu: () => ctx.itemMenu(a),
    }, i)))));
  }
  body.append(suggestionsSection(ctx, token));
}

async function renderFilter(body, ctx, filter, token) {
  body.replaceChildren(skeletonRows());
  const items = filter === 'playlists' ? await fetchPlaylists() : filter === 'albums' ? await fetchSavedAlbums() : await fetchFollowedArtists();
  if (!token.alive) return;
  body.replaceChildren(h('div', { class: 'list' }, items.map((item, i) => listRow({
    image: item.cover,
    title: item.name,
    subtitle: item.kind === 'playlist' ? `Playlist · ${item.owner}` : item.kind === 'album' ? `Album · ${item.artists.join(', ')}` : 'Artiste',
    round: item.kind === 'artist',
    onclick: () => ctx.open(item),
    onmenu: () => ctx.itemMenu(item),
  }, i))));
}

export function renderHome(container, ctx) {
  let token = { alive: true };
  const avatar = h('button', { class: 'avatar pressable', 'aria-label': 'Compte', 'aria-haspopup': 'menu', onclick: () => ctx.accountMenu() }, cover(ctx.state.me?.images?.[0]?.url ?? null, { round: true, size: 34 }));
  const title = h('h1', { class: 'view-title home-title' }, greeting());
  const today = h('div', { class: 'view-meta home-date' }, new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date()));
  const ambient = h('div', { class: 'backdrop-holder', 'aria-hidden': 'true' });
  let shownCover;
  const followTrack = () => {
    const url = (ctx.connect?.nowTrack ?? ctx.player.current)?.cover ?? '';
    if (url === shownCover) return;
    shownCover = url;
    swapBackdrop(ambient, backdrop(url, { accent: true }));
  };
  const body = h('div', { class: 'home-body' }, skeletonShelves());
  const chips = FILTERS.map((f) => h('button', {
    class: `chip ${f.id === 'all' ? 'is-on' : ''}`,
    onclick: () => select(f.id),
  }, f.label));

  function run(filter) {
    token.alive = false;
    token = { alive: true };
    const current = token;
    const task = filter === 'all' ? renderAll(body, ctx, current) : renderFilter(body, ctx, filter, current);
    task.catch((error) => {
      window.dispatchEvent(new Event('spotirust:home-ready'));
      if (current.alive) body.replaceChildren(errorState(error, () => run(filter)));
    });
  }

  function select(id) {
    chips.forEach((chip, i) => chip.classList.toggle('is-on', FILTERS[i].id === id));
    run(id);
  }

  const jackpot = h('button', { class: 'icon-btn home-jackpot pressable', 'aria-label': 'Jackpot musical', onclick: () => openJackpot(ctx).catch((error) => toast(error.message, 'error')) }, icon('dice', 22));
  container.append(ambient, h('header', { class: 'home-head' }, avatar, h('div', { class: 'chips' }, chips)), h('div', { class: 'home-title-row' }, title, jackpot), today, body);
  followTrack();
  ctx.player.addEventListener('track', followTrack);
  ctx.connect?.addEventListener('change', followTrack);
  run('all');

  settle(fetchMe(), 'profil').then((me) => {
    if (!me) return;
    ctx.state.me = me;
    if (me.display_name) title.textContent = `${greeting()}, ${me.display_name}`;
    avatar.replaceChildren(cover(me.images?.[0]?.url ?? null, { round: true, size: 34 }));
  });
  return () => {
    token.alive = false;
    ctx.player.removeEventListener('track', followTrack);
    ctx.connect?.removeEventListener('change', followTrack);
  };
}
