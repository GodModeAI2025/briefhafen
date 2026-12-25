// The calendar of one mailbox. Microsoft has no list of changes for all calendars together, so windows of time are read whole.
import { keyOf } from '../core/model.js';
import { jobsOf, one } from '../core/jobs.js';
import { addDays, addMonths, dayOf, daysBetween, dayStart, dayToGraph, fromGraph as moment, ianaZone, instant, localZone, monthOf, movedRepeat, tidyRepeat, toGraph, wall, windowsZone } from '../core/times.js';
import { validAddress } from './outbox.js';
import { clean } from './check.js';
import { QUIET, alike, at, differing, gather, link, missing, person, sorted } from './read.js';
import { plain, styled } from './text.js';

const FIELDS = 'changeKey,type,seriesMasterId,subject,bodyPreview,start,end,isAllDay,location,showAs,sensitivity,isCancelled,isOrganizer,organizer,attendees,responseStatus,responseRequested,allowNewTimeProposals,isReminderOn,reminderMinutesBeforeStart,onlineMeeting,isOnlineMeeting,categories,hasAttachments,webLink,originalStartTimeZone,importance';
const ANSWERS = { organizer: 'organizer', accepted: 'accepted', tentativelyAccepted: 'tentative', declined: 'declined' };
const VERBS = { accepted: 'accept', tentative: 'tentativelyAccept', declined: 'decline' };
const TYPES = { singleInstance: 'single', occurrence: 'occurrence', exception: 'exception', seriesMaster: 'master' };
const DAY = 864e5;
const LIST = 5 * 60000;
const WHOLE = 6 * 36e5;
const NEAR = [-7, 35];
const MONTHS = [-1, 13];

export function eventOf(account, e, calendar, zone = localZone()) {
  const allDay = !!e.isAllDay;
  const first = allDay ? e.start.dateTime.slice(0, 10) : '';
  // Microsoft names the day after the last one.
  const last = allDay ? [first, addDays(e.end.dateTime.slice(0, 10), -1)].sort().at(-1) : '';
  return {
    key: keyOf(account, e.id),
    account,
    id: e.id,
    calendar,
    version: e.changeKey || '',
    type: TYPES[e.type] || 'single',
    master: e.seriesMasterId || '',
    title: clean(e.subject),
    preview: clean(e.bodyPreview),
    start: allDay ? dayStart(first, zone) : moment(e.start),
    end: allDay ? dayStart(addDays(last, 1), zone) : moment(e.end),
    allDay,
    first,
    last,
    zone: e.originalStartTimeZone || '',
    place: clean(e.location?.displayName),
    show: e.showAs || 'busy',
    private: !!e.sensitivity && e.sensitivity !== 'normal',
    cancelled: !!e.isCancelled,
    mine: !!e.isOrganizer,
    organizer: { name: clean(e.organizer?.emailAddress?.name), address: clean(e.organizer?.emailAddress?.address) },
    people: (e.attendees || []).map((a) => ({ name: clean(a.emailAddress?.name), address: clean(a.emailAddress?.address), kind: a.type || 'required', answer: ANSWERS[a.status?.response] || '' })),
    answer: ANSWERS[e.responseStatus?.response] || '',
    ask: e.responseRequested !== false,
    propose: !!e.allowNewTimeProposals,
    remind: e.isReminderOn ? (e.reminderMinutesBeforeStart ?? 15) : null,
    online: !!e.isOnlineMeeting,
    join: link(e.onlineMeeting?.joinUrl),
    link: link(e.webLink),
    categories: e.categories || [],
    files: !!e.hasAttachments,
    importance: e.importance || 'normal',
    ...(e.type === 'seriesMaster' && e.recurrence && { repeat: tidyRepeat(small(e.recurrence)) }),
    ...(e.body && { text: plain(e.body.content) }),
  };
}
const small = (r) => ({ ...r, pattern: { ...r.pattern, firstDayOfWeek: r.pattern.firstDayOfWeek?.toLowerCase(), daysOfWeek: r.pattern.daysOfWeek?.map((d) => d.toLowerCase()) } });

