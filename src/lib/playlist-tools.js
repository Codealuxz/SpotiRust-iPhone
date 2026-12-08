import { fetchPlaylistTracks, fetchPlaylistAvailability, searchPlayable, addToPlaylist, removeFromPlaylist, replacePlaylist } from './spotify.js';
import { fetchGenres, stylesOf, STYLES } from './genres.js';
import { readJson, writeJson } from './prefs.js';

// Outils de playlist repris du bureau : versions gardées avant chaque modification, export CSV, import de liens,
// description générée et réparation des titres indisponibles.
const VERSIONS_KEPT = 10;
// Une série de modifications rapprochées ne garde que l'état d'avant la première.
const SNAPSHOT_GAP_MS = 10 * 60 * 1000;
const DESCRIPTION_MAX = 300;
const GENRE_ARTISTS = 12;
const STYLE_SHARE = 0.15;
const DECADE_SHARE = 0.5;
const NAMED_ARTISTS = 3;
const UNAVAILABLE_MAX = 50;
const DATE_FORMAT = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const URI_PATTERN = /^spotify:(track|episode):[0-9A-Za-z]{22}$/;
const TRACK_URI_PATTERN = /spotify:track:([0-9A-Za-z]{22})/g;
const TRACK_LINK_PATTERN = /open\.spotify\.com\/(?:intl-[a-z]{2}\/)?track\/([0-9A-Za-z]{22})/g;

const storeKey = (id) => `playlist.versions.${id}`;
const lastTaken = new Map();

export async function readVersions(id) {
  const stored = await readJson(storeKey(id), []);
  return Array.isArray(stored) ? stored.filter((version) => Array.isArray(version?.uris) && Number.isFinite(version.at)) : [];
}

async function saveVersion(id, version) {
  const versions = await readVersions(id);
  const last = versions[0];
  if (last && last.uris.length === version.uris.length && last.uris.every((uri, index) => uri === version.uris[index])) return;
  await writeJson(storeKey(id), [version, ...versions].slice(0, VERSIONS_KEPT));
}

// Appelée juste avant une modification ; un échec de lecture n'empêche jamais la modification.
export async function snapshotBefore(playlist) {
  const now = Date.now();
  if (now - (lastTaken.get(playlist.id) ?? 0) < SNAPSHOT_GAP_MS) return;
  lastTaken.set(playlist.id, now);
  try {
    const tracks = await fetchPlaylistTracks(playlist.id);
    await saveVersion(playlist.id, { at: now, name: playlist.name ?? '', uris: tracks.map((track) => track.uri) });
  } catch (error) {
    lastTaken.delete(playlist.id);
    console.warn('Versions : sauvegarde de la playlist impossible', error);
  }
}

export async function restoreVersion(playlist, version) {
  lastTaken.delete(playlist.id);
  // L'état actuel est gardé d'abord : une restauration se défait comme le reste.
  await snapshotBefore(playlist);
  await replacePlaylist(playlist.id, version.uris.filter((uri) => URI_PATTERN.test(uri)));
  lastTaken.set(playlist.id, Date.now());
}

export const versionLabel = (version) => `${DATE_FORMAT.format(new Date(version.at))} · ${version.uris.length} titres`;

export async function addTracks(playlist, uris) {
  await snapshotBefore(playlist);
  await addToPlaylist(playlist.id, uris);
}

export async function removeTracks(playlist, uris) {
  await snapshotBefore(playlist);
  await removeFromPlaylist(playlist.id, uris);
}

// Une cellule qui commence par = + - @ serait lue comme une formule par un tableur.
function cell(value) {
  const text = String(value ?? '');
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\n;]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

