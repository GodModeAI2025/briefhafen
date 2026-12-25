// What the four areas beside the mail read and write in the same way.
import { safeLink } from './check.js';

// The areas never wait inside a call and never take the last places of the mail. Their next turn comes by itself.
export const QUIET = { background: true, patient: false };
export const at = encodeURIComponent;
export const link = (url) => (safeLink(url || '')?.protocol === 'https:' ? url : '');
export const person = (x) => ({ name: x?.name || '', address: x?.address || '' });

// All pages of a list, or null when it gave way to somebody who waits. Half a list is worth nothing, it would look as if the rest had been deleted.
// The last page is handed on too, it carries the link for the next round of changes.
export async function gather(client, path, options, rest = () => true) {
  const list = [];
  let last;
  for await (const page of client.pages(path, { ...QUIET, ...options })) {
    if (last && !rest()) return null;
    list.push(...(page.value || []));
    last = page;
  }
  return Object.assign(list, { delta: last['@odata.deltaLink'] || '' });
}
// Only what differs from the records here. Writing the same again would draw everything anew each minute and in all tabs.
export function differing(model, table, records) {
  const put = [];
  for (const r of new Map(records.map((x) => [x.key, x])).values()) {
    const old = model.get(table, r.key);
    const next = old?.former ? { ...r, former: old.former } : r;
    if (!old || JSON.stringify(old) !== JSON.stringify(next)) put.push(next);
  }
  return put;
}
// What an area remembers about its reading lies at the mailbox, where all tabs see it. Switching it off throws it away, so that it starts anew afterwards.
export const kept = (model, id, area) => model.get('accounts', id)?.areas?.[area] || {};
export const keep = (model, id, area, data) => model.change('accounts', id, (a) => a?.areas?.[area]?.on && { ...a, areas: { ...a.areas, [area]: { ...a.areas[area], ...data } } });
export const missing = (e) => {
  if (e.kind !== 'gone') throw e;
  return null;
};
const flat = (x) => (typeof x === 'string' ? x.replace(/\s+/g, ' ').trim() : (x ?? ''));
export const alike = (a, b) => JSON.stringify(flat(a)) === JSON.stringify(flat(b));
export const sorted = (list) => [...(list || [])].sort();