const WHEN = ['start', 'end', 'allDay', 'first', 'last', 'zone'];
const zoneOf = (x) => (ianaZone(x.zone) ? x.zone : windowsZone());
// data: the fields that change. record: the event they belong to, with what stays.
export function toGraphEvent(data, record = {}, calendar = {}) {
  const x = { ...record, ...data };
  const series = !!(record.repeat || data.repeat);
  const has = (...names) => names.some((k) => k in data);
  const out = {};
  if (has('title')) out.subject = data.title;
  if (has('text')) out.body = { contentType: 'text', content: data.text || '' };
  if (has(...WHEN)) {
    let zone = zoneOf(x);
    // The hour that comes twice in autumn cannot be told apart by its clock. A single event says it in UTC then, a series lives by the clock.
    if (!x.allDay && !series && [x.start, x.end].some((t) => moment(toGraph(t, zone)) !== t)) zone = 'UTC';
    out.isAllDay = !!x.allDay;
    out.start = x.allDay ? dayToGraph(x.first, zone) : toGraph(x.start, zone);
    out.end = x.allDay ? dayToGraph(addDays(x.last, 1), zone) : toGraph(x.end, zone);
  }
  if (series && has('repeat', ...WHEN)) {
    const day = out.start ? out.start.dateTime.slice(0, 10) : x.allDay ? x.first : dayOf(x.start, ianaZone(zoneOf(x)));
    const before = record.repeat?.range.startDate;
    if (data.repeat) out.recurrence = tidyRepeat(data.repeat, day);
    else if (has('repeat')) out.recurrence = null;
    else if (before && before !== day) out.recurrence = movedRepeat(record.repeat, before, day);
  }
  if (has('place')) out.location = { displayName: data.place || '' };
  if (has('show')) out.showAs = data.show;
  if (has('private')) out.sensitivity = data.private ? 'private' : 'normal';
  if (has('people')) out.attendees = data.people.map((p) => ({ type: p.kind || 'required', emailAddress: { name: p.name || p.address, address: p.address } }));
  if (has('ask')) out.responseRequested = !!data.ask;
  if (has('remind')) Object.assign(out, data.remind === null ? { isReminderOn: false } : { isReminderOn: true, reminderMinutesBeforeStart: data.remind });
  if (has('categories')) out.categories = data.categories;
  if (has('importance')) out.importance = data.importance;
  if (data.online && !record.online) Object.assign(out, { isOnlineMeeting: true, onlineMeetingProvider: calendar.meet });
  return out;
}

// What the form has to know before anything is sent, the same for every mailbox.
const QUIETLY = ['remind', 'show', 'private', 'categories'];
export function calendarRules(model) {
  const own = (record) => (model.get('accounts', record?.account)?.address || '').toLowerCase();
  const others = (list, record) => (list || []).filter((p) => p.address && p.address.toLowerCase() !== own(record));
  return {
    together: [WHEN],
    sign: ['title', 'start', 'end'],
    // Days and moments always go together, whichever of the two the form filled in.
    tidy(data, record) {
      // Without a word about it Microsoft would remind of everything new a quarter of an hour before.
      if (!record.key) data = { remind: null, people: [], ...data };
      const x = { ...record, ...data };
      if (!WHEN.some((k) => k in data)) return data;
      const zone = zoneOf(x);
      return x.allDay && x.first
        ? { ...data, allDay: true, first: x.first, last: x.last || x.first, start: dayStart(x.first), end: dayStart(addDays(x.last || x.first, 1)), zone }
        : { ...data, allDay: false, first: '', last: '', zone };
    },
    problems(x, record) {
      const out = [];
      if (!record && !x.title?.trim()) out.push('Gib dem Termin einen Namen.');
      if (!record && !x.calendar) out.push('Wähle einen Kalender.');
      if (!(x.end >= x.start)) out.push('Das Ende liegt vor dem Anfang.');
      const bad = (x.people || []).filter((p) => !validAddress(p.address) && !(record?.people || []).some((o) => o.address === p.address));
      if (bad.length) out.push('Das ist keine vollständige Adresse: ' + bad.map((p) => p.address).join(', '));
      if (x.people?.length > 500) out.push('Mehr als 500 Personen lädt Microsoft nicht ein.');
      const r = x.repeat;
      if (r && !(Number.isInteger(r.pattern.interval) && r.pattern.interval > 0 && r.pattern.interval < 1000)) out.push('Der Abstand der Wiederholung ist keine Zahl ab 1.');
      if (r?.pattern.daysOfWeek && !r.pattern.daysOfWeek.length) out.push('Wähle mindestens einen Wochentag.');
      if (r?.range.type === 'endDate' && !(r.range.endDate >= dayOf(x.start))) out.push('Die Serie endet vor ihrem ersten Termin.');
      if (r?.range.type === 'numbered' && !(r.range.numberOfOccurrences > 0)) out.push('Die Serie braucht mindestens einen Termin.');
      if (record?.online && 'text' in record && x.text !== record.text) out.push('Der Text einer Onlinebesprechung bleibt, wie er ist, sonst ginge der Weg hinein verloren.');
      return out;
    },
    // Whom Microsoft writes to. sure: false where its pages do not say.
    letters(kind, data, record = {}) {
      const none = { people: [], sure: true };
      if (kind === 'create') return { ...none, people: others(data.people, record) };
      if (kind === 'answer') return { ...none, people: data.send === false ? [] : others([record.organizer].filter(Boolean), record) };
      if (kind !== 'patch' && kind !== 'delete') return none;
      if (!record.mine) return { people: [], sure: kind === 'patch' };
      const before = others(record.people, record);
      if (kind === 'delete') return { ...none, people: before };
      const after = data.people ? others(data.people, record) : before;
      const lacks = (list) => (p) => !list.some((x) => x.address.toLowerCase() === p.address.toLowerCase());
      const fields = Object.keys(data);
      if (fields.every((k) => k === 'people')) return { ...none, people: [...after.filter(lacks(before)), ...before.filter(lacks(after))] };
      if (fields.every((k) => QUIETLY.includes(k))) return { people: [], sure: !before.length };
      return { ...none, people: [...after, ...before.filter(lacks(after))] };
    },
  };
}

