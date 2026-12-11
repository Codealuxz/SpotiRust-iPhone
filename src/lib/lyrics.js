import { CapacitorHttp } from '@capacitor/core';
import { ApiError } from './api-error.js';

// Même ordre que le bureau (app/src/lyrics.rs) : LRCLIB, NetEase pour la synchro, puis le texte seul (LRCLIB, lyrics.ovh).
const LRCLIB_GET = 'https://lrclib.net/api/get';
const LRCLIB_SEARCH = 'https://lrclib.net/api/search';
const NETEASE_SEARCH = 'https://music.163.com/api/search/get';
const NETEASE_LYRIC = 'https://music.163.com/api/song/lyric/v1';
const OVH = 'https://api.lyrics.ovh/v1/';
const NETEASE_CREDITS = ['作词', '作曲', '编曲', '制作人', '混音', '母带', '录音', '和声'];
const NETEASE_RESULTS = '8';
const USER_AGENT = 'SpotiRust Mobile';
const SLOW_SOURCE_TIMEOUT_MS = 8000;
// Écart de durée toléré pour retenir une autre version : au-delà, ses horodatages tomberaient faux.
const DURATION_TOLERANCE = 3;
const LOOSE_TOLERANCE = 5;
const TEXT_LIMIT = 300;
const LYRICS_LIMIT = 100_000;
const LINE_LIMIT = 600;
const CACHE_LIMIT = 40;
const TIMESTAMP = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
const WORD_STAMP = /<(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?>/;
const WORD_STAMPS = new RegExp(WORD_STAMP.source, 'g');
const WORD_PADDING = 2;
const SECONDS_PER_WEIGHT = 0.085;
const MIN_LINE_SECONDS = 1.2;
const LINE_FILL = 0.92;
const LAST_LINE_SECONDS = 4;

const cache = new Map();
const pending = new Map();

const clean = (text) => String(text ?? '').replace(/\p{Cc}/gu, '').trim().slice(0, TEXT_LIMIT);
const keep = (text) => (typeof text === 'string' && text.trim() && text.length <= LYRICS_LIMIT ? text : null);
const hasText = (entry) => Boolean(entry && (entry.syncedLyrics || entry.plainLyrics || entry.instrumental));

// « Song (feat. X) - Remastered 2011 » devient « song », comme simplified() côté bureau.
export function simplified(title) {
  let out = '';
  let depth = 0;
  for (const c of String(title ?? '')) {
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth = Math.max(0, depth - 1);
    else if (depth === 0) out += c;
  }
  const lowered = out.split(' - ')[0].toLowerCase();
  const cuts = [' feat.', ' feat ', ' ft.', ' ft '].map((mark) => lowered.indexOf(mark)).filter((at) => at >= 0);
  return lowered.slice(0, cuts.length ? Math.min(...cuts) : lowered.length).split(/\s+/).filter(Boolean).join(' ');
}

async function fetchJson(url, params, timeoutMs) {
  const request = CapacitorHttp.get({ url, params, headers: { 'User-Agent': USER_AGENT } });
  let timer;
  const limit = timeoutMs ? new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('délai dépassé')), timeoutMs); }) : null;
  try {
    const res = await (limit ? Promise.race([request, limit]) : request);
    if (res.status === 404) return null;
    if (res.status < 200 || res.status >= 300) throw new ApiError({ service: 'Paroles', action: 'recherche des paroles', path: new URL(url).pathname, status: res.status });
    return typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
  } finally {
    clearTimeout(timer);
  }
}

function pick(candidates, wanted, duration, tolerance) {
  const matching = (Array.isArray(candidates) ? candidates : [])
    .filter((entry) => hasText(entry) && simplified(entry.trackName) === wanted && Math.abs((entry.duration ?? 0) - duration) <= tolerance);
  return matching.find((entry) => entry.syncedLyrics) ?? matching[0] ?? null;
}

async function fromLrclib(track, artist, album, duration) {
  const exact = await fetchJson(LRCLIB_GET, { track_name: track, artist_name: artist, album_name: album, duration: String(Math.round(duration)) });
  if (hasText(exact)) return exact;
  // La recherche est approximative : sans le même titre et une durée proche, ce seraient les paroles d'une autre version.
  const wanted = simplified(track);
  const named = await fetchJson(LRCLIB_SEARCH, { track_name: track, artist_name: artist });
  const found = pick(named, wanted, duration, DURATION_TOLERANCE);
  if (found || !wanted) return found;
  const loose = pick(await fetchJson(LRCLIB_SEARCH, { track_name: wanted, artist_name: artist }), wanted, duration, LOOSE_TOLERANCE);
  if (loose) return loose;
  return pick(await fetchJson(LRCLIB_SEARCH, { q: `${artist} ${wanted}` }), wanted, duration, LOOSE_TOLERANCE);
}

