import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { addDays, instant, monthDays, week } from '../src/core/times.js';
import { FULL, LEAST, agenda, bars, change, clockText, dayColumn, daysText, halfHour, hoursText, monthRow, span, tints, trim, whenText, within } from '../src/ui/days.js';

const BERLIN = 'Europe/Berlin';
// Central Europe, America on other days, half an hour in the south, half an hour without any change
const ZONES = [BERLIN, 'America/New_York', 'Australia/Adelaide', 'Asia/Kolkata'];
let n = 0;
const event = (from, to, title = 'Termin', zone = BERLIN) => ({ key: 'k' + ++n, title, allDay: false, first: '', last: '', start: instant(from, zone), end: instant(to, zone) });
const whole = (first, last = first, title = 'Ganz') => ({ key: 'k' + ++n, title, allDay: true, first, last, start: instant(first, BERLIN), end: instant(addDays(last, 1), BERLIN) });
const at = (list, title) => list.find((x) => (x.event || x).title === title);
const box = (x) => [x.top, x.bottom, x.column, x.columns, x.wide];
// Nobody stands on somebody else, and nobody leaves the column.
const apart = ({ items, more }, what) => {
  const all = [...items, ...more.map((m) => ({ ...m, wide: 1 }))];
  for (const [i, a] of all.entries()) {
    assert.ok(a.top >= 0 && a.bottom <= FULL && a.bottom - a.top >= LEAST && a.column + a.wide <= a.columns, what + ' ragt hinaus: ' + JSON.stringify(box(a)));
    for (const b of all.slice(i + 1)) assert.ok(a.bottom <= b.top || b.bottom <= a.top || a.column / a.columns + a.wide / a.columns <= b.column / b.columns + 1e-9 || b.column / b.columns + b.wide / b.columns <= a.column / a.columns + 1e-9, what + ': ' + JSON.stringify([box(a), box(b)]));
  }
};

test('Überlappendes steht nebeneinander, und wer Platz hat, nimmt ihn', () => {
  const day = '2026-12-22';
  const day1 = dayColumn([
    event(day + 'T14:00', day + 'T15:30', 'A'), event(day + 'T14:30', day + 'T15:15', 'B'), event(day + 'T15:00', day + 'T16:00', 'C'),
    event(day + 'T15:30', day + 'T16:30', 'D'), event(day + 'T18:00', day + 'T19:00', 'E'), event(day + 'T19:00', day + 'T20:00', 'F'),
  ], day, { zone: BERLIN });
  apart(day1, 'Überlappung');
  assert.deepEqual(box(at(day1.items, 'A')), [840, 930, 0, 3, 1]);
  assert.deepEqual(box(at(day1.items, 'B')), [870, 915, 1, 3, 1]);
  assert.deepEqual(box(at(day1.items, 'C')), [900, 960, 2, 3, 1]);
  assert.deepEqual(box(at(day1.items, 'D')), [930, 990, 0, 3, 2], 'neben C ist die mittlere Spalte frei');
  assert.deepEqual([at(day1.items, 'E'), at(day1.items, 'F')].map(box), [[1080, 1140, 0, 1, 1], [1140, 1200, 0, 1, 1]], 'was nur aneinander stößt, überlappt nicht');
});

test('Zu viele nebeneinander werden zu einem „mehr“, und keiner geht verloren', () => {
  const day = '2026-12-22';
  const list = Array.from({ length: 9 }, (_, i) => event(`${day}T10:0${i}`, `${day}T11:00`, 'T' + i));
  list.push(event(day + 'T10:30', day + 'T12:00', 'Spät'), event(day + 'T13:00', day + 'T14:00', 'Allein'));
  const { items, more } = dayColumn(list, day, { zone: BERLIN, most: 3 });
  apart({ items, more }, 'mehr');
  assert.equal(more.length, 1);
  assert.deepEqual([...items.map((x) => x.event), ...more[0].events].map((e) => e.key).sort(), list.map((e) => e.key).sort());
  assert.equal(at(items, 'Allein').columns, 1);
  assert.equal(dayColumn(list, day, { zone: BERLIN }).more.length, 0);
});

