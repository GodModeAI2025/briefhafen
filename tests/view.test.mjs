import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRows, dateGroup, shortDate, matcher, forServer, suggestions, answerTo, prefixed } from '../src/ui/view.js';

const now = new Date(2026, 11, 22, 12).getTime(); // Tuesday
const p = (address, name = '') => ({ address, name });
let n = 0;
const m = (more = {}) => ({ key: 'k' + ++n, account: 'a', conversation: 'c' + n, at: now, subject: 'Betreff', preview: '', from: p('ole@werft.example', 'Ole Brandt'), to: [p('mira@hafen.example')], cc: [], read: true, flag: '', files: false, importance: 'normal', ...more });

test('Datumsgruppen', () => {
  const d = (y, mo, da) => dateGroup(new Date(y, mo - 1, da, 23, 59).getTime(), now);
  assert.deepEqual([d(2026, 12, 22), d(2026, 12, 21), d(2026, 12, 20), d(2026, 12, 14), d(2026, 12, 13), d(2025, 3, 1), d(2026, 12, 24)], ['Heute', 'Gestern', 'Letzte Woche', 'Letzte Woche', 'Dezember 2026', 'März 2025', 'Zukunft']);
  assert.equal(shortDate(new Date(2026, 11, 22, 9, 5).getTime(), now), '09:05');
  assert.equal(shortDate(new Date(2025, 0, 2).getTime(), now), '02.01.2025');
});
test('Gespräche werden eine Zeile, die neueste Nachricht führt', () => {
  const rows = buildRows([m({ conversation: 'x', at: now - 1e3, key: 'alt' }), m({ conversation: 'x', key: 'neu' }), m({ at: now - 864e5 })], { now });
  assert.deepEqual(rows.map((r) => r.type), ['head', 'mail', 'head', 'mail']);
  assert.equal(rows[1].key, 'neu');
  assert.equal(rows[1].list.length, 2);
  assert.equal(buildRows([m({ conversation: 'x' }), m({ conversation: 'x' })], { threads: false, now }).length, 3);
});
test('Suche mit Feldern', () => {
  const x = m({ subject: 'Plan für Pier 4', files: true, read: false, at: new Date(2026, 11, 5).getTime() });
  const yes = ['pier', 'von:brandt', 'an:mira betreff:plan', 'hat:anhang', 'ist:ungelesen', 'nach:1.12.2026 vor:2026-12-06', '"pier 4"', 'PLAN ole'];
  const no = ['von:mira', 'ist:gelesen', 'vor:1.12.2026', 'pier 5', 'ist:quatsch'];
  for (const q of yes) assert.ok(matcher(q)(x), q);
  for (const q of no) assert.ok(!matcher(q)(x), q);
});
test('Ein Suchwort ohne Wert filtert noch nicht', () => {
  assert.ok(matcher('kategorie:')(m({})));
  assert.ok(matcher('kategorie:"rote liste"')(m({ categories: ['Rote Liste'] })));
  assert.ok(!matcher('kategorie:Rot')(m({ subject: 'Rot' })));
  for (const q of ['von:', 'pier vor:', 'hat: pier']) assert.ok(matcher(q)(m({ subject: 'Pier' })), q);
});
test('Der Server bekommt nur Wörter, den Rest prüft Briefhafen', () => {
  const s = forServer('von:brandt "pier 4" hat:anhang ist:ungelesen');
  assert.equal(s.text, 'brandt pier 4');
  assert.ok(s.fits(m({ files: true, read: false })));
  assert.ok(!s.fits(m({ files: true })));
  assert.equal(forServer('ist:ungelesen').text, '');
});
test('Vorschläge: selbst angeschrieben schlägt eingegangen', () => {
  const list = [m({ from: p('olga@fremd.example', 'Olga') }), m({ from: p('olga@fremd.example', 'Olga') }), m({ from: p('mira@hafen.example'), to: [p('ole@werft.example', 'Ole')], at: now - 1e9 })];
  const s = suggestions(list, 'ol', { sent: (x) => x.from.address.startsWith('mira'), own: ['mira@hafen.example'] });
  assert.deepEqual(s.map((x) => x.address), ['ole@werft.example', 'olga@fremd.example']);
});
test('Wer bekommt die Antwort', () => {
  const own = ['mira@hafen.example'];
  const x = m({ to: [p('mira@hafen.example'), p('ida@hafen.example')], cc: [p('ole@werft.example'), p('jon@werft.example')] });
  assert.deepEqual(answerTo(x, {}, own, false).to.map((r) => r.address), ['ole@werft.example']);
  const all = answerTo(x, {}, own, true);
  assert.deepEqual([all.to, all.cc].map((l) => l.map((r) => r.address)), [['ole@werft.example', 'ida@hafen.example'], ['jon@werft.example']]);
  assert.equal(answerTo(x, { replyTo: [p('liste@werft.example')] }, own, false).to[0].address, 'liste@werft.example');
  const sent = m({ from: p('mira@hafen.example'), to: [p('ida@hafen.example')] });
  assert.equal(answerTo(sent, {}, own, false).to[0].address, 'ida@hafen.example');
  assert.deepEqual([prefixed('AW', 'Re: x'), prefixed('AW', 'x'), prefixed('WG', 'AW: x')], ['Re: x', 'AW: x', 'WG: AW: x']);
});

test('Gespeicherte Kontakte stehen vor Post, ohne doppelte Adressen und auch über Firmennamen', () => {
  const contacts = [{ name: 'Ole Hansen', firm: 'Kai', emails: [p('ole@kai.example')] }];
  const mail = [m({ from: p('ole@kai.example', 'Ole Alt') }), m({ from: p('olena@post.example', 'Olena') })];
  assert.deepEqual(suggestions(mail, 'ole', { contacts }).map((x) => x.name), ['Ole Hansen', 'Olena']);
  assert.equal(suggestions([], 'kai', { contacts })[0].address, 'ole@kai.example');
});
