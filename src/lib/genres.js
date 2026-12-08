import { readJson, writeJson, plain } from './prefs.js';
import { deezerGenres } from './deezer.js';

// Styles des artistes, lus sur Deezer (Spotify n'en renvoie plus) et gardés un an : un artiste n'est demandé qu'une fois.
const STORAGE_KEY = 'genres.known';
const KEEP_MS = 365 * 24 * 60 * 60 * 1000;
const MAX_KEPT = 3000;
const SAVE_DELAY_MS = 2000;

// Grandes familles : les genres de Deezer sont déjà traduits dans ces mots pour servir de filtre tels quels.
export const STYLES = [
  { id: 'rap', label: 'Rap', words: ['rap', 'hip hop', 'trap', 'drill', 'grime'] },
  { id: 'pop', label: 'Pop', words: ['pop', 'synthpop', 'electropop', 'hyperpop'] },
  { id: 'rock', label: 'Rock', words: ['rock', 'punk', 'grunge', 'emo', 'shoegaze', 'new wave', 'britpop'] },
  { id: 'electro', label: 'Électro', words: ['electronic', 'electro', 'electronica', 'house', 'techno', 'edm', 'dance', 'dubstep', 'drum and bass', 'trance', 'synthwave', 'hardstyle', 'garage', 'ambient', 'downtempo', 'idm', 'breakbeat', 'phonk', 'eurodance', 'future bass', 'electropop'] },
  { id: 'rnb', label: 'R&B et soul', short: 'R&B', words: ['r&b', 'rnb', 'soul', 'funk', 'disco', 'motown'] },
  { id: 'metal', label: 'Metal', words: ['metal', 'metalcore', 'deathcore', 'djent'] },
  { id: 'chanson', label: 'Chanson', words: ['chanson', 'variété française', 'variete francaise'] },
  { id: 'latin', label: 'Latino', words: ['latin', 'latino', 'reggaeton', 'salsa', 'bachata', 'cumbia', 'flamenco'] },
  { id: 'afro', label: 'Afro', words: ['afrobeats', 'afrobeat', 'afro', 'afropop', 'amapiano', 'zouk'] },
  { id: 'reggae', label: 'Reggae', words: ['reggae', 'dancehall', 'ska', 'dub'] },
  { id: 'jazz', label: 'Jazz et blues', short: 'Jazz', words: ['jazz', 'blues', 'swing', 'bossa nova'] },
  { id: 'folk', label: 'Folk et country', short: 'Folk', words: ['folk', 'country', 'americana', 'bluegrass', 'singer songwriter'] },
  { id: 'classical', label: 'Classique et B.O.', short: 'Classique', words: ['classical', 'orchestral', 'opera', 'baroque', 'soundtrack', 'score'] },
];

let known = new Map();
let saveTimer = null;
const asking = new Map();

const ready = readJson(STORAGE_KEY, {}).then((stored) => {
  const now = Date.now();
  known = new Map(Object.entries(stored ?? {}).filter(([, entry]) => Array.isArray(entry?.genres) && now - entry.at < KEEP_MS));
});

function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => writeJson(STORAGE_KEY, Object.fromEntries([...known].slice(-MAX_KEPT))), SAVE_DELAY_MS);
}

function familiesIn(genres) {
  // Mots entiers seulement : « dub » ne doit pas attraper « dubstep ».
  const padded = genres.map((genre) => ` ${genre.toLowerCase().replaceAll('-', ' ')} `);
  return STYLES.filter((style) => style.words.some((word) => padded.some((genre) => genre.includes(` ${word} `)))).map((style) => style.id);
}

async function ask(name) {
  const genres = await deezerGenres(name);
  known.set(plain(name), { genres, at: Date.now() });
  save();
}

// Familles d'un artiste connu par son nom ; « null » si Deezer n'a pas répondu (il sera redemandé plus tard).
export async function familiesByName(name) {
  await ready;
  const key = plain(name);
  if (!key) return [];
  if (!known.has(key)) {
    if (!asking.has(key)) asking.set(key, ask(name).finally(() => asking.delete(key)));
    try {
      await asking.get(key);
    } catch (error) {
      console.warn(`Styles de ${name} indisponibles`, error);
      return null;
    }
  }
  return familiesIn(known.get(key).genres);
}

export const knownGenres = (name) => known.get(plain(name))?.genres ?? null;

export const knownFamilies = (name) => (known.has(plain(name)) ? familiesIn(known.get(plain(name)).genres) : null);

// Demande les artistes manquants un par un et dit s'il y a du nouveau.
export async function fetchGenres(artistNames, isStale = () => false) {
  await ready;
  let gained = false;
  for (const name of artistNames) {
    if (isStale()) return gained;
    if (known.has(plain(name))) continue;
    if ((await familiesByName(name)) !== null) gained = true;
  }
  return gained;
}

export const stylesOf = (track) => new Set(track.artists.flatMap((name) => knownFamilies(name) ?? []));
export const styleLabel = (id) => STYLES.find((style) => style.id === id)?.label ?? id;
