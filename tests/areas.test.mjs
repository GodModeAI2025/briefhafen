process.env.TZ = 'Europe/Berlin';
import test from 'node:test';
import assert from 'node:assert/strict';
import { office, calls, setup, NOW } from './helpers.mjs';
import { addDays, dayOf, instant } from '../src/core/times.js';
import { matches } from '../src/mail/contacts.js';
import { overdue, taskFromMail } from '../src/mail/tasks.js';
import { createGraph } from '../src/mail/probe.js';
import { fillAreas } from '../src/demo-areas.js';
import { areasOn, signedIn, switchOff, switchOn, turnedDown, waiting } from '../src/mail/areas.js';
import { markup, plain, styled } from '../src/mail/text.js';
import { memoryStore, OWNED } from '../src/core/store.js';
import { clearMarks, reminders } from '../src/core/remind.js';
import { RIGHTS } from '../src/mail/login.js';

const at = (text) => instant(text, 'Europe/Berlin');

test('Mail wieder vorlegen, auch ohne Kalender. Zwei Tabs überstimmen einander nicht.', async () => {
  const a = await office({ on: [] });
  const mail = { account: 'konto', id: 'm', key: 'konto|m', folder: 'inbox', subject: 'Angebot prüfen' };
  await a.model.commit({ messages: { put: [mail] } });
  const b = await a.tab();
  const state = () => reminders(a.model, { now: a.clock.now, on: () => false });
  assert.equal(await a.reminders.mail(mail, NOW + 60000, null), true);
  assert.equal(await b.reminders.mail(mail, NOW + 120000, null), false);
  assert.equal(state().next, NOW + 60000);
  assert.equal(a.reminders.mailDate(mail), NOW + 60000);
  await a.model.commit({ messages: { put: [{ ...mail, folder: 'archive' }] } });
  a.clock.now += 60000;
  const [item] = state().due;
  assert.deepEqual([item.kind, item.title, item.record.folder], ['mail', mail.subject, 'archive']);
  assert.deepEqual((await Promise.all([a.reminders.claim(item), b.reminders.claim(item)])).sort(), [false, true]);
  await b.reminders.snooze(item, 5);
  await a.reminders.dismiss(item);
  assert.equal(state().next, NOW + 360000);
  a.clock.now += 300000;
  assert.equal(await a.reminders.claim(state().due[0]), true);
  await a.reminders.dismiss(state().due[0]);
  assert.equal(a.reminders.mailDate(mail), null);
  assert.equal(await b.reminders.claim(item), false);
  assert.equal(a.model.all('jobs').length, 0);
  assert.equal(a.model.all('ops').length, 0);
  assert.equal(await a.reminders.mail(mail, NOW + 180 * 864e5, null), true);
  assert.equal(a.reminders.planned().length, 1);
  await clearMarks(a.model, mail.account);
  assert.equal(a.reminders.planned().length, 0);
  assert.equal(a.reminders.mailDate(mail), null);
});
const berlin = (dateTime) => ({ dateTime, timeZone: 'W. Europe Standard Time' });
const named = (t, area, title) => t.all(area).find((x) => (x.title ?? x.name) === title);
const text = (content) => ({ contentType: 'text', content });

// ---- contacts ----
test('Kontakte: anlegen, ändern und löschen, Anschriften immer ganz', async () => {
  const t = await office();
  const folder = t.graph.addGroup('Werft');
  t.graph.addContact({ givenName: 'Ole', surname: 'Tamm', emailAddresses: [{ name: 'Ole', address: 'ole@werft.example' }], mobilePhone: '+49 171 5550123', businessAddress: { street: 'Kai 1', city: 'Kiel' }, birthday: '1974-07-22T11:59:00Z' });
  t.graph.addContact({ displayName: 'Ida Brandt' }, folder);
  await t.run();
  const ole = named(t, 'contacts', 'Ole Tamm');
  assert.deepEqual([ole.main, ole.birthday, ole.work.city, ole.phones.mobile], [true, '1974-07-22', 'Kiel', '+49 171 5550123']);
  const ida = named(t, 'contacts', 'Ida Brandt');
  assert.equal(ida.main, false);
  await t.changes.patch('contacts', ole, { last: 'Tamm-Voss', work: { ...ole.work, postalCode: '24103' } });
  assert.equal(t.one('contacts', ole.key).name, 'Ole Tamm-Voss', 'der Name aus Vor- und Nachname zieht mit');
  await t.changes.patch('contacts', ida, { note: 'Bootsbau' });
  const key = await t.changes.create('contacts', 'konto', { first: 'Mara', last: 'Lund', emails: [{ address: " mara.o'neil@turm.example " }] });
  calls(t.graph);
  await t.run();
  const sent = calls(t.graph).filter((c) => !/^GET/.test(c));
  assert.deepEqual(sent.map((c) => c.split(' ')[0]), ['PATCH', 'PATCH', 'POST']);
  assert.match(sent[1], new RegExp(`/me/contactFolders/${folder}/contacts/`), 'für Unterordner der beschriebene Weg');
  const over = [...t.graph.people.values()];
  assert.deepEqual(over[0].businessAddress, { street: 'Kai 1', postalCode: '24103', city: 'Kiel' });
  assert.equal(over[0].displayName, 'Ole Tamm-Voss');
  assert.equal(over[1].personalNotes, 'Bootsbau');
  assert.deepEqual([t.one('contacts', key).name, t.one('contacts', key).emails[0].address], ['Mara Lund', "mara.o'neil@turm.example"]);
  await t.changes.remove('contacts', t.one('contacts', ole.key));
  await t.changes.remove('contacts', t.one('contacts', ida.key));
  await t.run();
  assert.equal(t.graph.people.size, 1);
  await assert.rejects(t.changes.create('contacts', 'konto', { emails: [{ address: 'keine' }] }), /vollständige Adresse/);
  await assert.rejects(t.changes.create('contacts', 'konto', {}), /Namen/);
});

