// Every record carries a string "key". Both stores apply one write() completely or not at all.
// A change per table is { put, del, under }, "under" deletes all keys that begin with it.
// Only bodies know "under", the model keeps all other tables in memory and would not notice.
export const TABLES = ['accounts', 'folders', 'messages', 'bodies', 'drafts', 'ops', 'settings'];
// What belongs to a mailbox and goes with it.
const OWNED = ['folders', 'messages', 'bodies', 'drafts', 'ops'];

// Files of a draft lie in the database as bytes: WebKit loses Blobs that are read from it and written back.
// shortcut: every reading of the drafts takes their files into memory, every saving writes them again. Give files records of their own once many large ones wait at a time.
const BYTES = new WeakMap();
export const fileOf = (bytes, type) => {
  const blob = new Blob([bytes], { type });
  BYTES.set(blob, bytes);
  return blob;
};
const each = (x, f) => {
  const lists = ['files', 'extra'].filter((k) => Array.isArray(x?.[k]));
  return lists.length ? { ...x, ...Object.fromEntries(lists.map((k) => [k, x[k].map(f)])) } : x;
};
const pack = (x) => each(x, (f) => (BYTES.has(f.blob) ? { ...f, blob: { bytes: BYTES.get(f.blob), type: f.blob.type } } : f));
const unpack = (x) => each(x, (f) => (f.blob && !(f.blob instanceof Blob) ? { ...f, blob: fileOf(f.blob.bytes, f.blob.type) } : f));

export function memoryStore() {
  const data = Object.fromEntries(TABLES.map((t) => [t, new Map()]));
  return {
    kind: 'memory',
    all: async (t) => [...data[t].values()].map((x) => structuredClone(x)),
    get: async (t, key) => structuredClone(data[t].get(key)),
    write: async (changes) => {
      const copy = structuredClone(changes);
      for (const [t, { put = [], del = [], under }] of Object.entries(copy)) {
        for (const key of del) data[t].delete(key);
        if (under) for (const key of [...data[t].keys()]) if (key.startsWith(under)) data[t].delete(key);
        for (const x of put) data[t].set(x.key, x);
      }
    },
    change: async (t, key, f) => {
      const next = f(structuredClone(data[t].get(key)));
      if (next) data[t].set(key, structuredClone(next));
      return next;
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
      // Not onerror: it comes first, and the reason is not yet known then.
      tx.onabort = () => no(tx.error || Error('Speichern abgebrochen.'));
    });
  // Another tab may have removed the mailbox a moment ago. Nothing of it comes back, however long the writing was under way.
  // Asked last, because what may carry files has to be the first request.
  const orphaned = (tx, t, list, found = () => {}) => {
    if (!OWNED.includes(t)) return;
    tx.objectStore('accounts').getAllKeys().onsuccess = (e) => {
      const here = new Set(e.target.result);
      for (const x of list) if (!here.has(x.account ?? x.key.split('|')[0])) tx.objectStore(t).delete(x.key), found();
    };
  };
  return {
    kind: 'indexeddb',
    all: async (t) => (await wait(db.transaction(t).objectStore(t).getAll())).map(unpack),
    get: async (t, key) => unpack(await wait(db.transaction(t).objectStore(t).get(key))),
    write: async (changes) => {
      const names = Object.keys(changes);
      if (!names.length) return;
      const tx = db.transaction([...new Set([...names, 'accounts'])], 'readwrite');
      const end = done(tx);
      try {
        // First what may carry files. If WebKit refuses one after another request of the same step went through, the transaction stays open for good and all later ones wait for it.
        for (const [t, { put = [] }] of Object.entries(changes)) for (const x of put) tx.objectStore(t).put(pack(x));
        for (const [t, { put = [], del = [], under }] of Object.entries(changes)) {
          if (under) tx.objectStore(t).delete(IDBKeyRange.bound(under, under + '\uffff'));
          const kept = new Set(put.map((x) => x.key));
          for (const key of del) if (!kept.has(key)) tx.objectStore(t).delete(key);
        }
        for (const [t, { put = [] }] of Object.entries(changes)) if (put.length) orphaned(tx, t, put);
      } catch (e) {
        end.catch(() => {});
        tx.abort();
        throw e;
      }
      await end;
    },
    // Looks and writes in one transaction, so no other tab gets in between. When f returns nothing, nothing is touched.
    change: async (t, key, f) => {
      const tx = db.transaction([...new Set([t, 'accounts'])], 'readwrite');
      const end = done(tx);
      const s = tx.objectStore(t);
      let next;
      s.get(key).onsuccess = (e) => {
        next = f(unpack(e.target.result));
        if (!next) return;
        s.put(pack(next));
        orphaned(tx, t, [next], () => (next = undefined));
      };
      await end;
      return next;
    },
    clear: async () => {
      const tx = db.transaction(TABLES, 'readwrite');
      for (const t of TABLES) tx.objectStore(t).clear();
      await done(tx);
    },
  };
}
