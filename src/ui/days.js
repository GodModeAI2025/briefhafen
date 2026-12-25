// Where events stand on screen and how their time is said. Pure, so the rules can be tested without a browser.
// A column shows the clock on the wall, so every day is 24 hours high. On the day the clocks change one of them stays empty or counts twice.
import { addDays, dayOf, dayStart, daysBetween, localZone, wall, weekday } from '../core/times.js';

export const FULL = 1440;
// Nothing gets lower than this many minutes, or its title could not be read.
export const LEAST = 30;

const clock = (at, zone) => wall(at, zone).slice(11, 16);
const minutes = (at, zone) => Number(wall(at, zone).slice(11, 13)) * 60 + Number(wall(at, zone).slice(14, 16));

// ---- which days ----
// first and last: the days it touches. whole: it belongs into the row above the hours, because it lasts until the same time of the next day or longer.
// What ends at midnight does not touch the day that begins there.
export function span(e, zone = localZone()) {
  if (e.allDay) return { first: e.first, last: e.last, whole: true };
  const from = wall(e.start, zone);
  const first = from.slice(0, 10);
  // No day is shorter than 22 hours. Where one begins at one o'clock, all of it ends at midnight all the same.
  const whole = e.end - e.start >= 792e5 && wall(e.end, zone) >= addDays(first, 1) + (e.start === dayStart(first, zone) ? '' : from.slice(10));
  return { first, last: e.end > e.start ? dayOf(e.end - 1000, zone) : first, whole };
}
// from and to are days, to is not part of it.
export function within(events, from, to, zone = localZone()) {
  const [a, b] = [dayStart(from, zone), dayStart(to, zone)];
  return events.filter((e) => (e.allDay ? e.first < to && e.last >= from : e.start < b && (e.end > a || e.start >= a)));
}
const names = (a, b) => a.title.localeCompare(b.title, 'de') || (a.key < b.key ? -1 : 1);
const order = (a, b) => b.whole - a.whole || (a.whole ? (a.first < b.first ? -1 : a.first > b.first ? 1 : a.last > b.last ? -1 : a.last < b.last ? 1 : 0) : a.event.start - b.event.start || b.event.end - a.event.end) || names(a.event, b.event);

// ---- bars over days ----
// Gives every item with from and to, which are places in a row of days, the first lane that is free there.
function lay(items) {
  const lanes = [];
  for (const x of items) {
    let lane = lanes.findIndex((l) => l.every((o) => o.to < x.from || o.from > x.to));
    if (lane < 0) lane = lanes.push([]) - 1;
    lanes[lane].push(x);
    x.lane = lane;
  }
  return items;
}
// before and after: it goes on beyond the edge.
const bar = (event, s, days) => ({ event, ...s, from: Math.max(0, daysBetween(days[0], s.first)), to: Math.min(days.length - 1, daysBetween(days[0], s.last)), before: s.first < days[0], after: s.last > days.at(-1) });
const spans = (events, days, zone) => within(events, days[0], addDays(days.at(-1), 1), zone).map((e) => bar(e, span(e, zone), days));
// The row above the hours.
export const bars = (events, days, zone = localZone()) => lay(spans(events, days, zone).filter((x) => x.whole).sort(order));
// One week of the month. What only runs past midnight stands on the evening it begins.
export function monthRow(events, days, zone = localZone()) {
  return lay(spans(events, days, zone).map((x) => (x.whole || x.before ? x : { ...x, to: x.from, after: false })).sort(order));
}
// Of a week with more lanes than fit: what is shown, and how many are missing on each day. "More" takes the last lane on those days.
export function trim(row, days, fit) {
  const deep = days.map((_, i) => row.some((x) => x.from <= i && x.to >= i && x.lane >= fit));
  const shown = row.filter((x) => x.lane < fit - 1 || (x.lane === fit - 1 && !deep.slice(x.from, x.to + 1).includes(true)));
  return { shown, more: days.map((_, i) => row.filter((x) => x.from <= i && x.to >= i && !shown.includes(x)).length) };
}