test('Reißt beim Anlegen eines Kontakts die Antwort ab, entsteht kein Doppel, auch nicht neben einem Namensvetter', async () => {
  const t = await office();
  t.graph.addContact({ displayName: 'Ole Tamm', emailAddresses: [{ name: '', address: "o'le@werft.example" }] });
  await t.run();
  const data = { name: 'Ole Tamm', emails: [{ address: "o'le@werft.example" }] };
  t.graph.fail({ match: /^POST .*contacts$/, lost: true });
  const key = await t.changes.create('contacts', 'konto', data);
  await t.run();
  assert.equal(t.graph.people.size, 2);
  assert.equal(t.one('contacts', key).pending, undefined);
  assert.equal(t.one('contacts', key).id, [...t.graph.people.keys()][1], 'der neue, nicht der alte gleichen Namens');
  await t.changes.create('contacts', 'konto', data, t.model.all('contacts').find((c) => c.former).former.split('neu-')[1]);
  await t.run();
  assert.equal(t.graph.people.size, 2, 'ein später zweiter Druck legt nichts mehr an');
  // Never arrived: it is looked up for two minutes before it goes out again.
  t.graph.fail({ match: /^POST .*contacts$/, offline: true });
  await t.changes.create('contacts', 'konto', { name: 'Mara Lund' });
  await t.run();
  assert.equal(t.graph.people.size, 2);
  t.clock.now += 3 * 60000;
  await t.run();
  assert.equal(t.graph.people.size, 3);
  assert.equal(t.model.all('jobs').length, 0);
});

test('Suche in den Kontakten: jedes Wort irgendwo, Nummern ohne Zwischenräume', () => {
  const c = { name: 'Ole Tamm', first: 'Ole', last: 'Tamm', nick: '', firm: 'Werft Nord', department: '', job: '', emails: [{ address: 'ole@werft.example' }], phones: { mobile: '+49 171 5550123', business: [], home: [] }, categories: [] };
  for (const [words, hit] of [['ole nord', true], ['tamm ole', true], ['0171 555', true], ['1715550', true], ['werft süd', false], ['', true]]) assert.equal(matches(c, words), hit, words);
});

// ---- tasks ----
test('Aufgaben: Fälligkeit ist ein Tag, die Uhrzeit steht nur bei der Erinnerung', async () => {
  for (const zone of ['Europe/Berlin', 'America/New_York', 'Asia/Kolkata', 'Australia/Adelaide']) {
    process.env.TZ = zone;
    try {
      const t = await office();
      await t.run();
      const remind = Date.parse('2027-03-28T06:30:00Z');
      const key = await t.changes.create('tasks', 'konto', { title: 'Segel holen', due: '2027-03-28', remind, text: 'Tor <3>\nhinten' });
      assert.equal(t.one('tasks', key).due, '2027-03-28');
      await t.run();
      const task = t.one('tasks', key);
      assert.deepEqual([task.due, task.remind, task.text, task.pending, task.list], ['2027-03-28', remind, 'Tor <3>\nhinten', undefined, t.graph.defaultList()], zone);
      await t.changes.patch('tasks', task, { due: '', remind: null, text: 'Tor 4' });
      await t.run();
      const next = t.one('tasks', key);
      assert.deepEqual([next.due, next.remind, next.text], ['', null, 'Tor 4'], zone);
    } finally {
      process.env.TZ = 'Europe/Berlin';
    }
  }
});

test('Nach dem Abhaken einer wiederkehrenden Aufgabe steht die nächste gleich da', async () => {
  const t = await office();
  t.graph.addTask(t.graph.defaultList(), { title: 'Blumen gießen', dueDateTime: { dateTime: '2026-12-21T23:00:00', timeZone: 'UTC' }, recurrence: { pattern: { type: 'daily', interval: 2 }, range: { type: 'noEnd', startDate: '2026-12-22' } } });
  await t.run();
  const task = named(t, 'tasks', 'Blumen gießen');
  assert.equal(task.due, '2026-12-22');
  await t.changes.patch('tasks', task, { done: true });
  await t.run();
  assert.deepEqual(t.all('tasks').map((x) => [x.due, x.done]).sort(), [['2026-12-22', true], ['2026-12-24', false]]);
});

test('Aus einer Mail wird eine Aufgabe mit dem Weg zurück, und eine verlorene Antwort macht keine zweite', async () => {
  const t = await office();
  t.graph.deliver({ subject: 'Angebot prüfen' });
  await t.sync.run();
  await t.run();
  const [m] = t.model.all('messages');
  t.graph.addTask(t.graph.defaultList(), { title: 'Angebot prüfen' });
  t.graph.fail({ match: /^POST .*tasks$/, lost: true });
  const key = await t.changes.create('tasks', 'konto', taskFromMail(m), 'aus-' + m.key);
  await t.changes.create('tasks', 'konto', taskFromMail(m), 'aus-' + m.key);
  t.clock.now += 6 * 60000;
  await t.run();
  assert.equal(t.graph.tasks.size, 2);
  const task = t.one('tasks', key);
  assert.equal(task.source.mail, m.id);
  assert.match(task.source.link, /^https:/);
  assert.equal(t.one('tasks', key).pending, undefined);
});

