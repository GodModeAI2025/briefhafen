process.env.TZ = 'Europe/Berlin';
import test from 'node:test';
import assert from 'node:assert/strict';
import { office, calls, NOW } from './helpers.mjs';
import { dayOf, instant, repeatFor, wall } from '../src/core/times.js';
import { getSchedule, toGraphEvent } from '../src/mail/calendar.js';

const at = (text) => instant(text, 'Europe/Berlin');
const berlin = (dateTime) => ({ dateTime, timeZone: 'W. Europe Standard Time' });
const guest = (address, name = '') => ({ name, address, kind: 'required' });
const asked = (address) => ({ type: 'required', status: { response: 'none', time: '0001-01-01T00:00:00Z' }, emailAddress: { name: address, address } });
const main = (t) => t.graph.mainCalendar();
const plan = (t, more) => ({ calendar: main(t), title: 'Besprechung', start: at('2026-12-28T10:00'), end: at('2026-12-28T11:00'), ...more });

test('Frei oder belegt mit Gast und Raum, ohne Betreff oder Nachricht nach außen', async () => {
  const t = await office();
  t.graph.addEvent({ subject: 'Vertraulich', start: berlin('2026-12-28T10:45:00'), end: berlin('2026-12-28T11:30:00') });
  const x = plan(t, { people: [guest('bo@verein.example'), { ...guest('raum@verein.example'), kind: 'resource' }], zone: 'Europe/Berlin' });
  const r = await t.areas.calendar.schedule(x);
  assert.deepEqual(r.rows.map((v) => v.address), ['mira@hafen.example', 'bo@verein.example', 'raum@verein.example']);
  assert.equal(r.rows[0].status, 'Beschäftigt');
  assert.equal(r.slots[0], at('2026-12-28T11:30'));
  assert.equal(r.slots.length, 3);
  assert.ok(!JSON.stringify(r).includes('Vertraulich'));
  assert.deepEqual(calls(t.graph), ['POST /me/calendar/getSchedule']);
  assert.deepEqual(t.graph.mailed, []);
  await assert.rejects(t.areas.calendar.schedule({ ...x, people: Array.from({ length: 20 }, (_, i) => guest(i + '@verein.example')) }), /20/);
  await assert.rejects(t.areas.calendar.schedule({ ...x, people: [guest('falsch')] }), /Adresse/);
  await assert.rejects(t.areas.calendar.schedule({ ...x, end: x.start }), /Dauer/);
  assert.deepEqual(calls(t.graph), []);
});

test('Teilantwort und unbekannte Zeitfenster ergeben keine vermeintlich freien Termine', async () => {
  const account = { address: 'a@verein.example' };
  const x = { start: NOW, end: NOW + 56 * 60000, title: 'Privat', zone: 'Europe/Berlin', people: [guest('b@verein.example')] };
  let guestAnswer;
  const client = { call: async (method, path, { body }) => {
    assert.deepEqual(Object.keys(body).sort(), ['availabilityViewInterval', 'endTime', 'schedules', 'startTime']);
    assert.equal(body.startTime.timeZone, 'UTC');
    return { value: [{ scheduleId: 'A@verein.example', availabilityView: '0'.repeat(96) }, ...guestAnswer] };
  } };
  for (const extra of [[], [{ error: { message: 'Nicht zugänglich' } }], [{ availabilityView: '00' }], [{ availabilityView: '0'.repeat(95) + '?' }]]) {
    guestAnswer = extra.map((e) => ({ scheduleId: 'b@verein.example', ...e }));
    const r = await getSchedule(client, account, x);
    assert.deepEqual([r.rows[0].status, r.rows[1].status, r.slots], ['Frei', 'Unbekannt', []]);
  }
  guestAnswer = [{ scheduleId: 'b@verein.example', availabilityView: '0'.repeat(11) + '1' + '0'.repeat(84) }];
  const r = await getSchedule(client, account, x);
  assert.equal(r.rows[1].status, 'Mit Vorbehalt');
  assert.equal(r.slots[0], NOW + 3600000);
  await assert.rejects(getSchedule(client, { ...account, personal: true }, x), /privat/);
});
const invited = (t, more) =>
  t.graph.addEvent({
    subject: 'Werkstatt', start: berlin('2026-12-29T14:00:00'), end: berlin('2026-12-29T15:00:00'), isOrganizer: false, organizer: { name: 'Ole Tamm', address: 'ole@werft.example' },
    attendees: [asked('mira@hafen.example')], responseStatus: { response: 'notResponded', time: '0001-01-01T00:00:00Z' }, showAs: 'tentative', ...more,
  });
