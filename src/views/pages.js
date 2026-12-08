import { h, icon } from '../ui.js';
import { fetchRecent } from '../lib/spotify.js';
import { currentRadio } from '../lib/recommend.js';
import { MIXES, mixOf, isFresh, buildMix } from '../lib/mixes.js';
import { readPeriod, writePeriod, periodLabel, isFuture, rewindTracks, MONTHS } from '../lib/rewind.js';
import { hero, trackList, countOf } from './collection.js';
import { skeletonCollection, errorState, emptyState } from './common.js';
import { menu } from './sheet.js';
import { sleepItem } from './menus.js';

// Pages de listes de titres sans contexte Spotify : radio, contenu récent, playlists maison, Rewind Machine.
function shell(container, ctx, render) {
  let alive = true;
  let cleanups = [];
  const back = h('button', { class: 'icon-btn page-back floating-back', 'aria-label': 'Retour', onclick: () => ctx.back() }, icon('back'));
  const body = h('div', { class: 'collection' }, skeletonCollection());
  container.append(back, body);
  const load = () => {
    cleanups.forEach((cleanup) => cleanup());
    cleanups = [];
    container.querySelector(':scope > .view-backdrop')?.remove();
    body.replaceChildren(skeletonCollection());
    render({ body, container, alive: () => alive, cleanups, reload: load }).then((blocks) => {
      if (!alive || !blocks) return;
      body.replaceChildren(...blocks.filter(Boolean));
      ctx.markCurrent();
    }, (error) => {
      if (alive) body.replaceChildren(errorState(error, load));
    });
  };
  load();
  return () => {
    alive = false;
    cleanups.forEach((cleanup) => cleanup());
  };
}

export function renderRadio(container, ctx) {
  return shell(container, ctx, async ({ cleanups }) => {
    const radio = currentRadio();
    if (!radio) return [emptyState('Lance la radio d’un titre depuis son menu.', 'radio')];
    const { seed, tracks } = radio;
    const source = `Radio · ${seed.name}`;
    return [
      hero(container, ctx, { kind: 'Radio', image: seed.cover, title: `Radio de ${seed.name}`, meta: [seed.artists.join(', '), `${tracks.length} titres`], tracks, source, cleanups }),
      trackList(ctx, tracks, source),
    ];
  });
}

export function renderRecent(container, ctx) {
  return shell(container, ctx, async ({ cleanups }) => {
    const seen = new Set();
    const tracks = (await fetchRecent()).map((entry) => entry.track).filter((track) => !seen.has(track.id) && seen.add(track.id));
    const source = 'Contenu récent';
    return [
      hero(container, ctx, { kind: 'Historique', title: 'Contenu récent', meta: [`${tracks.length} titres écoutés récemment`], image: tracks[0]?.cover, tracks, source, cleanups }),
      tracks.length ? trackList(ctx, tracks, source) : emptyState('Aucune écoute récente.'),
    ];
  });
}

// Playlist maison : refaite à l'ouverture quand son délai est passé (un jour pour les Découvertes, une semaine pour les Nouveautés).
export function renderMix(container, ctx, kind) {
  return shell(container, ctx, async ({ body, alive, cleanups, reload }) => {
    let entry = await mixOf(kind);
    const rebuild = async () => {
      const status = h('span', {}, 'Préparation…');
      body.replaceChildren(h('div', { class: 'state-line mix-progress' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), status));
      return buildMix(kind, (text, done = 0, total = 0) => {
        if (alive()) status.textContent = total ? `${text} (${done + 1}/${total})` : `${text}…`;
      });
    };
    if (!isFresh(kind, entry)) entry = await rebuild();
    if (!alive()) return null;
    const source = entry.name;
    const onMore = () => menu(entry.name, [
      { label: 'Refaire maintenant', icon: 'refresh', run: () => rebuild().then(reload, (error) => body.replaceChildren(errorState(error, reload))) },
      sleepItem(),
    ]);
    return [
      hero(container, ctx, { kind: 'Playlist SpotiRust', image: entry.tracks[0]?.cover, title: entry.name, meta: [...countOf(entry.tracks)], tracks: entry.tracks, source, cleanups, onMore }),
      h('p', { class: 'hero-description' }, MIXES[kind].description),
      entry.tracks.length ? trackList(ctx, entry.tracks, source) : emptyState('Rien trouvé cette fois : réessaie plus tard.'),
    ];
  });
}

export function renderRewind(container, ctx) {
  return shell(container, ctx, async ({ body, alive, cleanups, reload }) => {
    const period = await readPeriod();
    const go = (next) => {
      if (isFuture(next)) return;
      writePeriod(next).then(reload);
    };
    const shift = (delta) => {
      const index = period.year * 12 + period.month + delta;
      go({ year: Math.floor(index / 12), month: index % 12 });
    };
    const status = h('span', {}, 'Lecture de tes titres likés…');
    body.replaceChildren(h('div', { class: 'state-line' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), status));
    const { tracks, firstYear } = await rewindTracks(period, (done, total) => {
      if (alive()) status.textContent = `Lecture de tes playlists (${done + 1}/${total})…`;
    });
    if (!alive()) return null;
    const now = new Date();
    const pick = () => {
      const years = [];
      for (let year = now.getFullYear(); year >= Math.min(firstYear, period.year); year--) years.push(year);
      menu('Choisir le mois', years.map((year) => ({
        label: String(year),
        icon: 'clock',
        checked: year === period.year,
        children: MONTHS.map((name, month) => ({ label: name, icon: 'clock', disabled: isFuture({ year, month }), checked: year === period.year && month === period.month, run: () => go({ year, month }) })),
      })));
    };
    const previous = h('button', { class: 'bar-button', 'aria-label': 'Mois précédent', onclick: () => shift(-1) }, icon('back', 20));
    const next = h('button', { class: 'bar-button', 'aria-label': 'Mois suivant', disabled: isFuture({ year: period.month === 11 ? period.year + 1 : period.year, month: (period.month + 1) % 12 }), onclick: () => shift(1) }, icon('chevron', 20));
    const picker = h('button', { class: 'chip rewind-period', onclick: pick }, h('span', {}, periodLabel(period)), icon('down', 14));
    const source = `Rewind Machine · ${periodLabel(period)}`;
    return [
      hero(container, ctx, { kind: 'Playlist', image: tracks.find((track) => track.cover)?.cover, title: 'Rewind Machine', meta: [periodLabel(period), `${tracks.length} titres`], tracks, source, cleanups, tools: [previous, picker, next] }),
      tracks.length ? trackList(ctx, tracks, source) : emptyState('Rien de liké ni ajouté à tes playlists ce mois-là. Essaie un autre mois.', 'clock'),
    ];
  });
}
