// What a person does to messages. Shown at once, queued for the server, and reversible.
import { uid } from './model.js';

const FLAG = { '': 'notFlagged', flagged: 'flagged', complete: 'complete' };
let order = 0;

export function createActions(model, { wake = () => {}, now = () => Date.now() } = {}) {
  const graph = (m) => model.get('accounts', m.account)?.kind === 'graph';
  const op = (m, data) => ({ key: uid(), account: m.account, message: m.id, at: now(), order: ++order, ...data });
  // The list may hold copies from before the last sync, the model has the current ones.
  const fresh = (list) => list.map((m) => model.get('messages', m.key)).filter(Boolean);

  // The way back, with the number of messages that really changed. Going it tells how many of them came back.
  const counted = (list, back) => Object.assign(back, { n: list.length });
  async function patch(list, local) {
    const before = fresh(list).map((m) => [m, typeof local === 'function' ? local(m) : local])
      .filter(([m, change]) => Object.entries(change).some(([k, v]) => JSON.stringify(m[k]) !== JSON.stringify(v)));
    if (!before.length) return null;
    await write(before);
    return counted(before, () => write(before.map(([m, change]) => [m, Object.fromEntries(Object.keys(change).map((k) => [k, m[k]]))])));
  }
  async function write(pairs) {
    const put = [];
    const ops = [];
    for (const [{ key }, local] of pairs) {
      const m = model.get('messages', key);
      if (!m) continue;
      put.push({ ...m, ...local });
      if (graph(m))
        ops.push(
          op(m, {
            kind: 'patch',
            local,
            data: {
              ...(local.read === undefined ? {} : { isRead: local.read }),
              ...(local.flag === undefined ? {} : { flag: { flagStatus: FLAG[local.flag] } }),
              ...(local.categories === undefined ? {} : { categories: local.categories }),
            },
          }),
        );
    }
    if (!put.length) return 0;
    await model.commit({ messages: { put }, ...(ops.length ? { ops: { put: ops } } : {}) });
    wake();
    return put.length;
  }

  async function move(list, target) {
    const before = fresh(list).filter((m) => target(m) && target(m).id !== m.folder);
    if (!before.length) return null;
    const go = async (pairs) => {
      const put = [];
      const ops = [];
      for (const [{ key }, folder] of pairs) {
        const m = model.get('messages', key);
        if (!m) continue;
        put.push({ ...m, folder });
        if (graph(m)) ops.push(op(m, { kind: 'move', folder }));
      }
      if (!put.length) return 0;
      await model.commit({ messages: { put }, ...(ops.length ? { ops: { put: ops } } : {}) });
      wake();
      return put.length;
    };
    await go(before.map((m) => [m, target(m).id]));
    return counted(before, () => go(before.map((m) => [m, m.folder])));
  }
  const toFolder = (list, folder) => move(list, (m) => (m.account === folder.account ? folder : null));
  const toRole = (list, name) => move(list, (m) => model.role(m.account, name));

  // For good. The caller has asked first.
  async function purge(list) {
    const mine = fresh(list);
    const keys = mine.map((m) => m.key);
    const ops = mine.filter(graph).map((m) => op(m, { kind: 'purge' }));
    await model.commit({ messages: { del: keys }, bodies: { del: keys }, ...(ops.length ? { ops: { put: ops } } : {}) });
    wake();
  }
  const inTrash = (m) => ['deleteditems', 'junkemail'].includes(model.get('folders', m.account + '|' + m.folder)?.role);

  return { patch, toFolder, toRole, purge, inTrash };
}