const titled = (t, title) => t.all('calendar').filter((e) => e.title === title && e.type !== 'master');

test('Ein neuer Termin steht sofort da, bekommt drüben seinen Namen, und eingeladen wird genau einmal', async () => {
  const t = await office();
  await t.run();
  const key = await t.changes.create('calendar', 'konto', plan(t, { people: [guest('ole@werft.example', 'Ole'), guest('ida@turm.example')], text: 'Zeile 1\nZeile <2>', place: 'Steg 4' }), 'vorgang-1');
  assert.deepEqual([t.one('calendar', key).title, t.one('calendar', key).local, t.one('calendar', key).pending.state], ['Besprechung', true, 'waiting']);
  assert.deepEqual(t.model.get('jobs', 'vorgang-1').letters, { people: [guest('ole@werft.example', 'Ole'), guest('ida@turm.example')], sure: true });
  assert.equal(t.graph.mailed.length, 0, 'solange es wartet, geht nichts hinaus');
  await t.run();
  assert.deepEqual(t.graph.mailed, [{ kind: 'invite', subject: 'Besprechung', to: ['ole@werft.example', 'ida@turm.example'] }]);
  const e = t.one('calendar', key);
  assert.equal(e.pending, undefined);
  assert.equal(e.former, key, 'unter dem ersten Namen bleibt er auffindbar');
  assert.deepEqual([e.start, e.end, e.zone, e.place, e.mine, e.remind], [at('2026-12-28T10:00'), at('2026-12-28T11:00'), 'W. Europe Standard Time', 'Steg 4', true, null]);
  assert.match((await t.areas.calendar.text(e)).text, /Zeile 1\nZeile <2>/);
  assert.deepEqual(t.said.map((n) => n.kind), ['mailed']);
  await t.run();
  assert.equal(t.graph.mailed.length, 1);
});

test('Zweimal gedrückt legt einen Termin an, auch aus zwei Tabs', async () => {
  const a = await office();
  await a.run();
  const b = await a.tab();
  const data = plan(a, { people: [guest('ole@werft.example')] });
  await Promise.all([a.changes.create('calendar', 'konto', data, 'einmal'), a.changes.create('calendar', 'konto', data, 'einmal'), b.changes.create('calendar', 'konto', data, 'einmal')]);
  await a.run();
  await b.model.load();
  await b.changes.create('calendar', 'konto', data, 'einmal');
  await b.run();
  assert.equal([...a.graph.events.values()].length, 1);
  assert.equal(a.graph.mailed.length, 1);
  // The other tab knows nothing yet of what is under way here. It must not start over.
  await a.changes.create('calendar', 'konto', data, 'unterwegs');
  await a.model.change('jobs', 'unterwegs', (j) => ({ ...j, state: 'running', tried: NOW, tries: 1 }));
  await b.changes.create('calendar', 'konto', data, 'unterwegs');
  assert.deepEqual((await a.store.all('jobs')).map((j) => j.state), ['running']);
});

for (const sameTransaction of ['existing', 'refuse'])
  test('Reißt die Antwort beim Anlegen ab, wird nachgesehen statt noch einmal eingeladen: ' + sameTransaction, async () => {
    const t = await office({ assume: { sameTransaction } });
    await t.run();
    t.graph.fail({ match: /^POST .*\/events$/, lost: true });
    const key = await t.changes.create('calendar', 'konto', plan(t, { people: [guest('ole@werft.example')] }));
    const { handle } = t.graph;
    const written = [];
    t.graph.handle = async (r) => (r.method === 'POST' && written.push(...(await t.store.all('jobs')).map((j) => [j.state, j.tried])), handle(r));
    await t.run();
    assert.deepEqual(written, [['running', NOW]], 'aufgeschrieben, bevor etwas hinausgeht');
    assert.equal(t.graph.events.size, 1);
    assert.equal(t.graph.mailed.length, 1);
    assert.equal(t.one('calendar', key).pending, undefined);
    // Never arrived at all: a second attempt under the same number, and nobody is asked twice.
    t.graph.fail({ match: /^POST .*\/events$/, offline: true });
    await t.changes.create('calendar', 'konto', plan(t, { title: 'Zweiter', people: [guest('ida@turm.example')] }));
    await t.run();
    assert.equal(t.graph.events.size, 2);
    assert.deepEqual(t.graph.mailed.map((m) => m.to.join()), ['ole@werft.example', 'ida@turm.example']);
  });

