// Turns messages into the rows of the list. Pure, so the rules can be tested without a browser.
import { matches } from '../mail/contacts.js';

const DAY = 864e5;
const start = (t) => new Date(t).setHours(0, 0, 0, 0);
const month = new Intl.DateTimeFormat('de-DE', { month: 'long', year: 'numeric' });
const clock = new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit' });
const weekday = new Intl.DateTimeFormat('de-DE', { weekday: 'short' });
const short = new Intl.DateTimeFormat('de-DE', { day: '2-digit', month: '2-digit' });
const long = new Intl.DateTimeFormat('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });
const full = new Intl.DateTimeFormat('de-DE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const names = new Intl.Collator('de', { sensitivity: 'base', numeric: true });

export const fullDate = (t) => (t ? full.format(t) + ' Uhr' : 'Ohne Datum');
export function shortDate(t, now = Date.now()) {
  if (!t) return '';
  if (start(t) === start(now)) return clock.format(t);
  if (t < now && start(now) - start(t) < 6.5 * DAY) return weekday.format(t) + ' ' + clock.format(t);
  return (new Date(t).getFullYear() === new Date(now).getFullYear() ? short : long).format(t);
}
export function dateGroup(t, now = Date.now()) {
  if (!t) return 'Ohne Datum';
  const days = Math.round((start(now) - start(t)) / DAY);
  if (days < 0) return 'Zukunft';
  if (days === 0) return 'Heute';
  if (days === 1) return 'Gestern';
  const monday = (new Date(now).getDay() + 6) % 7;
  if (days <= monday) return 'Diese Woche';
  if (days <= monday + 7) return 'Letzte Woche';
  return month.format(t);
}

const person = (p) => (p.name + ' ' + p.address).toLowerCase();
const FIELD = {
  von: (m, w) => person(m.from).includes(w),
  an: (m, w) => [...m.to, ...m.cc].some((p) => person(p).includes(w)),
  betreff: (m, w) => m.subject.toLowerCase().includes(w),
  kategorie: (m, w) => m.categories?.some((c) => c.toLowerCase().includes(w)) || false,
  hat: (m, w) => (w.startsWith('anhang') || w.startsWith('anlage')) && m.files,
  ist: (m, w) => (w === 'ungelesen' ? !m.read : w === 'gelesen' ? m.read : w.startsWith('gekenn') ? m.flag === 'flagged' : w === 'wichtig' ? m.importance === 'high' : false),
  vor: (m, w) => m.at < Date.parse(iso(w)),
  nach: (m, w) => m.at >= Date.parse(iso(w)),
};
// Accepts 2026-12-01 and 1.12.2026
const iso = (w) => {
  const d = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(w);
  return (d ? `${d[3]}-${d[2].padStart(2, '0')}-${d[1].padStart(2, '0')}` : w) + 'T00:00';
};
const parse = (query) =>
  [...query.toLowerCase().matchAll(/(?:(von|an|betreff|kategorie|hat|ist|vor|nach):)?(?:"([^"]*)"|(\S+))/g)]
    .map(([, field, quoted, word]) => ({ field, word: quoted ?? word }))
    // A keyword without its value asks for nothing yet, so the list does not go blank while typing.
    .filter(({ field, word }) => field || !/^(von|an|betreff|kategorie|hat|ist|vor|nach):$/.test(word));
export function matcher(query) {
  const parts = parse(query);
  return (m) => {
    const hay = person(m.from) + '\n' + m.to.map(person).join('\n') + '\n' + m.subject.toLowerCase() + '\n' + m.preview.toLowerCase();
    return parts.every(({ field, word }) => (field ? FIELD[field](m, word) : hay.includes(word)));
  };
}
// The server gets the plain words. It does not know our keywords, so its hits are checked against them here.
export function forServer(query) {
  const parts = parse(query);
  const fields = parts.filter((p) => p.field);
  return {
    text: parts.filter((p) => !p.field || ['von', 'an', 'betreff'].includes(p.field)).map((p) => p.word).join(' '),
    fits: (m) => fields.every(({ field, word }) => FIELD[field](m, word)),
  };
}
export const FILTERS = {
  all: ['Alle', () => true],
  unread: ['Ungelesen', (m) => !m.read],
  flagged: ['Gekennzeichnet', (m) => m.flag === 'flagged'],
  files: ['Mit Anhang', (m) => m.files],
};
export const SORTS = {
  date: ['Datum', (a, b) => b.at - a.at],
  from: ['Absender', (a, b, who) => names.compare(who(a), who(b))],
  subject: ['Betreff', (a, b) => names.compare(bare(a.subject), bare(b.subject))],
};
const bare = (s) => s.replace(/^((aw|re|wg|fw|fwd|antw):\s*)+/i, '');

export function buildRows(messages, { query = '', filter = 'all', sort = 'date', reverse = false, threads = true, now = Date.now(), who = (m) => m.from.name || m.from.address } = {}) {
  const hit = query.trim() ? matcher(query) : () => true;
  const list = messages.filter((m) => FILTERS[filter][1](m) && hit(m));
  const order = (a, b) => (reverse ? -1 : 1) * SORTS[sort][1](a, b, who) || b.at - a.at || (a.key < b.key ? -1 : 1);
  let rows;
  if (threads && sort === 'date' && !query.trim()) {
    const groups = new Map();
    for (const m of list) {
      const key = m.account + '|' + m.conversation;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(m);
    }
    rows = [...groups.values()].map((g) => {
      g.sort((a, b) => b.at - a.at);
      return { key: g[0].key, message: g[0], list: g };
    });
  } else rows = list.map((m) => ({ key: m.key, message: m, list: [m] }));
  rows.sort((a, b) => order(a.message, b.message));
  if (sort !== 'date') return rows.map((r) => ({ ...r, type: 'mail' }));
  const out = [];
  let last = null;
  for (const r of rows) {
    const label = dateGroup(r.message.at, now);
    if (label !== last) out.push({ type: 'head', key: 'head:' + label + out.length, label });
    last = label;
    out.push({ ...r, type: 'mail' });
  }
  return out;
}

// People the owner wrote to come first. Mail that merely arrived never moves a stranger up.
export function suggestions(messages, text, { sent = () => false, own = [], contacts = [] } = {}, limit = 8) {
  const word = text.trim().toLowerCase();
  if (word.length < 2) return [];
  const found = new Map();
  for (const contact of contacts) {
    if (!matches(contact, word)) continue;
    for (const p of contact.emails || []) {
      const key = p.address.toLowerCase();
      if (key && !own.includes(key) && !found.has(key)) found.set(key, { name: contact.name || p.name, address: p.address, wrote: Infinity, at: 0 });
    }
  }
  const add = (p, wrote, at) => {
    const address = p.address.toLowerCase();
    if (!address || own.includes(address) || !(address.includes(word) || p.name.toLowerCase().includes(word))) return;
    const e = found.get(address) || { name: '', address: p.address, wrote: 0, at: 0 };
    if (p.name && p.name !== p.address) e.name ||= p.name;
    e.wrote += wrote;
    e.at = Math.max(e.at, at);
    found.set(address, e);
  };
  for (const m of messages) {
    if (m.draft) continue;
    if (sent(m)) for (const p of [...m.to, ...m.cc]) add(p, 1, m.at);
    else add(m.from, 0, m.at);
  }
  return [...found.values()].sort((a, b) => b.wrote - a.wrote || b.at - a.at).slice(0, limit);
}
export function answerTo(message, body, own, all) {
  const mine = (p) => own.includes(p.address.toLowerCase());
  const fromMe = mine(message.from);
  const back = (body.replyTo || []).filter((p) => p.address && !mine(p));
  const to = fromMe ? message.to : back.length ? back : [message.from];
  if (!all) return { to, cc: [] };
  const seen = new Set(to.map((p) => p.address.toLowerCase()));
  const once = (list) => list.filter((p) => p.address && !mine(p) && !seen.has(p.address.toLowerCase()) && seen.add(p.address.toLowerCase()));
  return { to: [...to, ...(fromMe ? [] : once(message.to))], cc: once(message.cc) };
}
export const prefixed = (prefix, subject) => (new RegExp('^(' + (prefix === 'WG' ? 'wg|fw|fwd' : 'aw|re|antw') + '):', 'i').test(subject) ? subject : prefix + ': ' + subject);