test('Aufgaben kommen Liste für Liste, danach nur noch Änderungen, und ein abgelaufener Stand wird neu geholt', async () => {
  const t = await office();
  const list = t.graph.addList('Boot');
  const flagged = [...t.graph.lists.values()].find((l) => l.wellknownListName === 'flaggedEmails').id;
  t.graph.addTask(flagged, { title: 'Gekennzeichnet' });
  const a = t.graph.addTask(list, { title: 'Lack' });
  for (let i = 0; i < 150; i++) t.graph.addTask(list, { title: 'Teil ' + i });
  await t.run();
  assert.equal(t.all('tasks').length, 151);
  assert.equal(named(t, 'tasks', 'Gekennzeichnet'), undefined);
  await assert.rejects(t.changes.create('tasks', 'konto', { title: 'X', list: flagged }), /gekennzeichnete Mails/);
  t.graph.patchTask(a, { title: 'Klarlack' });
  t.graph.removeTask([...t.graph.tasks.values()].find((x) => x.title === 'Teil 7'));
  calls(t.graph);
  t.clock.now += 5 * 60000;
  await t.run();
  assert.equal(calls(t.graph).filter((c) => /tasks\/delta/.test(c)).length, 2);
  assert.equal(t.all('tasks').length, 150);
  assert.ok(named(t, 'tasks', 'Klarlack'));
  t.graph.removeTask([...t.graph.tasks.values()].find((x) => x.title === 'Teil 8'));
  t.graph.expire();
  t.clock.now += 5 * 60000;
  await t.run();
  assert.equal(t.all('tasks').length, 149);
});

// ---- short notes ----
test('Notizen: reiner Text, und was gestaltet ist, wird erkannt', async () => {
  const t = await office();
  t.graph.addNote({ subject: 'Bunt', body: { contentType: 'html', content: '<html><body><h2>Liste</h2><ul><li>Eins</li><li>Zwei</li></ul></body></html>' } });
  t.graph.addNote({ subject: 'Schlicht', body: { contentType: 'html', content: '<html><body><p>Zeile 1</p><p>Zeile &amp; 2</p></body></html>' } });
  await t.run();
  assert.deepEqual([named(t, 'notes', 'Bunt').styled, named(t, 'notes', 'Bunt').text], [true, 'Liste\n\n• Eins\n• Zwei']);
  assert.deepEqual([named(t, 'notes', 'Schlicht').styled, named(t, 'notes', 'Schlicht').html, named(t, 'notes', 'Schlicht').text], [false, '', 'Zeile 1\nZeile & 2']);
  const key = await t.changes.create('notes', 'konto', { text: 'Milch\nBrot' });
  await t.run();
  // Later rounds bring something new without its text. It is fetched, and nothing gets lost.
  t.clock.now += 5 * 60000;
  await t.run();
  assert.equal(t.one('notes', key).text, 'Milch\nBrot');
  await assert.rejects(t.changes.create('notes', 'konto', { text: '  ' }), /leer/);
});

test('412: die Fassung aus dem Postfach bleibt, die eigene wird eine zweite Notiz', async () => {
  const t = await office();
  const over = t.graph.addNote({ subject: 'Einkauf', body: text('Milch') });
  const other = t.graph.addNote({ subject: 'Werkstatt', body: text('Zange') });
  const third = t.graph.addNote({ subject: 'Alt', body: text('weg damit') });
  await t.run();
  await t.changes.patch('notes', named(t, 'notes', 'Einkauf'), { text: 'Milch und Brot' });
  await t.changes.patch('notes', named(t, 'notes', 'Werkstatt'), { text: 'Zange und Hammer' });
  await t.changes.remove('notes', named(t, 'notes', 'Alt'));
  t.graph.patchNote(over, { body: text('Milch und Eier') });
  t.graph.patchNote(third, { body: text('doch nicht') });
  t.graph.removeNote(other);
  await t.run();
  const all = [...t.graph.notes.values()].map((n) => [n.subject, n.body.content]);
  assert.deepEqual(all, [['Einkauf', 'Milch und Eier'], ['Alt', 'doch nicht'], ['Einkauf', 'Milch und Brot'], ['Werkstatt', 'Zange und Hammer']]);
  assert.deepEqual(t.said.map((n) => n.kind), ['copied', 'copied', 'rejected']);
  assert.match(t.said[0].text, /zweite Notiz/);
  assert.equal(t.model.all('jobs').length, 0);
  assert.equal(t.all('notes').length, 4);
});

test('Kam die Änderung einer Notiz doch noch an, entsteht aus dem 412 keine zweite', async () => {
  const t = await office();
  t.graph.addNote({ subject: 'Einkauf', body: text('Milch') });
  await t.run();
  const key = await t.changes.patch('notes', t.all('notes')[0], { text: 'Brot' });
  const job = t.model.get('jobs', key);
  t.graph.patchNote([...t.graph.notes.values()][0], { body: text('Brot') });
  assert.equal(job.state, 'waiting');
  await t.run();
  assert.equal(t.graph.notes.size, 1);
  assert.equal(t.said.length, 0);
  assert.equal(t.all('notes')[0].text, 'Brot');
});