test('Stirbt der Tab mitten im Anlegen, findet der nächste den Termin wieder, auch eine ganze Serie', async () => {
  for (const [sameTransaction, repeat] of [['existing'], ['refuse', repeatFor('weekly', '2026-12-28')], ['existing', repeatFor('weekly', '2026-12-28')]]) {
    const t = await office({ assume: { sameTransaction } });
    await t.run();
    const key = await t.changes.create('calendar', 'konto', plan(t, { people: [guest('ole@werft.example')], repeat }));
    const job = t.model.all('jobs')[0];
    // What the first tab managed: written down, sent, and gone before it could note the answer.
    await t.model.change('jobs', job.key, (j) => ({ ...j, state: 'running', tried: NOW, tries: 1 }));
    await t.client.call('POST', `/me/calendars/${main(t)}/events`, { body: { ...toGraphEvent(job.data), transactionId: job.key } });
    const b = await t.tab();
    await b.run();
    assert.equal(b.graph.events.size, 1);
    assert.equal(b.graph.mailed.length, 1);
    assert.equal(b.model.all('jobs').length, 0);
    assert.ok(b.one('calendar', key).id);
    assert.equal(b.graph.log.filter((l) => l.method === 'POST').length, 1, 'gefunden, nicht noch einmal versucht');
  }
});

test('Ändern sendet nur das Geänderte, und wer etwas davon erfährt, steht vorher da', async () => {
  const t = await office();
  t.graph.addEvent({ subject: 'Runde', start: berlin('2026-12-28T10:00:00'), end: berlin('2026-12-28T11:00:00'), attendees: [asked('ole@werft.example')] });
  await t.run();
  const [e] = titled(t, 'Runde');
  const job = async (data) => t.model.get('jobs', await t.changes.patch('calendar', t.one('calendar', e.key), data));
  // Quiet things are open in the documentation, so the text beside the button may not promise anything.
  const quiet = await job({ ...e, remind: 60 });
  assert.deepEqual([quiet.data, quiet.letters], [{ remind: 60 }, { people: [], sure: false }]);
  await t.run();
  assert.equal(t.graph.mailed.length, 0);
  // The same can be asked beforehand with the whole form, the text beside the button comes from there.
  const before = (data) => t.changes.letters('calendar', 'patch', { ...t.one('calendar', e.key), ...data }, t.one('calendar', e.key)).people.map((p) => p.address);
  assert.deepEqual([before({}), before({ remind: 5 }), before({ people: [] }), before({ place: 'Anderswo' })], [[], [], ['ole@werft.example'], ['ole@werft.example']]);
  const more = await job({ people: [...e.people, guest('ida@turm.example')] });
  assert.deepEqual(more.letters.people.map((p) => p.address), ['ida@turm.example']);
  await t.run();
  assert.deepEqual(t.graph.mailed.splice(0), [{ kind: 'invite', subject: 'Runde', to: ['ida@turm.example'] }]);
  const later = await job({ start: at('2026-12-28T12:00'), end: at('2026-12-28T13:00') });
  assert.deepEqual(later.letters.people.map((p) => p.address), ['ole@werft.example', 'ida@turm.example']);
  assert.equal(t.one('calendar', e.key).start, at('2026-12-28T12:00'), 'zu sehen ist es sofort');
  await t.run();
  assert.deepEqual(t.graph.mailed.map((m) => m.kind + ' ' + m.to), ['update ole@werft.example,ida@turm.example']);
  assert.equal(await t.changes.patch('calendar', t.one('calendar', e.key), { title: 'Runde' }), null, 'nichts geändert, nichts zu tun');
});

test('Zwei Änderungen hintereinander sind eine, solange die erste noch wartet', async () => {
  const t = await office();
  t.graph.addEvent({ subject: 'Runde', start: berlin('2026-12-28T10:00:00'), end: berlin('2026-12-28T11:00:00'), attendees: [asked('ole@werft.example')] });
  await t.run();
  const [e] = titled(t, 'Runde');
  await t.changes.patch('calendar', e, { title: 'Große Runde' });
  await t.changes.patch('calendar', t.one('calendar', e.key), { place: 'Halle' });
  assert.equal(t.model.all('jobs').length, 1);
  await t.run();
  assert.equal(t.graph.mailed.length, 1);
  assert.deepEqual([titled(t, 'Große Runde')[0].place, t.model.all('jobs').length], ['Halle', 0]);
});

