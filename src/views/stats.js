import { h, icon, cover, toast, formatTime } from '../ui.js';
import { fetchTop, fetchTrack, searchTracks } from '../lib/spotify.js';
import { localStats, importExport, readImport, forgetImport, historyReady } from '../lib/history.js';
import { familiesByName, fetchGenres, knownGenres, STYLES } from '../lib/genres.js';
import { listenbrainzReady } from '../lib/listenbrainz.js';
import { chartBars, chartRadar } from './charts.js';
import { pageHeader, skeletonRows, skeletonShelves, emptyState } from './common.js';
import { listenbrainzPanel } from './listenbrainz-panel.js';
import { openStory } from './story.js';

// Statistiques d'écoute (comptées par l'app) et rétrospective (classements calculés par Spotify), reprises du bureau.
const RANGES = [
  { id: 'short_term', label: '4 semaines' },
  { id: 'medium_term', label: '6 mois' },
  { id: 'long_term', label: '1 an' },
];
const DEFAULT_RANGE = 'long_term';
const SHOWN = 10;
const GENRES_SHOWN = 8;
const LOCAL_DAYS = 14;
const LOCAL_TOP = 5;
const STATS_DAYS = 30;
const STATS_WEEK = 7;
const STATS_RADAR_MAX = 8;
const STATS_RADAR_MIN = 3;
const IMPORT_TOP = 10;
const MS_PER_MINUTE = 60000;
const HOURS_FROM_MINUTES = 600;
const POPULAR_FROM = 60;
const NICHE_UNDER = 35;
const COUNT_MS = 900;
const RECENT_YEARS = 2;
const SHARE_ARTISTS = 8;
const GENRE_ARTISTS = 20;
const MONTH_NAMES = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
const IMPORT_HINT = 'Demande ton « historique d’écoute étendu » dans les réglages de confidentialité de ton compte Spotify, puis choisis ici les fichiers JSON reçus. Ils sont lus sur l’iPhone et seuls les classements sont gardés.';
const DATE_LONG = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });

const number = (value) => Math.round(value).toLocaleString('fr-FR');
const percent = (share) => `${Math.round(share * 100)} %`;
const yearOf = (track) => Number.parseInt(track.released ?? '', 10);
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const minutesOf = (ms) => `${number(ms / MS_PER_MINUTE)} min`;
const plural = (count, word) => `${count} ${word}${count > 1 ? 's' : ''}`;

function duration(ms) {
  const minutes = ms / MS_PER_MINUTE;
  return minutes >= HOURS_FROM_MINUTES ? { value: minutes / 60, unit: 'heures' } : { value: minutes, unit: 'minutes' };
}