// /getSchedule can also return private appointment details. Read only the merged free/busy slots.
export async function getSchedule(client, account, { start, end, zone, people }) {
  if (account.personal) throw Error('Microsoft stellt die Frei/Gebucht-Abfrage für private Konten nicht bereit.');
  const schedules = [...new Set([account.address, ...people.map((p) => p.address)].map((s) => s.trim().toLowerCase()))];
  if (!schedules.every(validAddress)) throw Error('Prüfe die Adressen der Gäste und Räume.');
  if (schedules.length > 20) throw Error('Höchstens 20 Adressen einschließlich deines Kontos lassen sich zusammen prüfen.');
  const step = 5 * 60000;
  const need = Math.ceil((end - start) / step);
  if (!Number.isFinite(start) || !Number.isFinite(need) || need < 1 || need > 288) throw Error('Wähle für diese Prüfung eine Dauer zwischen einer Minute und 24 Stunden.');
  const count = Math.max(96, need);
  const body = { schedules, startTime: toGraph(start, 'UTC'), endTime: toGraph(start + count * step, 'UTC'), availabilityViewInterval: 5 };
  const data = await client.call('POST', '/me/calendar/getSchedule', { body, repeat: true, immutable: false, patient: false });
  const answer = Array.isArray(data?.value) ? data.value : [];
  const views = schedules.map((s) => {
    const matches = answer.filter((v) => typeof v?.scheduleId === 'string' && v.scheduleId.toLowerCase() === s);
    const view = matches[0]?.availabilityView;
    return matches.length === 1 && !matches[0].error && typeof view === 'string' && view.length === count && /^[0123]+$/.test(view) ? view : null;
  });
  const rows = schedules.map((address, i) => {
    const range = views[i]?.slice(0, need);
    const status = !range ? 'Unbekannt' : range.includes('3') ? 'Abwesend' : range.includes('2') ? 'Beschäftigt' : range.includes('1') ? 'Mit Vorbehalt' : 'Frei';
    return { address, status };
  });
  const slots = [];
  const local = ianaZone(zone) || zone || localZone();
  for (let i = 3; i + need <= count && slots.length < 3; i += 3) {
    const at = start + i * step;
    if (dayOf(at, local) !== dayOf(start, local)) break;
    // At the autumn clock change the input field can represent only one occurrence of the same hour.
    if (views.every((v) => v && /^0+$/.test(v.slice(i, i + need))) &&
        [at, at + end - start].every((t) => instant(wall(t, local), local) === t)) slots.push(at);
  }
  return { rows, slots };
}