test('Hat jemand dasselbe woanders geändert, wird gefragt statt überschrieben', async () => {
  const t = await office();
  const over = t.graph.addEvent({ subject: 'Runde', start: berlin('2026-12-28T10:00:00'), end: berlin('2026-12-28T11:00:00'), attendees: [asked('ole@werft.example')] });
  await t.run();
  const [e] = titled(t, 'Runde');
  t.graph.patchEvent(over, { subject: 'Kleine Runde' });
  t.graph.mailed.length = 0;
  // Another field: both changes stand beside each other.
  await t.changes.patch('calendar', e, { place: 'Halle' });
  await t.run();
  assert.deepEqual([over.subject, over.location.displayName], ['Kleine Runde', 'Halle']);
  t.graph.patchEvent(over, { subject: 'Winzige Runde' });
  t.graph.mailed.length = 0;
  const key = await t.changes.patch('calendar', t.one('calendar', e.key), { title: 'Große Runde' });
  await t.run();
  const job = t.model.get('jobs', key);
  assert.deepEqual([job.state, job.fields, job.theirs.title], ['ask', ['title'], 'Winzige Runde']);
  assert.equal(t.one('calendar', e.key).pending.state, 'ask');
  assert.equal(t.said.at(-1).kind, 'ask');
  assert.equal(over.subject, 'Winzige Runde');
  assert.equal(t.graph.mailed.length, 0);
  await t.run();
  assert.equal(over.subject, 'Winzige Runde', 'ohne Entscheidung bleibt es dabei');
  await t.changes.decide(key, 'mine');
  await t.run();
  assert.equal(over.subject, 'Große Runde');
  assert.equal(t.graph.mailed.length, 1);
});

for (const to of [[], ['ole@werft.example']])
  test('Ist beim Löschen etwas zu entscheiden, bleibt der Termin zu sehen: ' + (to.length ? 'Absage' : 'ohne Eingeladene'), async () => {
    const t = await office();
    const e = t.graph.addEvent({ subject: 'Runde', start: berlin('2026-12-28T10:00:00'), end: berlin('2026-12-28T11:00:00'), attendees: to.map(asked) });
    await t.run();
    const [here] = titled(t, 'Runde');
    t.graph.patchEvent(e, { subject: 'Wichtige Runde' });
    t.graph.mailed.length = 0;
    const key = await t.changes.remove('calendar', here);
    assert.equal(t.one('calendar', here.key), undefined, 'gelöscht ist gelöscht, solange nichts dazwischenkommt');
    await t.run();
    assert.deepEqual([t.one('calendar', here.key)?.pending.state, t.one('calendar', here.key)?.pending.kind], ['ask', to.length ? 'cancel' : 'delete'], 'sonst könnte niemand mehr entscheiden');
    assert.equal(t.graph.mailed.length, 0);
    await t.changes.decide(key, 'theirs');
    assert.deepEqual([t.one('calendar', here.key).title, t.one('calendar', here.key).pending], ['Wichtige Runde', undefined]);
    await t.run();
    assert.deepEqual([titled(t, 'Wichtige Runde').length, t.graph.mailed.length], [1, 0]);
  });

test('Schaltet Microsoft den Kalender ab, stehen angehaltene Löschungen wieder da', async () => {
  const t = await office();
  t.graph.addEvent({ subject: 'Runde', start: berlin('2026-12-28T10:00:00'), end: berlin('2026-12-28T11:00:00') });
  await t.run();
  const [here] = titled(t, 'Runde');
  t.graph.rights.clear();
  await t.changes.remove('calendar', here);
  await t.run();
  assert.deepEqual([t.model.get('accounts', 'konto').areas.calendar.on, t.one('calendar', here.key)?.pending.state], [false, 'stopped']);
});

test('Zurückholen geht nur, solange es wartet', async () => {
  const t = await office();
  await t.run();
  const key = await t.changes.create('calendar', 'konto', plan(t, { people: [guest('ole@werft.example')] }), 'weg');
  assert.equal(await t.changes.back('weg'), true);
  assert.equal(t.one('calendar', key), undefined);
  await t.run();
  assert.equal(t.graph.events.size, 0);
  await t.changes.create('calendar', 'konto', plan(t), 'unterwegs');
  await t.model.change('jobs', 'unterwegs', (j) => ({ ...j, state: 'running' }));
  assert.equal(await t.changes.back('unterwegs'), false);
  await assert.rejects(t.changes.remove('calendar', t.all('calendar')[0]), /unterwegs/);
});

