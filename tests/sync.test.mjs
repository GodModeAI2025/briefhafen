import test from 'node:test';
import assert from 'node:assert/strict';
import { setup, day, NOW, recipient } from './helpers.mjs';
import { createGraph } from '../src/mail/probe.js';

const mail = (subject, n = 1, more = {}) => ({ subject, from: recipient('ole@werft.example', 'Ole'), receivedDateTime: day(n), body: { contentType: 'html', content: '<p>' + subject + '</p>' }, ...more });

test('Erster Abgleich holt Ordner, Rollen und Post im Zeitraum', async () => {
  const s = await setup();
  for (let i = 0; i < 120; i++) s.graph.deliver(mail('Nr ' + i, i / 2));
  s.graph.deliver(mail('Uralt', 200));
  await s.run();
  assert.equal(s.model.folders('konto').length, 7);
  assert.equal(s.model.tree('konto')[0].role, 'inbox');
  assert.equal(s.inFolder('inbox').length, 120);
  assert.equal(s.by('Uralt'), undefined);
  assert.equal(s.notes.length, 0, 'beim ersten Einlesen keine Meldung über neue Post');
  assert.deepEqual(s.model.count(s.model.role('konto', 'inbox')), { total: 120, unread: 120 });
});

test('Danach kommen nur Änderungen, neue Post wird gemeldet', async () => {
  const s = await setup();
  const old = s.graph.deliver(mail('Alt'));
  await s.run();
  s.graph.log.length = 0;
  s.graph.deliver(mail('Neu', 0));
  s.graph.patch(old, { isRead: true });
  await s.run();
  assert.equal(s.by('Alt').read, true);
  assert.equal(s.by('Alt').subject, 'Alt', 'eine reine Lesemeldung darf den Rest nicht leeren');
  assert.deepEqual(s.notes.map((n) => [n.kind, n.messages.map((m) => m.subject)]), [['new', ['Neu']]]);
  assert.ok(s.graph.log.filter((l) => /messages\/delta/.test(l.url)).every((l) => /deltatoken/.test(l.url)));
});

test('Lesemeldung zu einer nie geladenen Nachricht legt nichts an', async () => {
  const s = await setup();
  const old = s.graph.deliver(mail('Uralt', 300));
  await s.run();
  s.graph.patch(old, { isRead: true });
  await s.run();
  assert.equal(s.model.all('messages').length, 0);
});

test('Verschieben, Kennzeichnen und Löschen kommen auf dem Server an und lassen sich zurücknehmen', async () => {
  const s = await setup();
  const a = s.graph.deliver(mail('A'));
  const b = s.graph.deliver(mail('B'));
  await s.run();
  const undo = await s.actions.toRole([s.by('A')], 'archive');
  await s.actions.patch([s.by('A'), s.by('B')], { read: true, flag: 'flagged' });
  assert.equal(s.inFolder('archive').length, 1, 'sofort sichtbar');
  assert.equal(a.isRead, false, 'noch nicht oben');
  await s.run();
  assert.equal(a.parentFolderId, s.role('archive'));
  assert.equal(a.flag.flagStatus, 'flagged');
  assert.equal(b.isRead, true);
  assert.equal(s.model.all('ops').length, 0);
  assert.equal(s.model.all('messages').length, 2, 'verschoben heißt nicht doppelt und nicht weg');
  await undo();
  await s.run();
  assert.equal(a.parentFolderId, s.role('inbox'));
  assert.equal(s.by('A').folder, s.role('inbox'));
  await s.actions.purge([s.by('B')]);
  await s.run();
  assert.equal(b.parentFolderId, 'purged');
  assert.equal(s.by('B'), undefined);
});

test('Auf dem Server gelöschte Post verschwindet auch hier', async () => {
  const s = await setup();
  const a = s.graph.deliver(mail('A'));
  await s.run();
  await s.sync.body(s.by('A'));
  s.graph.purge(a);
  const key = s.by('A').key;
  await s.run();
  assert.equal(s.by('A'), undefined);
  assert.equal(await s.store.get('bodies', key), undefined);
});

