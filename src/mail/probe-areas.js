// The other half of the small Microsoft Graph in probe.js: calendar, contacts, tasks, short notes and OneNote.
// It refuses whatever Microsoft's pages do not describe: unknown fields, missing headers, calls nobody documents.
import { WEEKDAYS, addDays, addMonths, daysBetween, ianaZone, instant, wall, weekday } from '../core/times.js';
import { ZONES } from '../core/zones.js';

// Where the pages are silent it takes one of the possible ways. Those are listed here, and none of them is known to be true of the real service.
export const ASSUMED = {
  sameTransaction: 'Ein zweites Anlegen mit derselben transactionId liefert den vorhandenen Termin (existing) oder eine Ablehnung (refuse).',
  declined: 'Nach einer Absage verschwindet der Termin aus dem Kalender (goes) oder bleibt stehen (stays).',
  quiet: 'Erinnerung, Anzeige als, Farbe und Vertraulichkeit lösen beim Ändern keine Post aus.',
  followUp: 'Wer eine wiederkehrende Aufgabe abhakt, bekommt die nächste als neue Aufgabe.',
  dueNull: 'Fälligkeit und Erinnerung einer Aufgabe gehen mit null wieder weg.',
  allDay: 'Ganztägige Termine kommen in jeder gewünschten Zone mit ihren eigenen Tagen zurück.',
  foreignDelete: 'Löscht jemand Eingeladenes den Termin, geht keine Post hinaus.',
};
const DEFAULTS = { sameTransaction: 'existing', declined: 'goes', quiet: true, followUp: true, dueNull: true, emptyPage: false };

const ROOT = 'https://graph.microsoft.com/v1.0';
// The IANA names the page about dateTimeTimeZone lists. Vienna and Zurich are not among them.
const LISTED = 'UTC Etc/GMT Europe/Berlin Europe/Paris Europe/Budapest Europe/Warsaw Europe/London Europe/Istanbul Europe/Kyiv Europe/Moscow America/New_York America/Chicago America/Denver America/Los_Angeles Asia/Tokyo Asia/Shanghai Asia/Kolkata Asia/Dubai Australia/Sydney'.split(' ');
const NEVER = '0001-01-01T00:00:00Z';
const CHANGEABLE = 'attendees body categories end hideAttendees importance isAllDay isOnlineMeeting isReminderOn location locations onlineMeetingProvider recurrence reminderMinutesBeforeStart responseRequested sensitivity showAs start subject'.split(' ');
const EVENT = [...CHANGEABLE, 'id', 'changeKey', 'createdDateTime', 'lastModifiedDateTime', 'type', 'seriesMasterId', 'iCalUId', 'originalStart', 'originalStartTimeZone', 'originalEndTimeZone', 'organizer', 'isOrganizer', 'responseStatus', 'allowNewTimeProposals', 'isCancelled', 'isDraft', 'bodyPreview', 'onlineMeeting', 'onlineMeetingUrl', 'transactionId', 'webLink', 'hasAttachments', 'cancelledOccurrences', 'exceptionOccurrences', 'occurrenceId'];
const SILENT = ['isReminderOn', 'reminderMinutesBeforeStart', 'categories', 'showAs', 'sensitivity'];
const PERSON = 'displayName givenName surname middleName nickName initials title generation fileAs emailAddresses businessPhones homePhones mobilePhone imAddresses companyName department jobTitle officeLocation profession manager assistantName businessAddress homeAddress otherAddress businessHomePage birthday personalNotes categories children spouseName yomiCompanyName yomiGivenName yomiSurname parentFolderId'.split(' ');
const CONTACT = [...PERSON, 'id', 'changeKey', 'createdDateTime', 'lastModifiedDateTime', 'primaryEmailAddress', 'secondaryEmailAddress', 'tertiaryEmailAddress'];
const TASK = 'title body status importance dueDateTime startDateTime reminderDateTime isReminderOn completedDateTime recurrence categories'.split(' ');
const NOTE = 'id changeKey createdDateTime lastModifiedDateTime categories subject body bodyPreview isDeleted hasAttachments'.split(' ');