test('Absagen geht mit einem Satz an alle, Löschen ohne Eingeladene an niemanden', async () => {
  const t = await office();
  t.graph.addEvent({ subject: 'Runde', start: berlin('2026-12-28T10:00:00'), end: berlin('2026-12-28T11:00:00'), attendees: [asked('ole@werft.example')] });
  t.graph.addEvent({ subject: 'Allein', start: berlin('2026-12-29T10:00:00'), end: berlin('2026-12-29T11:00:00') });
  await t.run();
  for (const e of t.all('calendar')) await t.changes.remove('calendar', e, { comment: 'Fällt aus.' });
  assert.equal(t.all('calendar').length, 0, 'verschwindet sofort');
  calls(t.graph);
  await t.run();
  const sent = calls(t.graph).filter((c) => !/^GET/.test(c));
  assert.match(sent[0], /^POST \/me\/events\/E\d+\/cancel$/);
  assert.match(sent[1], /^DELETE /);
  assert.deepEqual(t.graph.mailed, [{ kind: 'cancel', subject: 'Runde', to: ['ole@werft.example'] }]);
  assert.equal(t.graph.events.size, 0);
});

test('Reißt die Antwort einer Absage ab, geht keine zweite hinaus', async () => {
  const t = await office();
  t.graph.addEvent({ subject: 'Runde', start: berlin('2026-12-28T10:00:00'), end: berlin('2026-12-28T11:00:00'), attendees: [asked('ole@werft.example')] });
  await t.run();
  t.graph.fail({ match: /\/cancel$/, lost: true });
  await t.changes.remove('calendar', t.all('calendar')[0]);
  await t.run();
  assert.deepEqual([t.graph.mailed.length, t.model.all('jobs').length, t.all('calendar').length], [1, 0, 0]);
});

test('Eine Absage, die nicht ankam, wartet zwei Minuten, bevor sie noch einmal hinausgeht', async () => {
  const t = await office();
  t.graph.addEvent({ subject: 'Runde', start: berlin('2026-12-28T10:00:00'), end: berlin('2026-12-28T11:00:00'), attendees: [asked('ole@werft.example')] });
  await t.run();
  t.graph.fail({ match: /\/cancel$/, offline: true });
  await t.changes.remove('calendar', t.all('calendar')[0]);
  await t.run();
  assert.equal(t.model.all('jobs')[0].state, 'lost');
  assert.equal(await t.changes.back(t.model.all('jobs')[0].key), false);
  t.clock.now += 60000;
  await t.run();
  assert.equal(t.graph.mailed.length, 0);
  t.clock.now += 61000;
  await t.run();
  assert.deepEqual([t.graph.mailed.length, t.model.all('jobs').length], [1, 0]);
});

test('Eine Einladung aus der Mail heraus beantworten, auch wenn der Termin noch nicht geladen ist', async () => {
  const t = await office();
  const e = invited(t);
  t.graph.deliver({ subject: 'Werkstatt', meeting: { kind: 'eventMessageRequest', meetingMessageType: 'meetingRequest', event: e.id } });
  const mail = t.graph.all()[0].key;
  const ask = { mail, account: 'konto', organizer: { name: 'Ole Tamm', address: 'ole@werft.example' }, start: at('2026-12-29T14:00'), end: at('2026-12-29T15:00') };
  const key = await t.changes.answer(ask, 'accepted', { comment: 'Bin dabei.' });
  assert.deepEqual(t.model.get('jobs', key).letters.people.map((p) => p.address), ['ole@werft.example']);
  await t.changes.answer(ask, 'accepted', { comment: 'Bin dabei.' });
  await t.run();
  assert.deepEqual(t.graph.mailed, [{ kind: 'answer:accepted', subject: 'Werkstatt', to: ['ole@werft.example'] }]);
  assert.equal(titled(t, 'Werkstatt')[0].answer, 'accepted');
  // The same answer again reaches nobody.
  await t.changes.answer(ask, 'accepted');
  await t.run();
  assert.equal(t.graph.mailed.length, 1);
  const tentative = await t.changes.answer(titled(t, 'Werkstatt')[0], 'tentative', { send: false });
  assert.deepEqual(t.model.get('jobs', tentative).letters.people, []);
  await t.run();
  assert.equal(t.graph.mailed.length, 1);
  assert.equal(titled(t, 'Werkstatt')[0].answer, 'tentative');
});

