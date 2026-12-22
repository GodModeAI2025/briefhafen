// Every record carries a string "key". Both stores apply one write() completely or not at all.
export const TABLES = ['accounts', 'folders', 'messages', 'bodies', 'drafts', 'ops', 'settings'];

export function memoryStore() {
  const data = Object.fromEntries(TABLES.map((t) => [t, new Map()]));
  return {
    kind: 'memory',
    all: async (t) => [...data[t].values()].map((x) => structuredClone(x)),
    get: async (t, key) => structuredClone(data[t].get(key)),
    write: async (changes) => {
      const copy = structuredClone(changes);
      for (const [t, { put = [], del = [] }] of Object.entries(copy)) {
        for (const key of del) data[t].delete(key);
        for (const x of put) data[t].set(x.key, x);
      }
    },
    clear: async () => TABLES.forEach((t) => data[t].clear()),
  };
}

const wait = (r) =>
  new Promise((ok, no) => {
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error);
  });

export async function browserStore(name = 'briefhafen') {
  const open = indexedDB.open(name, 1);
  open.onupgradeneeded = () => {
    for (const t of TABLES) if (!open.result.objectStoreNames.contains(t)) open.result.createObjectStore(t, { keyPath: 'key' });
  };
  const db = await new Promise((ok, no) => {
    open.onsuccess = () => ok(open.result);
    open.onerror = () => no(open.error);
    open.onblocked = () => no(Error('Ein anderer Tab hält den Speicher noch in einer alten Fassung offen.'));
  });
  db.onversionchange = () => db.close();
  const done = (tx) =>
    new Promise((ok, no) => {
      tx.oncomplete = () => ok();
      tx.onerror = tx.onabort = () => no(tx.error || Error('Speichern abgebrochen.'));
    });
  return {
    kind: 'indexeddb',
    all: (t) => wait(db.transaction(t).objectStore(t).getAll()),
    get: (t, key) => wait(db.transaction(t).objectStore(t).get(key)),
    write: async (changes) => {
      const names = Object.keys(changes);
      if (!names.length) return;
      const tx = db.transaction(names, 'readwrite');
      const end = done(tx);
      try {
        for (const [t, { put = [], del = [] }] of Object.entries(changes)) {
          const s = tx.objectStore(t);
          for (const key of del) s.delete(key);
          for (const x of put) s.put(x);
        }
      } catch (e) {
        end.catch(() => {});
        tx.abort();
        throw e;
      }
      await end;
    },
    clear: async () => {
      const tx = db.transaction(TABLES, 'readwrite');
      for (const t of TABLES) tx.objectStore(t).clear();
      await done(tx);
    },
  };
}
