// IndexedDB storage, all in the user's browser (nothing is uploaded).
//   session   : the single loop (base edition / before songs existed; migrated into a song)
//   samples   : the user's sample library (≤10 s mono clips)
//   songs     : song list: name, tempo, part order, arrangement
//   parts     : each part's settings + drum/synth patterns (small, saved often)
//   partAudio : each part's recorded loop audio (large, saved when the loop changes)

const DB = 'soundnoise';
const VERSION = 3;

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('session')) db.createObjectStore('session');
      if (!db.objectStoreNames.contains('samples')) db.createObjectStore('samples', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('songs')) db.createObjectStore('songs', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('parts')) db.createObjectStore('parts', { keyPath: 'id' }).createIndex('songId', 'songId');
      if (!db.objectStoreNames.contains('partAudio')) db.createObjectStore('partAudio');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run(store, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const req = fn(tx.objectStore(store));
    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = () => reject(tx.error);
  });
}

export const loadSession = () => run('session', 'readonly', (s) => s.get('current')).catch(() => null);
export const saveSession = (data) => run('session', 'readwrite', (s) => s.put(data, 'current'));
export const clearSession = () => run('session', 'readwrite', (s) => s.delete('current')).catch(() => {});

export const loadSamples = () => run('samples', 'readonly', (s) => s.getAll()).catch(() => []);
export const saveSample = (item) => run('samples', 'readwrite', (s) => s.put(item));
export const deleteSample = (id) => run('samples', 'readwrite', (s) => s.delete(id)).catch(() => {});

export const loadSongs = () => run('songs', 'readonly', (s) => s.getAll()).catch(() => []);
export const saveSong = (song) => run('songs', 'readwrite', (s) => s.put(song));
export const deleteSong = (id) => run('songs', 'readwrite', (s) => s.delete(id)).catch(() => {});

export const loadParts = (songId) => run('parts', 'readonly', (s) => s.index('songId').getAll(songId)).catch(() => []);
export const savePart = (part) => run('parts', 'readwrite', (s) => s.put(part));
export const deletePart = (id) => run('parts', 'readwrite', (s) => s.delete(id)).catch(() => {});

export const loadPartAudio = (id) => run('partAudio', 'readonly', (s) => s.get(id)).catch(() => null);
export const savePartAudio = (id, session) => run('partAudio', 'readwrite', (s) => (session ? s.put(session, id) : s.delete(id)));
export const deletePartAudio = (id) => run('partAudio', 'readwrite', (s) => s.delete(id)).catch(() => {});