for (const declined of ['goes', 'stays'])
  test('Absagen als Eingeladener, der Termin ' + (declined === 'goes' ? 'verschwindet' : 'bleibt stehen') + ', und eine verlorene Antwort wird nicht wiederholt', async () => {
    const t = await office({ assume: { declined } });
    invited(t);
    await t.run();
    t.graph.fail({ match: /\/decline$/, lost: true });
    await t.changes.answer(titled(t, 'Werkstatt')[0], 'declined');
    await t.run();
    await t.run();
    assert.equal(t.graph.mailed.length, 1);
    assert.equal(t.model.all('jobs').length, 0);
    assert.deepEqual(titled(t, 'Werkstatt').map((e) => e.answer), declined === 'goes' ? [] : ['declined']);
  });

test('Wurde der Termin inzwischen verlegt oder abgesagt, geht keine Zusage hinaus', async () => {
  const t = await office();
  const e = invited(t);
  await t.run();
  const [here] = titled(t, 'Werkstatt');
  t.graph.touch(Object.assign(e, { start: berlin('2026-12-30T14:00:00'), end: berlin('2026-12-30T15:00:00') }));
  const key = await t.changes.answer(here, 'accepted');
  await t.run();
  assert.equal(t.model.get('jobs', key).state, 'ask');
  t.graph.touch(Object.assign(e, { isCancelled: true }));
  await t.changes.decide(key, 'mine');
  await t.run();
  assert.equal(t.graph.mailed.length, 0);
  assert.match(t.said.at(-1).text, /abgesagt/);
  assert.equal(t.model.all('jobs').length, 0);
});

// Typed in by hand: at 9 in Berlin it is 8 in UTC in winter and 7 in summer.
test('Eine Serie bleibt über beide Umstellungen der Uhr bei neun Uhr', async () => {
  for (const [first, days] of [['2027-03-22', ['2027-03-22T08:00:00Z', '2027-03-29T07:00:00Z', '2027-04-05T07:00:00Z']], ['2027-10-25', ['2027-10-25T07:00:00Z', '2027-11-01T08:00:00Z', '2027-11-08T08:00:00Z']]]) {
    const t = await office();
    await t.run();
    const start = at(first + 'T09:00');
    await t.changes.create('calendar', 'konto', plan(t, { title: 'Frühstück', start, end: start + 36e5, repeat: { ...repeatFor('weekly', first), range: { type: 'numbered', startDate: first, numberOfOccurrences: 3 } } }));
    await t.run({ view: { calendar: { from: first, to: '2027-12-01' } } });
    const row = titled(t, 'Frühstück').sort((a, b) => a.start - b.start);
    assert.deepEqual(row.map((e) => e.start), days.map(Date.parse));
    // Two hours later for all of them, again by the clock on the wall.
    const master = await t.areas.calendar.series(row[1]);
    assert.equal(master.start, start);
    await t.changes.patch('calendar', master, { start: start + 2 * 36e5, end: start + 3 * 36e5 }, { series: true });
    assert.deepEqual(titled(t, 'Frühstück').map((e) => wall(e.start).slice(11, 16)), ['11:00', '11:00', '11:00'], 'schon vor dem Abgleich zu sehen');
    await t.run({ view: { calendar: { from: first, to: '2027-12-01' } } });
    assert.deepEqual(titled(t, 'Frühstück').map((e) => wall(e.start)).sort(), days.map((d) => d.slice(0, 10) + 'T11:00:00'));
  }
});

