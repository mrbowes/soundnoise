// Saves the current loop (audio layers + timing) in IndexedDB so it survives reloads.

const DB = 'soundnoise';
const STORE = 'session';
const KEY = 'current';

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run(mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = () => reject(tx.error);
  });
}

export const loadSession = () => run('readonly', (s) => s.get(KEY)).catch(() => null);
export const saveSession = (data) => run('readwrite', (s) => s.put(data, KEY));
export const clearSession = () => run('readwrite', (s) => s.delete(KEY)).catch(() => {});