async function plainFromLrclib(track, artist) {
  const wanted = simplified(track);
  if (!wanted) return null;
  const found = await fetchJson(LRCLIB_SEARCH, { q: `${artist} ${wanted}` });
  const entry = (Array.isArray(found) ? found : []).find((item) => keep(item.plainLyrics) && simplified(item.trackName) === wanted);
  return entry ? { synced: null, plain: entry.plainLyrics, source: 'LRCLIB' } : null;
}

const pad = (value) => String(value).padStart(2, '0');
const stamp = (ms) => `${pad(Math.floor(ms / 60000))}:${pad(Math.floor(ms / 1000) % 60)}.${pad(Math.floor((ms % 1000) / 10))}`;
const isCredit = (text) => NETEASE_CREDITS.some((mark) => text.includes(mark));

// Paroles mot par mot de NetEase (« [début,durée](début,durée,0)mot… ») traduites en LRC enrichi.
function wordsToLrc(yrc) {
  let out = '';
  for (const line of yrc.split('\n')) {
    const head = /^\[(\d+),[^\]]*\](.*)$/.exec(line);
    if (!head) continue;
    let text = '';
    for (const piece of head[2].split('(').slice(1)) {
      const [timing, word] = piece.split(')');
      const at = Number.parseInt(timing.split(',')[0], 10);
      if (Number.isFinite(at) && word !== undefined) text += `<${stamp(at)}>${word}`;
    }
    if (text && !isCredit(text)) out += `[${stamp(Number(head[1]))}]${text.trimEnd()}\n`;
  }
  return out;
}

// API non documentée : une réponse inattendue compte comme « rien trouvé ».
async function fromNetease(track, artist, duration, wordsOnly) {
  const wanted = simplified(track);
  if (!wanted) return null;
  const search = await fetchJson(NETEASE_SEARCH, { type: '1', limit: NETEASE_RESULTS, s: `${artist} ${wanted}` }, SLOW_SOURCE_TIMEOUT_MS);
  const lowered = artist.toLowerCase();
  for (const song of search?.result?.songs ?? []) {
    const sameArtist = (song.artists ?? []).some((a) => String(a.name ?? '').toLowerCase() === lowered);
    if (simplified(song.name) !== wanted || !sameArtist || Math.abs((song.duration ?? 0) / 1000 - duration) > DURATION_TOLERANCE) continue;
    const reply = await fetchJson(NETEASE_LYRIC, { id: String(song.id), lv: '1', yv: '1' }, SLOW_SOURCE_TIMEOUT_MS);
    const byWord = reply?.yrc?.lyric ? wordsToLrc(reply.yrc.lyric) : '';
    const byLine = wordsOnly || !reply?.lrc?.lyric ? '' : reply.lrc.lyric.split('\n').filter((l) => !isCredit(l)).join('\n');
    const synced = keep(byWord || byLine);
    if (synced?.includes('[')) return { synced, plain: null, source: 'NetEase' };
  }
  return null;
}

async function fromOvh(track, artist) {
  const reply = await fetchJson(`${OVH}${encodeURIComponent(artist)}/${encodeURIComponent(track)}`, undefined, SLOW_SOURCE_TIMEOUT_MS);
  const lines = String(reply?.lyrics ?? '').replaceAll('\r\n', '\n').split('\n');
  if (lines[0]?.startsWith('Paroles de la chanson')) lines.shift();
  const plain = keep(lines.join('\n').trim());
  return plain ? { synced: null, plain, source: 'lyrics.ovh' } : null;
}

const fromEntry = (entry) => ({ synced: keep(entry.syncedLyrics), plain: keep(entry.plainLyrics), instrumental: Boolean(entry.instrumental), source: 'LRCLIB' });

// Une banque en panne ne bloque pas les suivantes ; seule une panne de LRCLIB empêche de conclure « pas de paroles ».
async function find(track, artist, album, duration) {
  let failure = null;
  const attempt = async (source, run) => {
    try {
      return await run();
    } catch (error) {
      console.warn(`Paroles : ${source} en échec`, error);
      if (source === 'LRCLIB') failure ??= error;
      return null;
    }
  };
  const entry = await attempt('LRCLIB', () => fromLrclib(track, artist, album, duration));
  if (entry?.instrumental) return fromEntry(entry);
  if (entry?.syncedLyrics) {
    // Synchro par ligne seulement : NetEase a peut-être le mot par mot, qui suit mieux le chant.
    if (!entry.syncedLyrics.includes('<')) {
      const words = await attempt('NetEase', () => fromNetease(track, artist, duration, true));
      if (words) return words;
    }
    return fromEntry(entry);
  }
  const netease = await attempt('NetEase', () => fromNetease(track, artist, duration, false));
  if (netease) return netease;
  if (entry) return fromEntry(entry);
  const plain = await attempt('LRCLIB', () => plainFromLrclib(track, artist));
  if (plain) return plain;
  const title = simplified(track) || track;
  const ovh = await attempt('lyrics.ovh', () => fromOvh(title, artist));
  if (ovh) return ovh;
  if (failure) throw new Error('Paroles indisponibles pour le moment.');
  return null;
}