export function createCalendar({ model, account, client, now = () => Date.now() }) {
  const id = account.key;
  const zone = () => 'outlook.timezone="' + windowsZone() + '"';
  const ask = (path, options) => client.call('GET', path, { ...QUIET, prefer: [zone()], ...options });
  const calendars = () => model.all('calendars').filter((c) => c.account === id);
  const mine = () => model.all('events').filter((e) => e.account === id);
  const calendar = (ref) => model.get('calendars', keyOf(id, ref));
  const main = () => calendars().find((c) => c.main) || calendars()[0];
  const today = () => dayOf(now());
  const shared = new Map(); // calendars that did not let themselves be read, by key

  // ---- down ----
  let listed = 0;
  async function list(rest) {
    const found = await gather(client, '/me/calendars?$top=100', {}, rest);
    if (!found) return false;
    const records = found.map((c) => {
      const { hidden = false, loaded = null, dirty = false } = calendar(c.id) || {};
      const meet = c.allowedOnlineMeetingProviders?.includes(c.defaultOnlineMeetingProvider) ? c.defaultOnlineMeetingProvider : c.allowedOnlineMeetingProviders?.[0] || '';
      return { key: keyOf(id, c.id), account: id, id: c.id, name: clean(c.name) || 'Kalender', color: /^#[0-9a-f]{6}$/i.test(c.hexColor) ? c.hexColor : '', tone: c.color || 'auto', main: !!c.isDefaultCalendar, write: c.canEdit !== false, shared: !!c.isSharedWithMe, owner: person(c.owner), meet: meet === 'unknown' ? '' : meet, hidden, loaded, dirty };
    });
    const here = new Set(records.map((c) => c.key));
    await model.commit(() => {
      const gone = calendars().filter((c) => !here.has(c.key));
      const lost = new Set(gone.map((c) => c.id));
      const events = lost.size ? mine().filter((e) => lost.has(e.calendar)).map((e) => e.key) : [];
      const put = differing(model, 'calendars', records);
      return !model.get('accounts', id) || !(put.length || gone.length) ? {} : { calendars: { put, del: gone.map((c) => c.key) }, ...(events.length && { events: { del: events }, bodies: { del: events } }) };
    });
    listed = now();
    return true;
  }
  const inside = (e, from, to) => (e.allDay ? e.first < to && e.last >= from : e.start < dayStart(to) && (e.end > dayStart(from) || e.start >= dayStart(from)));
  // No page says how long a window may be. If Microsoft finds it too long, two halves are asked for.
  async function stretch(ref, from, to, rest) {
    try {
      return await gather(client, `/me/calendars/${at(ref)}/calendarView?` + new URLSearchParams({ startDateTime: new Date(dayStart(from)).toISOString(), endDateTime: new Date(dayStart(to)).toISOString(), $select: FIELDS, $top: '250' }), { prefer: [zone()] }, rest);
    } catch (e) {
      const days = daysBetween(from, to);
      if (e.kind !== 'refused' || days < 62) throw e;
      const middle = addDays(from, Math.floor(days / 2));
      const first = await stretch(ref, from, middle, rest);
      const second = first && await stretch(ref, middle, to, rest);
      return second && [...first, ...second];
    }
  }
  // from and to are days, to is not part of it. One calendar and one window of time, all of it or nothing.
  async function window(key, from, to, rest, { whole = false, keep } = {}) {
    const c = model.get('calendars', key);
    if (!c) return true;
    const found = await stretch(c.id, from, to, rest);
    if (!found) return false;
    const records = found.map((e) => eventOf(id, e, c.id));
    const here = new Set(records.map((e) => e.key));
    const masters = new Set(records.map((e) => e.master));
    await model.commit(() => {
      const current = model.get('calendars', key);
      if (!current) return {};
      const del = mine().filter((e) => e.calendar === c.id && !here.has(e.key) && (e.type === 'master' ? whole && !masters.has(e.id) : inside(e, from, to) || (whole && !(keep && inside(e, ...keep))))).map((e) => e.key);
      const put = differing(model, 'events', records);
      return {
        ...((put.length || del.length) && { events: { put, del } }),
        ...(del.length && { bodies: { del } }),
        ...(whole && { calendars: { put: [{ ...current, loaded: { from, to, at: now() }, dirty: false }] } }),
      };
    });
    return true;
  }
  let seen = []; // windows somebody looked at since this page was opened: { key of the calendar, from, to }
  // view: { from, to } days that are on screen. false: it gave way, something is left to read.
  async function read({ view = null, quick = false, rest = () => true } = {}) {
    if (!calendars().length) seen = [];
    if (quick && !view && calendars().length && !calendars().some((c) => c.dirty && !c.hidden)) return true;
    if (!calendars().length || now() - listed > LIST || now() < listed) if (!(await list(rest))) return false;
    const near = NEAR.map((n) => addDays(today(), n));
    const all = MONTHS.map((n) => addMonths(monthOf(today()), n) + '-01');
    let refused = 0;
    let read = 0;
    const visible = calendars().filter((c) => !c.hidden).sort((a, b) => b.main - a.main);
    for (const { key } of visible) {
      const c = model.get('calendars', key);
      if (!c) continue;
      if (read++ && !rest()) return false;
      const windows = [];
      const old = c.loaded;
      if (c.dirty || !old || old.from !== all[0] || Math.abs(now() - old.at) > WHOLE) windows.push([...all, { whole: true, keep: view && [view.from, view.to] }]);
      else windows.push(near);
      if (view && !windows.some(([from, to]) => from <= view.from && view.to <= to)) windows.push([view.from, view.to]);
      try {
        for (const [from, to, more] of windows) {
          if (!(await window(key, from, to, rest, more))) return false;
          // The reading of the whole window has thrown away what was far off.
          if (more) seen = seen.filter((s) => s.key !== key);
          else if (view && from === view.from && to === view.to) seen = [...seen.filter((s) => !(s.key === key && s.from === from && s.to === to)), { key, from, to }];
        }
        shared.delete(key);
      } catch (e) {
        // One calendar that somebody no longer shares must not keep the others away.
        if (!['right', 'gone', 'refused'].includes(e.kind)) throw e;
        if (e.kind === 'right' && ++refused === visible.length) throw e;
        shared.set(key, e.message);
        listed = 0;
      }
    }
    return true;
  }
  // Whether these days were read at all. Otherwise an empty month would claim that nothing is on.
  const covered = (from, to) =>
    calendars().length > 0 && calendars().every((c) => c.hidden || shared.has(c.key) || [c.loaded, ...seen.filter((s) => s.key === c.key)].some((x) => x && x.from <= from && to <= x.to));

  // ---- one event ----
  const FULL = FIELDS + ',recurrence,body,transactionId';
  const get = async (ref, home) => {
    const e = await ask('/me/events/' + at(ref) + '?$select=' + FULL).catch(missing);
    return e && eventOf(id, e, home || model.get('events', keyOf(id, ref))?.calendar || main()?.id || '');
  };
  // The event an invitation in the mail belongs to. It is there before anybody answers, marked as tentative.
  async function ofMail(mail) {
    const m = await ask('/me/messages/' + at(mail) + '?$expand=microsoft.graph.eventMessage/event');
    if (!m?.event?.id) return null;
    const known = model.get('events', keyOf(id, m.event.id));
    return known || get(m.event.id);
  }
  const store = async (record) => {
    if (record) await model.commit(() => (model.get('accounts', id) ? { events: { put: differing(model, 'events', [strip(record)]) } } : {}));
    return record && (one(model, 'calendar', record.key) || record);
  };
  const strip = ({ text, ...record }) => record;
  // The pattern of a series, for somebody who wants to see or change all of it. Its days show what it became.
  const series = async (event) => {
    const key = keyOf(id, event.master || event.id);
    const record = await get(event.master || event.id, event.calendar).catch((e) => (model.get('events', key) ? null : Promise.reject(e)));
    if (record) await model.commit(() => (model.get('accounts', id) ? { events: { put: [{ ...record, type: 'master' }] } } : {}));
    return one(model, 'calendar', key) || null;
  };
  async function text(event) {
    if (event.local) return { text: event.text || '', html: '', styled: false };
    const cached = await model.store.get('bodies', event.key);
    if (cached && cached.version === event.version) return cached;
    const e = await client.call('GET', '/me/events/' + at(event.id) + '?$select=body,changeKey').catch((x) => (cached && x.kind === 'offline' ? null : Promise.reject(x)));
    if (!e) return cached;
    const html = e.body?.content || '';
    const result = { key: event.key, version: e.changeKey, html, text: plain(html), styled: styled(html) };
    await model.commit(() => (model.get('events', event.key) ? { bodies: { put: [result] } } : {}));
    return result;
  }

  // ---- up ----
  const around = (j, days = 1) => {
    const from = j.data.start ?? j.place?.start ?? now();
    const to = j.data.end ?? j.place?.end ?? from;
    return `/me/calendars/${at(j.data.calendar || j.place?.calendar || main()?.id || '')}/calendarView?` + new URLSearchParams({ startDateTime: new Date(from - DAY).toISOString(), endDateTime: new Date(to + days * DAY).toISOString(), $select: 'subject,type,seriesMasterId,transactionId', $top: '250' });
  };
  const area = {
    name: 'calendar',
    keep: strip,
    // With its transactionId Microsoft knows a second attempt again. Everything that writes to people waits instead.
    calm: (j) => j.kind === 'create' || !j.letters.people.length,
    fresh: async (j) => (j.id ? get(j.id, j.place?.calendar) : ofMail(j.mail)),
    async there(j) {
      const list = await gather(client, around(j, j.series ? 400 : 1), {});
      return list.some((e) => (j.series ? e.seriesMasterId : e.id) === j.id);
    },
    async find(j) {
      const list = await gather(client, around(j, j.data.repeat ? 8 : 1), {});
      const hit = list.find((e) => e.transactionId === j.key);
      if (hit) return get(hit.id, j.data.calendar);
      // The days of a series do not carry it, only the series itself does.
      for (const ref of new Set(list.map((e) => e.seriesMasterId).filter(Boolean))) {
        const e = await ask('/me/events/' + at(ref) + '?$select=' + FULL).catch(missing);
        if (e?.transactionId === j.key) return eventOf(id, e, j.data.calendar);
      }
      return null;
    },
    same(field, a, b) {
      if (field === 'people') return alike(sorted((a || []).map((p) => p.address.toLowerCase() + ' ' + (p.kind || 'required'))), sorted((b || []).map((p) => p.address.toLowerCase() + ' ' + (p.kind || 'required'))));
      if (field === 'categories') return alike(sorted(a), sorted(b));
      if (field === 'repeat') return alike(a && tidyRepeat(a), b && tidyRepeat(b));
      // Of the zone only the clock counts, and one that somebody drew up himself has no name here.
      if (field === 'zone') return true;
      return alike(a, b);
    },
    refuse(j, record) {
      if (record.cancelled && j.kind !== 'delete') return 'Der Termin wurde abgesagt.';
      if (j.kind === 'answer' && record.mine) return 'Zu diesem Termin hast du selbst eingeladen.';
      return '';
    },
    send: {
      create: async (j) => eventOf(id, await client.call('POST', `/me/calendars/${at(j.data.calendar)}/events`, { ...QUIET, prefer: [zone()], body: { ...toGraphEvent(j.data, {}, calendar(j.data.calendar)), transactionId: j.key } }), j.data.calendar),
      patch: async (j, record) => eventOf(id, await client.call('PATCH', '/me/events/' + at(j.id), { ...QUIET, repeat: false, prefer: [zone()], body: toGraphEvent(j.data, record, calendar(record.calendar)) }), record.calendar),
      delete: async (j) => (await client.call('DELETE', '/me/events/' + at(j.id), { ...QUIET, repeat: false }), null),
      cancel: async (j) => (await client.call('POST', '/me/events/' + at(j.id) + '/cancel', { ...QUIET, body: { Comment: j.data.comment || '' } }), null),
      async answer(j, record) {
        await client.call('POST', '/me/events/' + at(j.id) + '/' + VERBS[j.data.answer], { ...QUIET, body: { comment: j.data.comment || '', sendResponse: j.data.send !== false } });
        // What is declined mostly leaves the calendar. The next reading knows, right after this.
        return j.data.answer === 'declined' ? null : { ...strip(record), answer: j.data.answer, show: j.data.answer === 'tentative' ? 'tentative' : 'busy' };
      },
      dismiss: (j) => client.call('POST', '/me/events/' + at(j.id) + '/dismissReminder', { ...QUIET, repeat: true }),
      snooze: (j) => client.call('POST', '/me/events/' + at(j.id) + '/snoozeReminder', { ...QUIET, repeat: true, body: { newReminderTime: toGraph(j.data.until, windowsZone()) } }),
    },
    // The days of a series only come with a reading of all of it.
    settle(j, record) {
      const c = calendar(record?.calendar || j.data.calendar || j.place?.calendar);
      const text = [j.target, ...(record ? [record.key] : [])];
      const wide = j.series || record?.type === 'master' || (j.kind === 'answer' && j.data.answer === 'declined');
      return { bodies: { del: text }, ...(wide && c && { calendars: { put: [{ ...c, dirty: true }] } }) };
    },
  };
  return { ...area, read, covered, series, text, schedule: (x) => getSchedule(client, account, x), ofMail: async (mail) => store(await ofMail(mail)), trouble: shared, jobs: () => jobsOf(model, id, 'calendar') };
}