test('Mitternacht: aufgeteilt, was darüber hinausgeht, und kein Rest am nächsten Tag', () => {
  const night = event('2026-12-22T22:00', '2026-12-23T01:00', 'Nacht');
  const closes = event('2026-12-22T21:00', '2026-12-23T00:00', 'Bis zwölf');
  const late = event('2026-12-22T23:50', '2026-12-22T23:55', 'Kurz');
  const none = event('2026-12-23T00:00', '2026-12-23T00:00', 'Null');
  const list = [night, closes, late, none];
  const first = dayColumn(list, '2026-12-22', { zone: BERLIN });
  const second = dayColumn(list, '2026-12-23', { zone: BERLIN });
  apart(first, 'Abend');
  apart(second, 'Morgen');
  assert.deepEqual(first.items.map((x) => x.event.title), ['Bis zwölf', 'Nacht', 'Kurz']);
  assert.deepEqual([at(first.items, 'Nacht').after, at(first.items, 'Bis zwölf').after, at(first.items, 'Bis zwölf').bottom], [true, false, FULL]);
  assert.deepEqual(box(at(first.items, 'Kurz')).slice(0, 2), [FULL - LEAST, FULL], 'fünf Minuten vor zwölf bleiben lesbar und im Tag');
  assert.deepEqual(second.items.map((x) => [x.event.title, x.top, x.bottom, x.before]), [['Nacht', 0, 60, true], ['Null', 0, LEAST, false]]);
  assert.deepEqual(list.map((e) => hoursText(e, BERLIN)), ['22:00 bis Mittwoch, 23. Dezember, 01:00 Uhr', '21:00 bis 24:00 Uhr', '23:50 bis 23:55 Uhr', '00:00 Uhr']);
  assert.equal(within(list, '2026-12-23', '2026-12-24', BERLIN).length, 2);
  assert.equal(within([none], '2026-12-22', '2026-12-23', BERLIN).length, 0);
});

test('Wer oben steht: ganztägig, und mit Uhrzeit ab einem vollen Tag', () => {
  const days = week('2026-12-22');
  const list = [
    whole('2026-12-22'), whole('2026-12-24', '2027-01-02', 'Lang'), whole('2026-12-18', '2026-12-21', 'Vorher'),
    event('2026-12-22T14:00', '2026-12-24T12:00', 'Werft'), event('2026-12-22T09:00', '2026-12-23T09:00', 'Genau ein Tag'), event('2026-12-22T09:00', '2026-12-23T08:59', 'Knapp drunter'),
  ];
  const row = bars(list, days, BERLIN);
  assert.deepEqual(row.map((x) => [x.event.title, x.from, x.to, x.lane, x.before, x.after]), [
    ['Vorher', 0, 0, 0, true, false], ['Werft', 1, 3, 0, false, false], ['Genau ein Tag', 1, 2, 1, false, false], ['Ganz', 1, 1, 2, false, false], ['Lang', 3, 6, 1, false, true],
  ]);
  assert.deepEqual(dayColumn(list, '2026-12-22', { zone: BERLIN }).items.map((x) => x.event.title), ['Knapp drunter']);
  assert.equal(whenText(list[1], BERLIN), 'Donnerstag, 24. Dezember 2026 bis Samstag, 2. Januar 2027, ganztägig');
  assert.equal(whenText(list[3], BERLIN), 'Dienstag, 22. Dezember 2026, 14:00 Uhr bis Donnerstag, 24. Dezember 2026, 12:00 Uhr');
});

