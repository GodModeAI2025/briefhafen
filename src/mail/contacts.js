// The contacts of one mailbox. All of them are loaded and searched here, Microsoft only finds whole addresses.
import { keyOf } from '../core/model.js';
import { validAddress } from './outbox.js';
import { clean } from './check.js';
import { QUIET, alike, at, differing, gather, keep, kept, missing, sorted } from './read.js';

const HOUR = 36e5;
const MINUTES = 5 * 60000;
const PLACE = ['street', 'postalCode', 'city', 'state', 'countryOrRegion'];
const place = (x) => Object.fromEntries(PLACE.map((k) => [k, clean(x?.[k])]));
const texts = (list) => (list || []).map(clean).filter(Boolean);

function contactOf(account, c, main) {
  return {
    key: keyOf(account, c.id),
    account,
    id: c.id,
    version: c.changeKey || '',
    folder: c.parentFolderId || '',
    main,
    name: clean(c.displayName),
    first: clean(c.givenName),
    last: clean(c.surname),
    nick: clean(c.nickName),
    emails: (c.emailAddresses || []).map((a) => ({ name: clean(a.name), address: clean(a.address) })).filter((a) => a.address),
    phones: { mobile: clean(c.mobilePhone), business: texts(c.businessPhones), home: texts(c.homePhones) },
    firm: clean(c.companyName),
    department: clean(c.department),
    job: clean(c.jobTitle),
    home: place(c.homeAddress),
    work: place(c.businessAddress),
    other: place(c.otherAddress),
    // A day, whatever hour stands behind it.
    birthday: /^\d{4}-\d\d-\d\d/.exec(c.birthday || '')?.[0] || '',
    note: c.personalNotes || '',
    categories: c.categories || [],
  };
}
const FIELDS = { first: 'givenName', last: 'surname', nick: 'nickName', firm: 'companyName', department: 'department', job: 'jobTitle' };
// name goes along always, without it Microsoft makes up a new one.
function toGraphContact(data, record = {}) {
  const x = { ...record, ...data };
  const out = { displayName: x.name };
  for (const [k, field] of Object.entries(FIELDS)) if (k in data) out[field] = data[k] || null;
  if ('note' in data) out.personalNotes = data.note || '';
  // Lists and postal addresses only go as a whole, what is left out would be gone.
  if ('emails' in data) out.emailAddresses = data.emails.map((a) => ({ name: a.name || x.name, address: a.address }));
  if ('phones' in data) Object.assign(out, { mobilePhone: data.phones.mobile || null, businessPhones: data.phones.business || [], homePhones: data.phones.home || [] });
  for (const [k, field] of [['home', 'homeAddress'], ['work', 'businessAddress'], ['other', 'otherAddress']]) if (k in data) out[field] = Object.fromEntries(PLACE.filter((p) => data[k]?.[p]).map((p) => [p, data[k][p]]));
  if ('birthday' in data) out.birthday = data.birthday || null;
  if ('categories' in data) out.categories = data.categories;
  return out;
}
const whole = (x) => [x.first, x.last].filter(Boolean).join(' ') || x.firm || x.emails?.[0]?.address || '';
export const contactRules = () => ({
  together: [],
  sign: ['name', 'emails'],
  tidy(data, record) {
    const out = { ...data };
    if (data.emails) out.emails = data.emails.map((a) => ({ name: a.name || '', address: a.address.trim() })).filter((a) => a.address);
    if (data.phones) out.phones = { mobile: data.phones.mobile?.trim() || '', business: texts(data.phones.business), home: texts(data.phones.home) };
    for (const k of ['home', 'work', 'other']) if (data[k]) out[k] = place(data[k]);
    const x = { ...record, ...out };
    // Whoever never chose a name of his own sees the one made of first and last name move along.
    if (!x.name?.trim() || (data.name === undefined || data.name === record.name) && record.name && record.name === whole(record)) out.name = whole(x);
    return out;
  },
  problems(x, record) {
    const out = [];
    if (!x.name) out.push('Gib einen Namen, eine Firma oder eine Adresse an.');
    const bad = (x.emails || []).filter((a) => !validAddress(a.address) && !(record?.emails || []).some((o) => o.address === a.address));
    if (bad.length) out.push('Das ist keine vollständige Adresse: ' + bad.map((a) => a.address).join(', '));
    if (x.birthday && !/^\d{4}-\d\d-\d\d$/.test(x.birthday)) out.push('Der Geburtstag ist kein Datum.');
    return out;
  },
});
const digits = (s) => s.replace(/\D/g, '');
// Every word has to occur somewhere, in any order. Used for the list and for the suggestions while writing.
export function matches(c, text) {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const hay = [c.name, c.first, c.last, c.nick, c.firm, c.department, c.job, ...(c.emails || []).map((a) => a.address), ...(c.categories || [])].join('\n').toLowerCase();
  const numbers = [c.phones?.mobile || '', ...(c.phones?.business || []), ...(c.phones?.home || [])].map(digits).join(' ');
  return words.every((w) => hay.includes(w) || (/^[+\d()/-]{3,}$/.test(w) && numbers.includes(digits(w).replace(/^0+/, ''))));
}

