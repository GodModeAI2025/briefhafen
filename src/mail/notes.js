// The short notes of one mailbox, the ones Outlook keeps. What is written here is plain text.
import { keyOf, uid } from '../core/model.js';
import { newKey } from '../core/jobs.js';
import { clean } from './check.js';
import { QUIET, alike, at, differing, gather, keep, kept, missing, sorted } from './read.js';
import { pictures, plain, styled } from './text.js';

const OFTEN = 5 * 60000;
const NOTES = { ...QUIET, immutable: false };

function noteOf(account, n) {
  const html = n.body?.contentType?.toLowerCase() === 'html';
  const content = n.body?.content || '';
  const rich = html && styled(content);
  const images = html && pictures(content);
  return {
    key: keyOf(account, n.id),
    account,
    id: n.id,
    version: n.changeKey || '',
    created: Date.parse(n.createdDateTime) || 0,
    at: Date.parse(n.lastModifiedDateTime) || 0,
    title: clean(n.subject),
    text: html ? plain(content) : content.trim(),
    // Kept only when words alone would not show all of it.
    html: rich || images ? content : '',
    styled: rich,
    pictures: images,
    categories: n.categories || [],
  };
}
const toGraphNote = (data) => ({ ...('title' in data && { subject: data.title || '' }), ...('text' in data && { body: { contentType: 'text', content: data.text || '' } }), ...('categories' in data && { categories: data.categories }) });
export const noteRules = () => ({
  together: [],
  sign: ['title', 'text'],
  tidy: (data, record) => (record.key ? data : { title: '', text: '', ...data }),
  problems: (x, record) => (!record && !x.title?.trim() && !x.text?.trim() ? ['Die Notiz ist noch leer.'] : []),
});

export function createNotes({ model, account, client, now = () => Date.now(), notify = () => {} }) {
  const id = account.key;
  const mine = () => model.all('notes').filter((n) => n.account === id);
  const path = (ref) => '/me/notes/' + at(ref);
  const mark = () => kept(model, id, 'notes').link || '';
  const setMark = (link) => mark() !== link && keep(model, id, 'notes', { link });
  const get = async (ref) => {
    const n = await client.call('GET', path(ref), NOTES).catch(missing);
    return n && noteOf(id, n);
  };
  let last = 0;
  async function changes(rest, again = true) {
    const link = mark();
    let found;
    try {
      found = await gather(client, link || '/me/notes/delta', NOTES, rest);
    } catch (e) {
      if (e.kind !== 'stale' || !link || !again) throw e;
      await setMark('');
      return changes(rest, false);
    }
    if (!found) return false;
    const seen = new Map(found.map((n) => [n.id, n]));
    const records = [];
    for (const n of seen.values()) {
      if (n['@removed'] || n.isDeleted) continue;
      // The text may be missing. It is fetched then, and the one that is here is never written over with nothing.
      const record = n.body ? noteOf(id, n) : await get(n.id);
      if (record) records.push(record);
    }
    await model.commit(() => {
      if (!model.get('accounts', id)) return {};
      const put = differing(model, 'notes', records);
      const del = mine().filter((n) => (seen.has(n.id) ? seen.get(n.id)['@removed'] || seen.get(n.id).isDeleted : !link)).map((n) => n.key);
      return put.length || del.length ? { notes: { put, del } } : {};
    });
    // Afterwards, so that a tab that dies in between only reads the same again.
    await setMark(found.delta);
    last = now();
    return true;
  }
  const read = async ({ view = null, quick = false, rest = () => true } = {}) => (last && mark() && (Math.abs(now() - last) < (view ? 50000 : OFTEN) || (quick && !view)) ? true : changes(rest));

  const same = (field, a, b) => (field === 'categories' ? alike(sorted(a), sorted(b)) : alike(a, b));
  const like = (r, j) => alike(r.text, j.data.text) && alike(r.title, j.data.title);
  const match = (j) => ({ 'If-Match': '"' + j.seen + '"' });
  const area = {
    name: 'notes',
    guarded: true,
    calm: (j) => j.kind !== 'create',
    twins: (j) => mine().filter((r) => like(r, j)),
    fresh: (j) => get(j.id),
    there: async (j) => !!(await get(j.id)),
    async find(j) {
      await changes();
      return area.twins(j).find((r) => !j.before?.includes(r.id) && !r.former) || null;
    },
    same,
    // Changed or deleted elsewhere: the mailbox keeps its own, and what was written here becomes a second note beside it.
    async rescue(j, e) {
      if (e.status !== 412 && !(e.kind === 'gone' && j.kind === 'patch')) return false;
      const fresh = await get(j.id);
      const old = model.get('notes', j.target);
      const through = fresh && j.kind === 'patch' && Object.keys(j.data).every((k) => same(k, fresh[k], j.data[k]));
      const own = { title: old?.title || '', text: old?.text || '', categories: old?.categories || [], ...j.data };
      const key = uid();
      const copy = j.kind === 'patch' && !through && { key, account: id, area: 'notes', kind: 'create', target: newKey(id, key), data: own, letters: { people: [], sure: true }, at: now(), order: 0, state: 'waiting' };
      await model.commit(() => (model.get('accounts', id) ? { jobs: { put: copy ? [copy] : [], del: [j.key] }, notes: fresh ? { put: [{ ...fresh, former: old?.former }] } : { del: [j.target] } } : { jobs: { del: [j.key] } }));
      if (through) return true;
      const text = j.kind === 'patch' ? (fresh ? 'Die Notiz wurde inzwischen woanders geändert. Deine Fassung steht jetzt als zweite Notiz daneben.' : 'Die Notiz wurde inzwischen woanders gelöscht. Was du geschrieben hast, steht jetzt als neue Notiz da.') : 'Die Notiz wurde inzwischen woanders geändert und ist deshalb noch da.';
      notify({ kind: copy ? 'copied' : 'rejected', area: 'notes', account: id, key: copy ? copy.target : j.target, job: j.key, text });
      return true;
    },
    send: {
      create: async (j) => noteOf(id, await client.call('POST', '/me/notes', { ...NOTES, body: { body: { contentType: 'text', content: '' }, ...toGraphNote(j.data) } })),
      patch: async (j) => noteOf(id, await client.call('PATCH', path(j.id), { ...NOTES, repeat: false, headers: match(j), body: toGraphNote(j.data) })),
      delete: async (j) => (await client.call('DELETE', path(j.id), { ...NOTES, repeat: false, headers: match(j) }), null),
    },
  };
  return { ...area, read };
}