test('Ganztägiges hängt an seinem Tag, in jeder Zone', () => {
  for (const zone of [...ZONES, 'Pacific/Auckland', 'America/Los_Angeles']) {
    const e = whole('2027-03-28');
    assert.deepEqual(bars([e], week('2027-03-28'), zone).map((x) => [x.from, x.to]), [[6, 6]], zone);
    assert.deepEqual(agenda([e], '2027-03-01', '2027-04-30', zone).map((d) => d.day), ['2027-03-28'], zone);
    assert.equal(whenText(e, zone), 'Sonntag, 28. März 2027, ganztägig');
  }
});

// The days of the change and the hours that go missing or come twice, taken from the published rules.
const DAYS = [
  [BERLIN, '2027-03-28', 23, { gap: [120, 180] }], [BERLIN, '2026-10-25', 25, { twice: [120, 180] }], [BERLIN, '2026-12-22', 24, {}],
  ['America/New_York', '2027-03-14', 23, { gap: [120, 180] }], ['America/New_York', '2026-11-01', 25, { twice: [60, 120] }],
  ['Australia/Adelaide', '2026-10-04', 23, { gap: [120, 180] }], ['Australia/Adelaide', '2027-04-04', 25, { twice: [120, 180] }],
  ['Asia/Kolkata', '2027-03-28', 24, {}], ['Australia/Lord_Howe', '2026-10-04', 23.5, { gap: [120, 150] }], ['Australia/Lord_Howe', '2027-04-04', 24.5, { twice: [90, 120] }],
  // The day itself begins an hour late
  ['Africa/Cairo', '2026-04-24', 23, { gap: [0, 60] }],
];
test('Tage mit 23 und 25 Stunden', () => {
  for (const [zone, day, hours, jump] of DAYS) {
    assert.equal((instant(addDays(day, 1), zone) - instant(day, zone)) / 36e5, hours, zone + ' ' + day);
    assert.deepEqual(change(day, zone), jump, zone + ' ' + day);
    // Something every half hour, all day long, by the real clock.
    const list = Array.from({ length: hours * 2 }, (_, i) => ({ key: 'h' + i, title: 'H' + i, allDay: false, start: instant(day, zone) + i * 18e5, end: instant(day, zone) + (i + 1) * 18e5 }));
    const column = dayColumn(list, day, { zone });
    assert.equal(column.items.length, list.length, zone);
    apart(column, zone + ' ' + day);
    if (jump.gap) assert.ok(!column.items.some((x) => x.top >= jump.gap[0] && x.top < jump.gap[1]), 'in der fehlenden Stunde beginnt nichts');
    if (jump.twice) assert.ok(column.items.filter((x) => x.top >= jump.twice[0] && x.top < jump.twice[1]).every((x) => x.columns === 2), 'beide Male stehen nebeneinander');
    // From midnight to midnight is one whole day, however long it lasted.
    assert.equal(span({ start: instant(day, zone), end: instant(addDays(day, 1), zone) }, zone).whole, true, zone + ' ' + day);
  }
});

test('Die doppelte Stunde sagt, welche gemeint ist, und ein Ende vor dem Anfang der Uhr bleibt sichtbar', () => {
  const first = Date.parse('2026-10-25T00:30:00Z');
  assert.deepEqual([first, first + 36e5, first + 72e5].map((t) => clockText(t, BERLIN)), ['02:30 Sommerzeit', '02:30 Winterzeit', '03:30']);
  const across = { key: 'x', title: 'Quer', allDay: false, start: first, end: first + 45 * 6e4 };
  assert.equal(hoursText(across, BERLIN), '02:30 Sommerzeit bis 02:15 Winterzeit Uhr');
  assert.deepEqual(dayColumn([across], '2026-10-25', { zone: BERLIN }).items.map(box), [[150, 195, 0, 1, 1]]);
  const over = event('2027-03-28T01:30', '2027-03-28T03:30');
  assert.equal(over.end - over.start, 36e5);
  assert.deepEqual(dayColumn([over], '2027-03-28', { zone: BERLIN }).items.map(box), [[90, 210, 0, 1, 1]]);
});

