// Database 2 is shared with Briefhafen 0.2 and 0.3 until the owner opts in.
// Only a version transaction can change every record, the header and the version together.
import { BAD_HEADER, CLOSED, MARK, checkHeader, locked, marked, plain, purge, retireOldSession, temporary, useStorage } from './protection.js';

const HELD = 'Ein anderer Tab hält den Speicher noch in einer alten Fassung offen. Schließe ihn und lade diese Seite neu.';
const HEAD = 'schutz';
const stop = (error) => Object.assign(error, { stop: true });
const header = async (db, wait) => {
  if (!db.objectStoreNames.contains(HEAD)) {
    if (db.version > 2 || marked()) throw stop(Error(BAD_HEADER));
    return null;
  }
  const h = await wait(db.transaction(HEAD).objectStore(HEAD).get('kopf'));
  if (h?.v === 0) return null;
  return checkHeader(h);
};

function connect(name, version, patience, upgrade) {
  return new Promise((ok, no) => {
    const req = indexedDB.open(name, version);
    let expired = false, reason;
    // Firefox may omit "blocked" when one window lets go and a second one does not.
    const timer = version && setTimeout(() => {
      expired = true;
      no(Object.assign(Error(HELD), { held: true }));
    }, patience);
    req.onupgradeneeded = () => {
      clearTimeout(timer);
      const tx = req.transaction;
      if (expired) return tx.abort();
      const fail = (error) => {
        reason = error;
        tx.abort();
      };
      try { upgrade?.(req.result, tx, fail); } catch (e) { fail(e); }
    };
    req.onerror = () => (clearTimeout(timer), no(reason || req.error));
    req.onsuccess = () => (clearTimeout(timer), expired ? req.result.close() : ok(req.result));
  });
}

// A separate list of old keys keeps the cursor from visiting freshly written entries.
// Only the current attachment needs to fit in memory.
function rewrite(tx, tables, from, to, fail, discard, earlier) {
  const todo = [...tables];
  function next() {
    if (!todo.length) return;
    const t = todo.shift();
    const s = tx.objectStore(t);
    s.getAllKeys().onsuccess = ({ target }) => {
      const keys = target.result;
      function one() {
        if (!keys.length) return next();
        const key = keys.pop();
        s.get(key).onsuccess = ({ target }) => {
          try {
            s.delete(key);
            if (!discard.has(t + ':' + key)) {
              const value = from.read(t, target.result);
              s.add(to.write(t, t === 'drafts' ? earlier(value) : value, true));
            }
            one();
          } catch (e) { fail(e); }
        };
      }
      one();
    };
  }
  next();
}

export async function connectStore(name, tables, wait, patience, hooks) {
  let db = await connect(name);
  if (db.version === 1) {
    db.close();
    try {
      db = await connect(name, 2, patience, (d) => {
        for (const t of tables) if (!d.objectStoreNames.contains(t)) d.createObjectStore(t, { keyPath: 'key' });
      });
    } catch (e) {
      if (e.name !== 'VersionError') throw e;
      db = await connect(name);
    }
  }
  let codec = plain, closed = false, ready = false;
  function close() {
    closed = true;
    db.close();
    useStorage(null);
    codec.forget();
  }
  const changed = () => {
    if (closed || ready && hooks.busy?.()) return;
    close();
    if (ready && codec === plain)
      for (const k of Object.keys(sessionStorage)) if (k.startsWith('briefhafen.')) sessionStorage.removeItem(k);
    hooks.changed?.();
  };
  db.onversionchange = changed;

  // Deletion also uses an upgrade. A delayed or blocked request must never delete later.
  async function reset() {
    const version = db.version;
    close();
    let ran = false;
    const fresh = await connect(name, version + 1, 3000, (d, tx) => {
      ran = true;
      for (const t of tables) tx.objectStore(t).clear();
      tx.objectStore(HEAD).put({ v: 0 }, 'kopf');
    });
    fresh.close();
    if (!ran) throw Error(CLOSED);
    purge();
  }

  let first;
  try {
    first = await header(db, wait);
    if (first) {
      localStorage.setItem(MARK, '1');
      retireOldSession();
      codec = locked(await hooks.unlock(() => header(db, wait), reset));
      if (closed || JSON.stringify(first) !== JSON.stringify(await header(db, wait))) throw Error(CLOSED);
    } else if (marked()) localStorage.removeItem(MARK);
    useStorage(codec);
    ready = true;
  } catch (e) {
    close();
    throw stop(e);
  }

  async function changeProtection(bundle, discard, earlier) {
    if (closed || JSON.stringify(first) !== JSON.stringify(await header(db, wait))) throw Error(CLOSED);
    const next = bundle ? locked(bundle.key) : plain;
    const expected = bundle?.header || { v: 0 };
    let ran = false, committed = false, move;
    try {
      // Let WebKit finish any outstanding requests before closing this connection.
      await new Promise((ok, no) => {
        const tx = db.transaction(tables, 'readwrite');
        tx.oncomplete = ok;
        tx.onabort = () => no(tx.error || Error(CLOSED));
      });
      if (closed) throw Error(CLOSED);
      db.close();
      const fresh = await connect(name, db.version + 1, 3000, (d, tx, fail) => {
        if (closed) throw Error(CLOSED);
        move = temporary();
        ran = true;
        if (bundle) localStorage.setItem(MARK, '1');
        (d.objectStoreNames.contains(HEAD) ? tx.objectStore(HEAD) : d.createObjectStore(HEAD)).put(expected, 'kopf');
        rewrite(tx, tables, codec, next, fail, discard, earlier);
      });
      try {
        if (!ran) throw Error(CLOSED);
        committed = true;
        const actual = await header(fresh, wait);
        if (JSON.stringify(actual) !== JSON.stringify(bundle?.header || null)) throw Error(BAD_HEADER);
        if (!bundle) localStorage.removeItem(MARK);
        move(next);
      } finally { fresh.close(); }
    } catch (e) {
      if (!committed && ran && !first) localStorage.removeItem(MARK);
      if (committed) throw Object.assign(Error('Die Umstellung wurde gespeichert. Der neue Stand ließ sich nicht bestätigen. Bewahre beide Schlüssel auf.'), { committed: true });
      throw e;
    } finally {
      close();
      next.forget();
    }
  }
  return { db, codec, close, changeProtection, reset, header: () => header(db, wait), get closed() { return closed; } };
}