test('Reißt beim Anlegen einer Notiz die Antwort ab, bleibt es bei einer', async () => {
  const t = await office();
  t.graph.addNote({ subject: '', body: text('Milch') });
  await t.run();
  t.graph.fail({ match: /^POST .*notes$/, lost: true });
  const key = await t.changes.create('notes', 'konto', { text: 'Milch' });
  await t.run();
  assert.equal(t.graph.notes.size, 2);
  assert.equal(t.one('notes', key).pending, undefined);
  assert.equal(t.all('notes').length, 2);
});

test('Aus Gestaltetem werden Worte, und aus Worten nichts Gestaltetes', () => {
  assert.equal(plain('<style>p{}</style><p>Eins<br>Zwei</p><p><br></p><p>Drei &lt;b&gt; &#228;&#x20AC;</p>'), 'Eins\nZwei\n\nDrei <b> ä€');
  assert.equal(plain(markup('a < b\n\nc & d')), 'a < b\n\nc & d');
  for (const [html, is] of [['<p>x</p>', false], ['<div>x<br></div>', false], ['<p>a <b>x</b></p>', true], ['<span style="font-weight:bold">x</span>', true], ['<a href="https://x.example">x</a>', true]]) assert.equal(styled(html), is, html);
});

// ---- areas ----
test('403 mitten im Abgleich schaltet nur diesen Bereich ab, das Geschriebene bleibt liegen', async () => {
  const t = await office();
  t.graph.deliver({ subject: 'Post' });
  t.graph.addNote({ subject: 'Notiz', body: text('da') });
  await t.run();
  await t.changes.create('contacts', 'konto', { name: 'Ole Tamm' }, 'liegt');
  t.graph.rights.delete(RIGHTS.contacts);
  t.graph.patchNote([...t.graph.notes.values()][0], { subject: 'Neue Notiz' });
  t.clock.now += 61 * 60000;
  await t.sync.run();
  await t.run();
  const { areas } = t.model.get('accounts', 'konto');
  assert.deepEqual([areas.calendar.on, areas.contacts.on, areas.tasks.on, areas.notes.on], [true, false, true, true]);
  assert.match(areas.contacts.why, /verweigert/);
  assert.equal(t.model.get('jobs', 'liegt').state, 'stopped');
  assert.ok(named(t, 'notes', 'Neue Notiz'), 'die anderen laufen weiter');
  assert.equal(t.model.all('messages').length, 1);
  assert.equal(t.said.filter((n) => n.kind === 'area').length, 1);
  calls(t.graph);
  await t.run();
  assert.equal(calls(t.graph).filter((c) => /contact/i.test(c)).length, 0, 'danach wird nicht mehr gefragt');
  // The company lets it through again.
  t.graph.rights.add(RIGHTS.contacts);
  await switchOn(t.model, 'konto', 'contacts');
  await t.run();
  assert.equal(t.graph.people.size, 0, 'von selbst geht nichts Altes hinaus');
  await t.changes.again('liegt');
  await t.run();
  assert.equal(t.graph.people.size, 1);
});

test('Verschwindet das Postfach während des Abgleichs, kommt nichts davon zurück', async () => {
  for (const match of [/calendarView/, /me\/contacts/, /tasks\/delta/, /notes\/delta/, /^POST .*events$/]) {
    const t = await office();
    t.graph.addEvent({ subject: 'Runde', start: berlin('2026-12-28T10:00:00'), end: berlin('2026-12-28T11:00:00') });
    t.graph.addContact({ displayName: 'Ole' });
    t.graph.addTask(t.graph.defaultList(), { title: 'Lack' });
    t.graph.addNote({ subject: 'N', body: text('x') });
    await t.changes.create('calendar', 'konto', { calendar: t.graph.mainCalendar(), title: 'Neu', start: NOW, end: NOW + 36e5 });
    const { handle } = t.graph;
    // t.areas holds the same graph object, so its answers can be held up here.
    t.graph.handle = async (request) => {
      const answer = await handle(request);
      if (match.test(request.method + ' ' + decodeURIComponent(request.url)) && t.model.get('accounts', 'konto'))
        await t.model.commit({ accounts: { del: ['konto'] }, ...Object.fromEntries(OWNED.map((n) => [n, n === 'bodies' ? { under: 'konto|' } : { del: t.model.all(n).map((x) => x.key) }])) });
      return answer;
    };
    await t.run();
    for (const n of OWNED) assert.equal((await t.store.all(n)).length, 0, n + ' nach ' + match);
    assert.equal((await t.store.all('accounts')).length, 0);
  }
});

test('Ein Schlüssel ohne das Recht überspringt den Bereich, statt sich ein Nein zu holen', async () => {
  const t = await office();
  const old = await t.tab([]);
  calls(t.graph);
  await old.run();
  assert.equal(calls(t.graph).length, 0);
  assert.equal(old.areas.errors.get('calendar').kind, 'login');
  assert.equal(old.model.get('accounts', 'konto').areas.calendar.on, true);
});

test('Ohne Netz bleibt alles stehen, danach geht es in der Reihenfolge hinaus', async () => {
  const t = await office();
  await t.run();
  const key = await t.changes.create('calendar', 'konto', { calendar: t.graph.mainCalendar(), title: 'Eins', start: NOW, end: NOW + 36e5, people: [{ address: 'ole@werft.example' }] });
  t.graph.fail({ offline: true, times: 3 });
  await t.run();
  assert.equal(t.areas.errors.get('calendar').kind, 'offline');
  assert.equal(t.graph.mailed.length, 0);
  assert.equal(await t.changes.patch('calendar', t.one('calendar', key), { title: 'Zwei' }) !== null, true);
  t.clock.now += 3 * 60000;
  await t.run();
  await t.run();
  assert.deepEqual(t.graph.mailed.map((m) => m.kind).filter((k) => k === 'invite').length, 1);
  assert.equal(t.one('calendar', key).title, 'Zwei');
  assert.equal(t.areas.errors.size, 0);
});

