import { connectStore } from './upgrade.js';
import { plain } from './protection.js';

// Every record carries a string "key". Both stores apply one write() completely or not at all.
// A change per table is { put, del, under }, "under" deletes all keys that begin with it.
// Only bodies know "under", the model keeps all other tables in memory and would not notice.
// What the second row holds came with version 0.2. Changes that wait for one of those areas are jobs, those of the mail are ops.
export const TABLES = ['accounts', 'folders', 'messages', 'bodies', 'drafts', 'ops', 'settings',
  'calendars', 'events', 'contacts', 'lists', 'tasks', 'notes', 'onenote', 'jobs'];
// What belongs to a mailbox and goes with it. Everything that takes a mailbox away reads it from here.
export const OWNED = TABLES.filter((t) => !['accounts', 'settings'].includes(t));
// A conditional deletion in the same transaction as the version check.
export const REMOVE = Symbol();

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
  return lists.length ? { ...x, ...Object.fromEntries(lists.map((k) => [k, x[k].map((item, i) => f(item, k, i))])) } : x;
};
const pack = (x) => each(x, (f) => (BYTES.has(f.blob) ? { ...f, blob: { bytes: BYTES.get(f.blob), type: f.blob.type } } : f));
const unpack = (x) => each(x, (f) => (f.blob && !(f.blob instanceof Blob) ? { ...f, blob: fileOf(f.blob.bytes, f.blob.type) } : f));

// Drafts from before 0.1 can contain a Blob. Reading it inside the upgrade would end the
// transaction. Prepare it first and use it only for that exact file and draft revision.
async function earlierFiles(drafts) {
  const files = new Map();
  const id = (d, f, k, i) => JSON.stringify([d.key, d.rev, k, i, f.id, f.name, f.blob.size, f.blob.type]);
  for (const d of drafts) for (const k of ['files', 'extra']) for (const [i, f] of (d[k] || []).entries()) {
    if (f.blob instanceof Blob && !BYTES.has(f.blob)) files.set(id(d, f, k, i), { bytes: await f.blob.arrayBuffer(), type: f.blob.type });
  }
  return (d) => each(d, (f, k, i) => {
    if (!(f.blob instanceof Blob)) return f;
    const blob = files.get(id(d, f, k, i));
    if (!blob) throw Error('Ein alter Anhang wurde inzwischen geändert.');
    return { ...f, blob };
  });
}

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
      if (next === REMOVE) data[t].delete(key);
      else if (next) data[t].set(key, structuredClone(next));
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

export async function browserStore(name = 'briefhafen', patience = 10000, hooks = {}) {
  const connection = await connectStore(name, TABLES, wait, patience, hooks);
  const { db, codec } = connection;
  const damaged = new Set();
  const read = (t, item) => {
    try { return unpack(codec.read(t, item)); } catch (e) {
      if (codec === plain || connection.closed) throw e;
      damaged.add(t + ':' + item.key);
      hooks.damaged?.(damaged.size);
      return undefined;
    }
  };
  const healthy = () => {
    if (damaged.size) throw Error('Ein Eintrag ist beschädigt. Der Speicher bleibt bis zur Klärung schreibgeschützt.');
  };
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
      for (const x of list) if (!here.has(codec.id('accounts', x.account ?? x.key.split('|')[0]))) tx.objectStore(t).delete(codec.id(t, x.key)), found();
    };
  };
  return {
    kind: 'indexeddb',
    protected: codec !== plain,
    decided: db.version > 2,
    header: connection.header,
    changeProtection: async (bundle, discard, drafts) => connection.changeProtection(bundle, discard, await earlierFiles(drafts)),
    reset: connection.reset,
    close: connection.close,
    get closed() { return connection.closed; },
    get damaged() { return new Set(damaged); },
    all: async (t) => (await wait(db.transaction(t).objectStore(t).getAll())).map(x => read(t, x)).filter(Boolean),
    get: async (t, key) => read(t, await wait(db.transaction(t).objectStore(t).get(codec.id(t, key)))),
    write: async (changes) => {
      healthy();
      const names = Object.keys(changes);
      if (!names.length) return;
      const tx = db.transaction([...new Set([...names, 'accounts'])], 'readwrite');
      const end = done(tx);
      try {
        // First what may carry files. If WebKit refuses one after another request of the same step went through, the transaction stays open for good and all later ones wait for it.
        for (const [t, { put = [] }] of Object.entries(changes)) for (const x of put) tx.objectStore(t).put(codec.write(t, pack(x)));
        for (const [t, { put = [], del = [], under }] of Object.entries(changes)) {
          if (under) {
            const prefix = codec.id(t, under);
            tx.objectStore(t).delete(IDBKeyRange.bound(prefix, prefix + '\uffff'));
          }
          const kept = new Set(put.map((x) => x.key));
          for (const key of del) if (!kept.has(key)) tx.objectStore(t).delete(codec.id(t, key));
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
      healthy();
      const id = codec.id(t, key);
      const tx = db.transaction([...new Set([t, 'accounts'])], 'readwrite');
      const end = done(tx);
      const s = tx.objectStore(t);
      let next, problem;
      s.get(id).onsuccess = (e) => {
        try {
          const value = read(t, e.target.result);
          healthy();
          next = f(value);
          if (!next) return;
          if (next === REMOVE) return s.delete(id);
          s.put(codec.write(t, pack(next)));
          orphaned(tx, t, [next], () => (next = undefined));
        } catch (error) {
          problem = error;
          tx.abort();
        }
      };
      await end.catch(e => { throw problem || e; });
      return next;
    },
    clear: async () => {
      const tx = db.transaction(TABLES, 'readwrite');
      for (const t of TABLES) tx.objectStore(t).clear();
      await done(tx);
    },
  };
}
