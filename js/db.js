// IndexedDB layer. One database, one place that knows the schema.
//
// Blobs live in their own store so the app can load the whole library's
// metadata at startup without pulling megabytes of PDFs into memory.

const DB_NAME = 'provenance';
const DB_VERSION = 1;

export const STORES = {
  items: 'items',
  collections: 'collections',
  files: 'files',       // metadata only: {id, itemId, name, mime, size, addedAt, chars}
  blobs: 'blobs',       // {id, blob}
  texts: 'texts',       // {fileId, pages:[string], chars, extractedAt}
  fps: 'fps',           // {key: fileId:ngram, n, len, h, c, basis, at}
  checks: 'checks',     // {id, itemId, itemTitle, at, overallPct, compared, flagged, uncited}
  settings: 'settings', // {key, value}
};

let dbPromise = null;

export function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (ev) => {
      const db = req.result;
      const old = ev.oldVersion;
      if (old < 1) {
        db.createObjectStore(STORES.items, { keyPath: 'id' });
        db.createObjectStore(STORES.collections, { keyPath: 'id' });
        const files = db.createObjectStore(STORES.files, { keyPath: 'id' });
        files.createIndex('itemId', 'itemId', { unique: false });
        db.createObjectStore(STORES.blobs, { keyPath: 'id' });
        db.createObjectStore(STORES.texts, { keyPath: 'fileId' });
        db.createObjectStore(STORES.fps, { keyPath: 'key' });
        const checks = db.createObjectStore(STORES.checks, { keyPath: 'id' });
        checks.createIndex('itemId', 'itemId', { unique: false });
        db.createObjectStore(STORES.settings, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('Another Provenance tab is holding the database open. Close it and reload.'));
  });
  return dbPromise;
}

async function run(storeName, mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    let tx;
    try {
      tx = db.transaction(storeName, mode);
    } catch (e) {
      reject(e);
      return;
    }
    const store = tx.objectStore(storeName);
    let out;
    try {
      out = fn(store);
    } catch (e) {
      reject(e);
      return;
    }
    tx.oncomplete = () => resolve(out && out.__req ? out.__req.result : out);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('The database write was aborted.'));
  });
}

const wrap = (req) => ({ __req: req });

export const db = {
  getAll(store) {
    return run(store, 'readonly', (s) => wrap(s.getAll()));
  },
  get(store, key) {
    return run(store, 'readonly', (s) => wrap(s.get(key)));
  },
  getAllBy(store, index, value) {
    return run(store, 'readonly', (s) => wrap(s.index(index).getAll(value)));
  },
  put(store, value) {
    return run(store, 'readwrite', (s) => { s.put(value); return value; });
  },
  putMany(store, values) {
    return run(store, 'readwrite', (s) => { for (const v of values) s.put(v); return values.length; });
  },
  del(store, key) {
    return run(store, 'readwrite', (s) => { s.delete(key); return key; });
  },
  clear(store) {
    return run(store, 'readwrite', (s) => { s.clear(); return true; });
  },
  // Delete an item and everything hanging off it in one transaction.
  async deleteItem(itemId) {
    const files = await db.getAllBy(STORES.files, 'itemId', itemId);
    const dbh = await openDb();
    return new Promise((resolve, reject) => {
      const tx = dbh.transaction([STORES.items, STORES.files, STORES.blobs, STORES.texts, STORES.fps], 'readwrite');
      tx.objectStore(STORES.items).delete(itemId);
      for (const f of files) {
        tx.objectStore(STORES.files).delete(f.id);
        tx.objectStore(STORES.blobs).delete(f.id);
        tx.objectStore(STORES.texts).delete(f.id);
        for (const n of [6, 8, 10, 4, 5, 7, 9, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20]) {
          tx.objectStore(STORES.fps).delete(f.id + ':' + n);
        }
      }
      tx.oncomplete = () => resolve(files.length);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Delete aborted.'));
    });
  },
  async clearAll() {
    const dbh = await openDb();
    const names = Object.values(STORES);
    return new Promise((resolve, reject) => {
      const tx = dbh.transaction(names, 'readwrite');
      for (const n of names) tx.objectStore(n).clear();
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    });
  },
  async estimate() {
    try {
      if (!navigator.storage || !navigator.storage.estimate) return null;
      const e = await navigator.storage.estimate();
      return { usage: e.usage || 0, quota: e.quota || 0 };
    } catch {
      return null;
    }
  },
};
