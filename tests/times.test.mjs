import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { wall, instant, dayOf, dayStart, addDays, daysBetween, weekday, week, monthDays, addMonths, weekNumber, windowsZone, ianaZone, fromGraph, toGraph, dayToGraph, repeatFor, tidyRepeat, repeatText } from '../src/core/times.js';
import { ZONES } from '../src/core/zones.js';

const utc = (s) => Date.parse(s);
// The moments on the right are worked out by hand from the published rules, never by the code under test.
const ROUND = [
  // Central Europe, on both sides of both changes
  ['Europe/Berlin', '2027-03-27T09:00', '2027-03-27T08:00:00Z'],
  ['Europe/Berlin', '2027-03-28T01:59', '2027-03-28T00:59:00Z'],
  ['Europe/Berlin', '2027-03-28T03:00', '2027-03-28T01:00:00Z'],
  ['Europe/Berlin', '2027-03-28T09:00', '2027-03-28T07:00:00Z'],
  ['Europe/Berlin', '2026-10-25T01:59', '2026-10-24T23:59:00Z'],
  ['Europe/Berlin', '2026-10-25T09:00', '2026-10-25T08:00:00Z'],
  // The United States change on other days
  ['America/New_York', '2027-03-14T09:00', '2027-03-14T13:00:00Z'],
  ['America/New_York', '2027-03-13T09:00', '2027-03-13T14:00:00Z'],
  ['America/New_York', '2026-11-01T09:00', '2026-11-01T14:00:00Z'],
  // Half an hour, southern half of the globe: October forward, April back
  ['Australia/Adelaide', '2026-10-03T09:00', '2026-10-02T23:30:00Z'],
  ['Australia/Adelaide', '2026-10-04T09:00', '2026-10-03T22:30:00Z'],
  ['Australia/Adelaide', '2027-04-03T09:00', '2027-04-02T22:30:00Z'],
  ['Australia/Adelaide', '2027-04-04T09:00', '2027-04-03T23:30:00Z'],
  // Half an hour with a change, half an hour without one, and one that changes by half an hour only
  ['America/St_Johns', '2027-03-14T09:00', '2027-03-14T11:30:00Z'],
  ['America/St_Johns', '2027-03-13T09:00', '2027-03-13T12:30:00Z'],
  ['Asia/Kolkata', '2027-03-28T09:00', '2027-03-28T03:30:00Z'],
  ['Australia/Lord_Howe', '2026-10-04T09:00', '2026-10-03T22:00:00Z'],
  ['Australia/Lord_Howe', '2026-10-03T09:00', '2026-10-02T22:30:00Z'],
  ['Pacific/Auckland', '2026-09-27T09:00', '2026-09-26T20:00:00Z'],
];
test('Ortszeit und Zeitpunkt in beide Richtungen, rund um beide Umstellungen', () => {
  for (const [zone, local, moment] of ROUND) {
    assert.equal(new Date(instant(local, zone)).toISOString(), moment.replace('Z', '.000Z'), zone + ' ' + local);
    assert.equal(wall(utc(moment), zone).slice(0, 16), local, zone + ' ' + moment);
  }
});

test('Die Stunde, die es nicht gibt, und die, die es zweimal gibt', () => {
  const iso = (t, z) => new Date(instant(t, z)).toISOString().slice(0, 16);
  assert.equal(iso('2027-03-28T02:30', 'Europe/Berlin'), '2027-03-28T01:30', '3:30 Uhr Sommerzeit');
  assert.equal(iso('2026-10-25T02:30', 'Europe/Berlin'), '2026-10-25T00:30', 'die erste der beiden');
  assert.equal(iso('2026-10-04T02:30', 'Australia/Adelaide'), '2026-10-03T17:00', '3:30 Uhr Sommerzeit');
  assert.equal(iso('2027-04-04T02:30', 'Australia/Adelaide'), '2027-04-03T16:00', 'die erste der beiden');
  assert.equal(iso('2026-11-01T01:30', 'America/New_York'), '2026-11-01T05:30', 'die erste der beiden');
  assert.equal(iso('2026-10-04T02:15', 'Australia/Lord_Howe'), '2026-10-03T15:45', 'nur eine halbe Stunde weiter');
});