test('Was Microsoft beim Anlegen ablehnt, bleibt liegen, lässt sich ändern und noch einmal senden', async () => {
  const t = await office();
  await t.run();
  t.graph.fail({ match: /^POST .*tasks$/, status: 400, code: 'Nein' });
  const key = await t.changes.create('tasks', 'konto', { title: 'Lack' });
  await t.run();
  assert.deepEqual([t.one('tasks', key).pending.state, t.said.at(-1).kind], ['stopped', 'held']);
  await t.run();
  assert.equal(t.graph.tasks.size, 0, 'von selbst wird es nicht noch einmal versucht');
  await t.changes.patch('tasks', t.one('tasks', key), { title: 'Klarlack' });
  await t.run();
  assert.deepEqual([...t.graph.tasks.values()].map((x) => x.title), ['Klarlack']);
  t.graph.fail({ match: /^PATCH .*tasks/, status: 400, code: 'Nein' });
  await t.changes.patch('tasks', t.one('tasks', key), { title: 'Buntlack' });
  await t.run();
  assert.equal(t.one('tasks', key).title, 'Klarlack', 'der alte Stand steht wieder da');
  assert.match(t.said.at(-1).text, /Der alte Stand ist wieder da/);
});

test('An und aus: ein neues Recht, eine Absage, ein entzogenes Recht, und Ausschalten räumt auf', async () => {
  const t = await office({ on: [] });
  const account = () => t.model.get('accounts', 'konto');
  const scope = (...areas) => ['user.read', 'mail.readwrite', 'mail.send', ...areas.map((a) => RIGHTS[a].toLowerCase())].join(' ');
  await signedIn(t.model, { key: 'konto', kind: 'graph', address: 'mira@hafen.example', name: 'Mira Falk', scope: scope('calendar'), area: 'calendar' });
  assert.deepEqual(areasOn(account()), ['calendar']);
  await turnedDown(t.model, { account: 'konto', area: 'tasks', message: 'Deine Firma muss das erst freigeben.' });
  assert.deepEqual([areasOn(account()), account().areas.tasks.why], [['calendar'], 'Deine Firma muss das erst freigeben.']);
  await signedIn(t.model, { key: 'konto', scope: scope('calendar'), area: 'contacts' });
  assert.deepEqual([areasOn(account()), account().areas.contacts], [['calendar'], { on: false, why: 'Microsoft hat das Recht dafür nicht gegeben.' }]);
  await signedIn(t.model, { key: 'konto', scope: scope('notes'), area: 'notes' });
  assert.deepEqual(areasOn(account()), ['notes']);
  assert.equal(account().area, undefined);
  // Signed in again for the mail alone: this tab may not fetch the notes then, but nobody said no to them.
  await signedIn(t.model, { key: 'konto', scope: scope(), asked: [] });
  assert.deepEqual([areasOn(account()), account().asked], [['notes'], undefined]);
  t.graph.addNote({ subject: 'N', body: text('x') });
  await t.run();
  await t.changes.create('notes', 'konto', { text: 'wartet' });
  assert.equal(waiting(t.model, 'konto', 'notes'), 1);
  await switchOff(t.model, 'konto', 'notes');
  assert.deepEqual([t.all('notes').length, t.model.all('jobs').length, areasOn(account())], [0, 0, []]);
});

test('Aus und wieder an: alles kommt sofort wieder, auch in einem Tab, der davon nichts mitbekam', async () => {
  const t = await office();
  fillAreas(t.graph, { now: NOW });
  const two = await t.tab();
  const days = [dayOf(NOW), addDays(dayOf(NOW), 1)];
  await t.run({ view: { calendar: { from: days[0], to: days[1] } } });
  await two.model.load();
  await two.run();
  const full = (x) => ['calendar', 'contacts', 'tasks', 'notes'].map((a) => x.all(a).length);
  const before = full(t);
  assert.ok(before.every((n) => n));
  for (const area of ['calendar', 'contacts', 'tasks', 'notes']) await switchOff(t.model, 'konto', area);
  assert.deepEqual(full(t), [0, 0, 0, 0]);
  assert.equal(t.areas.calendar.covered(...days), false, 'ein leerer Kalender behauptet nicht, es sei nichts los');
  for (const area of ['calendar', 'contacts', 'tasks', 'notes']) await switchOn(t.model, 'konto', area);
  await two.model.load();
  await two.run({ quick: true });
  assert.deepEqual(full(two), before);
  await t.model.load();
  calls(t.graph);
  await t.run({ quick: true });
  assert.deepEqual([full(t), calls(t.graph)], [before, []], 'der andere Tab fragt nicht noch einmal');
});

test('Zwei Postfächer kommen sich nicht in die Quere', async () => {
  const store = memoryStore();
  const t = await office({ store });
  await t.model.commit({ accounts: { put: [{ key: 'konto2', kind: 'graph', address: 'zwei@hafen.example', name: 'Zwei', areas: {} }] }, notes: { put: [{ key: 'konto2|N9', account: 'konto2', id: 'N9', title: 'Fremd', text: '' }] } });
  t.graph.addNote({ subject: 'N', body: text('x') });
  await t.run();
  assert.deepEqual(t.all('notes').map((n) => n.title).sort(), ['Fremd', 'N']);
  await switchOff(t.model, 'konto', 'notes');
  assert.deepEqual(t.all('notes').map((n) => n.title), ['Fremd']);
});

