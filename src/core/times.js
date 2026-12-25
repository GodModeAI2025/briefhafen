// Days, clocks and time zones. Pure functions.
// A day is "2027-03-28", a moment is a number of milliseconds, a zone is an IANA name as the browser knows it.
// A wall clock is "2027-03-28T09:00". Whole-day appointments live on days alone and are never converted.
import { ZONES } from './zones.js';

const two = (n) => String(n).padStart(2, '0');
export const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

const clocks = new Map();
const clock = (zone) => {
  if (!clocks.has(zone))
    clocks.set(zone, new Intl.DateTimeFormat('en-US', { timeZone: zone, calendar: 'gregory', numberingSystem: 'latn', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }));
  return clocks.get(zone);
};
const knows = (zone) => {
  try {
    return !!clock(zone);
  } catch {
    return false;
  }
};

// ---- a moment and what the clock on the wall shows ----
// A list of events asks for the same few moments again and again, and working one out is slow.
const walls = new Map();
export function wall(at, zone = localZone()) {
  const key = zone + at;
  let said = walls.get(key);
  if (!said) {
    const p = Object.fromEntries(clock(zone).formatToParts(at).map((x) => [x.type, x.value]));
    said = `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`;
    if (walls.size > 2e4) walls.clear();
    walls.set(key, said);
  }
  return said;
}
const flat = (text) => Date.parse(text.slice(0, 19).padEnd(19, ':00') + 'Z');
const offset = (at, zone) => flat(wall(at, zone)) - Math.floor(at / 1000) * 1000;
// What the clock skips in spring moves on by the same step, 2:30 becomes 3:30. What it shows twice in autumn means the first time.
export function instant(text, zone = localZone()) {
  const target = flat(text.length === 10 ? text + 'T00:00' : text);
  const before = target - offset(target - 864e5, zone);
  const after = target - offset(target + 864e5, zone);
  const right = [before, after].filter((at) => at + offset(at, zone) === target);
  return right.length ? Math.min(...right) : before;
}

// ---- days ----
const count = (day) => Date.parse(day + 'T00:00:00Z') / 864e5;
const dayAt = (n) => new Date(n * 864e5).toISOString().slice(0, 10);
export const dayOf = (at, zone = localZone()) => wall(at, zone).slice(0, 10);
export const addDays = (day, n) => dayAt(count(day) + n);
export const daysBetween = (from, to) => count(to) - count(from);
// 0 is Monday.
export const weekday = (day) => (((count(day) + 3) % 7) + 7) % 7;
export const dayStart = (day, zone = localZone()) => instant(day + 'T00:00', zone);
export const monthOf = (day) => day.slice(0, 7);
export function addMonths(month, n) {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
}
export const week = (day) => Array.from({ length: 7 }, (_, i) => addDays(day, i - weekday(day)));
// The six weeks a month view shows, from a Monday to a Sunday.
export const monthDays = (month) => Array.from({ length: 42 }, (_, i) => addDays(month + '-01', i - weekday(month + '-01')));
// The week that holds the Thursday counts, as calendars here do it.
export function weekNumber(day) {
  const thursday = addDays(day, 3 - weekday(day));
  return Math.floor(daysBetween(thursday.slice(0, 4) + '-01-01', thursday) / 7) + 1;
}

// ---- names of zones ----
let byIana;
const names = () => (byIana ||= new Map(Object.entries(ZONES).flatMap(([w, l]) => l.split(' ').map((z) => [z, w]))));
const alike = new Map();
// Microsoft names only some of the IANA zones, Vienna and Zurich are missing. The Windows names all count.
// A zone nobody listed takes the name of one whose clock shows the same in every month around now.
export function windowsZone(zone = localZone()) {
  if (ZONES[zone]) return zone;
  if (names().has(zone)) return names().get(zone);
  if (!knows(zone)) return 'UTC';
  if (!alike.has(zone)) {
    const year = new Date().getUTCFullYear();
    const sign = (z) => Array.from({ length: 36 }, (_, i) => offset(Date.UTC(year - 1, i, 15), z)).join();
    alike.set(zone, Object.keys(ZONES).find((w) => knows(ianaZone(w)) && sign(ianaZone(w)) === sign(zone)) || 'UTC');
  }
  return alike.get(zone);
}
// Empty for what no browser can know, such as the zones people once drew up themselves in Outlook.
export const ianaZone = (name) => (ZONES[name] ? ZONES[name].split(' ')[0] : name && knows(name) ? name : '');

// ---- how Microsoft writes it: { dateTime, timeZone }, the first without an offset ----
export const fromGraph = (x) => (x?.dateTime ? instant(x.dateTime.slice(0, 19), ianaZone(x.timeZone) || 'UTC') : null);
// zone may be a Windows name that came from there. It goes back as it came.
export const toGraph = (at, zone = localZone()) => ({ dateTime: wall(at, ianaZone(zone) || 'UTC'), timeZone: windowsZone(zone) });
export const dayToGraph = (day, zone = localZone()) => ({ dateTime: day + 'T00:00:00', timeZone: windowsZone(zone) });