export function createAreas({ HELP, now, user, refuse, json, page, token, untoken, strip, bytesOf, rights, assume: wanted }) {
  const assume = { ...DEFAULTS, ...wanted };
  let counter = 0;
  let seq = 0;
  let oldest = 0;
  const next = (p) => p + String(++counter).padStart(5, '0');
  // Everything Microsoft would have mailed to other people because of a call: { kind, subject, to }.
  const mailed = [];
  const stamp = () => new Date(now()).toISOString();
  const touch = (x) => {
    x.seq = ++seq;
    x.changeKey = 'CK' + String(seq).padStart(6, '0');
    x.modified = stamp();
    return x;
  };
  const empty = (status) => ({ status, headers: {}, body: null });
  const may = (...names) => names.some((n) => rights.has(n)) || refuse(403, 'ErrorAccessDenied', 'Dem Schlüssel fehlt ein Recht: ' + names[0]);
  const only = (q, ...names) => {
    for (const k of q.keys()) if (!names.includes(k)) refuse(400, 'ErrorInvalidUrlQuery', 'Nicht belegt: ' + k);
  };
  const known = (data, names, what = 'Feld') => {
    for (const k of Object.keys(data)) if (!names.includes(k) && !k.startsWith('@odata')) refuse(400, 'RequestBodyRead', `${what} nicht belegt: ${k}`);
  };
  const typed = (o) => /^application\/json/.test(o.headers['content-type'] || '') || refuse(400, 'BadRequest', 'Content-Type fehlt.');
  const plainIds = (o) => o.immutable && refuse(400, 'BadRequest', 'IdType ist für diesen Bereich nicht belegt.');
  const pick = (full, select, names, ...always) => {
    if (!select) return full;
    for (const k of select) if (!names.includes(k)) refuse(400, 'RequestBroker--ParseUri', 'Unbekanntes Feld: ' + k);
    return Object.fromEntries([...always, ...select].filter((k) => full[k] !== undefined).map((k) => [k, full[k]]));
  };
  const selected = (q) => q.get('$select')?.split(',').filter(Boolean);
  const paged = (items, q, path, o) => {
    const top = q.get('$top') ?? q.get('top');
    if (top !== null && !(Number(top) >= 1 && Number(top) <= 1000)) refuse(400, 'ErrorInvalidUrlQuery', '$top');
    return page(items, (n) => {
      const p = new URLSearchParams(q);
      p.set('$skip', n);
      return ROOT + path + '?' + p;
    }, Number(top) || o.pageSize || 10, Number(q.get('$skip')) || 0);
  };
  // One round of changes for anything that carries a seq. mark: the name of the parameter in the link for the next round, the lists of To Do use an odd one.
  const delta = (path, q, o, { items, gone = [], show, allow = [], names, mark = '$deltatoken' }) => {
    const ref = q.get('$deltatoken') || q.get('$skiptoken');
    let s;
    if (ref) {
      s = untoken(ref);
      if (s.path !== path) refuse(400, 'syncStateInvalid', 'Der Abgleichstand gehört nicht hierher.');
      if (s.next !== undefined) {
        if (s.next < oldest) refuse(410, 'syncStateNotFound', 'Der Abgleichstand ist abgelaufen.', { Location: ROOT + path + '?$deltatoken=' });
        s = { ...s, from: s.next, to: seq, at: 0, next: undefined };
      }
    } else {
      only(q, ...allow);
      s = { path, select: selected(q), from: -1, to: seq, at: 0, wait: assume.emptyPage, more: q.get('$top') };
    }
    const link = (name, more) => ROOT + path + '?' + name + '=' + token({ ...s, ...more });
    if (s.wait) return { value: [], '@odata.nextLink': link('$skiptoken', { wait: false }) };
    const hits = [
      ...items.filter((x) => x.seq > s.from && x.seq <= s.to).map((x) => pick(show(x, s.from >= 0), s.select, names || [], 'id')),
      ...(s.from < 0 ? [] : gone.filter((x) => x.seq > s.from && x.seq <= s.to).map((x) => ({ id: x.shown || x.id, '@removed': { reason: 'deleted' } }))),
    ];
    return page(hits, (at) => link('$skiptoken', { at }), Number(s.more) || o.pageSize || 10, s.at, { '@odata.deltaLink': link(mark, { next: s.to, at: 0 }) });
  };

  // ---- times ----
  const zoneOf = (name) => (ZONES[name] || LISTED.includes(name) ? ianaZone(name) : refuse(400, 'TimeZoneNotSupportedException', 'Diese Zeitzone kennt die Liste nicht: ' + name));
  const moment = (x) => {
    if (!x || typeof x !== 'object') refuse(400, 'ErrorInvalidRequest', 'Zeitangabe fehlt.');
    known(x, ['dateTime', 'timeZone'], 'Zeitfeld');
    if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d{1,7})?)?$/.test(x.dateTime || '')) refuse(400, 'ErrorInvalidRequest', 'dateTime ist ohne Versatz zu schreiben: ' + x.dateTime);
    if (!x.timeZone) refuse(400, 'ErrorInvalidRequest', 'timeZone fehlt.');
    return instant(x.dateTime.slice(0, 19), zoneOf(x.timeZone));
  };
  const utc = (at) => ({ dateTime: wall(at, 'UTC') + '.0000000', timeZone: 'UTC' });

  // ---- calendar ----
  const calendars = new Map();
  const events = new Map();
  const lost = []; // deleted and cancelled events, the cancelled ones can still be read
  const addCalendar = (data) => {
    const c = touch({ id: next('KAL'), name: 'Kalender', color: 'auto', hexColor: '', isDefaultCalendar: !calendars.size, canEdit: true, canShare: true, canViewPrivateItems: true, isSharedWithMe: false, isRemovable: !!calendars.size, isTallyingResponses: !calendars.size, allowedOnlineMeetingProviders: ['teamsForBusiness'], defaultOnlineMeetingProvider: 'teamsForBusiness', owner: { name: user.displayName, address: user.mail }, ...data });
    calendars.set(c.id, c);
    return c.id;
  };
  addCalendar({});
  const showCalendar = ({ seq, modified, ...c }) => c;
  const main = () => [...calendars.values()].find((c) => c.isDefaultCalendar);
  const calendar = (id) => calendars.get(id) || refuse(404, 'ErrorItemNotFound', 'Kalender nicht gefunden.');
  const FIRST = (p) => Math.max(0, WEEKDAYS.indexOf(String(p.firstDayOfWeek || 'sunday').toLowerCase()));
  function* days({ pattern: p, range: r }) {
    const wanted = (p.daysOfWeek || []).map((d) => WEEKDAYS.indexOf(d.toLowerCase()));
    const n = p.interval;
    const month = r.startDate.slice(0, 7);
    const length = (m) => daysBetween(m + '-01', addMonths(m, 1) + '-01');
    const nth = (m) => {
      const all = Array.from({ length: length(m) }, (_, i) => addDays(m + '-01', i)).filter((d) => wanted.includes(weekday(d)));
      return p.index === 'last' ? all.at(-1) : all[['first', 'second', 'third', 'fourth'].indexOf(p.index || 'first')];
    };
    const fixed = (m) => m + '-' + String(Math.min(p.dayOfMonth, length(m))).padStart(2, '0');
    const year = (i) => `${Number(month.slice(0, 4)) + i * n}-${String(p.month).padStart(2, '0')}`;
    const step = {
      daily: (i) => [addDays(r.startDate, i * n)],
      weekly: (i) => {
        const begin = addDays(r.startDate, i * n * 7 - ((weekday(r.startDate) - FIRST(p) + 7) % 7));
        return Array.from({ length: 7 }, (_, d) => addDays(begin, d)).filter((d) => wanted.includes(weekday(d)));
      },
      absoluteMonthly: (i) => [fixed(addMonths(month, i * n))],
      relativeMonthly: (i) => [nth(addMonths(month, i * n))],
      absoluteYearly: (i) => [fixed(year(i))],
      relativeYearly: (i) => [nth(year(i))],
    }[p.type];
    let left = r.type === 'numbered' ? r.numberOfOccurrences : 5000;
    for (let i = 0; i < 5000; i++)
      for (const day of step(i)) {
        if (!day || day < r.startDate) continue;
        if (r.type === 'endDate' && day > r.endDate) return;
        if (left-- <= 0) return;
        yield day;
      }
  }
  // One day of a series as an event of its own.
  const occurrence = (e, day) => {
    const gap = daysBetween(e.start.dateTime.slice(0, 10), day);
    const shift = (x) => ({ ...x, dateTime: addDays(x.dateTime.slice(0, 10), gap) + x.dateTime.slice(10) });
    const own = e.exceptions[day];
    return { ...e, recurrence: null, start: shift(e.start), end: shift(e.end), ...own, id: e.id + '.' + day, type: own ? 'exception' : 'occurrence', seriesMasterId: e.id, originalStart: day, master: e, day };
  };
  const live = (e, day) => !e.cancelled.includes(day);
  const span = (e) => [moment(e.start), moment(e.end)];
  const within = (id, from, to) => {
    const out = [];
    const hit = (e) => {
      const [a, b] = span(e);
      return a < to && (b > from || a === b && a >= from);
    };
    for (const e of events.values()) {
      if (e.calendar !== id) continue;
      if (!e.recurrence) hit(e) && out.push(e);
      else
        for (const day of days(e.recurrence)) {
          if (instant(day, 'UTC') > to + 40 * 864e5) break;
          if (live(e, day) && hit(occurrence(e, day))) out.push(occurrence(e, day));
        }
    }
    return out;
  };
  const kept = (ref, all) => {
    const id = decodeURIComponent(ref).replace(/^kurz-/, '');
    const [head, day] = id.split('.');
    const e = events.get(head) || (all && lost.find((x) => x.id === head && x.readable));
    if (!e || (day && (!e.recurrence || ![...days(e.recurrence)].includes(day) || !live(e, day)))) refuse(404, 'ErrorItemNotFound', 'Termin nicht gefunden.');
    return day ? occurrence(e, day) : e;
  };
  // Without the wish for lasting keys others come back, as documented. Whoever mixes the two finds nothing again.
  const idOf = (x, o) => (o.immutable ? '' : 'kurz-') + x;
  const EMPTY = { displayName: '', locationType: 'default', uniqueIdType: 'unknown' };
  const showEvent = (e, o, select) => {
    const at = (x) => (e.isAllDay ? { dateTime: x.dateTime.slice(0, 10) + 'T00:00:00.0000000', timeZone: o.zone || 'UTC' } : { dateTime: wall(moment(x), zoneOf(o.zone || 'UTC')) + '.0000000', timeZone: o.zone || 'UTC' });
    const text = strip(e.body.content);
    const full = {
      '@odata.etag': `W/"${e.changeKey}"`,
      id: idOf(e.id, o),
      changeKey: e.changeKey,
      createdDateTime: e.created,
      lastModifiedDateTime: e.modified,
      subject: e.subject,
      body: e.body,
      bodyPreview: text.slice(0, 255),
      start: at(e.start),
      end: at(e.end),
      isAllDay: e.isAllDay,
      type: e.type || (e.recurrence ? 'seriesMaster' : 'singleInstance'),
      seriesMasterId: e.seriesMasterId ? idOf(e.seriesMasterId, o) : null,
      ...(e.originalStart && { originalStart: new Date(moment({ dateTime: e.originalStart + e.master.start.dateTime.slice(10), timeZone: e.start.timeZone })).toISOString().replace('.000Z', 'Z') }),
      ...(e.day && { occurrenceId: `OID.${idOf(e.seriesMasterId, o)}.${e.day}` }),
      // Microsoft fills in the fields that do not count and writes the days small.
      recurrence: e.recurrence && {
        pattern: { month: 0, dayOfMonth: 0, firstDayOfWeek: 'sunday', index: 'first', ...e.recurrence.pattern, daysOfWeek: (e.recurrence.pattern.daysOfWeek || []).map((d) => d.toLowerCase()) },
        range: { endDate: '0001-01-01', numberOfOccurrences: 0, recurrenceTimeZone: e.start.timeZone, ...e.recurrence.range },
      },
      originalStartTimeZone: e.start.timeZone,
      originalEndTimeZone: e.end.timeZone,
      location: e.location,
      locations: e.location.displayName ? [e.location] : [],
      attendees: e.attendees,
      organizer: { emailAddress: e.organizer },
      isOrganizer: e.isOrganizer,
      responseStatus: e.responseStatus,
      responseRequested: e.responseRequested,
      allowNewTimeProposals: e.allowNewTimeProposals,
      hideAttendees: e.hideAttendees,
      isCancelled: e.isCancelled,
      isDraft: false,
      isReminderOn: e.isReminderOn,
      reminderMinutesBeforeStart: e.reminderMinutesBeforeStart,
      showAs: e.showAs,
      sensitivity: e.sensitivity,
      importance: e.importance,
      categories: e.categories,
      hasAttachments: false,
      iCalUId: 'UID' + e.id,
      isOnlineMeeting: e.isOnlineMeeting,
      onlineMeetingProvider: e.onlineMeetingProvider,
      onlineMeeting: e.onlineMeeting,
      onlineMeetingUrl: null,
      webLink: 'https://outlook.office365.com/owa/?itemid=' + e.id + '&exvsurl=1&path=/calendar/item',
      ...(e.transactionId && !e.day && { transactionId: e.transactionId }),
    };
    if (select?.includes('cancelledOccurrences')) full.cancelledOccurrences = (e.cancelled || []).map((d) => `OID.${idOf(e.id, o)}.${d}`);
    if (select?.includes('exceptionOccurrences')) full.exceptionOccurrences = Object.keys(e.exceptions || {}).map((d) => showEvent(occurrence(e, d), o));
    return structuredClone(pick(full, select, EVENT, '@odata.etag', 'id'));
  };
  const PATTERN = { daily: [], weekly: ['daysOfWeek'], absoluteMonthly: ['dayOfMonth'], relativeMonthly: ['daysOfWeek'], absoluteYearly: ['dayOfMonth', 'month'], relativeYearly: ['daysOfWeek', 'month'] };
  const MORE = { weekly: ['firstDayOfWeek'], relativeMonthly: ['index'], relativeYearly: ['index'] };
  const RANGE = { endDate: ['endDate'], noEnd: [], numbered: ['numberOfOccurrences'] };
  const checkRepeat = (r, start) => {
    const no = (text) => refuse(400, 'ErrorInvalidRequest', 'Serie: ' + text);
    known(r, ['pattern', 'range'], 'Serienfeld');
    const { type, interval, ...p } = r.pattern || {};
    const needs = PATTERN[type] || no('type');
    if (!(Number.isInteger(interval) && interval > 0)) no('interval');
    for (const k of needs) if (!p[k] || (Array.isArray(p[k]) && !p[k].length)) no(k + ' fehlt');
    known(p, [...needs, ...(MORE[type] || [])], 'Serienfeld');
    for (const d of [...(p.daysOfWeek || []), ...(p.firstDayOfWeek ? [p.firstDayOfWeek] : [])]) if (!WEEKDAYS.includes(d.toLowerCase())) no('Wochentag');
    if (p.index && !['first', 'second', 'third', 'fourth', 'last'].includes(p.index)) no('index');
    const { type: kind, startDate, recurrenceTimeZone, ...x } = r.range || {};
    known(x, RANGE[kind] || no('range.type'), 'Serienfeld');
    for (const k of RANGE[kind]) if (!x[k]) no(k + ' fehlt');
    if (startDate !== start.dateTime.slice(0, 10)) no('startDate ist nicht der Tag des ersten Termins');
  };
  const checkPeople = (list) => {
    if (!Array.isArray(list) || list.length > 500) refuse(400, 'ErrorInvalidRequest', 'attendees');
    return list.map((a) => {
      known(a, ['emailAddress', 'type', 'status', 'proposedNewTime'], 'Teilnehmerfeld');
      known(a.emailAddress || {}, ['name', 'address'], 'Adressfeld');
      if (!/^[^\s@]+@[^\s@]+$/.test(a.emailAddress?.address || '')) refuse(400, 'ErrorInvalidRecipients', 'Ungültige Adresse.');
      if (a.type && !['required', 'optional', 'resource'].includes(a.type)) refuse(400, 'ErrorInvalidRequest', 'attendee.type');
      return { type: a.type || 'required', status: a.status || { response: 'none', time: NEVER }, emailAddress: { name: a.emailAddress.name || a.emailAddress.address, address: a.emailAddress.address } };
    });
  };
  const among = (x, k, list) => x[k] === undefined || list.includes(x[k]) || refuse(400, 'ErrorInvalidRequest', k + ': ' + x[k]);
  // The parts of an event that create and change have in common, checked and in the form they are kept in.
  const checkEvent = (data, e, where) => {
    const out = { ...data };
    if ((data.start || data.end || data.isAllDay !== undefined) && !(data.start && data.end)) refuse(400, 'ErrorInvalidRequest', 'start und end gehören zusammen.');
    const all = data.isAllDay ?? e?.isAllDay ?? false;
    if (data.start) {
      const [a, b] = [moment(data.start), moment(data.end)];
      if (b < a) refuse(400, 'ErrorCalendarEndDateIsEarlierThanStartDate', 'Das Ende liegt vor dem Anfang.');
      if (all && (![data.start, data.end].every((x) => /T00:00(:00(\.0+)?)?$/.test(x.dateTime)) || data.start.timeZone !== data.end.timeZone || a === b)) refuse(400, 'ErrorInvalidRequest', 'Ganztägig heißt von Mitternacht bis Mitternacht in derselben Zone.');
    }
    if (data.recurrence) checkRepeat(data.recurrence, data.start || e.start);
    if (data.attendees) out.attendees = checkPeople(data.attendees);
    if (data.body) {
      known(data.body, ['contentType', 'content'], 'Textfeld');
      out.body = /^text$/i.test(data.body.contentType) ? { contentType: 'html', content: '<html><body>' + data.body.content.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\r?\n/g, '<br>\r\n') + '</body></html>' } : { contentType: 'html', content: data.body.content };
    }
    if (data.location) out.location = { ...EMPTY, ...data.location };
    among(data, 'showAs', ['free', 'tentative', 'busy', 'oof', 'workingElsewhere', 'unknown']);
    among(data, 'sensitivity', ['normal', 'personal', 'private', 'confidential']);
    among(data, 'importance', ['low', 'normal', 'high']);
    if (data.isOnlineMeeting && !e?.isOnlineMeeting) {
      const provider = data.onlineMeetingProvider || where.defaultOnlineMeetingProvider;
      if (!where.allowedOnlineMeetingProviders.includes(provider)) refuse(400, 'ErrorInvalidRequest', 'Dieser Anbieter geht in diesem Kalender nicht.');
      Object.assign(out, { onlineMeetingProvider: provider, onlineMeeting: { joinUrl: 'https://teams.microsoft.com/l/meetup-join/' + next('T') } });
    } else if (e && (data.isOnlineMeeting === false || (data.onlineMeetingProvider && data.onlineMeetingProvider !== e.onlineMeetingProvider))) refuse(400, 'ErrorInvalidRequest', 'Eine Onlinebesprechung bleibt eine.');
    delete out.locations;
    return out;
  };
  const addEvent = (data, id = main().id) => {
    const e = touch({
      id: next('E'), calendar: id, created: stamp(), subject: '', body: { contentType: 'html', content: '' }, isAllDay: false, recurrence: null, location: EMPTY, attendees: [], isOrganizer: true,
      organizer: { name: user.displayName, address: user.mail }, responseStatus: { response: 'organizer', time: NEVER }, responseRequested: true, allowNewTimeProposals: true, hideAttendees: false, isCancelled: false,
      isReminderOn: true, reminderMinutesBeforeStart: 15, showAs: 'busy', sensitivity: 'normal', importance: 'normal', categories: [], isOnlineMeeting: false, onlineMeetingProvider: 'unknown', onlineMeeting: null, exceptions: {}, cancelled: [],
      ...data,
    });
    events.set(e.id, e);
    return e;
  };
  const mine = (a) => a.toLowerCase() === user.mail.toLowerCase();
  const mail = (kind, e, list) => {
    const to = [...new Set(list)].filter((a) => !mine(a));
    if (to.length) mailed.push({ kind, subject: e.subject, to });
  };
  const all = (e) => e.attendees.map((a) => a.emailAddress.address);
  const createEvent = (c, data, o) => {
    known(data, [...CHANGEABLE, 'transactionId', 'allowNewTimeProposals']);
    if (!c.canEdit) refuse(403, 'ErrorAccessDenied', 'Dieser Kalender lässt sich nur lesen.');
    if (!data.start || !data.end) refuse(400, 'ErrorInvalidRequest', 'start und end fehlen.');
    const twin = data.transactionId && [...events.values()].find((e) => e.transactionId === data.transactionId);
    if (twin) return assume.sameTransaction === 'existing' ? json(201, showEvent(twin, o)) : refuse(409, 'ErrorDuplicateTransactionId', 'Diesen Termin gibt es schon.');
    const e = addEvent(checkEvent(data, null, c), c.id);
    mail('invite', e, all(e));
    return json(201, showEvent(e, o));
  };
  const patchEvent = (e, data, o) => {
    known(data, CHANGEABLE);
    const host = e.master || e;
    const c = calendar(host.calendar);
    if (!c.canEdit) refuse(403, 'ErrorAccessDenied', 'Dieser Kalender lässt sich nur lesen.');
    if (e.master && data.recurrence !== undefined) refuse(400, 'ErrorInvalidRequest', 'Eine Folge hat kein eigenes Muster.');
    const next = checkEvent(data, e, c);
    const before = all(e);
    if (e.isOnlineMeeting && data.body && !data.body.content.includes(e.onlineMeeting?.joinUrl)) next.onlineMeeting = null;
    if (e.master && data.start) {
      const row = [...days(host.recurrence)].filter((d) => live(host, d));
      const at = row.indexOf(e.day);
      const day = (d) => occurrence(host, d).start.dateTime.slice(0, 10);
      const to = data.start.dateTime.slice(0, 10);
      if ((at > 0 && to <= day(row[at - 1])) || (row[at + 1] && to >= day(row[at + 1]))) refuse(400, 'ErrorOccurrenceCrossingBoundary', 'Modified occurrence is crossing or overlapping adjacent occurrence.');
    }
    const own = Object.keys(e.exceptions || {}).length;
    if (e.master) host.exceptions[e.day] = { ...host.exceptions[e.day], ...next };
    else {
      Object.assign(e, next);
      if (data.start || data.recurrence) e.exceptions = {};
    }
    touch(host);
    const e2 = e.master ? occurrence(host, e.day) : e;
    const keys = Object.keys(data);
    if (e.isOrganizer && keys.some((k) => !SILENT.includes(k) || !assume.quiet)) {
      const after = all(e2);
      if (keys.every((k) => k === 'attendees')) {
        mail('invite', e2, after.filter((a) => !before.includes(a)));
        mail('cancel', e2, before.filter((a) => !after.includes(a)));
      } else for (let i = 0; i <= (e.master ? 0 : own); i++) mail('update', e2, [...after, ...before]);
    }
    return json(200, showEvent(e2, o));
  };
  const drop = (e, readable) => {
    if (e.master) return void (e.master.cancelled.push(e.day), touch(e.master));
    events.delete(e.id);
    lost.push(touch(Object.assign(e, { readable })));
  };
  const answerEvent = (e, verb, data) => {
    known(data, ['comment', 'sendResponse', ...(verb === 'accept' ? [] : ['proposedNewTime'])]);
    if (e.isOrganizer) refuse(400, 'ErrorInvalidRequest', "Your request can't be completed. You're the meeting organizer.");
    if (data.proposedNewTime && (!e.allowNewTimeProposals || data.sendResponse === false)) refuse(400, 'ErrorInvalidRequest', 'Kein Vorschlag möglich.');
    const response = { accept: 'accepted', tentativelyAccept: 'tentativelyAccepted', decline: 'declined' }[verb];
    if (data.sendResponse !== false) mail('answer:' + response, e, [e.organizer.address]);
    if (response === 'declined' && assume.declined === 'goes') return drop(e, true);
    const state = { responseStatus: { response, time: stamp() }, showAs: { accepted: 'busy', declined: 'free' }[response] || 'tentative' };
    if (e.master) e.master.exceptions[e.day] = { ...e.master.exceptions[e.day], ...state };
    else Object.assign(e, state);
    touch(e.master || e);
  };
  const ordered = (list) => list.sort((a, b) => moment(a.start) - moment(b.start));
  const view = (q, id, o, path) => {
    only(q, 'startDateTime', 'endDateTime', '$top', '$select', '$skip');
    const [from, to] = ['startDateTime', 'endDateTime'].map((k) => {
      const text = q.get(k) || refuse(400, 'ErrorInvalidRequest', k + ' fehlt.');
      return Date.parse(/(Z|[+-]\d\d:\d\d)$/.test(text) ? text : text + 'Z') || refuse(400, 'ErrorInvalidRequest', k);
    });
    const select = selected(q);
    if (select?.some((k) => /^(created|lastModified)DateTime$/.test(k))) refuse(400, 'ErrorInvalidRequest', '$select geht dafür hier nicht.');
    return json(200, paged(ordered(within(id, from, to)).map((e) => showEvent(e, o, select)), q, path, o));
  };

  // ---- contacts ----
  const HOME = 'KON-HAUPT';
  const groups = new Map([[HOME, touch({ id: HOME, displayName: 'Contacts', parentFolderId: 'KON-WURZEL' })]]);
  const people = new Map();
  const left = []; // { id, folder, seq } for the changes of a folder
  const addGroup = (displayName, parentFolderId = HOME) => {
    const g = touch({ id: next('KON'), displayName, parentFolderId });
    groups.set(g.id, g);
    return g.id;
  };
  const showGroup = (g) => ({ id: g.id, displayName: g.displayName, parentFolderId: g.parentFolderId });
  const group = (id) => groups.get(decodeURIComponent(id)) || refuse(404, 'ErrorItemNotFound', 'Ordner nicht gefunden.');
  const MANY = ['emailAddresses', 'businessPhones', 'homePhones', 'imAddresses', 'categories', 'children'];
  const NONE = Object.fromEntries(PERSON.map((k) => [k, MANY.includes(k) ? [] : /Address$/.test(k) ? {} : null]));
  const whole = (x) => x.displayName || [x.givenName, x.surname].filter(Boolean).join(' ') || x.companyName || x.emailAddresses?.[0]?.address || '';
  const addContact = (data, folder = HOME) => {
    const x = touch({ ...NONE, personalNotes: '', id: next('P'), created: stamp(), ...data, parentFolderId: folder });
    x.displayName = whole(x);
    people.set(x.id, x);
    return x;
  };
  const showContact = (x, o, select) => {
    const { seq, modified, created, ...rest } = x;
    const [a = null, b = null, c = null] = x.emailAddresses;
    return structuredClone(pick({ '@odata.etag': `W/"${x.changeKey}"`, ...rest, id: idOf(x.id, o), createdDateTime: created, lastModifiedDateTime: modified, primaryEmailAddress: a, secondaryEmailAddress: b, tertiaryEmailAddress: c }, select, CONTACT, '@odata.etag', 'id'));
  };
  const contact = (ref, folder) => {
    const x = people.get(decodeURIComponent(ref).replace(/^kurz-/, ''));
    return x && (!folder || x.parentFolderId === folder) ? x : refuse(404, 'ErrorItemNotFound', 'Kontakt nicht gefunden.');
  };
  const checkContact = (data) => {
    known(data, PERSON);
    for (const k of ['homeAddress', 'businessAddress', 'otherAddress']) if (data[k]) known(data[k], ['street', 'city', 'state', 'countryOrRegion', 'postalCode'], 'Anschriftfeld');
    for (const a of data.emailAddresses || []) known(a, ['name', 'address'], 'Adressfeld');
    if (data.birthday && !/^\d{4}-\d\d-\d\d(T|$)/.test(data.birthday)) refuse(400, 'ErrorInvalidRequest', 'birthday');
    return data;
  };
  const listContacts = (q, o, folder, path) => {
    only(q, '$top', '$skip', '$select', '$filter', '$orderby');
    let list = [...people.values()].filter((x) => x.parentFolderId === folder);
    const filter = q.get('$filter');
    if (filter) {
      const hit = /^emailAddresses\/any\(a:a\/address eq '((?:[^']|'')+)'\)$/.exec(filter) || refuse(400, 'ErrorInvalidUrlQueryFilter', 'Dieser Filter geht bei Kontakten nicht.');
      const wanted = hit[1].replace(/''/g, "'").toLowerCase();
      list = list.filter((x) => x.emailAddresses.some((a) => a.address?.toLowerCase() === wanted));
    }
    return json(200, paged(list.map((x) => showContact(x, o, selected(q))), q, path, o));
  };

  // ---- tasks ----
  const lists = new Map();
  const todo = new Map();
  const ended = []; // { id, list, seq }
  const addList = (displayName, wellknownListName = 'none', more = {}) => {
    const l = touch({ id: next('L'), displayName, isOwner: true, isShared: false, wellknownListName, ...more });
    lists.set(l.id, l);
    return l.id;
  };
  addList('Aufgaben', 'defaultList');
  addList('Gekennzeichnete E-Mails', 'flaggedEmails');
  const showList = ({ seq, modified, changeKey, ...l }) => ({ '@odata.etag': `W/"${changeKey}"`, ...l });
  const listOf = (ref) => lists.get(decodeURIComponent(ref)) || refuse(404, 'ErrorItemNotFound', 'Liste nicht gefunden.');
  const task = (l, ref) => {
    const t = todo.get(decodeURIComponent(ref));
    return t && t.list === l.id ? t : refuse(404, 'ErrorItemNotFound', 'Aufgabe nicht gefunden.');
  };
  const LINK = ['webUrl', 'applicationName', 'displayName', 'externalId'];
  const checkTask = (data, changing) => {
    known(data, changing ? TASK : [...TASK, 'linkedResources']);
    among(data, 'status', ['notStarted', 'inProgress', 'completed', 'waitingOnOthers', 'deferred']);
    among(data, 'importance', ['low', 'normal', 'high']);
    if (changing && data.body && !/^html$/i.test(data.body.contentType)) refuse(400, 'RequestBodyRead', 'Beim Ändern nimmt der Text nur HTML.');
    const out = { ...data };
    for (const k of ['dueDateTime', 'startDateTime', 'reminderDateTime', 'completedDateTime'])
      if (data[k] === null) assume.dueNull || refuse(400, 'RequestBodyRead', k + ' nimmt kein null.');
      else if (data[k]) {
        moment(data[k]);
        // Only the day of a due date survives, and it comes back as midnight of the zone it was sent in.
        out[k] = utc(moment(k === 'reminderDateTime' || k === 'completedDateTime' ? data[k] : { ...data[k], dateTime: data[k].dateTime.slice(0, 10) + 'T00:00:00' }));
      }
    if (data.recurrence) checkRepeat(data.recurrence, { dateTime: data.recurrence.range?.startDate || '' });
    for (const l of data.linkedResources || []) known(l, LINK, 'Verweisfeld');
    return out;
  };
  const addTask = (list, { linkedResources = [], checklistItems = [], attachments = [], ...data }) => {
    const t = touch({ id: next('A'), list, created: stamp(), title: '', body: { content: '', contentType: 'text' }, status: 'notStarted', importance: 'normal', isReminderOn: false, categories: [], ...data, links: linkedResources.map((l) => ({ id: next('V'), ...l })), steps: checklistItems.map((s) => ({ id: next('S'), createdDateTime: stamp(), isChecked: false, ...s })), files: attachments.map((a) => ({ id: next('D'), lastModifiedDateTime: stamp(), contentType: 'application/octet-stream', ...a, size: bytesOf(a.contentBytes || '').length })) });
    if (t.status === 'completed') t.completedDateTime ||= utc(now());
    todo.set(t.id, t);
    return t;
  };
  const showTask = (t) => {
    const { seq, list, modified, created, changeKey, links, steps, files, ...rest } = t;
    for (const k of ['dueDateTime', 'startDateTime', 'reminderDateTime', 'completedDateTime', 'recurrence']) if (!rest[k]) delete rest[k];
    return structuredClone({ '@odata.etag': `W/"${changeKey}"`, ...rest, createdDateTime: created, lastModifiedDateTime: modified, hasAttachments: files.length > 0, ...(links.length && { linkedResources: links }) });
  };
  const patchTask = (t, data) => {
    const was = t.status;
    Object.assign(t, checkTask(data, true));
    if (t.status === 'completed') t.completedDateTime ||= utc(now());
    else t.completedDateTime = null;
    touch(t);
    if (was !== 'completed' && t.status === 'completed' && t.recurrence && assume.followUp) {
      const day = (t.dueDateTime ? wall(moment(t.dueDateTime), 'Europe/Berlin') : t.recurrence.range.startDate).slice(0, 10);
      const then = [...days(t.recurrence)].find((d) => d > day);
      if (then) addTask(t.list, { title: t.title, body: t.body, importance: t.importance, categories: t.categories, recurrence: t.recurrence, dueDateTime: utc(instant(then, 'Europe/Berlin')) });
    }
    return t;
  };

  // ---- short notes ----
  const notes = new Map();
  const torn = [];
  const checkNote = (data) => {
    known(data, ['subject', 'body', 'categories']);
    if (data.body) known(data.body, ['contentType', 'content'], 'Textfeld'), among(data.body, 'contentType', ['text', 'html']);
    return data;
  };
  const addNote = ({ attachments = [], ...data }) => {
    const n = touch({ id: next('N'), created: stamp(), subject: '', categories: [], ...data, files: attachments.map((a) => ({ '@odata.type': '#microsoft.graph.fileAttachment', id: next('B'), isInline: true, ...a, contentBytes: undefined, size: bytesOf(a.contentBytes || '').length })) });
    notes.set(n.id, n);
    return n;
  };
  const showNote = (n) =>
    structuredClone({ id: n.id, changeKey: n.changeKey, createdDateTime: n.created, lastModifiedDateTime: n.modified, categories: n.categories, subject: n.subject, body: n.body, bodyPreview: strip(n.body.content).slice(0, 255), isDeleted: false, hasAttachments: n.files.length > 0 });
  const note = (ref) => notes.get(decodeURIComponent(ref)) || refuse(404, 'ErrorItemNotFound', 'Notiz nicht gefunden.');
  const match = (n, o) => {
    const key = o.headers['if-match'];
    if (key === undefined) return;
    if (!/^".*"$/.test(key)) refuse(400, 'BadRequest', 'If-Match steht in Anführungszeichen.');
    if (key.slice(1, -1) !== n.changeKey) refuse(412, 'ErrorIrresolvableConflict', 'Die Notiz wurde inzwischen geändert.');
  };

  // ---- OneNote ----
  const books = [];
  const sections = new Map();
  const pages = new Map();
  const resources = new Map();
  const calls = [];
  const addPage = (section, data) => {
    const p = { id: next('1-S'), createdDateTime: stamp(), lastModifiedDateTime: stamp(), level: 0, order: sections.get(section).pages.length, ...data };
    pages.set(p.id, p);
    sections.get(section).pages.push(p.id);
    return p.id;
  };
  const web = (name) => ({ oneNoteClientUrl: { href: 'onenote:https://ablage.hafen.example/' + encodeURIComponent(name) }, oneNoteWebUrl: { href: 'https://ablage.hafen.example/' + encodeURIComponent(name) } });
  const makeSection = (displayName) => {
    const s = { id: next('1-A'), displayName, isDefault: false, pages: [] };
    sections.set(s.id, s);
    return s;
  };
  // { name, sections: [names], groups: [{ name, sections, groups }] }, returns the keys of all sections by name
  const addBook = (tree) => {
    const build = (x, p) => ({ id: next(p), displayName: x.name, sections: (x.sections || []).map(makeSection), groups: (x.groups || []).map((g) => build(g, '1-G')) });
    const book = { ...build(tree, '1-B'), isDefault: !books.length, isShared: false, userRole: 'Owner' };
    books.push(book);
    const ids = {};
    const walk = (x) => (x.sections.forEach((s) => (ids[s.displayName] = s.id)), x.groups.forEach(walk));
    walk(book);
    return ids;
  };
  const addResource = (bytes) => {
    const id = '0-' + next('bild') + '!1-1';
    resources.set(id, bytes);
    return ROOT + '/me/onenote/resources/' + id + '/$value';
  };
  const showSection = (s) => ({ id: s.id, displayName: s.displayName, isDefault: s.isDefault, links: web(s.displayName), pagesUrl: `${ROOT}/me/onenote/sections/${s.id}/pages` });
  const showGroupOf = (g, depth) => ({ id: g.id, displayName: g.displayName, sectionsUrl: `${ROOT}/me/onenote/sectionGroups/${g.id}/sections`, sectionGroupsUrl: `${ROOT}/me/onenote/sectionGroups/${g.id}/sectionGroups`, ...(depth > 0 && { sections: g.sections.map(showSection), sectionGroups: g.groups.map((x) => showGroupOf(x, depth - 1)) }) });
  const showBook = (b, expand) => ({
    id: b.id, displayName: b.displayName, isDefault: b.isDefault, isShared: b.isShared, userRole: b.userRole, links: web(b.displayName), lastModifiedDateTime: stamp(),
    ...(/\bsections\b/.test(expand) && { sections: b.sections.map(showSection) }),
    ...(/sectionGroups/.test(expand) && { sectionGroups: b.groups.map((g) => showGroupOf(g, /levels=max/.test(expand) ? 99 : 1)) }),
  });
  const showPage = (p, level) => ({ id: p.id, title: p.title, createdDateTime: p.createdDateTime, lastModifiedDateTime: p.lastModifiedDateTime, links: web(p.title), contentUrl: `${ROOT}/me/onenote/pages/${p.id}/content`, ...(level && { level: p.level, order: p.order }) });
  const brake = () => {
    const t = now();
    calls.push(t);
    const since = (ms) => calls.filter((x) => x > t - ms).length;
    // This service names no time to wait.
    if (since(6e4) > 120 || since(36e5) > 400) refuse(429, '20166', 'Too many requests.');
  };
  const wantsJson = (o) => /application\/json/.test(o.headers.accept || '') || refuse(406, 'NotAcceptable', 'Accept: application/json fehlt.');

  async function route(method, path, q, data, o) {
    let hit;
    const is = (verb, pattern) => method === verb && (hit = pattern.exec(path));
    // Calendars and contact folders can be reached on several ways that mean the same.
    path = path.replace(/^\/me\/calendarGroups\/[^/]+\/calendars/i, '/me/calendars').replace(/^(\/me\/contactFolders\/[^/]+)(?:\/childFolders\/([^/]+))+(\/contacts.*)$/i, '/me/contactFolders/$2$3');

    if (/^\/me\/(calendar|events|reminderView)/i.test(path)) {
      method === 'GET' ? may('Calendars.ReadWrite', 'Calendars.Read') : may('Calendars.ReadWrite');
      if (is('POST', /^\/me\/calendar\/getSchedule$/i)) {
        known(data, ['schedules', 'startTime', 'endTime', 'availabilityViewInterval']);
        const from = moment(data.startTime), to = moment(data.endTime), step = data.availabilityViewInterval * 60000;
        if (!(from < to && step >= 300000 && (to - from) / step <= 288 && data.schedules.length <= 20)) refuse(400, 'ErrorInvalidRequest', 'Zeitraum oder Anzahl ungültig.');
        const appointments = within(main().id, from, to).filter((e) => !e.isCancelled && !['free', 'workingElsewhere'].includes(e.showAs)).map(span);
        return json(200, { value: data.schedules.map((scheduleId, n) => {
          let availabilityView = '';
          for (let t = from; t < to; t += step) {
            const time = wall(t, 'Europe/Berlin').slice(11, 16);
            const busy = n === 0 ? appointments.some(([a, b]) => a < t + step && b > t) : time >= '10:00' && time < '10:30';
            availabilityView += busy ? '2' : '0';
          }
          return { scheduleId, availabilityView };
        }) });
      }
      if (is('GET', /^\/me\/calendars$/i)) return json(200, paged([...calendars.values()].map(showCalendar), (only(q, '$top', '$skip', '$select'), q), path, o));
      if (HELP && is('GET', /^\/me\/calendars\/delta$/i)) return json(200, delta(path, q, o, { items: [...calendars.values()], show: showCalendar, allow: ['$select'], names: Object.keys(showCalendar(main())) }));
      if (HELP && is('GET', /^\/me\/calendarView\/delta$/i)) return json(200, viewDelta(q, o));
      if (is('GET', /^\/me\/(?:calendar|calendars\/([^/]+))\/calendarView$/i)) return view(q, calendar(hit[1] ? decodeURIComponent(hit[1]) : main().id).id, o, path);
      if (is('POST', /^\/me\/(?:events|calendar\/events|calendars\/([^/]+)\/events)$/i)) return createEvent(calendar(hit[1] ? decodeURIComponent(hit[1]) : main().id), data, o);
      if ((hit = /^\/me\/(?:calendar\/|calendars\/([^/]+)\/)?events\/([^/]+)(?:\/(\w+))?$/i.exec(path))) {
        const verb = hit[3];
        const e = kept(hit[2], method === 'GET');
        if (hit[1] && (e.master || e).calendar !== decodeURIComponent(hit[1])) refuse(404, 'ErrorItemNotFound', 'Termin nicht in diesem Kalender.');
        if (!verb) {
          if (method === 'GET') {
            only(q, '$select', '$expand');
            const more = q.get('$expand');
            if (more && more !== 'exceptionOccurrences') refuse(400, 'BadRequest', '$expand');
            return json(200, showEvent(e, o, selected(q)));
          }
          if (method === 'PATCH') return patchEvent(e, data, o);
          if (method === 'DELETE') {
            if (!calendar((e.master || e).calendar).canEdit) refuse(403, 'ErrorAccessDenied', 'Dieser Kalender lässt sich nur lesen.');
            if (e.isOrganizer) mail('cancel', e, all(e));
            drop(e, false);
            return empty(204);
          }
        }
        if (HELP && method === 'GET' && verb === 'instances') {
          only(q, 'startDateTime', 'endDateTime', '$select', '$top', '$skip');
          const [from, to] = ['startDateTime', 'endDateTime'].map((k) => Date.parse((q.get(k) || refuse(400, 'ErrorInvalidRequest', k)).slice(0, 19) + 'Z'));
          return json(200, paged(within(e.calendar, from, to).filter((x) => x.master === e).map((x) => showEvent(x, o, selected(q))), q, path, o));
        }
        if (method === 'POST') {
          if (['accept', 'tentativelyAccept', 'decline'].includes(verb)) return typed(o), answerEvent(e, verb, data), empty(202);
          if (verb === 'cancel') {
            known(data, ['Comment', 'comment']);
            if (!e.isOrganizer) refuse(400, 'ErrorAccessDenied', "Your request can't be completed. You need to be an organizer to cancel a meeting.");
            mail('cancel', e, all(e));
            drop(e, true);
            return empty(202);
          }
          if (HELP && verb === 'forward') {
            known(data, ['Comment', 'ToRecipients']);
            mail('forward', e, data.ToRecipients.map((r) => r.EmailAddress.Address));
            if (!e.isOrganizer) mail('forwarded', e, [e.organizer.address]);
            return empty(202);
          }
          if (verb === 'dismissReminder' || verb === 'snoozeReminder') {
            if (verb === 'dismissReminder') known(data, []);
            else typed(o), known(data, ['newReminderTime']), moment(data.newReminderTime);
            const state = { fire: verb === 'snoozeReminder' ? moment(data.newReminderTime) : null, quiet: verb === 'dismissReminder' };
            if (e.master) e.master.exceptions[e.day] = { ...e.master.exceptions[e.day], ...state };
            else Object.assign(e, state);
            return empty(200);
          }
        }
      }
      if (HELP && is('GET', /^\/me\/reminderView\(startDateTime='([^']+)',endDateTime='([^']+)'\)$/i)) {
        const list = [...calendars.keys()].flatMap((id) => within(id, Date.parse(hit[1].slice(0, 19) + 'Z'), Date.parse(hit[2].slice(0, 19) + 'Z'))).filter((e) => e.isReminderOn && !e.quiet);
        const at = (t) => ({ dateTime: wall(t, 'UTC') + '.0000000', timeZone: 'UTC' });
        return json(200, { value: list.map((e) => ({ eventId: 'kurz-' + e.id, changeKey: e.changeKey, eventSubject: e.subject, eventStartTime: at(moment(e.start)), eventEndTime: at(moment(e.end)), eventLocation: { displayName: e.location.displayName }, eventWebLink: 'https://outlook.office365.com/owa/?itemid=' + e.id, reminderFireTime: at(e.fire || moment(e.start) - e.reminderMinutesBeforeStart * 6e4) })) });
      }
      return null;
    }
    if (HELP && is('GET', /^\/me\/outlook\/supportedTimeZones(\(TimeZoneStandard=microsoft\.graph\.timeZoneStandard'(Iana|Windows)'\))?$/i))
      return json(200, { value: (hit[2] === 'Iana' ? LISTED : Object.keys(ZONES)).map((alias) => ({ alias, displayName: alias })) });

    if (/^\/me\/contact/i.test(path)) {
      method === 'GET' ? may('Contacts.ReadWrite', 'Contacts.Read') : may('Contacts.ReadWrite');
      if (is('GET', /^\/me\/contactFolders$/i)) return json(200, paged([...groups.values()].map(showGroup), (only(q, '$top', '$skip', '$select'), q), path, o));
      if (HELP && is('GET', /^\/me\/contactFolders\/delta$/i)) return json(200, delta(path, q, o, { items: [...groups.values()], show: showGroup, allow: ['$select'], names: ['id', 'displayName', 'parentFolderId'] }));
      if (HELP && is('GET', /^\/me\/contactFolders\/([^/]+)\/childFolders$/i)) return json(200, paged([...groups.values()].filter((g) => g.parentFolderId === group(hit[1]).id).map(showGroup), q, path, o));
      if (HELP && is('GET', /^\/me\/contactFolders\/([^/]+)$/i)) return json(200, showGroup(group(hit[1])));
      if (HELP && is('GET', /^\/me\/contactFolders\/([^/]+)\/contacts\/delta$/i)) {
        const { id } = group(hit[1]);
        return json(200, delta(path, q, o, { items: [...people.values()].filter((x) => x.parentFolderId === id), gone: left.filter((x) => x.folder === id).map((x) => ({ ...x, shown: idOf(x.id, o) })), show: (x) => showContact(x, o), allow: ['$select'], names: CONTACT }));
      }
      const [, where, rest = ''] = /^\/me\/(?:contactFolders\/([^/]+)\/)?contacts(\/.*)?$/i.exec(path) || [];
      const folder = where ? group(where).id : null;
      if (rest === '' && method === 'GET') return listContacts(q, o, folder || HOME, path);
      if (rest === '' && method === 'POST') return typed(o), json(201, showContact(addContact(checkContact(data), folder || HOME), o));
      if ((hit = /^\/([^/]+)$/.exec(rest)) && hit[1] !== 'delta') {
        if (method === 'GET') return json(200, showContact(contact(hit[1], folder), o, selected(q)));
        // The page names the bare way for the main folder only.
        const x = contact(hit[1], folder || HOME);
        if (method === 'DELETE') return people.delete(x.id), left.push(touch({ id: x.id, folder: x.parentFolderId })), empty(204);
        if (method === 'PATCH') {
          typed(o);
          Object.assign(x, checkContact(data));
          // A name that does not come along is made up anew, whatever stood there.
          if (data.displayName === undefined) x.displayName = whole({ ...x, displayName: '' });
          return json(200, showContact(touch(x), o));
        }
      }
      if (HELP && /^\/[^/]+\/photo(\/\$value)?$/.test(rest)) refuse(404, 'ImageNotFound', 'Kein Bild.');
      return null;
    }

    if (/^\/me\/todo\//i.test(path)) {
      plainIds(o);
      method === 'GET' && !/\/delta$/.test(path) ? may('Tasks.ReadWrite', 'Tasks.Read') : may('Tasks.ReadWrite');
      if (is('GET', /^\/me\/todo\/lists$/i)) return json(200, paged([...lists.values()].map(showList), q, path, o));
      if (is('GET', /^\/me\/todo\/lists\/delta$/i)) return typed(o), json(200, delta(path, q, o, { items: [...lists.values()], gone: ended.filter((x) => !x.list), show: showList, allow: ['$select'], names: ['id', 'displayName', 'isOwner', 'isShared', 'wellknownListName'], mark: '$skiptoken' }));
      if (HELP && is('POST', /^\/me\/todo\/lists$/i)) return typed(o), known(data, ['displayName']), json(201, showList(lists.get(addList(data.displayName || refuse(400, 'BadRequest', 'displayName fehlt.')))));
      if (HELP && (hit = /^\/me\/todo\/lists\/([^/]+)$/i.exec(path)) && ['GET', 'PATCH', 'DELETE'].includes(method)) {
        const l = listOf(hit[1]);
        if (method === 'GET') return json(200, showList(l));
        if (l.wellknownListName !== 'none') refuse(400, 'ErrorInvalidRequest', 'Eingebaute Listen bleiben, wie sie sind.');
        if (method === 'PATCH') return typed(o), known(data, ['displayName']), Object.assign(l, data), json(200, showList(touch(l)));
        lists.delete(l.id);
        ended.push(touch({ id: l.id }));
        return empty(204);
      }
      if ((hit = /^\/me\/todo\/lists\/([^/]+)\/tasks(?:\/([^/]+)(?:\/(\w+)(?:\/([^/]+?)(\/\$value)?)?)?)?$/i.exec(path))) {
        const [, a, b, part, item, value] = hit;
        const l = listOf(a);
        if (!b && method === 'GET') return only(q, '$top', '$skip', '$select', '$filter', '$orderby'), q.has('$filter') || q.has('$orderby') ? refuse(400, 'BadRequest', 'Filter und Sortierung sind für Aufgaben nicht beschrieben.') : json(200, paged([...todo.values()].filter((t) => t.list === l.id).map(showTask), q, path, o));
        if (!b && method === 'POST') {
          typed(o);
          if (l.wellknownListName === 'flaggedEmails') refuse(400, 'ErrorInvalidRequest', 'In dieser Liste entstehen Aufgaben nur aus Mails.');
          return json(201, showTask(addTask(l.id, checkTask(data))));
        }
        if (b === 'delta' && method === 'GET') return typed(o), json(200, delta(path, q, o, { items: [...todo.values()].filter((t) => t.list === l.id), gone: ended.filter((x) => x.list === l.id), show: showTask, allow: ['$select', '$top', '$expand'], names: [...TASK, 'id', 'createdDateTime', 'lastModifiedDateTime', 'hasAttachments', 'linkedResources'] }));
        const t = task(l, b);
        if (!part) {
          if (method === 'GET') return json(200, showTask(t));
          if (method === 'PATCH') return typed(o), json(200, showTask(patchTask(t, data)));
          if (method === 'DELETE') return todo.delete(t.id), ended.push(touch({ id: t.id, list: l.id })), empty(204);
        }
        const [own, type] = { checklistItems: [t.steps], linkedResources: [t.links, '#microsoft.graph.linkedResource'], attachments: [t.files, '#microsoft.graph.taskFileAttachment'] }[part] || [];
        if (!own) return null;
        const shown = ({ contentBytes, ...x }) => ({ ...(type && { '@odata.type': type }), ...x });
        if (!item && method === 'GET') return part === 'checklistItems' && only(q), json(200, { value: own.map(shown) });
        const at = own.findIndex((x) => x.id === decodeURIComponent(item || ''));
        if (item && at < 0) refuse(404, 'ErrorItemNotFound', 'Eintrag nicht gefunden.');
        if (item && part === 'attachments' && method === 'GET') return value ? { status: 200, headers: { 'content-type': own[at].contentType }, body: bytesOf(own[at].contentBytes) } : json(200, { value: { '@odata.type': type, ...own[at] } });
        if (!HELP) return null;
        if (!item && method === 'POST') {
          typed(o);
          known(data, { checklistItems: ['displayName', 'isChecked'], linkedResources: LINK, attachments: ['name', 'contentType', 'contentBytes'] }[part]);
          const made = { id: next('X'), ...(part === 'checklistItems' && { isChecked: false, createdDateTime: stamp() }), ...data };
          own.push(made);
          touch(t);
          return json(201, shown(made));
        }
        if (item && method === 'PATCH' && part === 'checklistItems') return known(data, ['displayName', 'isChecked']), touch(t), json(200, Object.assign(own[at], data));
        if (item && method === 'DELETE') return own.splice(at, 1), touch(t), empty(204);
      }
      return null;
    }

    if (/^\/me\/notes(\/|$)/i.test(path)) {
      plainIds(o);
      method === 'GET' ? may('ShortNotes.ReadWrite', 'ShortNotes.Read') : may('ShortNotes.ReadWrite');
      if (is('GET', /^\/me\/notes$/i)) {
        only(q, '$select', '$filter', '$orderby', '$top', '$skip', '$count');
        if (q.has('$filter')) refuse(501, 'NotImplemented', 'Der Filter der Notizen ist beschrieben, hier aber nicht nachgebaut.');
        const [, by, down] = /^(createdDateTime|lastModifiedDateTime|subject)( desc| asc)?$/.exec(q.get('$orderby') || 'lastModifiedDateTime desc') || refuse(400, 'BadRequest', '$orderby');
        const list = [...notes.values()].map(showNote).sort((a, b) => a[by].localeCompare(b[by]) * (down === ' desc' ? -1 : 1));
        return json(200, { ...(q.get('$count') === 'true' && { '@odata.count': list.length }), ...paged(list.map((n) => pick(n, selected(q), NOTE)), q, path, o) });
      }
      // What was made after the first round comes without its text, as in the example.
      if (is('GET', /^\/me\/notes\/delta$/i)) return json(200, delta(path, q, o, { items: [...notes.values()], gone: torn, show: (n, later) => { const { body, ...x } = showNote(n); return later && n.modified === n.created ? x : { ...x, body }; }, allow: ['$select', '$filter', '$orderby', '$top'], names: NOTE }));
      if (is('POST', /^\/me\/notes$/i)) return typed(o), data.body || refuse(400, 'BadRequest', 'body fehlt.'), json(201, showNote(addNote(checkNote(data))));
      if ((hit = /^\/me\/notes\/([^/]+)$/i.exec(path))) {
        const n = note(hit[1]);
        if (method === 'GET') return only(q, '$select', '$expand'), json(200, { ...pick(showNote(n), selected(q), NOTE), ...(q.get('$expand') === 'attachments' && { attachments: structuredClone(n.files) }) });
        if (method === 'PATCH') return typed(o), match(n, o), Object.assign(n, checkNote(data)), json(200, showNote(touch(n)));
        if (method === 'DELETE') return match(n, o), notes.delete(n.id), torn.push(touch({ id: n.id })), empty(204);
      }
      if (HELP && (hit = /^\/me\/notes\/([^/]+)\/attachments(?:\/([^/]+))?$/i.exec(path))) {
        const n = note(hit[1]);
        if (!hit[2] && method === 'GET') return json(200, { value: structuredClone(n.files) });
        if (!hit[2] && method === 'POST') {
          known(data, ['name', 'contentType', 'contentBytes', 'contentId', 'isInline']);
          for (const k of ['name', 'contentType', 'contentBytes', 'contentId']) if (!data[k]) refuse(400, 'BadRequest', k + ' fehlt.');
          if (!/^image\/(png|jpeg|gif|bmp)$/.test(data.contentType) || data.isInline !== true) refuse(400, 'BadRequest', 'Nur eingebettete Bilder.');
          const { contentBytes, ...rest } = data;
          const f = { '@odata.type': '#microsoft.graph.fileAttachment', id: next('B'), ...rest, size: bytesOf(contentBytes).length };
          n.files.push(f);
          touch(n);
          return json(201, f);
        }
        if (hit[2] && method === 'DELETE') return (n.files = n.files.filter((f) => f.id !== decodeURIComponent(hit[2]))), touch(n), empty(204);
      }
      return null;
    }

    if (/^\/me\/onenote\//i.test(path)) {
      plainIds(o);
      may('Notes.Read');
      brake();
      const id = (n) => decodeURIComponent(hit[n]);
      if (is('GET', /^\/me\/onenote\/pages\/([^/]+)\/(content|\$value)$/i)) return { status: 200, headers: { 'content-type': 'text/html' }, body: (pages.get(id(1)) || refuse(404, '20102', 'Seite nicht gefunden.')).html };
      if (is('GET', /^\/me\/onenote\/resources\/([^/]+)\/(content|\$value)$/i)) return { status: 200, headers: { 'content-type': 'application/octet-stream' }, body: resources.get(id(1)) || refuse(404, '20102', 'Bild nicht gefunden.') };
      if (method !== 'GET') return null;
      wantsJson(o);
      if (is('GET', /^\/me\/onenote\/notebooks$/i)) return json(200, { value: books.map((b) => showBook(b, q.get('$expand') ?? q.get('expand') ?? '')) });
      if (is('GET', /^\/me\/onenote\/sections\/([^/]+)\/pages$/i)) {
        const s = sections.get(id(1)) || refuse(404, '20102', 'Abschnitt nicht gefunden.');
        if (Number(q.get('$top') ?? q.get('top')) > 100) refuse(400, '20129', 'The maximum number of pages is 100.');
        if (!q.has('$top') && !q.has('top')) q.set('$top', '20');
        const list = s.pages.map((p) => pages.get(p)).sort((x, y) => y.lastModifiedDateTime.localeCompare(x.lastModifiedDateTime));
        return json(200, paged(list.map((p) => showPage(p, q.get('pagelevel') === 'true')), q, path, o));
      }
      if (HELP && is('GET', /^\/me\/onenote\/pages\/([^/]+)(\/preview)?$/i)) {
        const p = pages.get(id(1)) || refuse(404, '20102', 'Seite nicht gefunden.');
        return json(200, hit[2] ? { previewText: strip(p.html).slice(0, 300) } : showPage(p));
      }
      if (HELP && is('GET', /^\/me\/onenote\/(notebooks|sectionGroups)\/([^/]+)\/(sections|sectionGroups)$/i)) {
        const find = (list) => list.reduce((r, x) => r || (x.id === id(2) ? x : find(x.groups)), null);
        const x = find(books) || refuse(404, '20102', 'Nicht gefunden.');
        return json(200, { value: hit[3] === 'sections' ? x.sections.map(showSection) : x.groups.map((g) => showGroupOf(g, 0)) });
      }
      return null;
    }
    return null;
  }
  // Changes of the main calendar. What lies outside the time asked for looks exactly like something deleted.
  function viewDelta(q, o) {
    const path = '/me/calendarView/delta';
    const ref = q.get('$deltatoken') || q.get('$skiptoken');
    let s = ref ? untoken(ref) : null;
    if (!s) {
      only(new URLSearchParams([...q].map(([k, v]) => [k.toLowerCase(), v])), 'startdatetime', 'enddatetime');
      const get = (k) => Date.parse([...q].find(([x]) => x.toLowerCase() === k)?.[1]) || refuse(400, 'ErrorInvalidRequest', k);
      s = { start: get('startdatetime'), end: get('enddatetime'), from: -1, to: seq, at: 0 };
    } else if (s.next !== undefined) {
      if (s.next < oldest) refuse(410, 'syncStateNotFound', 'Der Abgleichstand ist abgelaufen.', { Location: ROOT + path + '?$deltatoken=' });
      s = { ...s, from: s.next, to: seq, at: 0, next: undefined };
    }
    const here = within(main().id, s.start, s.end);
    const fresh = here.filter((e) => (e.master || e).seq > s.from);
    const away = s.from < 0 ? [] : [...events.values(), ...lost].filter((e) => e.calendar === main().id && e.seq > s.from && !here.some((x) => (x.master || x) === e));
    const link = (name, more) => ROOT + path + '?' + name + '=' + token({ ...s, ...more });
    return page([...fresh.map((e) => showEvent(e, o)), ...away.map((e) => ({ id: idOf(e.id, o), '@removed': { reason: 'deleted' } }))], (at) => link('$skiptoken', { at }), o.pageSize || 10, s.at, { '@odata.deltaLink': link('$deltatoken', { next: s.to, at: 0 }) });
  }

  // An invitation, a cancellation or an answer as it lies among the mails.
  const meeting = (m, o, bare) => {
    const { kind, event: id, ...own } = m.meeting;
    const e = events.get(id) || lost.find((x) => x.id === id);
    if (bare || !e) return own;
    return { ...own, startDateTime: showEvent(e, o).start, endDateTime: showEvent(e, o).end, location: e.location, ...(kind === 'eventMessageRequest' && { type: e.recurrence ? 'seriesMaster' : 'singleInstance', recurrence: showEvent(e, o).recurrence, responseRequested: e.responseRequested, allowNewTimeProposals: e.allowNewTimeProposals, isOutOfDate: false, isDelegated: false }), ...own };
  };
  const eventOf = (m, o) => {
    const e = events.get(m.meeting?.event);
    return e ? showEvent(e, o) : null;
  };

  return {
    route,
    meeting,
    eventOf,
    help: {
      mailed, addCalendar, addEvent, addContact, addGroup, addTask, addList, addNote, addBook, addPage, addResource,
      calendars, events, people, lists, tasks: todo, notes, pages, resources,
      mainCalendar: () => main().id,
      defaultList: () => [...lists.values()].find((l) => l.wellknownListName === 'defaultList').id,
      ...(HELP && {
        assume,
        rights,
        touch,
        drop: (e) => drop(e, false),
        patchEvent: (e, data) => patchEvent(e, data, {}),
        patchContact: (x, data) => touch(Object.assign(x, data)),
        patchTask: (t, data) => patchTask(t, data),
        patchNote: (n, data) => touch(Object.assign(n, data)),
        removeContact: (x) => (people.delete(x.id), left.push(touch({ id: x.id, folder: x.parentFolderId }))),
        removeTask: (t) => (todo.delete(t.id), ended.push(touch({ id: t.id, list: t.list }))),
        removeNote: (n) => (notes.delete(n.id), torn.push(touch({ id: n.id }))),
        expire: () => (oldest = ++seq),
      }),
    },
  };
}