test('Derselbe Termin in vier Zonen, von Hand gerechnet', () => {
  const e = { key: 'z', title: 'Z', allDay: false, start: Date.parse('2027-03-28T20:15:00Z'), end: Date.parse('2027-03-28T21:45:00Z') };
  const seen = [
    [BERLIN, '2027-03-28', [22 * 60 + 15, 23 * 60 + 45], '22:15 bis 23:45 Uhr'],
    ['America/New_York', '2027-03-28', [16 * 60 + 15, 17 * 60 + 45], '16:15 bis 17:45 Uhr'],
    ['Australia/Adelaide', '2027-03-29', [6 * 60 + 45, 8 * 60 + 15], '06:45 bis 08:15 Uhr'],
    ['Asia/Kolkata', '2027-03-29', [105, 195], '01:45 bis 03:15 Uhr'],
  ];
  for (const [zone, day, place, text] of seen) {
    assert.deepEqual(agenda([e], '2027-03-01', '2027-04-30', zone).map((d) => d.day), [day], zone);
    assert.deepEqual(dayColumn([e], day, { zone }).items.map((x) => [x.top, x.bottom]), [place], zone);
    assert.equal(hoursText(e, zone), text, zone);
  }
});

test('Monat: Balken über die Tage, Kurzes nur am Abend, an dem es beginnt, und „mehr“ zählt richtig', () => {
  const days = week('2026-12-22');
  const list = [whole('2026-12-22', '2026-12-24', 'Drei Tage'), event('2026-12-22T22:00', '2026-12-23T01:00', 'Nacht'), ...Array.from({ length: 4 }, (_, i) => event(`2026-12-23T1${i}:00`, `2026-12-23T1${i}:30`, 'M' + i)), event('2026-12-20T23:00', '2026-12-21T02:00', 'Vom Sonntag')];
  const row = monthRow(list, days, BERLIN);
  assert.deepEqual(row.map((x) => [x.event.title, x.from, x.to, x.lane]), [['Drei Tage', 1, 3, 0], ['Vom Sonntag', 0, 0, 0], ['Nacht', 1, 1, 1], ['M0', 2, 2, 1], ['M1', 2, 2, 2], ['M2', 2, 2, 3], ['M3', 2, 2, 4]]);
  const three = trim(row, days, 3);
  assert.deepEqual(three.more, [0, 0, 3, 0, 0, 0, 0]);
  assert.deepEqual(three.shown.map((x) => x.event.title), ['Drei Tage', 'Vom Sonntag', 'Nacht', 'M0']);
  assert.deepEqual(trim(row, days, 5).more, [0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(trim(row, days, 1).more, [0, 2, 5, 1, 0, 0, 0], 'passt nur eine Zeile, steht dort die Zahl');
});

test('Liste: Mehrtägiges steht an jedem Tag, leere Tage fehlen', () => {
  const list = [whole('2026-12-20', '2026-12-23', 'Vier Tage'), event('2026-12-22T09:00', '2026-12-22T10:00', 'Früh'), event('2026-12-22T22:00', '2026-12-23T01:00', 'Nacht')];
  assert.deepEqual(agenda(list, '2026-12-22', '2026-12-28', BERLIN).map((d) => [d.day, d.items.map((x) => x.event.title + (x.days > 1 ? ` ${x.nth}/${x.days}` : ''))]), [['2026-12-22', ['Vier Tage 3/4', 'Früh', 'Nacht 1/2']], ['2026-12-23', ['Vier Tage 4/4', 'Nacht 2/2']]]);
});

test('Von einem Tag bis zum anderen, und die halbe Stunde unter dem Zeiger', () => {
  assert.equal(daysText('2026-12-21', '2026-12-27'), '21. bis 27. Dezember 2026');
  assert.equal(daysText('2026-11-30', '2026-12-06'), '30. November bis 6. Dezember 2026');
  assert.equal(daysText('2026-12-28', '2027-01-03'), '28. Dezember 2026 bis 3. Januar 2027');
  assert.deepEqual([0, 29, 30, 1439, 5000].map(halfHour), [0, 0, 30, 1410, 1410]);
});

test('Tausend Termine im Monat sind schnell gelegt', () => {
  const days = monthDays('2026-12');
  const list = Array.from({ length: 1000 }, (_, i) => event(`${days[i % 42]}T${String(7 + (i % 12)).padStart(2, '0')}:00`, `${days[i % 42]}T${String(8 + (i % 12)).padStart(2, '0')}:00`, 'V' + i));
  const run = () => {
    const t = performance.now();
    for (let i = 0; i < 6; i++) monthRow(list, days.slice(i * 7, i * 7 + 7), BERLIN);
    for (const d of days) apart(dayColumn(list, d, { zone: BERLIN, most: 3 }), d);
    return performance.now() - t;
  };
  assert.ok(Math.min(run(), run(), run()) < 400, 'ein Monat und 42 Tage');
});

// The colours of the calendars come from Microsoft. Only their hue and a little of their strength get into the style sheet, so every one of them can be read.
test('Jeder Kalender hat seine Farbe, gleich in welcher Reihenfolge', () => {
  const own = (key, color = '', tone = 'auto') => ({ key, color, tone });
  const list = [own('mira|haupt'), own('mira|verein', '#b5651d'), own('mira|urlaub', '', 'lightGreen'), own('bo|haupt')];
  const one = tints(list);
  assert.deepEqual([one.get('mira|verein'), one.get('mira|urlaub')], ['#b5651d', '#3f9b57']);
  assert.equal(new Set(one.values()).size, 4);
  const other = tints([...list].reverse());
  for (const { key } of list) assert.equal(other.get(key), one.get(key));
  const many = (n) => [...tints(Array.from({ length: n }, (_, i) => own('k' + i))).values()];
  assert.equal(new Set(many(6)).size, 6, 'solange der Vorrat reicht, keine zweimal');
  assert.ok(many(30).every(Boolean));
});

test('Schrift auf jeder Kalenderfarbe hat mindestens 4,5 zu 1, hell und dunkel', () => {
  const css = readFileSync(new URL('../src/style.css', import.meta.url), 'utf8');
  const rule = /\.event \{[^}]*\}/.exec(css)[0];
  const pair = (name) => {
    const [, light, a, dark, b] = new RegExp(`(?:^|[ ;{])${name}: light-dark\\(oklch\\(from var\\(--tint\\) ([\\d.]+) min\\(c, ([\\d.]+)\\) h\\), oklch\\(from var\\(--tint\\) ([\\d.]+) min\\(c, ([\\d.]+)\\) h\\)\\)`).exec(rule).map(Number);
    return [[light, a], [dark, b]];
  };
  const shine = ([l, c], hue) => {
    const [x, y] = [c * Math.cos(hue), c * Math.sin(hue)];
    const [L, M, S] = [l + 0.3963377774 * x + 0.2158037573 * y, l - 0.1055613458 * x - 0.0638541728 * y, l - 0.0894841775 * x - 1.291485548 * y].map((v) => v ** 3);
    const rgb = [4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S, -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S, -0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S].map((v) => Math.min(1, Math.max(0, v)));
    return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  };
  const [ground, ink] = [pair('background-color'), pair('color')];
  for (const mode of [0, 1])
    for (let i = 0; i < 360; i++)
      for (const part of [0, 0.5, 1]) {
        const [a, b] = [ground, ink].map((p) => shine([p[mode][0], p[mode][1] * part], (i * Math.PI) / 180));
        const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        assert.ok(ratio >= 4.5, `${mode ? 'dunkel' : 'hell'}, Farbton ${i}: ${ratio.toFixed(2)}`);
      }
});