// ---- a day by its hours ----
// The hour that is missing in spring and the one that comes twice in autumn, in minutes of the wall clock: { gap: [120, 180] }, { twice: [120, 180] } or nothing.
const changes = new Map();
export function change(day, zone = localZone()) {
  const key = zone + day;
  if (!changes.has(key)) {
    const by = (dayStart(addDays(day, 1), zone) - dayStart(day, zone)) / 60000 - FULL;
    // Step through the real quarters of the day. Where the wall clock jumps, there it is.
    let at = null;
    for (let t = dayStart(day, zone), last = 0; by && at === null && t < dayStart(addDays(day, 1), zone); t += 9e5) {
      const now = minutes(t, zone);
      if (now !== last && now !== last + 15) at = by < 0 ? now + by : now;
      last = now;
    }
    changes.set(key, !by || at === null ? {} : by < 0 ? { gap: [at, at - by] } : { twice: [at, at + by] });
  }
  return changes.get(key);
}
// The events of one day beside each other, places in minutes from 0 to 1440.
//   items  { event, top, bottom, column, columns, wide, before, after }: it takes wide of columns, from column on
//   more   { top, bottom, column, columns, events }: what does not fit, once there are more than most beside each other
export function dayColumn(events, day, { most = Infinity, zone = localZone() } = {}) {
  const next = addDays(day, 1);
  const list = within(events, day, next, zone).filter((e) => !span(e, zone).whole).map((event) => {
    const { first, last } = span(event, zone);
    const before = first < day;
    const after = last > day;
    let top = before ? 0 : minutes(event.start, zone);
    let bottom = after || dayOf(event.end, zone) > day ? FULL : minutes(event.end, zone);
    // Within the hour that comes twice the clock may end earlier than it began.
    if (bottom < top) bottom = top + (event.end - event.start) / 60000;
    bottom = Math.max(bottom, top + LEAST);
    if (bottom > FULL) [top, bottom] = [Math.min(top, FULL - LEAST), FULL];
    return { event, top, bottom, before, after };
  });
  list.sort((a, b) => a.top - b.top || b.bottom - a.bottom || names(a.event, b.event));
  const items = [];
  const more = [];
  let group = [];
  let end = -1;
  const finish = () => {
    let columns = Math.max(0, ...group.map((x) => x.column + 1));
    const hidden = columns > most ? group.filter((x) => x.column >= most - 1) : [];
    if (hidden.length) {
      columns = most;
      more.push({ top: hidden[0].top, bottom: Math.max(...hidden.map((x) => x.bottom)), column: most - 1, columns, events: hidden.map((x) => x.event) });
    }
    const seen = group.filter((x) => !hidden.includes(x));
    const taken = [...seen, ...more.slice(hidden.length ? -1 : more.length)];
    for (const x of seen) {
      let wide = 1;
      while (x.column + wide < columns && !taken.some((o) => o.column === x.column + wide && o.top < x.bottom && o.bottom > x.top)) wide++;
      items.push({ ...x, columns, wide });
    }
    group = [];
  };
  for (const x of list) {
    if (x.top >= end) finish();
    const busy = group.filter((o) => o.bottom > x.top).map((o) => o.column);
    x.column = 0;
    while (busy.includes(x.column)) x.column++;
    end = group.length ? Math.max(end, x.bottom) : x.bottom;
    group.push(x);
  }
  finish();
  return { items, more, ...change(day, zone) };
}

// ---- one day after the other ----
// Days without anything are left out. Something that lasts several days stands on each of them, nth of days.
export function agenda(events, from, to, zone = localZone()) {
  const days = new Map();
  for (const event of within(events, from, to, zone)) {
    const s = span(event, zone);
    const long = daysBetween(s.first, s.last) + 1;
    for (let d = s.first < from ? from : s.first; d <= s.last && d < to; d = addDays(d, 1)) {
      if (!days.has(d)) days.set(d, []);
      days.get(d).push({ event, ...s, nth: daysBetween(s.first, d) + 1, days: long });
    }
  }
  return [...days].sort(([a], [b]) => (a < b ? -1 : 1)).map(([day, items]) => ({ day, items: items.sort(order) }));
}

