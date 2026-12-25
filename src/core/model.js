// The mailbox in memory. Everything on screen reads from here, every change goes through commit().
import { REMOVE, TABLES } from './store.js';

export const ROLES = {
  inbox: 'Posteingang',
  drafts: 'Entwürfe',
  sentitems: 'Gesendet',
  archive: 'Archiv',
  junkemail: 'Junk',
  deleteditems: 'Gelöscht',
  outbox: 'Postausgang',
};
const ORDER = Object.keys(ROLES);
export const uid = () => crypto.randomUUID();
export const keyOf = (account, id) => account + '|' + id;

export function createModel(store, { channel = null } = {}) {
  const data = {};
  const listeners = new Set();
  let version = 0;
  const tell = (tables) => {
    version++;
    for (const f of listeners) f(tables);
  };
  const LIVE = TABLES.filter((t) => t !== 'bodies');

  // Reading and writing take turns, otherwise a reload could wipe a change made in between.
  let turn = Promise.resolve();
  const inTurn = (f) => {
    const mine = turn.then(f);
    turn = mine.catch(() => {});
    return mine;
  };
  const load = (tables = LIVE) => inTurn(() => reload(tables));
  // Changes that depend on what is there right now come as a function, it is asked when their turn has come.
  const commit = (changes) => inTurn(() => write(typeof changes === 'function' ? changes() : changes));
  const clear = () =>
    inTurn(async () => {
      await store.clear();
      channel?.postMessage(LIVE);
      await reload(LIVE);
    });
  // For records that several tabs work on: f sees what is stored right now, not what this tab remembers.
  const change = (t, key, f) =>
    inTurn(async () => {
      const next = await store.change(t, key, f);
      if (!next) return void (await reload([t]));
      if (next === REMOVE) data[t].delete(key);
      else data[t].set(key, next);
      channel?.postMessage([t]);
      tell([t]);
      return next;
    });
  async function reload(tables) {
    const lists = await Promise.all(tables.map((t) => store.all(t)));
    tables.forEach((t, i) => (data[t] = new Map(lists[i].map((x) => [x.key, x]))));
    tell(tables);
  }
  async function write(changes) {
    await store.write(changes);
    const tables = Object.keys(changes);
    for (const t of tables) {
      if (!data[t]) continue;
      for (const key of changes[t].del || []) data[t].delete(key);
      for (const x of changes[t].put || []) data[t].set(x.key, x);
    }
    if (tables.length) {
      channel?.postMessage(tables);
      tell(tables);
    }
  }
  // Another tab wrote to the shared store. Read it again, at most every 300 ms.
  const outdated = new Set();
  let timer = 0;
  if (channel)
    channel.onmessage = ({ data: tables }) => {
      for (const t of tables) if (LIVE.includes(t)) outdated.add(t);
      timer ||= setTimeout(() => {
        timer = 0;
        const list = [...outdated];
        outdated.clear();
        load(list);
      }, 300);
    };

  const all = (t) => [...data[t].values()];
  const get = (t, key) => data[t].get(key);
  const setting = (key, fallback) => (data.settings.has(key) ? data.settings.get(key).value : fallback);
  const set = (key, value) => commit({ settings: { put: [{ key, value }] } });

  const folders = (account) => all('folders').filter((f) => f.account === account);
  const role = (account, name) => folders(account).find((f) => f.role === name);
  const compare = (a, b) => {
    const x = ORDER.indexOf(a.role), y = ORDER.indexOf(b.role);
    return (x < 0 ? 99 : x) - (y < 0 ? 99 : y) || a.name.localeCompare(b.name, 'de', { numeric: true });
  };
  // Depth first, with cycles and missing parents ending up at the top instead of vanishing.
  function tree(account) {
    const list = folders(account);
    const known = new Set(list.map((f) => f.id));
    const out = [];
    const done = new Set();
    const walk = (parent, depth) => {
      for (const f of list.filter((x) => (known.has(x.parent) ? x.parent : '') === parent && !done.has(x.id)).sort(compare)) {
        done.add(f.id);
        out.push({ ...f, depth });
        if (depth < 32) walk(f.id, depth + 1);
      }
    };
    walk('', 0);
    for (const f of list) if (!done.has(f.id)) out.push({ ...f, depth: 0 });
    return out;
  }
  let countsAt = -1;
  let counts = new Map();
  function count(folder) {
    if (countsAt !== version) {
      counts = new Map();
      for (const m of data.messages.values()) {
        const key = keyOf(m.account, m.folder);
        const c = counts.get(key) || { total: 0, unread: 0 };
        c.total++;
        if (!m.read) c.unread++;
        counts.set(key, c);
      }
      countsAt = version;
    }
    const mine = counts.get(folder.key) || { total: 0, unread: 0 };
    // A folder that was never opened here only has the numbers from the server.
    return folder.sync || folder.local ? mine : { total: folder.total || 0, unread: folder.unread || 0 };
  }

  return {
    store,
    load,
    commit,
    change,
    clear,
    all,
    get,
    setting,
    set,
    folders,
    role,
    tree,
    count,
    on: (f) => (listeners.add(f), () => listeners.delete(f)),
    get version() {
      return version;
    },
  };
}