test('Dieser Termin oder die ganze Serie: ändern und löschen', async () => {
  const t = await office();
  const over = t.graph.addEvent({ subject: 'Runde', start: berlin('2026-12-28T10:00:00'), end: berlin('2026-12-28T11:00:00'), attendees: [asked('ole@werft.example')], recurrence: { pattern: { type: 'daily', interval: 1 }, range: { type: 'numbered', startDate: '2026-12-28', numberOfOccurrences: 5 } } });
  await t.run();
  const row = () => titled(t, 'Runde').sort((a, b) => a.start - b.start);
  assert.equal(row().length, 5);
  await t.changes.patch('calendar', row()[1], { start: at('2026-12-29T15:00'), end: at('2026-12-29T16:00') });
  await t.changes.remove('calendar', row()[3]);
  assert.deepEqual(row().map((e) => wall(e.start).slice(5, 13)), ['12-28T10', '12-29T15', '12-30T10', '01-01T10']);
  await t.run();
  assert.deepEqual(row().map((e) => wall(e.start).slice(5, 13) + e.type[0]), ['12-28T10o', '12-29T15e', '12-30T10o', '01-01T10o']);
  assert.deepEqual([Object.keys(over.exceptions), over.cancelled], [['2026-12-29'], ['2026-12-31']]);
  assert.deepEqual(t.graph.mailed.map((m) => m.kind), ['update', 'cancel']);
  await assert.rejects(t.changes.patch('calendar', row()[0], { title: 'X' }, { series: true }), /noch nicht geladen/);
  const master = await t.areas.calendar.series(row()[0]);
  assert.equal(master.repeat.range.numberOfOccurrences, 5);
  assert.equal(titled(t, 'Runde').length, 4, 'das Muster selbst ist kein Termin');
  await t.changes.remove('calendar', row()[0], { series: true });
  assert.equal(row().length, 0);
  await t.run();
  assert.equal(t.graph.events.size, 0);
  assert.equal(t.model.all('events').length, 0);
});

test('Ganztägige Termine sind Tage, in jeder Zone', async () => {
  for (const zone of ['Europe/Berlin', 'America/New_York', 'Asia/Kolkata', 'Australia/Adelaide']) {
    process.env.TZ = zone;
    try {
      const t = await office();
      await t.run();
      const key = await t.changes.create('calendar', 'konto', { calendar: main(t), title: 'Urlaub', allDay: true, first: '2027-03-26', last: '2027-03-29' });
      await t.run({ view: { calendar: { from: '2027-03-01', to: '2027-04-10' } } });
      const e = t.one('calendar', key);
      assert.deepEqual([e.allDay, e.first, e.last, dayOf(e.start), dayOf(e.end - 1)], [true, '2027-03-26', '2027-03-29', '2027-03-26', '2027-03-29'], zone);
      const over = [...t.graph.events.values()][0];
      assert.deepEqual([over.start.dateTime, over.end.dateTime], ['2027-03-26T00:00:00', '2027-03-30T00:00:00'], zone);
    } finally {
      process.env.TZ = 'Europe/Berlin';
    }
  }
});

test('Die Stunde, die es im Herbst zweimal gibt, kommt als die richtige an', () => {
  const second = Date.parse('2026-10-25T01:30:00Z');
  assert.deepEqual(toGraphEvent({ start: second, end: second + 36e5, allDay: false }).start, { dateTime: '2026-10-25T01:30:00', timeZone: 'UTC' });
  assert.equal(toGraphEvent({ start: second - 36e5, end: second + 72e5, allDay: false }).start.timeZone, 'W. Europe Standard Time');
});

test('Zieht eine Serie auf einen anderen Tag, zieht ihr Muster mit', () => {
  const record = { start: at('2027-01-04T09:00'), end: at('2027-01-04T10:00'), zone: 'W. Europe Standard Time', repeat: { pattern: { type: 'weekly', interval: 2, daysOfWeek: ['monday', 'thursday'], firstDayOfWeek: 'sunday' }, range: { type: 'noEnd', startDate: '2027-01-04' } } };
  const r = toGraphEvent({ start: at('2027-01-05T09:00'), end: at('2027-01-05T10:00') }, record).recurrence;
  assert.deepEqual(r, { pattern: { type: 'weekly', interval: 2, daysOfWeek: ['tuesday', 'friday'], firstDayOfWeek: 'sunday' }, range: { type: 'noEnd', startDate: '2027-01-05' } });
  assert.equal(toGraphEvent({ start: at('2027-01-04T10:00'), end: at('2027-01-04T11:00') }, record).recurrence, undefined);
});

