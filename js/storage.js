// IndexedDB storage, all in the user's browser (nothing is uploaded).
//   session : the current loop (audio layers + timing)
//   samples : the user's sample library (≤10 s mono clips)

const DB = 'soundnoise';
const VERSION = 2;

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('session')) db.createObjectStore('session');
      if (!db.objectStoreNames.contains('samples')) db.createObjectStore('samples', { keyPath: 'id' });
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