const duration = (ms) => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}`;

export async function playlistCsv(playlist) {
  const tracks = await fetchPlaylistTracks(playlist.id);
  const rows = [['Titre', 'Artistes', 'Album', 'Sortie', 'Durée', 'Ajouté le', 'URI Spotify']];
  for (const track of tracks) rows.push([track.name, track.artists.join(', '), track.album, track.released, duration(track.durationMs), track.addedAt?.slice(0, 10), track.uri]);
  // Le BOM fait ouvrir les accents correctement par Excel.
  return { content: `﻿${rows.map((row) => row.map(cell).join(',')).join('\r\n')}\r\n`, count: tracks.length };
}

// Titres d'un texte (export CSV, liste de liens ou d'URI Spotify), dans l'ordre, sans doublon.
export function tracksInText(text) {
  const found = [];
  for (const pattern of [TRACK_URI_PATTERN, TRACK_LINK_PATTERN]) {
    for (const match of String(text).matchAll(pattern)) found.push({ index: match.index, uri: `spotify:track:${match[1]}` });
  }
  return [...new Set(found.sort((a, b) => a.index - b.index).map((entry) => entry.uri))];
}

// Ajoute à la fin de la playlist les titres qu'elle n'a pas encore ; l'état d'avant est gardé comme version.
export async function importTracks(playlist, uris) {
  const present = new Set((await fetchPlaylistTracks(playlist.id)).map((track) => track.uri));
  const missing = uris.filter((uri) => !present.has(uri));
  if (missing.length) await addTracks(playlist, missing);
  return { added: missing.length, skipped: uris.length - missing.length };
}

function countBy(items, keysOf) {
  const counts = new Map();
  for (const item of items) for (const key of keysOf(item)) counts.set(key, (counts.get(key) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1]);
}

const joinFrench = (words) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} et ${words.at(-1)}`);

function formatLength(ms) {
  const minutes = Math.round(ms / 60_000);
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours} h ${String(minutes % 60).padStart(2, '0')} min` : `${minutes} min`;
}

function eraOf(tracks) {
  const years = tracks.map((track) => Number.parseInt(track.released?.slice(0, 4), 10)).filter((year) => year > 1900).sort((a, b) => a - b);
  if (!years.length) return null;
  const [[decade, count]] = countBy(years, (year) => [Math.floor(year / 10) * 10]);
  if (count / years.length >= DECADE_SHARE) return `surtout des années ${decade}`;
  const from = years[Math.floor(years.length * 0.1)];
  const to = years[Math.ceil(years.length * 0.9) - 1];
  return from === to ? `sortis en ${from}` : `sortis de ${from} à ${to}`;
}

export async function describePlaylist(playlist, isStale = () => false) {
  const tracks = await fetchPlaylistTracks(playlist.id);
  if (!tracks.length) return null;
  const ranking = countBy(tracks, (track) => track.artists);
  await fetchGenres(ranking.slice(0, GENRE_ARTISTS).map(([name]) => name), isStale).catch((error) => console.warn('Description : styles indisponibles', error));
  const labels = new Map(STYLES.map((style) => [style.id, style.short ?? style.label]));
  const styles = countBy(tracks, (track) => stylesOf(track)).filter(([, count]) => count / tracks.length >= STYLE_SHARE).slice(0, 2).map(([id]) => labels.get(id));
  const era = eraOf(tracks);
  const opening = [styles.length ? joinFrench(styles) : null, era].filter(Boolean).join(', ');
  const names = ranking.slice(0, NAMED_ARTISTS).map(([name]) => name);
  const sentences = [
    opening ? `${opening.charAt(0).toUpperCase()}${opening.slice(1)}.` : null,
    `${tracks.length} titre${tracks.length > 1 ? 's' : ''}, ${formatLength(tracks.reduce((sum, track) => sum + track.durationMs, 0))}.`,
    names.length ? `Avec ${joinFrench(names)}${ranking.length > names.length ? ' et d’autres' : ''}.` : null,
  ];
  return sentences.filter(Boolean).join(' ').slice(0, DESCRIPTION_MAX);
}

// Comparaison souple : accents, casse et mentions entre parenthèses ou après un tiret ignorés.
function loose(text) {
  return (text ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, '').replace(/\s+-\s+.*$/, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export async function unavailableTracks(playlist) {
  return (await fetchPlaylistAvailability(playlist.id)).filter((entry) => !entry.playable).slice(0, UNAVAILABLE_MAX);
}

export async function playableVersion(track) {
  const artist = track.artists[0];
  if (!track.name || !artist) return null;
  const name = loose(track.name);
  const artistName = loose(artist);
  return (await searchPlayable(`track:${track.name} artist:${artist}`))
    .find((candidate) => candidate.uri !== track.uri && loose(candidate.name) === name && candidate.artists.some((entry) => loose(entry) === artistName)) ?? null;
}

// La nouvelle version prend la place de l'ancienne : ajoutée juste devant elle, puis l'ancienne est retirée.
export async function replaceTrack(playlist, { track, position }, replacement) {
  await snapshotBefore(playlist);
  await addToPlaylist(playlist.id, [replacement.uri], position);
  await removeFromPlaylist(playlist.id, [track.uri]);
}