// ---- invitations in the mail, and the trial mailbox ----
test('Eine Einladung zeigt ihre Zeit schon aus der Mail, auch ohne Kalender', async () => {
  const t = await office({ on: [] });
  const invite = async (event, meeting) => {
    const e = t.graph.addEvent({ subject: 'Werkstatt', isOrganizer: false, organizer: { name: 'Ole', address: 'ole@werft.example' }, location: { displayName: 'Halle' }, ...event });
    const m = t.graph.deliver({ subject: 'Werkstatt ' + e.id, from: { emailAddress: { name: 'Ole', address: 'ole@werft.example' } }, meeting: { event: e.id, ...meeting } });
    await t.sync.run();
    const here = t.model.get('messages', 'konto|' + m.key);
    return [here.meeting, (await t.sync.body(here)).invite];
  };
  const times = { start: berlin('2027-03-29T09:00:00'), end: berlin('2027-03-29T10:00:00') };
  const [kind, card] = await invite({ ...times, recurrence: { pattern: { type: 'weekly', interval: 1, daysOfWeek: ['monday'] }, range: { type: 'noEnd', startDate: '2027-03-29' } } }, { kind: 'eventMessageRequest', meetingMessageType: 'meetingRequest' });
  assert.equal(kind, 'request');
  assert.deepEqual([card.says, card.start, card.end, card.place, card.repeat, card.allDay, card.organizer.address], ['request', at('2027-03-29T09:00'), at('2027-03-29T10:00'), 'Halle', 'jede Woche am Montag', false, 'ole@werft.example']);
  const [, whole] = await invite({ start: berlin('2027-03-27T00:00:00'), end: berlin('2027-03-29T00:00:00'), isAllDay: true }, { kind: 'eventMessageRequest', meetingMessageType: 'meetingRequest' });
  assert.deepEqual([whole.allDay, whole.first, whole.last], [true, '2027-03-27', '2027-03-28']);
  assert.equal((await invite(times, { kind: 'eventMessageResponse', meetingMessageType: 'meetingTenativelyAccepted' }))[1].says, 'tentative');
  assert.deepEqual((await invite(times, { kind: 'eventMessage', meetingMessageType: 'meetingCancelled', startDateTime: { dateTime: '4501-01-01T00:00:00', timeZone: 'UTC' } })).map((x) => x.says ?? x), ['notice', 'cancelled']);
  t.graph.deliver({ subject: 'Nur Post' });
  await t.sync.run();
  const plainMail = t.model.all('messages').find((m) => m.subject === 'Nur Post');
  assert.equal('meeting' in plainMail, false);
  assert.equal('invite' in (await t.sync.body(plainMail)), false);
});