export function createContacts({ model, account, client, now = () => Date.now() }) {
  const id = account.key;
  const mine = () => model.all('contacts').filter((c) => c.account === id);
  // The way without a folder is only described for the main one.
  const home = (p) => (p.main === false && p.folder ? '/me/contactFolders/' + at(p.folder) : '/me') + '/contacts';
  const path = (j) => home(j.place) + '/' + at(j.id);
  async function read({ view = null, quick = false, rest = () => true } = {}) {
    const last = kept(model, id, 'contacts').at;
    const age = Math.abs(now() - last);
    if (last && age < (view ? MINUTES : HOUR)) return true;
    if (quick && !view && last) return true;
    const main = await gather(client, '/me/contacts?$top=100', {}, rest);
    const folders = main && (await gather(client, '/me/contactFolders?$top=100', {}, rest));
    if (!folders) return false;
    const records = main.map((c) => contactOf(id, c, true));
    // Whether the main folder stands in this list, no page says. Its contacts name it.
    // shortcut: folders inside of folders are not read. Walk down with childFolders once somebody misses one.
    for (const f of folders.filter((f) => f.id !== main[0]?.parentFolderId)) {
      const more = await gather(client, `/me/contactFolders/${at(f.id)}/contacts?$top=100`, {}, rest).catch((e) => (e.kind === 'gone' ? [] : Promise.reject(e)));
      if (!more) return false;
      records.push(...more.filter((c) => !records.some((r) => r.id === c.id)).map((c) => contactOf(id, c, false)));
    }
    const here = new Set(records.map((c) => c.key));
    await model.commit(() => {
      const put = differing(model, 'contacts', records);
      const del = mine().filter((c) => !here.has(c.key)).map((c) => c.key);
      return model.get('accounts', id) && (put.length || del.length) ? { contacts: { put, del } } : {};
    });
    await keep(model, id, 'contacts', { at: now() });
    return true;
  }
  const like = (r, j) => alike(r.name, j.data.name) && alike(sorted(r.emails.map((a) => a.address.toLowerCase())), sorted((j.data.emails || []).map((a) => a.address.toLowerCase())));
  const area = {
    name: 'contacts',
    calm: (j) => j.kind !== 'create',
    twins: (j) => mine().filter((r) => like(r, j)),
    fresh: async (j) => {
      const c = await client.call('GET', path(j), QUIET).catch(missing);
      return c && contactOf(id, c, j.place.main);
    },
    there: async (j) => !!(await area.fresh(j)),
    async find(j) {
      const address = j.data.emails?.[0]?.address;
      const list = await gather(client, '/me/contacts?' + new URLSearchParams(address ? { $filter: `emailAddresses/any(a:a/address eq '${address.replace(/'/g, "''")}')` } : { $top: '100' }), {});
      return list.map((c) => contactOf(id, c, true)).find((r) => like(r, j) && !j.before?.includes(r.id)) || null;
    },
    same: (field, a, b) => (field === 'emails' ? alike((a || []).map((x) => x.address.toLowerCase()), (b || []).map((x) => x.address.toLowerCase())) : field === 'categories' ? alike(sorted(a), sorted(b)) : alike(a, b)),
    send: {
      create: async (j) => contactOf(id, await client.call('POST', '/me/contacts', { ...QUIET, body: toGraphContact(j.data) }), true),
      patch: async (j, record) => contactOf(id, await client.call('PATCH', path(j), { ...QUIET, repeat: false, body: toGraphContact(j.data, record) }), j.place.main),
      delete: async (j) => (await client.call('DELETE', path(j), { ...QUIET, repeat: false }), null),
    },
  };
  return { ...area, read };
}