test('Ohne Netz bleiben Änderungen liegen und überleben einen Neustart', async () => {
  const s = await setup();
  const a = s.graph.deliver(mail('A'));
  await s.run();
  await s.actions.patch([s.by('A')], { read: true });
  s.graph.fail({ offline: true, times: 3 });
  await assert.rejects(s.run(), { kind: 'offline' });
  assert.equal(s.model.all('ops').length, 1);
  const later = await setup({ graph: s.graph, store: s.store });
  assert.equal(later.by('A').read, true);
  await later.run();
  assert.equal(a.isRead, true);
  assert.equal(later.model.all('ops').length, 0);
});

test('Eine frische Änderung hier wird nicht vom alten Stand überschrieben', async () => {
  const s = await setup();
  const a = s.graph.deliver(mail('A'));
  const b = s.graph.deliver(mail('B'));
  await s.run();
  // While the page of changes is under way, the person clicks.
  s.graph.patch(a, { importance: 'high' });
  s.graph.patch(b, { importance: 'high' });
  const { call } = s.client;
  s.client.call = async (method, path, o) => {
    const answer = await call(method, path, o);
    if (/messages\/delta/.test(path) && answer.value.length) {
      await s.actions.patch([s.by('A')], { read: true });
      await s.actions.toRole([s.by('B')], 'archive');
    }
    return answer;
  };
  await s.sync.folder(s.role('inbox'));
  assert.equal(s.by('A').read, true);
  assert.equal(s.by('A').importance, 'high');
  assert.equal(s.by('B').folder, s.role('archive'));
});

test('Lehnt der Server eine Änderung ab, steht wieder sein Stand da', async () => {
  const s = await setup();
  s.graph.deliver(mail('A'));
  await s.run();
  await s.actions.patch([s.by('A')], { flag: 'flagged' });
  s.graph.fail({ inner: /^PATCH/, status: 403, code: 'ErrorAccessDenied' });
  await s.run();
  assert.equal(s.by('A').flag, '');
  assert.equal(s.model.all('ops').length, 0);
  assert.equal(s.notes[0].kind, 'rejected');
});

test('Drosselung in einem Paket: das Gelungene ist weg, der Rest kommt noch einmal', async () => {
  const s = await setup();
  for (const n of ['A', 'B', 'C']) s.graph.deliver(mail(n));
  await s.run();
  await s.actions.patch(s.model.all('messages'), { read: true });
  s.graph.fail({ inner: /^PATCH/, status: 429, headers: { 'Retry-After': '7' } });
  await assert.rejects(s.run(), { kind: 'busy' });
  assert.equal(s.model.all('ops').length, 1);
  await s.run();
  assert.ok(s.waits.includes(7000), 'die genannte Wartezeit wird eingehalten');
  assert.ok(s.graph.all().every((m) => m.isRead));
});

test('Zwei Änderungen an derselben Nachricht gehen in der richtigen Reihenfolge hoch', async () => {
  const s = await setup();
  const a = s.graph.deliver(mail('A'));
  await s.run();
  await s.actions.patch([s.by('A')], { read: true });
  await s.actions.patch([s.by('A')], { read: false });
  await s.actions.toRole([s.by('A')], 'archive');
  await s.run();
  assert.equal(a.isRead, false);
  assert.equal(a.parentFolderId, s.role('archive'));
});

test('Verfallener Stand: Ordner neu lesen, Verschwundenes entfernen, Rest behalten', async () => {
  const s = await setup();
  const a = s.graph.deliver(mail('A'));
  for (let i = 0; i < 70; i++) s.graph.deliver(mail('Nr ' + i, 2));
  await s.run();
  s.graph.purge(a);
  s.graph.deliver(mail('Neu', 0));
  s.graph.expireDelta();
  await s.run();
  assert.equal(s.by('A'), undefined);
  assert.equal(s.inFolder('inbox').length, 71);
  assert.ok(s.by('Neu'));
});