test('Das Probierpostfach hat in jedem Bereich etwas zu zeigen, an jedem Wochentag und in jeder Zone', async () => {
  for (const [zone, shift] of [['Europe/Berlin', 0], ['America/St_Johns', 3], ['Australia/Adelaide', 5], ['Europe/Berlin', 97]]) {
    process.env.TZ = zone;
    try {
      const clock = { now: NOW + shift * 864e5 };
      const graph = createGraph({ now: () => clock.now, rights: Object.values(RIGHTS) });
      graph.deliver({ subject: 'AW: Seeschwalbe: Angebot 118' });
      fillAreas(graph, { now: clock.now, picture: 'iVBORw0KGgo=' });
      assert.doesNotMatch(JSON.stringify([...graph.events.values(), ...graph.people.values(), ...graph.tasks.values()]).replace(/"@odata[^,]*/g, ''), /@(?![\w.-]*\.example\b)[\w-]+\.\w+/, 'nur Adressen, die es nicht gibt');
      const t = await office({ graph, clock, on: ['calendar', 'contacts', 'tasks', 'notes', 'onenote'] });
      await t.sync.run();
      await t.run();
      assert.equal(t.areas.errors.size, 0);
      const today = dayOf(clock.now);
      const events = t.all('calendar').filter((e) => e.type !== 'master');
      const some = (f, what) => assert.ok(f, what + ' ' + zone);
      some(events.some((e) => e.type === 'occurrence') && events.some((e) => e.type === 'exception'), 'Serie mit Ausnahme');
      some(events.some((e) => e.allDay && e.first === e.last), 'ganztägig');
      some(events.some((e) => e.allDay && e.first < e.last) && events.some((e) => !e.allDay && dayOf(e.start) < dayOf(e.end)), 'mehrtägig');
      some(events.filter((e) => !e.allDay && dayOf(e.start) === today && e.start < instant(today + 'T15:15') && e.end > instant(today + 'T15:00')).length >= 3, 'überlappend');
      some(events.some((e) => e.answer === '' && !e.mine && e.people.length), 'unbeantwortete Einladung');
      some(events.some((e) => e.cancelled) && events.some((e) => e.join) && events.some((e) => e.private), 'Absage, online, privat');
      assert.deepEqual(t.model.all('messages').map((m) => m.meeting).filter(Boolean).sort(), ['notice', 'request']);
      const tasks = t.all('tasks');
      some(tasks.some((x) => overdue(x, today)) && tasks.some((x) => x.repeat) && tasks.some((x) => x.done) && tasks.some((x) => x.source) && tasks.some((x) => x.remind), 'Aufgaben');
      assert.equal(tasks.find((x) => x.repeat).due, addDays(today, 1), zone);
      assert.deepEqual([t.all('notes').some((n) => n.styled), t.all('notes').some((n) => n.pictures), t.all('notes').some((n) => !n.html)], [true, true, true]);
      some(t.all('contacts').some((c) => !c.main) && t.all('contacts').length > 9, 'Kontakte');
      await t.areas.onenote.tree();
      for (const s of t.model.all('onenote').filter((x) => x.kind === 'section')) await t.areas.onenote.pages(s);
      const page = await t.areas.onenote.page(t.model.all('onenote').find((x) => x.name === 'Winterarbeit'));
      assert.deepEqual([page.files.length, page.missing], [1, 0]);
      some(/☑/.test(page.html) && /☐/.test(page.html) && /\[Datei: Angebot 118\.pdf\]/.test(page.html) && /filme\.rundbrief\.example/.test(page.html), 'Seite voller Eigenheiten');
      assert.equal(graph.mailed.length, 0);
    } finally {
      process.env.TZ = 'Europe/Berlin';
    }
  }
});

// ---- the price ----
test('Die Post fragt kein Mal öfter, und die Bereiche kommen immer nach ihr', async () => {
  const fill = (graph) => {
    const extra = graph.addFolder('Werft');
    for (let i = 0; i < 30; i++) graph.deliver({ subject: 'Mail ' + i }, i % 3 ? 'inbox' : extra);
    graph.addEvent?.({ subject: 'Runde', start: berlin('2026-12-28T10:00:00'), end: berlin('2026-12-28T11:00:00') });
  };
  const plainMail = await setup();
  fill(plainMail.graph);
  await plainMail.run();
  await plainMail.run();
  const count = async (work) => (calls(plainMail.graph), await work(), calls(plainMail.graph).length);
  assert.deepEqual([await count(() => plainMail.run()), await count(() => plainMail.run({ quick: true }))], [4, 1], 'wie in 0.1');

  const t = await office();
  fill(t.graph);
  const both = async (o) => (await t.sync.run(o), await t.run(o));
  await both();
  await both();
  const measure = async (o, wait) => {
    t.clock.now += wait;
    calls(t.graph);
    await both(o);
    const list = calls(t.graph);
    const first = list.findIndex((c) => !/mailFolders|messages/.test(c));
    assert.ok(first < 0 || list.slice(first).every((c) => !/mailFolders|messages/.test(c)), 'erst die ganze Post');
    return list.length;
  };
  // Each minute one call more, for the near weeks of the one calendar. Every five minutes the lists, the changes of tasks and notes, too.
  assert.deepEqual([await measure({}, 60000), await measure({ quick: true }, 1000), await measure({}, 5 * 60000)], [5, 1, 9]);
  assert.equal(t.model.all('events').length, 1);
});

test('Wartet jemand auf die Post, geben die Bereiche nach und machen danach weiter', async () => {
  const t = await office();
  t.graph.addNote({ subject: 'N', body: text('x') });
  let left = 3;
  assert.equal(await t.run({ rest: () => left-- > 0 }), false);
  assert.equal(t.all('notes').length, 0);
  assert.equal(await t.run(), true);
  assert.equal(t.all('notes').length, 1);
});

// ---- OneNote ----
const PAGE = (image) => `<html><head><title>Bootsbau</title></head><body data-absolute-enabled="true" style="font-family:Calibri">
<div style="position:absolute;left:48px;top:120px;width:624px"><p data-tag="to-do:completed">Holz</p><p data-tag="to-do">Lack</p>
<img alt="Skizze" width="400" src="${image}" data-fullres-src="${image}" /><img src="https://fremd.example/spion.png" /><img src="https://graph.microsoft.com/v1.0/me/messages/geheim/$value" />
<object data="${image}" data-attachment="Plan &amp; Maße.pdf" type="application/pdf"></object><iframe data-original-src="https://video.example/1?a=1&amp;b=2"></iframe></div></body></html>`;
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
test('OneNote: Baum, Seiten und eine Seite voller Eigenheiten', async () => {
  const t = await office({ on: ['notes', 'onenote'] });
  const ids = t.graph.addBook({ name: 'Werkbuch', sections: ['Pläne'], groups: [{ name: 'Alt', sections: ['2019'], groups: [{ name: 'Noch älter', sections: ['2009'] }] }] });
  const image = t.graph.addResource(PNG);
  t.graph.addPage(ids['Pläne'], { title: 'Bootsbau', html: PAGE(image) });
  t.graph.addPage(ids['Pläne'], { title: 'Unterseite', html: '<html></html>', level: 1 });
  await t.run();
  assert.equal(calls(t.graph).filter((c) => /onenote/.test(c)).length, 0, 'von selbst wird nichts geladen');
  await t.areas.onenote.tree();
  const all = () => t.model.all('onenote');
  assert.deepEqual(all().filter((x) => x.kind === 'section').map((x) => x.name).sort(), ['2009', '2019', 'Pläne']);
  await t.areas.onenote.pages(all().find((x) => x.name === 'Pläne'));
  assert.deepEqual(all().filter((x) => x.kind === 'page').sort((a, b) => a.order - b.order).map((x) => [x.name, x.level]), [['Bootsbau', 0], ['Unterseite', 1]]);
  calls(t.graph);
  const page = await t.areas.onenote.page(all().find((x) => x.name === 'Bootsbau'));
  assert.deepEqual(calls(t.graph).map((c) => c.replace(/\/[^/]+\/([^/]+)$/, '/…/$1')), ['GET /me/onenote/pages/…/content', 'GET /me/onenote/resources/…/$value'], 'mit dem Schlüssel geht es nur an die Bilder dieses Dienstes');
  assert.match(page.html, /☑ Holz/);
  assert.match(page.html, /☐ Lack/);
  assert.match(page.html, /\[Datei: Plan &amp; Maße\.pdf\]/);
  assert.match(page.html, /<a href="https:\/\/video\.example\/1\?a=1&amp;b=2">/);
  assert.doesNotMatch(page.html, /position|624|fremd\.example|geheim|<object|<iframe/);
  assert.match(page.html, /<img src="cid:1" alt="Skizze"/);
  assert.deepEqual([page.files.length, page.files[0].data.slice(0, 5), page.missing], [1, 'iVBOR', 0]);
  await t.areas.onenote.page(all().find((x) => x.name === 'Bootsbau'));
  assert.equal(calls(t.graph).length, 0, 'was sich nicht geändert hat, liegt schon hier');
});

test('OneNote bremst sich selbst, bevor Microsoft es tut, und die Post merkt nichts davon', async () => {
  const t = await office({ on: ['notes', 'onenote'] });
  const ids = t.graph.addBook({ name: 'Werkbuch', sections: ['Pläne'] });
  t.graph.addPage(ids['Pläne'], { title: 'Bootsbau', html: '<html></html>' });
  let n = 0;
  await assert.rejects(async () => { for (;; n++) await t.areas.onenote.tree(); }, /begrenzte Zahl/);
  assert.equal(n, 110);
  assert.equal(t.areas.onenote.left(), 0);
  await t.sync.run();
  t.clock.now += 61000;
  assert.equal(t.areas.onenote.left(), 110);
  for (let i = 0; i < 2; i++) {
    for (let k = 0; k < 110; k++) await t.areas.onenote.tree();
    t.clock.now += 61000;
  }
  assert.equal(t.areas.onenote.left(), 50, '380 in der Stunde');
  t.graph.rights.delete(RIGHTS.onenote);
  await assert.rejects(t.areas.onenote.tree());
  assert.deepEqual([t.model.get('accounts', 'konto').areas.onenote.on, t.model.get('accounts', 'konto').areas.notes.on], [false, true]);
});

// ---- reminders ----
test('Erinnerungen: fällig, geschlummert, weggenommen, und nur ein Tab klingelt', async () => {
  const t = await office();
  t.graph.addEvent({ subject: 'Gleich', start: berlin('2026-12-22T13:10:00'), end: berlin('2026-12-22T14:00:00'), reminderMinutesBeforeStart: 15 });
  t.graph.addEvent({ subject: 'Später', start: berlin('2026-12-22T15:00:00'), end: berlin('2026-12-22T16:00:00'), reminderMinutesBeforeStart: 30 });
  t.graph.addEvent({ subject: 'Stumm', start: berlin('2026-12-22T13:10:00'), end: berlin('2026-12-22T14:00:00'), isReminderOn: false });
  // What a club or a colleague shares rings over there, and what somebody hid stays quiet.
  const others = [t.graph.addCalendar({ name: 'Verein', isSharedWithMe: true, owner: { name: 'Verein', address: 'verein@kai.example' } }), t.graph.addCalendar({ name: 'Versteckt' })];
  for (const c of others) t.graph.addEvent({ subject: 'Fremd', start: berlin('2026-12-22T13:10:00'), end: berlin('2026-12-22T14:00:00'), reminderMinutesBeforeStart: 15 }, c);
  t.graph.addTask(t.graph.defaultList(), { title: 'Anrufen', isReminderOn: true, reminderDateTime: { dateTime: '2026-12-22T11:30:00', timeZone: 'UTC' } });
  await t.run();
  assert.equal(t.all('calendar').filter((e) => e.title === 'Fremd').length, 2);
  await t.model.change('calendars', t.model.all('calendars').find((c) => c.name === 'Versteckt').key, (c) => ({ ...c, hidden: true }));
  const now = () => reminders(t.model, { now: t.clock.now });
  assert.deepEqual([now().due.map((r) => r.title), now().next], [['Anrufen', 'Gleich'], at('2026-12-22T14:30')]);
  const b = await t.tab();
  const [task, event] = now().due;
  assert.deepEqual((await Promise.all([t.reminders.claim(event), b.reminders.claim(event)])).sort(), [false, true]);
  await t.reminders.snooze(event, 5);
  assert.deepEqual([now().due.map((r) => r.title), now().next], [['Anrufen'], NOW + 5 * 60000]);
  t.clock.now += 5 * 60000;
  assert.equal(await t.reminders.claim(now().due.find((r) => r.kind === 'event')), true, 'nach dem Schlummern klingelt es noch einmal');
  await t.reminders.dismiss(now().due.find((r) => r.kind === 'event'));
  await t.reminders.snooze(task, 60);
  assert.deepEqual(now().due, []);
  await t.run();
  assert.equal(t.model.all('jobs').length, 0);
  assert.equal([...t.graph.events.values()].find((e) => e.subject === 'Gleich').quiet, true);
  assert.equal(named(t, 'tasks', 'Anrufen').remind, NOW + 65 * 60000);
  assert.equal(t.graph.mailed.length, 0);
  assert.equal(addDays(dayOf(NOW), 1), '2026-12-23');
});
