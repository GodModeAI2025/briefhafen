// ical.js liest und schreibt jCal/jCard. Nur eine ausdrücklich gewählte Kopie gelangt in den normalen Editor.
import ICAL from 'ical.js';
import { addDays, instant, ianaZone, localZone, wall } from '../core/times.js';
import { clean } from './check.js';
import { validAddress } from './outbox.js';

// Das führende Leerzeichen einer Fortsetzungszeile zählt zu den 75 Bytes.
ICAL.foldLength = 74;
export const FILE_LIMIT = 2 * 1024 * 1024;
const all = (fields, name) => fields.filter(([id]) => id === name);
const first = (fields, name) => fields.find(([id]) => id === name)?.[3];
const parts = (v) => [v].flat().map(x => clean(Array.isArray(x) ? x.join(' ') : x));
const lines = (v) => String(v || '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '');
const day = (v) => typeof v === 'string' && /^[1-9]\d{3}-\d\d-\d\d$/.test(v) && Number.isFinite(Date.parse(v)) && addDays(v, 0) === v;
function requireValue(test, message) {
  if (!test) throw Error(message);
}

function readContact(fields) {
  requireValue(['3.0', '4.0'].includes(first(fields, 'version')), 'Unterstützt werden vCards 3.0 und 4.0 in UTF-8.');
  const [last, given] = parts(first(fields, 'n'));
  const [firm, department] = parts(first(fields, 'org'));
  const person = {
    name: clean(first(fields, 'fn')), first: given || '', last, firm, department: department || '',
    nick: clean(first(fields, 'nickname')), job: clean(first(fields, 'title')), note: lines(first(fields, 'note')),
    emails: [], phones: { mobile: '', business: [], home: [] },
  };
  const birthday = first(fields, 'bday');
  if (birthday) {
    requireValue(day(birthday), 'Der Geburtstag ist kein vollständiges Datum.');
    person.birthday = birthday;
  }
  for (const [id, params, type, value] of fields) {
    if (!['tel', 'adr', 'email', 'n', 'org', 'fn', 'title', 'note', 'nickname'].includes(id)) continue;
    requireValue(!params.encoding && (!params.charset || /^utf-?8$/i.test(params.charset)), 'Bitte die Visitenkarte als UTF-8 ohne zusätzliche Kodierung speichern.');
    const kinds = String(params.type || '').toLowerCase().split(',');
    if (id === 'email') {
      const address = String(value).trim();
      requireValue(address === clean(address) && validAddress(address), 'Prüfe die E-Mail-Adresse in der Visitenkarte.');
      person.emails.push({ address });
    }
    if (id === 'tel') {
      const number = clean(value).replace(/^tel:/i, '');
      requireValue(!/[,;]/.test(number), 'Zusammengesetzte Telefonnummern lassen sich nicht übernehmen.');
      if (kinds.includes('cell') && !person.phones.mobile) person.phones.mobile = number;
      else person.phones[kinds.includes('work') && !kinds.includes('home') ? 'business' : 'home'].push(number);
    }
    if (id === 'adr') {
      const key = kinds.includes('home') ? 'home' : kinds.includes('work') ? 'work' : 'other';
      requireValue(!person[key], 'Die Karte enthält mehrere Anschriften desselben Typs.');
      const [box, extra, street, city, state, postalCode, countryOrRegion] = parts(value);
      person[key] = { street: [street, extra, box].filter(Boolean).join(', '), city, state, postalCode, countryOrRegion };
    }
  }
  requireValue(person.emails.length <= 3, 'Briefhafen übernimmt bis zu drei E-Mail-Adressen pro Karte.');
  requireValue(person.name || last || given || firm || person.emails.length, 'Auf der Visitenkarte fehlt ein Name oder eine E-Mail-Adresse.');
  return person;
}

const timeError = 'Prüfe Datum, Uhrzeit und Zeitzone des Termins.';
function moment([, params, type, value]) {
  requireValue(typeof value === 'string' && day(value.slice(0, 10)), timeError);
  if (type === 'date') {
    requireValue(value.length === 10, timeError);
    return { day: value };
  }
  requireValue(type === 'date-time' && /^.{10}T\d\d:\d\d:\d\dZ?$/.test(value), timeError);
  const zone = value.endsWith('Z') ? 'UTC' : params.tzid ? ianaZone(params.tzid) : localZone();
  requireValue(zone && !(value.endsWith('Z') && params.tzid), timeError);
  const text = value.slice(0, 19);
  const at = instant(text, zone);
  requireValue(Number.isFinite(at) && wall(at, zone) === text, timeError);
  return { at, zone, text };
}

function readEvent(fields) {
  requireValue(!fields.some(([id]) => ['rrule', 'exrule', 'rdate', 'exdate', 'recurrence-id'].includes(id)), 'Serien bitte zuerst als Einzeltermine exportieren.');
  requireValue(String(first(fields, 'status')).toUpperCase() !== 'CANCELLED', 'Eine Absage ist kein neuer Termin.');
  const starts = all(fields, 'dtstart'), ends = all(fields, 'dtend'), durations = all(fields, 'duration');
  requireValue(starts.length === 1 && ends.length + durations.length <= 1, timeError);
  const from = moment(starts[0]), to = ends.length && moment(ends[0]);
  const event = {
    title: clean(first(fields, 'summary')), place: clean(first(fields, 'location')), text: lines(first(fields, 'description')),
    private: ['PRIVATE', 'CONFIDENTIAL'].includes(String(first(fields, 'class')).toUpperCase()), allDay: !!from.day,
  };
  if (durations.length) {
    const raw = durations[0][3];
    requireValue(/^P(?:\d{1,5}W|(?:\d{1,5}D)?(?:T(?:\d{1,5}H)?(?:\d{1,5}M)?(?:\d{1,5}S)?)?)$/.test(raw), timeError);
    const d = ICAL.Duration.fromString(raw);
    const n = d.weeks * 7 + d.days;
    const ms = ((d.hours * 60 + d.minutes) * 60 + d.seconds) * 1000;
    requireValue(n || ms, timeError);
    if (from.day) {
      requireValue(!ms, timeError);
      requireValue(day(addDays(from.day, n)), timeError);
      return { ...event, first: from.day, last: addDays(from.day, n - 1) };
    }
    // Ein Kalendertag kann 23 oder 25 Stunden lang sein.
    event.end = (n ? instant(addDays(from.text.slice(0, 10), n) + from.text.slice(10), from.zone) : from.at) + ms;
  }
  if (from.day) {
    requireValue(to ? to.day > from.day : day(addDays(from.day, 1)), timeError);
    return { ...event, first: from.day, last: to ? addDays(to.day, -1) : from.day };
  }
  const end = event.end ?? (to ? to.at : from.at);
  requireValue(end >= from.at && day(new Date(end).toISOString().slice(0, 10)), timeError);
  return { ...event, start: from.at, end };
}

export async function parseExchange(area, file) {
  requireValue(file.size <= FILE_LIMIT, 'Die Datei darf höchstens 2 MB groß sein.');
  const bytes = await file.arrayBuffer();
  let text, data;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw Error('Bitte die Datei als UTF-8 speichern.'); }
  const cards = area === 'contacts', kind = cards ? 'VCARD' : 'VCALENDAR';
  const wrong = cards ? 'Keine lesbare vCard-Datei.' : 'Keine lesbare ICS-Kalenderdatei.';
  const rows = text.trim().split(/\r\n?|\n/);
  requireValue(rows[0].toUpperCase() === 'BEGIN:' + kind && rows.at(-1).toUpperCase() === 'END:' + kind && !text.includes('\0'), wrong);
  if (cards && rows.some(l => /^VERSION:2\.1$/i.test(l))) throw Error('Bitte die alte Visitenkarte als vCard 3.0 oder 4.0 in UTF-8 speichern.');
  requireValue(rows.length <= 30000 && !rows.some(l => l.length > 65536), 'Bitte die Datei in kleinere Teile aufteilen.');
  try { data = ICAL.parse(text.trim().replace(/\r\n?/g, '\n')); }
  catch { throw Error(wrong); }
  const roots = Array.isArray(data[0]) ? data : [data];
  requireValue(roots.every(([name]) => name === kind.toLowerCase()), wrong);
  if (!cards) for (const [, fields] of roots) {
    const method = String(first(fields, 'method') || '').toUpperCase();
    requireValue(['', 'PUBLISH', 'REQUEST'].includes(method), 'Absagen und Antworten lassen sich nicht als Termin anlegen.');
  }
  const records = cards ? roots : roots.flatMap(([, , children]) => children.filter(([k]) => k === 'vevent'));
  requireValue(records.length && records.length <= 1000, records.length ? 'Bitte höchstens 1.000 Einträge auf einmal öffnen.' : wrong);
  const items = [];
  let reason;
  for (const [, fields] of records) {
    try { items.push(cards ? readContact(fields) : readEvent(fields)); }
    catch (e) { reason ||= e instanceof TypeError || e instanceof RangeError ? wrong : e.message; }
  }
  requireValue(items.length, reason || wrong);
  return { items, skipped: records.length - items.length, reason };
}