test('Abbruch mitten im ersten Einlesen: der nächste Lauf macht dort weiter', async () => {
  const s = await setup();
  for (let i = 0; i < 130; i++) s.graph.deliver(mail('Nr ' + i, i / 3));
  s.graph.fail({ match: /skiptoken/, after: 1, times: 3, offline: true });
  await assert.rejects(s.run(), { kind: 'offline' });
  const before = s.inFolder('inbox').length;
  assert.equal(before, 100);
  s.graph.log.length = 0;
  await s.run();
  assert.equal(s.inFolder('inbox').length, 130);
  assert.ok(!s.graph.log.some((l) => /messages\/delta\?%24select/.test(l.url) && l.url.includes(encodeURIComponent(s.role('inbox')))));
});

test('Abgelaufener Zugang wird einmal erneuert, danach ist Schluss', async () => {
  let ok = false;
  const s = await setup({ graph: createGraph({ now: () => NOW, tokens: () => ok }) });
  await assert.rejects(s.run(), { kind: 'login' });
  assert.equal(s.token.renewed, 1);
  ok = true;
  await s.run();
});

test('Der Zugang geht nie an eine andere Adresse', async () => {
  const s = await setup();
  await assert.rejects(s.client.call('GET', 'https://graph.microsoft.com.boese.example/v1.0/me'));
  await assert.rejects(s.client.call('GET', 'https://graph.microsoft.com/v1.0evil'));
  await assert.rejects(s.client.upload('https://boese.example/x', new Blob(['x'])));
  assert.equal(s.graph.log.length, 0);
});

test('Nie mehr als vier Anfragen gleichzeitig', async () => {
  const s = await setup();
  await Promise.all(Array.from({ length: 12 }, () => s.client.call('GET', '/me')));
  assert.equal(s.waits.length, 0, 'der Nachbau hätte sonst gebremst');
});

test('Ältere Post kommt auf Wunsch und bleibt beim nächsten Abgleich stehen', async () => {
  const s = await setup();
  s.graph.deliver(mail('Jung', 1));
  s.graph.deliver(mail('Uralt', 200));
  await s.run();
  assert.equal(await s.sync.older(s.role('inbox')), 1);
  s.graph.expireDelta();
  await s.run();
  assert.ok(s.by('Uralt'));
});

test('Gelöschter Ordner nimmt seine Post hier mit', async () => {
  const s = await setup();
  const id = s.graph.addFolder('Projekte');
  s.graph.deliver(mail('P'), id);
  await s.run({ open: [id] });
  await s.run({ open: [id] });
  assert.ok(s.by('P'));
  await s.client.call('DELETE', '/me/mailFolders/' + id);
  await s.run();
  assert.equal(s.by('P'), undefined);
  assert.equal(s.model.folders('konto').length, 7);
});

test('Inhalt mit eingebettetem Bild, Suche auf dem Server', async () => {
  const s = await setup();
  s.graph.deliver(mail('Bild', 1, { body: { contentType: 'html', content: '<img src="cid:logo">' }, attachments: [{ name: 'logo.png', contentType: 'image/png', isInline: true, contentId: 'logo', contentBytes: 'iVBORw0KGgo=' }, { name: 'plan.pdf', contentType: 'application/pdf', contentBytes: 'JVBERg==' }] }));
  s.graph.deliver(mail('Uralt', 300));
  await s.run();
  const b = await s.sync.body(s.by('Bild'));
  assert.equal(b.files.find((f) => f.cid === 'logo').data, 'iVBORw0KGgo=');
  assert.equal(b.files.find((f) => f.name === 'plan.pdf').data, undefined, 'große Anhänge erst auf Klick');
  assert.equal((await s.sync.download(s.by('Bild'), b.files[1])).length, 4);
  await s.sync.search('ural" OR "x');
  assert.equal(new URL(s.graph.log.at(-1).url).searchParams.get('$search'), '"ural  OR  x"', 'Anführungszeichen brechen nicht aus');
  assert.equal((await s.sync.search('uralt'))[0].subject, 'Uralt');
  assert.equal(s.by('Uralt'), undefined);
});