test('Nur was wirklich weg ist, verschwindet, und ein halber Stand wird nie gespeichert', async () => {
  const t = await office();
  const gone = t.graph.addEvent({ subject: 'Weg', start: berlin('2026-12-28T10:00:00'), end: berlin('2026-12-28T11:00:00') });
  for (let i = 0; i < 300; i++) t.graph.addEvent({ subject: 'Viele', start: berlin('2026-12-30T10:00:00'), end: berlin('2026-12-30T11:00:00') });
  t.graph.addEvent({ subject: 'Fern', start: berlin('2027-09-28T10:00:00'), end: berlin('2027-09-28T11:00:00') });
  t.graph.addEvent({ subject: 'Sehr fern', start: berlin('2029-01-10T10:00:00'), end: berlin('2029-01-10T11:00:00') });
  t.graph.fail({ match: /calendarView.*skip/i, status: 503 });
  await t.run();
  let pages = 0;
  assert.equal(await t.run({ rest: () => ++pages < 2 }), false, 'auch zwischen zwei Seiten geht die Post vor');
  assert.equal(t.all('calendar').length, 0, 'die erste Seite allein zählt nicht');
  await t.run();
  assert.equal(t.all('calendar').length, 302);
  assert.equal(t.areas.calendar.covered('2027-09-01', '2027-10-01'), true);
  assert.equal(t.areas.calendar.covered('2029-01-01', '2029-02-01'), false);
  t.graph.drop(gone);
  await t.run();
  assert.equal(titled(t, 'Weg').length, 0);
  assert.equal(titled(t, 'Fern').length, 1, 'das nahe Fenster rührt nichts Fernes an');
  await t.run({ quick: true, view: { calendar: { from: '2029-01-01', to: '2029-02-01' } } });
  assert.equal(titled(t, 'Sehr fern').length, 1);
  assert.equal(t.areas.calendar.covered('2029-01-01', '2029-02-01'), true);
});

test('Was für einen Kalender nie gelesen wurde, gilt nicht als geladen', async () => {
  const t = await office();
  const club = t.graph.addCalendar({ name: 'Verein' });
  t.graph.addEvent({ subject: 'Meins', start: berlin('2029-01-10T10:00:00'), end: berlin('2029-01-10T11:00:00') });
  t.graph.addEvent({ subject: 'Verein', start: berlin('2029-01-11T10:00:00'), end: berlin('2029-01-11T11:00:00') }, club);
  await t.run();
  const hide = (hidden) => t.model.change('calendars', 'konto|' + club, (c) => ({ ...c, hidden }));
  const covered = () => t.areas.calendar.covered('2029-01-01', '2029-02-01');
  const look = () => t.run({ quick: true, view: { calendar: { from: '2029-01-01', to: '2029-02-01' } } });
  await hide(true);
  await look();
  assert.equal(covered(), true);
  await hide(false);
  assert.equal(covered(), false, 'der Verein fehlt noch');
  await look();
  assert.deepEqual([covered(), titled(t, 'Verein').length], [true, 1]);
  // The rare reading of the whole window clears away what lies far off. From then on it is no longer known.
  t.clock.now += 7 * 36e5;
  await t.run();
  assert.deepEqual([covered(), titled(t, 'Verein').length], [false, 0]);
});

test('Ein geteilter Kalender, der sich nicht mehr lesen lässt, hält die anderen nicht auf', async () => {
  const t = await office();
  const other = t.graph.addCalendar({ name: 'Werft', canEdit: false, isSharedWithMe: true });
  t.graph.addEvent({ subject: 'Meins', start: berlin('2026-12-28T10:00:00'), end: berlin('2026-12-28T11:00:00') });
  t.graph.addEvent({ subject: 'Ihres', start: berlin('2026-12-28T10:00:00'), end: berlin('2026-12-28T11:00:00') }, other);
  await t.run();
  assert.equal(t.all('calendar').length, 2);
  t.graph.fail({ match: new RegExp(other + '.*calendarView'), status: 403, times: 9 });
  await t.run();
  assert.equal(t.model.get('accounts', 'konto').areas.calendar.on, true);
  assert.deepEqual([...t.areas.calendar.trouble.keys()], ['konto|' + other]);
  assert.equal(t.all('calendar').length, 2);
  await t.model.change('calendars', 'konto|' + other, (c) => ({ ...c, hidden: true }));
  calls(t.graph);
  await t.run();
  assert.equal(calls(t.graph).filter((c) => c.includes(other)).length, 0, 'ausgeblendet wird er nicht gelesen');
});

test('Ist Microsoft das Fenster zu lang, werden es zwei', async () => {
  const t = await office();
  t.graph.addEvent({ subject: 'Fern', start: berlin('2027-09-28T10:00:00'), end: berlin('2027-09-28T11:00:00') });
  t.graph.fail({ match: /calendarView/, status: 400 });
  await t.run();
  assert.equal(titled(t, 'Fern').length, 1);
});