const toSeconds = (minutes, seconds, fraction = '0') => Number(minutes) * 60 + Number(seconds) + Number(`0.${fraction}`);

function spread(words, from, to) {
  const weights = words.map((word) => word.length + WORD_PADDING);
  const total = weights.reduce((sum, weight) => sum + weight, 0) || 1;
  let before = 0;
  return words.map((word, index) => {
    const time = from + ((to - from) * before) / total;
    before += weights[index];
    return { text: word, time, end: from + ((to - from) * before) / total };
  });
}

// Sans horodatage par mot, le rythme des mots est estimé à partir de leur longueur.
function timedWords(line, nextTime) {
  const gap = Math.max(nextTime - line.time, 0);
  const pieces = line.body.split(WORD_STAMPS);
  if (pieces.length === 1) {
    const words = line.text.split(' ').filter(Boolean);
    const weight = words.reduce((sum, word) => sum + word.length + WORD_PADDING, 0);
    const sung = Math.min(gap * LINE_FILL, Math.max(MIN_LINE_SECONDS, weight * SECONDS_PER_WEIGHT));
    return spread(words, line.time, line.time + sung);
  }
  const passages = [{ time: line.time, words: pieces[0].split(/\s+/).filter(Boolean) }];
  for (let i = 1; i < pieces.length; i += 4) {
    passages.push({ time: toSeconds(pieces[i], pieces[i + 1], pieces[i + 2]) + line.shift, words: pieces[i + 3].split(/\s+/).filter(Boolean) });
  }
  return passages.flatMap((passage, i) => spread(passage.words, passage.time, passages[i + 1]?.time ?? nextTime));
}

// Une ligne peut porter plusieurs horodatages (refrain répété) : elle est dupliquée à chacun, puis tout est trié.
// Ses horodatages par mot valent pour la première occurrence : les suivantes les décalent d'autant.
export function parseSynced(text) {
  const lines = [];
  for (const raw of text.split('\n')) {
    const stamps = [...raw.matchAll(TIMESTAMP)];
    if (!stamps.length) continue;
    const body = raw.replace(TIMESTAMP, '').trim().slice(0, TEXT_LIMIT);
    const words = body.replace(WORD_STAMPS, ' ').replace(/\s+/g, ' ').trim();
    const first = toSeconds(stamps[0][1], stamps[0][2], stamps[0][3]);
    for (const [, minutes, seconds, fraction = '0'] of stamps) {
      const time = toSeconds(minutes, seconds, fraction);
      lines.push({ time, shift: time - first, text: words, body });
    }
  }
  const sorted = lines.sort((a, b) => a.time - b.time).slice(0, LINE_LIMIT);
  sorted.forEach((line, i) => { line.words = timedWords(line, sorted[i + 1]?.time ?? line.time + LAST_LINE_SECONDS); });
  return sorted;
}

function interpret(found) {
  if (!found) return null;
  const synced = found.synced ? parseSynced(found.synced) : [];
  return {
    synced: synced.length ? synced : null,
    plain: synced.length ? null : found.plain,
    instrumental: Boolean(found.instrumental) && !synced.length && !found.plain,
    source: found.source,
  };
}

function remember(key, value) {
  cache.delete(key);
  cache.set(key, value);
  if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value);
}

// durationS : durée de l'enregistrement réellement joué, sinon celle de Spotify.
export function fetchLyrics(track, durationS = track.durationMs / 1000) {
  const duration = Math.round(durationS);
  const key = `${track.id}|${duration}`;
  if (cache.has(key)) return Promise.resolve(cache.get(key));
  if (!pending.has(key)) {
    const job = find(clean(track.name), clean(track.artists[0]), clean(track.album), duration)
      .then((found) => {
        const result = interpret(found);
        remember(key, result);
        return result;
      })
      .finally(() => pending.delete(key));
    pending.set(key, job);
  }
  return pending.get(key);
}

// Index de la dernière ligne commencée (recherche dichotomique, les lignes sont triées).
export function activeIndex(lines, seconds) {
  let low = 0;
  let high = lines.length - 1;
  let found = -1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (lines[middle].time <= seconds) {
      found = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return found;
}