// ---- in words ----
const format = (options) => {
  const f = new Intl.DateTimeFormat('de-DE', { ...options, timeZone: 'UTC' });
  return (day) => f.format(Date.parse(day + 'T00:00:00Z'));
};
export const dayText = format({ weekday: 'long', day: 'numeric', month: 'long' });
export const longDay = format({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
export const plainDay = format({ day: 'numeric', month: 'long', year: 'numeric' });
export const monthText = format({ month: 'long', year: 'numeric' });
export const shortWeekday = format({ weekday: 'short' });
const shortDay = format({ weekday: 'short', day: 'numeric', month: 'short' });
// For a row that stands away from its day: "Di., 22. Dez.", with the year when it is another one.
export const rowDay = (day, zone = localZone()) => shortDay(day) + (day.slice(0, 4) === dayOf(Date.now(), zone).slice(0, 4) ? '' : ' ' + day.slice(0, 4));
// The name people use for a zone: "Nordamerikanische Ostküstenzeit".
export const zoneText = (zone, at) => new Intl.DateTimeFormat('de-DE', { timeZone: zone, timeZoneName: 'longGeneric' }).formatToParts(at).find((p) => p.type === 'timeZoneName').value;
const dayAndMonth = format({ day: 'numeric', month: 'long' });
// From one day to another, both count. What both have in common is said once.
export const daysText = (first, last) =>
  first === last ? plainDay(first) : `${first.slice(0, 7) === last.slice(0, 7) ? Number(first.slice(8)) + '.' : (first.slice(0, 4) === last.slice(0, 4) ? dayAndMonth : plainDay)(first)} bis ${plainDay(last)}`;

// The clock at a moment. In the hour that comes twice it says which of the two.
export function clockText(at, zone = localZone()) {
  const { twice } = change(dayOf(at, zone), zone);
  const m = twice && minutes(at, zone);
  if (!twice || m < twice[0] || m >= twice[1]) return clock(at, zone);
  return clock(at, zone) + (wall(at + (twice[1] - twice[0]) * 60000, zone) === wall(at, zone) ? ' Sommerzeit' : ' Winterzeit');
}
const until = (e, zone) => (dayOf(e.end, zone) > dayOf(e.end - 1000, zone) ? '24:00' : clockText(e.end, zone));
// Only the clock, for a place where the day is known: "14:00 bis 15:30 Uhr"
export function hoursText(e, zone = localZone()) {
  if (e.allDay) return 'ganztägig';
  const { first, last } = span(e, zone);
  if (e.end <= e.start) return clockText(e.start, zone) + ' Uhr';
  return clockText(e.start, zone) + ' bis ' + (last === first ? '' : dayText(last) + ', ') + until(e, zone) + ' Uhr';
}
// All of it: "Dienstag, 22. Dezember 2026, 14:00 bis 15:30 Uhr"
export function whenText(e, zone = localZone(), say = longDay) {
  const { first, last } = span(e, zone);
  if (first === last) return say(first) + ', ' + hoursText(e, zone);
  return e.allDay ? `${say(first)} bis ${say(last)}, ganztägig` : `${say(first)}, ${clockText(e.start, zone)} Uhr bis ${say(last)}, ${until(e, zone)} Uhr`;
}
// The next half hour a click at this height means.
export const halfHour = (minute) => Math.max(0, Math.min(FULL - 30, Math.floor(minute / 30) * 30));
export const wallOf = (day, minute) => `${day}T${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
export const isWeekend = (day) => weekday(day) > 4;

// ---- colours ----
// By the names Microsoft has for them, and some for calendars that came without any. Only hue and strength count, see .event in style.css.
const TONES = { lightBlue: '#3a7bd5', lightGreen: '#3f9b57', lightOrange: '#d9822b', lightGray: '#7d8a8f', lightYellow: '#b89b1f', lightTeal: '#1f9e9e', lightPink: '#d4568f', lightBrown: '#9a6a43', lightRed: '#cf4a44', maxColor: '#8a5bc7' };
const SPARE = ['#0d7d92', '#c0672a', '#6a5acd', '#3f9b57', '#c04f7c', '#8a7a1c'];
const hue = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return (Math.atan2(Math.sqrt(3) * (g - b), 2 * r - g - b) * 180) / Math.PI;
};
const near = (a, b) => Math.abs(((hue(a) - hue(b) + 540) % 360) - 180) < 24;
// Which colour each calendar gets, by key. One without a colour of its own gets one nobody else has, as long as there are any,
// whatever the calendars are called and in which order they come: where the search begins depends on its key.
// shortcut: another mailbox may still take the colour of a calendar away once, remember them in the settings when that bothers somebody.
export function tints(calendars) {
  const out = new Map(calendars.map((c) => [c.key, c.color || TONES[c.tone] || '']));
  for (const c of calendars.filter((c) => !out.get(c.key)).sort((a, b) => (a.key < b.key ? -1 : 1))) {
    const from = [...c.key].reduce((n, x) => n + x.charCodeAt(0), 0);
    const all = SPARE.map((_, i) => SPARE[(from + i) % SPARE.length]);
    out.set(c.key, all.find((x) => ![...out.values()].some((y) => y && near(x, y))) || all[0]);
  }
  return out;
}