// Nur die abgeleitete Kennung geht in die Datei, keine Adresse oder Microsoft-ID.
async function exportId(kind, key) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(kind + '\n' + key));
  return 'briefhafen-' + [...new Uint8Array(bytes)].map(v => v.toString(16).padStart(2, '0')).join('');
}
const utc = t => new Date(t).toISOString().slice(0, 19) + 'Z';
export async function calendarFile(e) {
  const time = e.allDay ? [['dtstart', {}, 'date', e.first], ['dtend', {}, 'date', addDays(e.last, 1)]]
    : [['dtstart', {}, 'date-time', utc(e.start)], ['dtend', {}, 'date-time', utc(e.end)]];
  const fields = [['uid', {}, 'text', await exportId('calendar', e.key)], ['dtstamp', {}, 'date-time', utc(Date.now())], ...time, ['summary', {}, 'text', clean(e.title)]];
  if (e.place) fields.push(['location', {}, 'text', clean(e.place)]);
  if (e.private) fields.push(['class', {}, 'text', 'PRIVATE']);
  return ICAL.stringify(['vcalendar', [['version', {}, 'text', '2.0'], ['prodid', {}, 'text', '-//Briefhafen//Kalender//DE']], [['vevent', fields, []]]]);
}

export function contactFile(c, personal) {
  const fields = [['version', {}, 'text', '3.0'], ['fn', {}, 'text', clean(c.name || c.firm || c.emails?.[0]?.address)],
    ['n', {}, 'text', [clean(c.last), clean(c.first), '', '', '']]];
  if (c.firm || c.department) fields.push(['org', {}, 'text', [clean(c.firm), clean(c.department)]]);
  if (c.job) fields.push(['title', {}, 'text', clean(c.job)]);
  for (const p of c.emails || []) fields.push(['email', {}, 'text', clean(p.address)]);
  const phone = (type, number) => fields.push(['tel', { type }, 'phone-number', clean(number)]);
  if (c.phones?.mobile) phone('CELL', c.phones.mobile);
  for (const n of c.phones?.business || []) phone('WORK', n);
  if (personal) {
    for (const n of c.phones?.home || []) phone('HOME', n);
    if (day(c.birthday)) fields.push(['bday', {}, 'date', c.birthday]);
    if (c.note) fields.push(['note', {}, 'text', lines(c.note)]);
    if (c.nick) fields.push(['nickname', {}, 'text', clean(c.nick)]);
  }
  for (const key of personal ? ['work', 'home', 'other'] : ['work']) {
    const a = c[key];
    if (!a) continue;
    const values = ['', '', a.street, a.city, a.state, a.postalCode, a.countryOrRegion].map(clean);
    if (values.some(Boolean)) fields.push(['adr', key === 'other' ? {} : { type: key.toUpperCase() }, 'text', values]);
  }
  return ICAL.stringify(['vcard', fields, []]);
}

export async function taskFile(t, notes) {
  requireValue(!t.local && !t.pending, 'Warte vor der Übergabe auf den Abgleich dieser Aufgabe.');
  const task = { id: await exportId('tasks', t.key), title: clean(t.title), due: t.due || '', priority: t.important ? 1 : 2, done: !!t.done };
  // Gemeinsamer Bereich der drei Empfänger. Nie still kürzen.
  requireValue(task.title && task.title.length <= 180, 'Der Aufgabentitel muss zwischen 1 und 180 Zeichen lang sein.');
  requireValue(!task.due || day(task.due) && /^20/.test(task.due), 'Für den Austausch muss das Fälligkeitsjahr zwischen 2000 und 2099 liegen.');
  if (notes) {
    task.notes = lines(t.text).replace(/[\u202a-\u202e\u2066-\u2069]/g, '');
    requireValue(task.notes.length <= 8000, 'Die Beschreibung ist für die Übergabe zu lang. Höchstens 8.000 Zeichen sind möglich.');
  }
  return JSON.stringify({ format: 'arbeitsschritte/1', tasks: [task] }, null, 2);
}