test('Tage rechnen ohne Uhr', () => {
  assert.equal(addDays('2027-03-27', 2), '2027-03-29');
  assert.equal(addDays('2028-02-28', 1), '2028-02-29');
  assert.equal(addDays('2027-01-01', -1), '2026-12-31');
  assert.equal(daysBetween('2027-03-27', '2027-03-29'), 2);
  assert.deepEqual(['2026-12-21', '2026-12-27', '1969-12-29'].map(weekday), [0, 6, 0]);
  assert.deepEqual(week('2026-12-23'), ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27']);
  const grid = monthDays('2027-02');
  assert.deepEqual([grid.length, grid[0], grid.at(-1)], [42, '2027-02-01', '2027-03-14']);
  assert.equal(monthDays('2026-11')[0], '2026-10-26');
  assert.deepEqual([addMonths('2026-12', 1), addMonths('2026-01', -1), addMonths('2026-12', 13)], ['2027-01', '2025-12', '2028-01']);
  assert.deepEqual(['2026-12-31', '2027-01-03', '2027-01-04', '2024-12-30'].map(weekNumber), [53, 53, 1, 1]);
});

test('Ein Tag beginnt um Mitternacht vor Ort, auch wenn er 23 oder 25 Stunden hat', () => {
  assert.equal(dayStart('2027-03-28', 'Europe/Berlin'), utc('2027-03-27T23:00:00Z'));
  assert.equal(dayStart('2027-03-29', 'Europe/Berlin'), utc('2027-03-28T22:00:00Z'));
  assert.equal(dayStart('2026-10-26', 'Europe/Berlin') - dayStart('2026-10-25', 'Europe/Berlin'), 25 * 36e5);
  assert.equal(dayOf(utc('2027-07-01T22:30:00Z'), 'Europe/Berlin'), '2027-07-02');
  assert.equal(dayOf(utc('2027-07-01T22:30:00Z'), 'America/New_York'), '2027-07-01');
});

test('Zonen: Windows und IANA in beide Richtungen, auch was in keiner Liste steht', () => {
  for (const z of ['Europe/Berlin', 'Europe/Vienna', 'Europe/Zurich', 'Europe/Rome', 'Europe/Amsterdam']) assert.equal(windowsZone(z), 'W. Europe Standard Time', z);
  assert.equal(windowsZone('Europe/Madrid'), 'Romance Standard Time');
  for (const [z, w] of [['Asia/Kolkata', 'India Standard Time'], ['Asia/Calcutta', 'India Standard Time'], ['Europe/Kyiv', 'FLE Standard Time'], ['Europe/Kiev', 'FLE Standard Time'], ['UTC', 'UTC'], ['Pacific Standard Time', 'Pacific Standard Time']])
    assert.equal(windowsZone(z), w, z);
  // Not in the table: what shows the same time all year round stands in for it.
  assert.equal(windowsZone('US/Eastern'), 'Eastern Standard Time');
  assert.equal(offsetOf(ianaZone(windowsZone('Europe/Belfast'))), offsetOf('Europe/London'));
  assert.equal(windowsZone('Nirgends/Nie'), 'UTC');
  assert.equal(ianaZone('Pacific Standard Time'), 'America/Los_Angeles');
  assert.equal(ianaZone('Europe/Vienna'), 'Europe/Vienna');
  assert.equal(ianaZone('tzone://Microsoft/Custom'), '');
  // Everything a browser offers finds its way there and back to a zone it knows itself.
  for (const z of Intl.supportedValuesOf('timeZone')) assert.ok(ZONES[windowsZone(z)] && wall(0, ianaZone(windowsZone(z))), z);
  for (const w of Object.keys(ZONES)) assert.ok(ianaZone(w), w);
});
const offsetOf = (z) => [wall(utc('2027-01-15T12:00:00Z'), z), wall(utc('2027-07-15T12:00:00Z'), z)].join();

test('Zeiten von und für Microsoft: sieben Nachkommastellen, die Zone daneben gilt', () => {
  assert.equal(fromGraph({ dateTime: '2027-03-29T09:00:00.0000000', timeZone: 'W. Europe Standard Time' }), utc('2027-03-29T07:00:00Z'));
  assert.equal(fromGraph({ dateTime: '2027-03-29T09:00:00.0000000', timeZone: 'UTC' }), utc('2027-03-29T09:00:00Z'));
  assert.equal(fromGraph(null), null);
  assert.deepEqual(toGraph(utc('2027-03-29T07:00:00Z'), 'Europe/Vienna'), { dateTime: '2027-03-29T09:00:00', timeZone: 'W. Europe Standard Time' });
  assert.deepEqual(toGraph(utc('2027-03-29T07:00:00Z'), 'Pacific Standard Time'), { dateTime: '2027-03-29T00:00:00', timeZone: 'Pacific Standard Time' });
  assert.deepEqual(dayToGraph('2027-03-29', 'Asia/Kolkata'), { dateTime: '2027-03-29T00:00:00', timeZone: 'India Standard Time' });
});

test('Muster einer Serie: nur die Felder ihrer Art, die Woche beginnt am Montag', () => {
  assert.deepEqual(repeatFor('weekly', '2027-01-06'), { pattern: { type: 'weekly', interval: 1, daysOfWeek: ['wednesday'], firstDayOfWeek: 'monday' }, range: { type: 'noEnd', startDate: '2027-01-06' } });
  assert.deepEqual(repeatFor('relativeMonthly', '2027-01-12').pattern, { type: 'relativeMonthly', interval: 1, daysOfWeek: ['tuesday'], index: 'second' });
  assert.equal(repeatFor('relativeMonthly', '2027-01-29').pattern.index, 'last');
  // As it comes back from Microsoft, with zeros in the fields that do not count.
  const back = { pattern: { type: 'weekly', interval: 2, month: 0, dayOfMonth: 0, daysOfWeek: ['monday'], firstDayOfWeek: 'sunday', index: 'first' }, range: { type: 'endDate', startDate: '2027-01-04', endDate: '2027-12-31', recurrenceTimeZone: 'UTC', numberOfOccurrences: 0 } };
  assert.deepEqual(tidyRepeat(back), { pattern: { type: 'weekly', interval: 2, firstDayOfWeek: 'sunday', daysOfWeek: ['monday'] }, range: { type: 'endDate', startDate: '2027-01-04', endDate: '2027-12-31' } });
  assert.equal(tidyRepeat({ pattern: { type: 'weekly', daysOfWeek: ['monday'] }, range: { type: 'noEnd' } }, '2027-01-04').pattern.firstDayOfWeek, 'monday');
});

test('Muster in Worten', () => {
  const say = (type, day, more = {}, range) => repeatText({ pattern: { ...repeatFor(type, day).pattern, ...more }, range });
  assert.equal(say('daily', '2027-01-06'), 'täglich');
  assert.equal(say('weekly', '2027-01-06', { interval: 2, daysOfWeek: ['friday', 'Monday'] }), 'alle 2 Wochen am Montag und Freitag');
  assert.equal(say('weekly', '2027-01-06', { daysOfWeek: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'] }), 'an jedem Werktag');
  assert.equal(say('absoluteMonthly', '2027-01-06', {}, { type: 'endDate', endDate: '2027-06-30' }), 'jeden Monat am 6. bis 30. Juni 2027');
  assert.equal(say('relativeMonthly', '2027-01-12', {}, { type: 'numbered', numberOfOccurrences: 5 }), 'jeden Monat am zweiten Dienstag, 5-mal');
  assert.equal(say('absoluteYearly', '2027-05-01'), 'jedes Jahr am 1. Mai');
  assert.equal(repeatText(null), '');
});

// The zone of the machine must not matter where a zone is named, and must count where none is.
if (!process.env.ZEITPROBE)
  test('Dasselbe Ergebnis auf Rechnern in anderen Zonen', () => {
    for (const TZ of ['Asia/Kolkata', 'Australia/Adelaide', 'America/New_York', 'Pacific/Kiritimati']) {
      const out = execFileSync(process.execPath, ['--test', '--test-reporter=tap', new URL(import.meta.url).pathname], { env: { ...process.env, TZ, ZEITPROBE: '1', NODE_TEST_CONTEXT: undefined }, encoding: 'utf8' });
      assert.match(out, /# fail 0/, TZ);
      const said = execFileSync(process.execPath, ['--input-type=module', '-e', `import { localZone, instant } from ${JSON.stringify(new URL('../src/core/times.js', import.meta.url).href)}; console.log(localZone(), instant('2027-01-15T12:00') === new Date(2027, 0, 15, 12).getTime())`], { env: { ...process.env, TZ }, encoding: 'utf8' });
      assert.match(said, /true/, TZ);
    }
  });
