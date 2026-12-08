const DB_NAME = 'spotirust-cache';
const DB_VERSION = 1;
const LRU_INDEX = 'lru';
const MB = 1024 * 1024;
const KINDS = ['api', 'audio'];
const KEY_PATHS = { api: 'key', audio: 'id' };
const LIMITS = { api: 96 * MB, audio: 400 * MB };
// Une réponse plus grosse ne vaut pas la place qu'elle prendrait (même seuil que le bureau).
const API_ENTRY_MAX = 4 * MB;
// On descend un peu sous le plafond pour ne pas évincer à chaque écriture.
const EVICT_TARGET = 0.9;
// Quota du système atteint : on libère la moitié de ce que le type occupe avant de réessayer.
const QUOTA_SHRINK = 0.5;
const PREFIX_END = '￿';

let dbPromise = null;
const sizes = { api: null, audio: null };
const inflight = new Map();

function settle(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function openDb() {
  dbPromise ??= new Promise((resolve) => {
    if (!globalThis.indexedDB) {
      console.warn('Cache disque indisponible : IndexedDB absent, lecture sans cache');
      resolve(null);
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      for (const kind of KINDS) {
        request.result.createObjectStore(kind, { keyPath: KEY_PATHS[kind] }).createIndex(LRU_INDEX, ['at', 'size']);
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      db.onclose = () => { dbPromise = null; };
      resolve(db);
    };
    request.onerror = () => {
      console.warn('Cache disque indisponible, lecture sans cache', request.error);
      resolve(null);
    };
  });
  return dbPromise;
}

// WebKit coupe parfois la connexion quand l'app passe en arrière-plan : on rouvre une fois.
async function transaction(kind, mode) {
  for (let attempt = 0; ; attempt++) {
    const db = await openDb();
    if (!db) return null;
    try {
      return db.transaction(kind, mode);
    } catch (error) {
      if (error.name !== 'InvalidStateError' || attempt > 0) throw error;
      dbPromise = null;
    }
  }
}

// `work` reçoit le store ; s'il renvoie une fonction, elle donne le résultat une fois la transaction validée.
async function withStore(kind, mode, work) {
  const tx = await transaction(kind, mode);
  if (!tx) return undefined;
  const outcome = work(tx.objectStore(kind));
  await new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new DOMException('Transaction annulée', 'AbortError'));
  });
  if (outcome instanceof IDBRequest) return outcome.result;
  return typeof outcome === 'function' ? outcome() : outcome;
}

function walk(request, step) {
  request.onsuccess = () => {
    const cursor = request.result;
    if (cursor && step(cursor) !== false) cursor.continue();
  };
}

// Index des tailles tenu en mémoire, rempli une fois par un parcours de clés sans charger les contenus.
function sizesOf(kind) {
  sizes[kind] ??= withStore(kind, 'readonly', (store) => {
    const map = new Map();
    walk(store.index(LRU_INDEX).openKeyCursor(), (cursor) => { map.set(cursor.primaryKey, cursor.key[1]); });
    return () => map;
  }).catch((error) => {
    sizes[kind] = null;
    throw error;
  });
  return sizes[kind];
}

const totalOf = (map) => [...map.values()].reduce((sum, size) => sum + size, 0);

async function evict(kind, maxBytes) {
  const map = await sizesOf(kind);
  if (!map) return;
  let total = totalOf(map);
  if (total <= maxBytes) return;
  const removed = await withStore(kind, 'readwrite', (store) => {
    const keys = [];
    walk(store.index(LRU_INDEX).openKeyCursor(), (cursor) => {
      if (total <= maxBytes) return false;
      store.delete(cursor.primaryKey);
      keys.push(cursor.primaryKey);
      total -= cursor.key[1];
    });
    return () => keys;
  });
  for (const key of removed ?? []) map.delete(key);
}

async function write(kind, record) {
  const map = await sizesOf(kind);
  if (!map) return;
  const key = record[KEY_PATHS[kind]];
  if (record.size > LIMITS[kind]) return;
  if (totalOf(map) - (map.get(key) ?? 0) + record.size > LIMITS[kind]) {
    await evict(kind, LIMITS[kind] * EVICT_TARGET - record.size);
  }
  try {
    await withStore(kind, 'readwrite', (store) => store.put(record));
  } catch (error) {
    if (error?.name !== 'QuotaExceededError') throw error;
    await evict(kind, totalOf(map) * QUOTA_SHRINK);
    try {
      await withStore(kind, 'readwrite', (store) => store.put(record));
    } catch (retryError) {
      console.warn(`Cache disque plein, entrée ${kind} non gardée`, retryError);
      return;
    }
  }
  map.set(key, record.size);
}

async function read(kind, key) {
  try {
    return await withStore(kind, 'readonly', (store) => store.get(key));
  } catch (error) {
    console.warn(`Lecture du cache ${kind} impossible`, error);
    return undefined;
  }
}

const warnWrite = (kind) => (error) => console.warn(`Écriture du cache ${kind} impossible`, error);

function load(key, loader) {
  if (inflight.has(key)) return inflight.get(key);
  const job = (async () => {
    const value = await loader();
    const text = JSON.stringify(value);
    if (text !== undefined && text.length <= API_ENTRY_MAX) {
      write('api', { key, value: text, at: Date.now(), size: text.length, stale: false }).catch(warnWrite('api'));
    }
    return { value, text };
  })().finally(() => inflight.delete(key));
  inflight.set(key, job);
  return job;
}

// Stale-while-revalidate : une copie connue est rendue tout de suite, et rafraîchie en arrière-plan si elle a vieilli.
// Une copie invalidée (après une écriture) attend le réseau. Sans réseau, toute copie vaut mieux que rien.
export async function cachedApi(key, ttlMs, loader, { onFresh, revalidate = true } = {}) {
  const entry = await read('api', key);
  if (!entry) return (await load(key, loader)).value;
  const value = JSON.parse(entry.value);
  if (entry.stale) {
    try {
      return (await load(key, loader)).value;
    } catch (error) {
      console.warn(`Spotify injoignable, copie locale de ${key}`, error);
      return value;
    }
  }
  if (revalidate && Date.now() - entry.at >= ttlMs) {
    load(key, loader)
      .then(({ value: fresh, text }) => { if (text !== entry.value) onFresh?.(fresh); })
      .catch((error) => console.warn(`Rafraîchissement de ${key} impossible, copie locale gardée`, error));
  }
  return value;
}

export async function invalidateApi(prefix) {
  await withStore('api', 'readwrite', (store) => {
    walk(store.openCursor(IDBKeyRange.bound(prefix, prefix + PREFIX_END)), (cursor) => {
      cursor.update({ ...cursor.value, stale: true });
    });
  });
}

export async function getAudio(id) {
  const record = await read('audio', id);
  if (!record) return null;
  write('audio', { ...record, at: Date.now() }).catch(warnWrite('audio'));
  return record.blob;
}

export async function putAudio(id, blob) {
  await write('audio', { id, blob, size: blob.size, at: Date.now() });
}

export async function setAudioLimit(bytes) {
  LIMITS.audio = bytes;
  await evict('audio', bytes);
}

export async function cacheUsage() {
  const [api, audio] = await Promise.all(KINDS.map((kind) => sizesOf(kind)));
  return { apiBytes: api ? totalOf(api) : 0, audioBytes: audio ? totalOf(audio) : 0 };
}

export async function clearCache(kind) {
  for (const target of kind ? [kind] : KINDS) {
    await withStore(target, 'readwrite', (store) => store.clear());
    sizes[target] = null;
  }
}
