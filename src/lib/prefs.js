import { Preferences } from '@capacitor/preferences';

export async function readJson(key, fallback = null) {
  const { value } = await Preferences.get({ key });
  if (!value) return fallback;
  try {
    return JSON.parse(value);
  } catch (error) {
    console.warn(`Donnée ${key} illisible`, error);
    return fallback;
  }
}

export function writeJson(key, value) {
  const job = value === null ? Preferences.remove({ key }) : Preferences.set({ key, value: JSON.stringify(value) });
  return job.catch((error) => console.warn(`Donnée ${key} non enregistrée`, error));
}

export function shuffled(items) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

// Lettres et chiffres sans accents ni casse : « AC/DC » et « ACDC » désignent le même artiste.
export const plain = (text) => String(text ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