function countUp(node, target) {
  if (reducedMotion() || target === 0) {
    node.textContent = number(target);
    return;
  }
  const start = performance.now();
  const step = (now) => {
    const progress = Math.min(1, (now - start) / COUNT_MS);
    node.textContent = number(target * (1 - (1 - progress) ** 3));
    if (progress < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function counted(value, tag = 'b') {
  const node = h(tag, {}, '0');
  queueMicrotask(() => countUp(node, value));
  return node;
}

function tile(label, value, note = null, { animate = false } = {}) {
  return h('div', { class: 'retro-tile' }, h('span', { class: 'retro-tile-label' }, label), animate ? counted(value, 'span') : h('span', {}, String(value)), note ? h('span', { class: 'retro-tile-note' }, note) : null);
}

function panel(title, ...children) {
  return h('section', { class: 'retro-panel' }, title ? h('h2', { class: 'section-title' }, title) : null, ...children);
}

function rankedRow(position, { image = null, name, sub, value = null, tag = null, round = false, onclick = null }) {
  const row = h(onclick ? 'button' : 'div', { class: 'retro-row', style: `--order:${position - 1}`, onclick },
    h('span', { class: 'retro-rank' }, String(position)),
    cover(image, { size: 44, round, className: 'retro-row-cover' }),
    h('span', { class: 'retro-row-text' }, h('span', { class: 'retro-row-name' }, h('span', {}, name), tag ? h('span', { class: 'retro-tag' }, tag) : null), sub ? h('span', { class: 'retro-row-sub' }, sub) : null),
    value ? h('span', { class: 'retro-row-value' }, value) : null);
  return row;
}

function meters(items, valueOf = null) {
  const top = Math.max(...items.map((item) => item.value), Number.EPSILON);
  return h('div', { class: 'retro-meters' }, items.map((item, index) => h('div', { class: 'retro-meter' },
    h('span', { class: 'retro-meter-name' }, item.label),
    h('i', { class: 'retro-meter-track' }, h('b', { style: `--share:${(item.value / top).toFixed(3)};--order:${index}` })),
    valueOf ? h('span', { class: 'retro-share-value' }, valueOf(item)) : null)));
}

function bars(items) {
  const top = Math.max(...items.map((item) => item.value), 1);
  return h('div', { class: 'retro-bars' }, items.map((item, index) => h('div', { class: 'retro-bar', title: item.title ?? '' },
    h('span', { class: 'retro-bar-track' }, h('i', { class: 'retro-bar-fill', style: `--share:${(item.value / top).toFixed(3)};--order:${index}` })),
    h('span', { class: 'retro-bar-label' }, item.label))));
}

function expandable(title, rows) {
  const list = h('div', { class: 'retro-list' }, rows.slice(0, SHOWN));
  const more = rows.length > SHOWN ? h('button', { class: 'chip retro-more', onclick: () => { list.append(...rows.slice(SHOWN)); more.remove(); } }, `Voir les ${rows.length}`) : null;
  return panel(title, list, more);
}

// Un titre retenu par son seul nom (historique, export) est retrouvé sur Spotify avant d'être lu.
async function playKnown(ctx, entry) {
  try {
    const id = entry.uri?.split(':').pop();
    const track = id ? await fetchTrack(id) : (await searchTracks(`track:"${entry.name.replaceAll('"', '')}" artist:"${entry.artist.split(', ')[0].replaceAll('"', '')}"`, 1))[0];
    if (!track) return toast(`Introuvable sur Spotify : ${entry.name}`, 'error');
    await ctx.play([track], 0, 'Statistiques d’écoute');
  } catch (error) {
    toast(error.message, 'error');
  }
}

function localPanel(stats) {
  const total = duration(stats.ms);
  const dayLabel = new Intl.DateTimeFormat('fr-FR', { weekday: 'narrow' });
  const dayTitle = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
  const days = stats.days.slice(-LOCAL_DAYS);
  return panel('Tes écoutes dans SpotiRust',
    h('p', { class: 'retro-note' }, `Comptées par l’app depuis le ${DATE_LONG.format(stats.since)}. Spotify ne donne ni minutes ni nombre d’écoutes : seul ce que tu joues ici est compté.`),
    h('div', { class: 'retro-tiles' },
      tile(`${total.unit[0].toUpperCase()}${total.unit.slice(1)} d’écoute`, total.value, null, { animate: true }),
      tile('Écoutes', stats.plays, 'de plus de 30 secondes', { animate: true }),
      tile('Titres différents', stats.tracks.length >= 50 ? '50+' : stats.tracks.length)),
    bars(days.map((day) => ({ value: day.ms, label: dayLabel.format(day.date), title: `${dayTitle.format(day.date)} : ${minutesOf(day.ms)}` }))),
    stats.tracks.length ? h('div', { class: 'retro-list' }, stats.tracks.slice(0, LOCAL_TOP).map((track, index) => rankedRow(index + 1, { image: track.image, name: track.name, sub: track.artist, value: `${minutesOf(track.ms)} · ${plural(track.n, 'écoute')}` }))) : null);
}

function importPanel(ctx) {
  const body = h('div', { class: 'retro-import-body' });
  const input = h('input', { type: 'file', accept: '.json,application/json', multiple: true, hidden: true, 'aria-label': 'Fichiers JSON de l’export Spotify' });
  const pick = h('button', { class: 'btn btn-ghost', onclick: () => input.click() }, icon('plus', 18), 'Importer mon export Spotify');

  function showYear(years, name, chips) {
    const year = years[name];
    const total = duration(year.ms);
    chips.forEach((chip) => chip.setAttribute('aria-pressed', String(chip.dataset.year === name)));
    body.querySelector('.retro-year')?.remove();
    body.append(h('div', { class: 'retro-year' },
      h('div', { class: 'retro-tiles' },
        tile(`${total.unit[0].toUpperCase()}${total.unit.slice(1)} d’écoute`, total.value, null, { animate: true }),
        tile('Écoutes', year.plays, 'de plus de 30 secondes', { animate: true }),
        tile('Artistes', year.artistCount, null, { animate: true }),
        tile('Titres', year.trackCount, null, { animate: true })),
      bars(year.months.map((ms, index) => ({ value: ms, label: MONTH_NAMES[index].slice(0, 1).toUpperCase(), title: `${MONTH_NAMES[index]} : ${minutesOf(ms)}` }))),
      h('h3', { class: 'retro-subtitle' }, 'Artistes'),
      h('div', { class: 'retro-list' }, year.artists.slice(0, IMPORT_TOP).map((artist, index) => rankedRow(index + 1, { name: artist.name, sub: minutesOf(artist.ms), round: true }))),
      h('h3', { class: 'retro-subtitle' }, 'Titres'),
      h('div', { class: 'retro-list' }, year.tracks.slice(0, IMPORT_TOP).map((track, index) => rankedRow(index + 1, { name: track.name, sub: `${track.artist} · ${plural(track.n, 'écoute')}`, onclick: () => playKnown(ctx, track) })))));
  }

  function show(years) {
    if (!years) {
      body.replaceChildren(h('p', { class: 'retro-note' }, IMPORT_HINT), pick);
      return;
    }
    const names = Object.keys(years).sort().reverse();
    const chips = names.map((name) => h('button', { class: 'chip', 'data-year': name, onclick: () => showYear(years, name, chips) }, name));
    const forget = h('button', { class: 'chip', onclick: () => { forgetImport(); show(null); } }, 'Oublier l’export');
    body.replaceChildren(h('div', { class: 'chips retro-years' }, chips), h('div', { class: 'retro-import-actions' }, pick, forget));
    showYear(years, names[0], chips);
  }

  input.addEventListener('change', async () => {
    const files = [...input.files];
    input.value = '';
    if (!files.length) return;
    pick.disabled = true;
    try {
      const years = await importExport(files);
      if (years) show(years);
      else toast('Aucune écoute trouvée dans ces fichiers : choisis les fichiers JSON de l’export Spotify.', 'error');
    } catch (error) {
      console.error(error);
      toast('Import impossible : l’export est peut-être trop gros pour être gardé.', 'error');
    } finally {
      pick.disabled = false;
    }
  });
  show(readImport());
  return panel('Tout ton historique Spotify', body, input);
}

export function renderStats(container, ctx) {
  let alive = true;
  const stops = [];
  const body = h('div', { class: 'stats' }, skeletonShelves(2));
  container.append(pageHeader('Statistiques d’écoute', { onBack: () => ctx.back() }), body);

  Promise.all([historyReady, listenbrainzReady]).then(() => {
    if (!alive) return;
    const stats = localStats(STATS_DAYS * 2);
    const retroLink = h('button', { class: 'chip retro-link', onclick: () => ctx.push(renderRetro) }, h('span', {}, 'Voir la rétrospective (classements Spotify)'), icon('chevron', 14));
    if (stats.ms === 0) {
      body.replaceChildren(emptyState('Rien de compté pour l’instant : lance un titre, les chiffres arrivent dès les premières minutes.', 'chart'), retroLink, listenbrainzPanel());
      return;
    }
    const sum = (days) => days.reduce((total, day) => total + day.ms, 0);
    const days = stats.days.slice(-STATS_DAYS);
    const total = duration(stats.ms);
    const active = days.filter((day) => day.ms > 0).length;
    const mean = sum(days) / Math.max(active, 1);

    // Chaque période est comparée à celle, de même longueur, qui la précède.
    const period = (label, length) => {
      const now = sum(stats.days.slice(-length));
      const before = sum(stats.days.slice(-length * 2, -length));
      const change = before > 0 ? (now - before) / before : null;
      return h('div', { class: 'stats-period' },
        h('span', { class: 'stats-period-label' }, label),
        h('span', { class: 'stats-period-value' }, counted(now / MS_PER_MINUTE), h('span', {}, 'min')),
        change === null ? null : h('span', { class: `stats-trend ${change >= 0 ? 'is-up' : 'is-down'}` }, `${change >= 0 ? '+' : '−'}${Math.round(Math.abs(change) * 100)} %`));
    };
    const fact = (value, label) => h('span', { class: 'stats-fact' }, counted(value), h('span', {}, label));
    const hero = h('section', { class: 'stats-hero' },
      h('p', { class: 'retro-note' }, `Comptées par SpotiRust depuis le ${DATE_LONG.format(stats.since)}.`),
      h('div', { class: 'stats-big' }, counted(total.value, 'span'), h('span', { class: 'stats-big-unit' }, `${total.unit} d’écoute`)),
      h('div', { class: 'stats-facts' },
        fact(stats.plays, stats.plays > 1 ? 'écoutes' : 'écoute'),
        fact(stats.distinct, stats.distinct > 1 ? 'titres différents' : 'titre'),
        fact(stats.streak, stats.streak > 1 ? 'jours d’affilée' : 'jour d’affilée')),
      h('div', { class: 'stats-periods' }, period('Aujourd’hui', 1), period('7 jours', STATS_WEEK), period('30 jours', STATS_DAYS)));

    const dayNumber = new Intl.DateTimeFormat('fr-FR', { day: 'numeric' });
    const dayTitle = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
    const chart = chartBars(days.map((day, index) => ({
      value: day.ms,
      title: `${dayTitle.format(day.date)} · ${minutesOf(day.ms)}`,
      label: index % 5 === 4 || index === 0 ? dayNumber.format(day.date) : '',
      strong: index === days.length - 1,
    })));
    stops.push(chart.stop);

    // Styles écoutés : le temps passé sur chaque artiste est versé dans ses familles de styles.
    const radar = chartRadar();
    stops.push(radar.stop);
    const radarNote = h('p', { class: 'stats-panel-note' }, 'Selon ton temps d’écoute');
    const weights = new Map();
    const showStyles = (left) => {
      const kept = new Set([...weights].sort((a, b) => b[1] - a[1]).slice(0, STATS_RADAR_MAX).map(([id]) => id));
      const axes = STYLES.filter((style) => kept.has(style.id));
      const peak = Math.max(...axes.map((style) => weights.get(style.id)), 1);
      radarNote.textContent = left === 0 && axes.length < STATS_RADAR_MIN ? 'Pas encore assez de styles pour tracer le radar.' : 'Selon ton temps d’écoute';
      radar.node.hidden = axes.length < STATS_RADAR_MIN;
      if (axes.length >= STATS_RADAR_MIN) radar.set(axes.map((style) => ({ label: style.short ?? style.label, value: weights.get(style.id) / peak })));
    };
    radar.node.hidden = true;
    (async () => {
      let left = stats.artists.length;
      for (const artist of stats.artists) {
        const found = await familiesByName(artist.name);
        if (!alive) return;
        left -= 1;
        for (const id of found ?? []) weights.set(id, (weights.get(id) ?? 0) + artist.ms);
        if (found?.length || left === 0) showStyles(left);
      }
    })().catch((error) => console.warn('Statistiques : styles illisibles', error));

    const ranking = (title, entries, { round = false, onplay = null } = {}) => panel(title, h('div', { class: 'stats-rows' }, entries.slice(0, SHOWN).map((entry, index) => {
      const first = Math.max(entries[0]?.ms ?? 0, 1);
      return h(onplay ? 'button' : 'div', { class: 'stats-row', style: `--share:${(entry.ms / first).toFixed(3)};--order:${index}`, onclick: onplay && (() => onplay(entry)) },
        h('span', { class: 'stats-row-rank' }, String(index + 1)),
        cover(entry.image, { size: 40, round, className: 'stats-row-cover' }),
        h('span', { class: 'stats-row-text' }, h('span', { class: 'stats-row-name' }, entry.name), entry.artist ? h('span', { class: 'stats-row-sub' }, entry.artist) : null),
        h('span', { class: 'stats-row-value' }, h('b', {}, minutesOf(entry.ms)), h('span', {}, plural(entry.n, 'écoute'))));
    })));

    body.replaceChildren(
      hero,
      panel(null, h('div', { class: 'stats-panel-head' }, h('h2', { class: 'section-title' }, '30 derniers jours'), h('span', { class: 'stats-panel-note' }, `${minutesOf(mean)} par jour d’écoute`)), chart.node),
      panel(null, h('div', { class: 'stats-panel-head' }, h('h2', { class: 'section-title' }, 'Tes styles'), radarNote), radar.node),
      ranking('Titres les plus écoutés', stats.tracks, { onplay: (entry) => playKnown(ctx, entry) }),
      ranking('Artistes les plus écoutés', stats.artists, { round: true }),
      retroLink,
      listenbrainzPanel(),
    );
  });
  return () => {
    alive = false;
    stops.forEach((stop) => stop());
  };
}

// Les genres pèsent selon le rang de l'artiste : le premier compte plus que le cinquantième.
export function genresOf(artists) {
  const weights = new Map();
  artists.forEach((artist, index) => {
    for (const genre of knownGenres(artist.name) ?? artist.genres ?? []) weights.set(genre, (weights.get(genre) ?? 0) + (artists.length - index));
  });
  return [...weights].sort((a, b) => b[1] - a[1]).slice(0, GENRES_SHOWN).map(([label, value]) => ({ label, value }));
}

// Tout ce qui se déduit des 50 titres préférés, sans autre appel : parts par artiste, par décennie, par album.
export function digest(tracks) {
  const total = Math.max(tracks.length, 1);
  const count = (keysOf, labelOf) => {
    const groups = new Map();
    for (const track of tracks) {
      for (const item of [keysOf(track)].flat()) {
        if (item?.key == null) continue;
        const entry = groups.get(item.key) ?? { ...item, count: 0 };
        entry.count += 1;
        groups.set(item.key, entry);
      }
    }
    return [...groups.values()].sort((a, b) => b.count - a.count).map((entry) => ({ ...entry, share: entry.count / total, label: labelOf(entry) }));
  };
  const years = tracks.map(yearOf).filter(Number.isFinite);
  const thisYear = new Date().getFullYear();
  const lengths = tracks.map((track) => track.durationMs).filter(Number.isFinite);
  const scores = tracks.map((track) => track.popularity).filter(Number.isFinite);
  return {
    artists: count((track) => track.artists.map((name, i) => ({ key: track.artistIds[i] ?? name, name })), (entry) => entry.name),
    decades: count((track) => (Number.isFinite(yearOf(track)) ? { key: Math.floor(yearOf(track) / 10) * 10 } : null), (entry) => `${entry.key}`).sort((a, b) => a.key - b.key),
    albums: count((track) => (track.albumId ? { key: track.albumId, name: track.album, cover: track.cover } : null), (entry) => entry.name),
    recent: years.length ? years.filter((year) => year > thisYear - RECENT_YEARS).length / years.length : null,
    explicit: tracks.length ? tracks.filter((track) => track.explicit).length / tracks.length : null,
    meanLength: lengths.length ? lengths.reduce((sum, length) => sum + length, 0) / lengths.length : null,
    oldest: years.length ? Math.min(...years) : null,
    popularity: scores.length ? scores.reduce((sum, score) => sum + score, 0) / scores.length : null,
  };
}

function trackTag(track, ranges) {
  const inRange = (id) => (ranges[id]?.tracks ?? []).some((entry) => entry.id === track.id);
  if (inRange('short_term') && inRange('medium_term') && inRange('long_term')) return 'Indétrônable';
  if (inRange('short_term') && !inRange('long_term')) return 'Nouveau';
  return null;
}

function rankings(ctx, artists, tracks, ranges) {
  const facts = digest(tracks);
  const shareOf = new Map(facts.artists.map((entry) => [entry.key, entry]));
  const nodes = [];
  const [firstArtist] = artists;
  const [firstTrack] = tracks;
  if (firstArtist || firstTrack) {
    const firstShare = firstArtist && shareOf.get(firstArtist.id);
    nodes.push(h('div', { class: 'retro-heroes' },
      firstArtist ? h('button', { class: 'retro-hero', onclick: () => ctx.open(firstArtist) },
        cover(firstArtist.cover, { size: 96, round: true, className: 'retro-hero-cover' }),
        h('span', { class: 'retro-hero-text' },
          h('span', { class: 'retro-hero-kind' }, 'Ton artiste n°1'),
          h('span', { class: 'retro-hero-name' }, firstArtist.name),
          h('span', { class: 'retro-hero-sub' }, firstShare ? `${plural(firstShare.count, 'titre')} dans ton top ${tracks.length}, soit ${percent(firstShare.share)}` : ''))) : null,
      firstTrack ? h('button', { class: 'retro-hero', onclick: () => ctx.play(tracks, 0, 'Rétrospective') },
        cover(firstTrack.cover, { size: 96, className: 'retro-hero-cover' }),
        h('span', { class: 'retro-hero-text' },
          h('span', { class: 'retro-hero-kind' }, 'Ton titre n°1'),
          h('span', { class: 'retro-hero-name' }, firstTrack.name),
          h('span', { class: 'retro-hero-sub' }, [firstTrack.artists.join(', '), Number.isFinite(yearOf(firstTrack)) ? yearOf(firstTrack) : null].filter(Boolean).join(' · ')))) : null));
  }
  const genres = genresOf(artists);
  const recent = ranges.short_term?.tracks ?? [];
  const yearly = new Set((ranges.long_term?.tracks ?? []).map((track) => track.id));
  const loyal = recent.length && yearly.size ? recent.filter((track) => yearly.has(track.id)).length / recent.length : null;
  const [album] = facts.albums;
  const decade = facts.decades.slice().sort((a, b) => b.count - a.count)[0];
  const tiles = [
    genres[0] ? tile('Genre dominant', genres[0].label) : null,
    decade ? tile('Ta décennie', `Années ${decade.key}`, `${percent(decade.share)} de tes titres préférés`) : null,
    tracks.length ? tile('Artistes différents', facts.artists.length, `dans tes ${tracks.length} titres préférés`, { animate: true }) : null,
    facts.recent !== null ? tile('Nouveautés', percent(facts.recent), `sorties depuis ${new Date().getFullYear() - RECENT_YEARS + 1}`) : null,
    loyal !== null ? tile('Fidélité', percent(loyal), 'de tes titres du mois sont aussi dans ton année') : null,
    facts.meanLength !== null ? tile('Durée moyenne', formatTime(facts.meanLength / 1000), 'par titre') : null,
    facts.explicit !== null ? tile('Titres explicites', percent(facts.explicit)) : null,
    facts.oldest !== null ? tile('Titre le plus ancien', facts.oldest) : null,
    facts.popularity !== null ? tile('Popularité moyenne', Math.round(facts.popularity), `sur 100 : ${facts.popularity >= POPULAR_FROM ? 'plutôt grand public' : facts.popularity < NICHE_UNDER ? 'plutôt confidentiel' : 'entre les deux'}`, { animate: true }) : null,
  ].filter(Boolean);
  if (album && album.count > 1) {
    tiles.push(h('button', { class: 'retro-tile retro-tile-album', onclick: () => ctx.open({ kind: 'album', id: album.key }) },
      cover(album.cover, { size: 64, className: 'retro-tile-cover' }),
      h('span', { class: 'retro-tile-album-text' }, h('span', { class: 'retro-tile-label' }, 'Album le plus présent'), h('span', { class: 'retro-tile-album-name' }, album.name), h('span', { class: 'retro-tile-note' }, `${album.count} titres, ${percent(album.share)} de ton top`))));
  }
  if (tiles.length) nodes.push(h('div', { class: 'retro-tiles' }, tiles));
  nodes.push(expandable('Artistes', artists.map((artist, index) => {
    const share = shareOf.get(artist.id);
    return rankedRow(index + 1, { image: artist.cover, name: artist.name, sub: (knownGenres(artist.name) ?? artist.genres)?.[0] ?? null, value: share ? `${plural(share.count, 'titre')} · ${percent(share.share)}` : null, round: true, onclick: () => ctx.open(artist) });
  })));
  nodes.push(expandable('Titres', tracks.map((track, index) => rankedRow(index + 1, {
    image: track.cover, name: track.name, sub: track.artists.join(', '), tag: trackTag(track, ranges),
    value: [Number.isFinite(yearOf(track)) ? yearOf(track) : null, formatTime(track.durationMs / 1000)].filter(Boolean).join(' · '),
    onclick: () => ctx.play(tracks, index, 'Rétrospective'),
  }))));
  if (facts.artists.length > 1) nodes.push(panel('Qui pèse le plus dans ton top', h('p', { class: 'retro-note' }, `Part de tes ${tracks.length} titres préférés signée par chaque artiste.`), meters(facts.artists.slice(0, SHARE_ARTISTS).map((entry) => ({ label: entry.label, value: entry.share })), (item) => percent(item.value))));
  if (facts.decades.length > 1) nodes.push(panel('Tes époques', h('p', { class: 'retro-note' }, 'Répartition de tes titres préférés par décennie de sortie.'), meters(facts.decades.map((entry) => ({ label: `Années ${entry.label}`, value: entry.share })), (item) => percent(item.value))));
  if (genres.length > 1) nodes.push(panel('Tes genres', meters(genres)));
  return nodes;
}

export function renderRetro(container, ctx) {
  let alive = true;
  let asked = 0;
  let shown = RANGES.find((range) => range.id === DEFAULT_RANGE);
  let closeStory = null;
  const chips = RANGES.map((range) => h('button', { class: 'chip', onclick: () => show(range) }, range.label));
  const board = h('div', { class: 'retro-board' }, skeletonRows(5));
  const storyButton = h('button', { class: 'btn retro-story-launch', type: 'button', disabled: true, onclick: () => { closeStory = openStory({ ranges, rangeId: shown.id, ctx, returnFocus: storyButton }); } }, icon('play', 18), 'Voir en story');
  container.append(
    pageHeader('Rétrospective', { onBack: () => ctx.back() }),
    storyButton,
    h('p', { class: 'retro-lead' }, 'Tes classements calculés par Spotify, tes écoutes comptées par SpotiRust.'),
    h('div', { class: 'chips chips-page' }, chips),
    board);

  // Les trois périodes sont lues une fois (six appels, gardés six heures) : changer de période ne redemande rien à Spotify.
  const ranges = {};
  const loadingRanges = Promise.all(RANGES.map(async (range) => {
    const [artists, tracks] = await Promise.all([fetchTop('artists', range.id), fetchTop('tracks', range.id)]);
    ranges[range.id] = { artists, tracks };
  }));

  async function show(range) {
    const request = ++asked;
    shown = range;
    chips.forEach((chip, index) => chip.setAttribute('aria-pressed', String(RANGES[index] === range)));
    board.classList.add('is-loading');
    let loaded = null;
    try {
      await Promise.all([loadingRanges, historyReady]);
      if (!alive || request !== asked) return;
      loaded = ranges[range.id];
      storyButton.disabled = false;
      const nodes = rankings(ctx, loaded.artists, loaded.tracks, ranges);
      board.replaceChildren(...(nodes.length ? nodes : [emptyState('Pas encore assez d’écoutes sur cette période.')]), localPanel(localStats(LOCAL_DAYS)), importPanel(ctx));
    } catch (error) {
      if (!alive || request !== asked) return;
      console.warn('Rétrospective : classements indisponibles', error);
      board.replaceChildren(emptyState('Classements indisponibles pour l’instant. Réessaie dans quelques minutes.', 'alert'), localPanel(localStats(LOCAL_DAYS)), importPanel(ctx));
    } finally {
      if (request === asked) board.classList.remove('is-loading');
    }
    // Les styles manquants arrivent après coup : la page est redessinée une fois qu'ils sont là.
    const gained = await fetchGenres((loaded?.artists ?? []).slice(0, GENRE_ARTISTS).map((artist) => artist.name), () => !alive || request !== asked).catch(() => false);
    if (gained && alive && request === asked) show(range);
  }

  show(shown);
  return () => {
    alive = false;
    closeStory?.();
  };
}