// ---- series ----
export const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const INDEX = ['first', 'second', 'third', 'fourth', 'last'];
const NEEDS = {
  daily: [],
  weekly: ['daysOfWeek', 'firstDayOfWeek'],
  absoluteMonthly: ['dayOfMonth'],
  relativeMonthly: ['daysOfWeek', 'index'],
  absoluteYearly: ['dayOfMonth', 'month'],
  relativeYearly: ['daysOfWeek', 'index', 'month'],
};
const ENDS = { noEnd: [], endDate: ['endDate'], numbered: ['numberOfOccurrences'] };
// What a new series starts out with, taken from its first day.
export function repeatFor(type, day) {
  const n = Number(day.slice(8));
  const all = {
    daysOfWeek: [WEEKDAYS[weekday(day)]],
    firstDayOfWeek: 'monday',
    dayOfMonth: n,
    month: Number(day.slice(5, 7)),
    // From the 29th on there is no such weekday in every month, the last one is meant.
    index: INDEX[Math.min(4, Math.floor((n - 1) / 7))],
  };
  return { pattern: { type, interval: 1, ...Object.fromEntries(NEEDS[type].map((k) => [k, all[k]])) }, range: { type: 'noEnd', startDate: day } };
}
// Only what belongs to the kind goes to Microsoft, a zero in a field that does not count is an error there.
// The week keeps the first day it had: another one would move every second week.
export function tidyRepeat({ pattern, range }, day = range.startDate) {
  const pick = (x, keys) => Object.fromEntries(keys.filter((k) => x[k] !== undefined && x[k] !== null).map((k) => [k, x[k]]));
  return {
    pattern: { type: pattern.type, interval: pattern.interval || 1, ...(pattern.type === 'weekly' && { firstDayOfWeek: 'monday' }), ...pick(pattern, NEEDS[pattern.type] || []) },
    range: { type: range.type, startDate: day, ...pick(range, ENDS[range.type] || []) },
  };
}
// The first day of a series moves, and what the pattern says about days moves along.
export function movedRepeat({ pattern, range }, from, to) {
  const by = daysBetween(from, to);
  const days = (pattern.daysOfWeek || []).map((d) => WEEKDAYS[(((WEEKDAYS.indexOf(d.toLowerCase()) + by) % 7) + 7) % 7]);
  const fresh = repeatFor(pattern.type, to).pattern;
  return tidyRepeat({ pattern: { ...pattern, ...fresh, interval: pattern.interval, firstDayOfWeek: pattern.firstDayOfWeek, ...(pattern.type === 'weekly' && { daysOfWeek: days }) }, range }, to);
}
const NAMES = ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'];
const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const ORDINAL = { first: 'ersten', second: 'zweiten', third: 'dritten', fourth: 'vierten', last: 'letzten' };
const join = (l) => (l.length > 1 ? l.slice(0, -1).join(', ') + ' und ' + l.at(-1) : l[0] || '');
export function repeatText(recurrence) {
  if (!recurrence?.pattern) return '';
  const { pattern: p, range: r = {} } = recurrence;
  const n = p.interval || 1;
  const every = (one, many) => (n === 1 ? one : `alle ${n} ${many}`);
  const days = (p.daysOfWeek || []).map((d) => WEEKDAYS.indexOf(d.toLowerCase())).filter((d) => d >= 0).sort((a, b) => a - b);
  const on = days.length === 7 ? 'Tag' : days.join() === '0,1,2,3,4' ? 'Werktag' : join(days.map((d) => NAMES[d]));
  const month = MONTHS[(p.month || 1) - 1];
  const text = {
    daily: () => every('täglich', 'Tage'),
    weekly: () => (n === 1 && days.join() === '0,1,2,3,4' ? 'an jedem Werktag' : every('jede Woche', 'Wochen') + (on ? ' am ' + on : '')),
    absoluteMonthly: () => every('jeden Monat', 'Monate') + ` am ${p.dayOfMonth}.`,
    relativeMonthly: () => every('jeden Monat', 'Monate') + ` am ${ORDINAL[p.index] || 'ersten'} ${on}`,
    absoluteYearly: () => every('jedes Jahr', 'Jahre') + ` am ${p.dayOfMonth}. ${month}`,
    relativeYearly: () => every('jedes Jahr', 'Jahre') + ` am ${ORDINAL[p.index] || 'ersten'} ${on} im ${month}`,
  }[p.type]?.();
  if (!text) return 'wiederholt sich';
  const end = r.type === 'endDate' && r.endDate ? ` bis ${Number(r.endDate.slice(8))}. ${MONTHS[Number(r.endDate.slice(5, 7)) - 1]} ${r.endDate.slice(0, 4)}` : r.type === 'numbered' ? `, ${r.numberOfOccurrences}-mal` : '';
  return text + end;
}
