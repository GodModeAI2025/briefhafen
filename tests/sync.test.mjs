import test from 'node:test';
import assert from 'node:assert/strict';
import { setup, day, NOW, recipient } from './helpers.mjs';
import { createGraph, probeFetch } from '../src/mail/probe.js';
import { createClient } from '../src/mail/graph.js';
import { createSync } from '../src/mail/sync.js';

const mail = (subject, n = 1, more = {}) => ({ subject, from: recipient('ole@werft.example', 'Ole'), receivedDateTime: day(n), body: { contentType: 'html', content: '<p>' + subject + '</p>' }, ...more });

test('Im freigegebenen Postfach bleiben auch Paketabrufe und Folgeseiten bei derselben Adresse', async () => {
  const urls = [];
  const base = 'https://graph.microsoft.com/v1.0';
  const client = createClient({ mailbox: 'team+post@hafen.example', token: async () => 'probe', fetch: async (url, { body }) => {
    const data = body && JSON.parse(body);
    if (url === base + '/$batch') {
      urls.push(...data.requests.map((r) => r.url));
      return Response.json({ responses: [{ id: '0', status: 200, body: { id: 'eins' } }] });
    }
    urls.push(url.slice(base.length));
    return Response.json({ value: [], ...(!url.includes('?$') && { '@odata.nextLink': base + '/users/team+post@hafen.example/messages?$skiptoken=weiter' }) });
  } });
  const out = await client.batch([{ method: 'GET', path: '/me/mailFolders/inbox' }]);
  assert.equal(out[0].body.id, 'eins');
  for await (const page of client.pages('/me/messages')) assert.deepEqual(page.value, []);
  assert.deepEqual(urls, ['/mailFolders/inbox', '/messages', '/messages?$skiptoken=weiter'].map(x => '/users/team%2Bpost%40hafen.example' + x));
  for (const bad of ['/me/calendar', '/me/mailFolders/../../me/messages', '/me/messages/%2e%2e/calendar', base + '/users/sonst@hafen.example/messages', 'https://woanders.example/me/messages']) {
    await assert.rejects(client.call('GET', bad), { kind: 'refused' });
  }
  assert.equal(urls.length, 3);
});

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

test('Eine Kategorie ergänzt die bisherigen je Nachricht und lässt sich gemeinsam zurücknehmen', async () => {
  const s = await setup();
  s.graph.deliver(mail('A', 1, { categories: ['Blau'] }));
  s.graph.deliver(mail('B', 1, { categories: ['Rot'] }));
  await s.run();
  const undo = await s.actions.patch([s.by('A'), s.by('B')], (m) => ({ categories: [...m.categories, 'Neu'] }));
  await s.run();
  assert.deepEqual(s.by('A').categories, ['Blau', 'Neu']);
  assert.deepEqual(s.by('B').categories, ['Rot', 'Neu']);
  await undo();
  await s.run();
  assert.deepEqual(s.by('A').categories, ['Blau']);
  assert.deepEqual(s.by('B').categories, ['Rot']);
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

test('Ein Entwurf wird woanders geändert oder gesendet: der alte Text bleibt nicht hier liegen', async () => {
  const s = await setup();
  const m = s.graph.deliver({ subject: 'Entwurf', isDraft: true, receivedDateTime: day(1), body: { contentType: 'html', content: 'alt' } }, 'drafts');
  await s.run();
  assert.equal((await s.sync.body(s.by('Entwurf'))).html, 'alt');
  s.graph.patch(m, { body: { contentType: 'html', content: 'neu' } });
  await s.run();
  assert.equal((await s.sync.body(s.by('Entwurf'))).html, 'neu');
});

test('Anderer Zeitraum: länger holt Älteres nach, kürzer räumt es hier weg', async () => {
  const s = await setup();
  for (const n of [1, 60, 200]) s.graph.deliver({ subject: 'vor ' + n, receivedDateTime: day(n) });
  await s.run();
  const here = () => s.inFolder('inbox').map((m) => m.subject).sort();
  assert.deepEqual(here(), ['vor 1', 'vor 60']);
  await s.model.set('days', 365);
  await s.run();
  assert.deepEqual(here(), ['vor 1', 'vor 200', 'vor 60']);
  await s.model.set('days', 30);
  await s.run();
  assert.deepEqual(here(), ['vor 1']);
  assert.equal(s.graph.all().length, 3, 'auf dem Server bleibt alles');
});

test('Verschieben in einen Ordner, den es nicht mehr gibt: die Nachricht liegt wieder am alten Platz, und es wird gesagt', async () => {
  const s = await setup();
  const id = s.graph.addFolder('Projekte');
  const m = s.graph.deliver(mail('Vertrag'));
  await s.run();
  await s.client.call('DELETE', '/me/mailFolders/' + id);
  await s.actions.toFolder([s.by('Vertrag')], s.model.get('folders', 'konto|' + id));
  // Without a net in between nothing may get lost either.
  s.graph.fail({ match: /GET .*messages\/I/, offline: true, times: 3 });
  await assert.rejects(s.run(), { kind: 'offline' });
  await s.run();
  assert.equal(s.by('Vertrag')?.folder, s.role('inbox'));
  assert.match(s.notes.at(-1).text, /Ordner.* gibt es nicht mehr/);
  assert.equal(s.model.all('ops').length, 0);
  // Deleted for good elsewhere, then "undo" here.
  await s.sync.body(s.by('Vertrag'));
  s.graph.purge(m);
  await s.actions.toRole([s.by('Vertrag')], 'archive');
  await s.run();
  assert.equal(s.by('Vertrag'), undefined);
  assert.deepEqual(await s.store.all('bodies'), [], 'auch der Text ist weg');
  assert.match(s.notes.at(-1).text, /Nachricht gibt es .* nicht mehr/);
});

test('Aufräumen nach einem unklaren Versand löscht nur den eigenen Stand, nie Gesendetes oder anderswo Geändertes', async () => {
  const s = await setup();
  const [sent, left, phone] = ['Hinaus', 'Liegen geblieben', 'Weitergeschrieben'].map((subject) => s.graph.deliver({ subject, isDraft: true, toRecipients: [recipient('ole@werft.example')] }, 'drafts'));
  await s.run();
  await s.client.call('POST', '/me/messages/' + sent.key + '/send');
  await s.model.commit({ ops: { put: [sent, left, phone].map((m, i) => ({ key: 'o' + i, account: 'konto', message: m.key, seen: m.changeKey, at: NOW, order: i, kind: 'purge', unsent: true })) } });
  s.graph.patch(phone, { subject: 'Vom Telefon' });
  await s.run();
  assert.equal(s.model.all('ops').length, 0);
  assert.equal(s.graph.message(sent.key).parentFolderId, s.role('sentitems'));
  assert.equal(s.graph.message(left.key).parentFolderId, 'purged');
  assert.equal(phone.parentFolderId, s.role('drafts'));
});

test('Ein großer Ordner macht nach jeder Seite Platz und geht beim nächsten Lauf weiter', async () => {
  const s = await setup();
  const big = s.graph.addFolder('Groß');
  const small = s.graph.addFolder('Klein');
  for (let i = 0; i < 230; i++) s.graph.deliver(mail('G' + i, 1 + i / 10), big);
  for (let i = 0; i < 120; i++) s.graph.deliver(mail('P' + i, 1 + i / 10));
  s.graph.deliver(mail('K'), small);
  const pages = (id) => s.graph.log.filter((l) => l.url.includes(s.graph.folder(id).id + '/messages/delta')).length;
  const here = (id) => s.model.all('messages').filter((m) => m.folder === s.graph.folder(id).id).length;
  // Somebody wants something all the time: one page per run, and the outbox gets its turn before each.
  let turns = 0;
  const outbox = async () => void turns++;
  assert.equal(await s.run({ rest: () => false, outbox }), false);
  assert.deepEqual([pages('inbox'), here('inbox')], [1, 50], 'auch der Posteingang macht Platz');
  assert.equal(await s.run({ rest: () => false, outbox }), false);
  assert.equal(here('inbox'), 100, 'jeder Lauf kommt voran');
  // What was clicked comes first.
  await s.run({ quick: true, open: [big], rest: () => false, outbox });
  assert.deepEqual([here(big), here('inbox')], [50, 100]);
  assert.equal(turns, 3);
  assert.equal(await s.run({ outbox }), true, 'ohne Störung läuft er zu Ende und sagt es');
  assert.deepEqual([here(big), here('inbox'), here(small)], [230, 120, 1]);
  assert.equal(pages(big), 5, 'keine Seite kam zweimal');
});

test('Der Rückweg sagt, wie viele Nachrichten wirklich zurückkamen', async () => {
  const s = await setup();
  const [a, b] = ['A', 'B'].map((n) => s.graph.deliver(mail(n)));
  await s.run();
  const two = () => [s.by('A'), s.by('B')];
  const read = await s.actions.patch(two(), { read: true });
  const gone = await s.actions.toRole(two(), 'deleteditems');
  await s.run();
  s.graph.purge(a);
  await s.run();
  assert.deepEqual([gone.n, await gone(), await read()], [2, 1, 1]);
  await s.run();
  const last = await s.actions.toRole([s.by('B')], 'deleteditems');
  await s.run();
  s.graph.purge(b);
  await s.run();
  assert.equal(await last(), 0);
});

test('Alle Texte eines Postfachs löschen, auch ohne ihre Nachrichten, und nur seine', async () => {
  const s = await setup();
  await s.model.commit({ bodies: { put: ['konto|a', 'konto|b', 'konto2|a'].map((key) => ({ key })) } });
  await s.model.commit({ bodies: { under: 'konto|' } });
  assert.deepEqual((await s.store.all('bodies')).map((b) => b.key), ['konto2|a']);
});

test('Uhr ging vor: nach dem Zurückstellen wird der Zeitraum neu gelesen', async () => {
  const s = await setup();
  for (const n of [1, 60]) s.graph.deliver(mail('vor ' + n, n));
  const ahead = createSync({ model: s.model, account: s.account, client: s.client, now: () => NOW + 365 * 864e5 });
  await ahead.run();
  assert.equal(s.inFolder('inbox').length, 0);
  await s.run();
  assert.equal(s.inFolder('inbox').length, 2);
  const before = s.graph.log.length;
  await s.run();
  assert.ok(!s.graph.log.slice(before).some((l) => l.url.includes('filter')), 'danach nicht jedes Mal');
});

test('Alle Ordner werden geladen, die wichtigen zuerst, danach nur noch die mit anderen Zahlen', async () => {
  const s = await setup();
  const [a, b] = ['Akten', 'Bootshaus'].map((n) => s.graph.addFolder(n));
  s.graph.deliver(mail('A'), a);
  s.graph.deliver(mail('B'), b);
  await s.run();
  assert.ok(s.by('A') && s.by('B'));
  const reads = () => s.graph.log.filter((l) => /messages\/delta/.test(l.url)).map((l) => /mailFolders\/([^/]+)/.exec(l.url)[1]);
  assert.deepEqual(reads().slice(0, 3).map((id) => s.model.get('folders', 'konto|' + id).role), ['inbox', 'drafts', 'sentitems']);
  s.graph.deliver(mail('B2'), b);
  s.graph.log.length = 0;
  await s.run();
  assert.ok(s.by('B2'));
  assert.ok(!reads().includes(a) && reads().length === 4);
  // Somebody wants something all the time: one of the others per run, so that they get their turn as well.
  s.graph.deliver(mail('A2'), a);
  s.graph.deliver(mail('B3'), b);
  const busy = { rest: () => false };
  assert.equal(await s.run(busy), false);
  assert.deepEqual([!!s.by('A2'), !!s.by('B3')], [true, false]);
  await s.run(busy);
  assert.ok(s.by('B3'));
  assert.equal(await s.run(busy), true);
});

test('Anhänge, die Microsoft als eingebettet führt, kommen auch ohne Bild im Text mit', async () => {
  const s = await setup();
  s.graph.deliver(mail('Vertrag', 1, { attachments: [{ name: 'Vertrag.pdf', isInline: true, contentBytes: 'QQ==' }] }));
  await s.run();
  assert.equal(s.by('Vertrag').files, false);
  assert.deepEqual((await s.sync.body(s.by('Vertrag'))).files.map((f) => f.name), ['Vertrag.pdf']);
});

test('Zeichen, die die Schreibrichtung drehen, kommen nicht in den Bestand', async () => {
  const s = await setup();
  s.graph.deliver(mail('Rechnung\u202efdp', 1, { from: recipient('ole@werft.example', 'O\u202ele\u200b'), attachments: [{ name: 'Rechnung\u202efdp.exe', contentBytes: 'QQ==' }] }));
  await s.run();
  const m = s.by('Rechnungfdp');
  assert.equal(m.from.name, 'Ole');
  assert.equal((await s.sync.body(m)).files[0].name, 'Rechnungfdp.exe');
});

// A mailbox that is slowed down. act() happens while the program waits.
function slow(s, act) {
  let t = NOW;
  const client = createClient({ fetch: probeFetch(s.graph), token: async () => 'gut', now: () => t, sleep: async (ms) => { t += ms; await act(); } });
  return createSync({ model: s.model, account: s.account, client, now: () => t });
}
test('Während das Aufräumen warten muss, schreibt jemand am Telefon weiter: dann bleibt die Kopie liegen', async () => {
  // Slowed down either while clearing away or while looking at the second copy.
  for (const match of [/batch/, /\/messages\/[^/]+\?/]) {
    const s = await setup();
    const all = [1, 2].map((n) => s.graph.deliver({ subject: 'Alt ' + n, isDraft: true }, 'drafts'));
    await s.model.commit({ ops: { put: all.map((m, i) => ({ key: 'o' + i, account: 'konto', message: m.key, seen: m.changeKey, at: NOW, order: i, kind: 'purge', unsent: true })) } });
    s.graph.fail({ match, after: match.test('batch') ? 0 : 1, status: 429, headers: { 'Retry-After': '60' } });
    const sync = slow(s, () => all[0].isDraft && all[0].subject === 'Alt 1' && all[0].parentFolderId !== 'purged' && s.graph.patch(all[0], { subject: 'Vom Telefon' }));
    for (let i = 0; i < 2; i++) await sync.push().catch((e) => assert.equal(e.kind, 'busy'));
    assert.equal(s.model.all('ops').length, 0);
    assert.equal(all[1].parentFolderId, 'purged');
    assert.ok(all[0].subject === 'Alt 1' || all[0].parentFolderId !== 'purged', String(match));
  }
});

test('Was in einen halb geladenen Ordner kommt, ist danach auch hier, und nichts verschwindet zwischendurch', async () => {
  for (const how of ['hier verschoben', 'dort verschoben', 'angekommen']) {
    const s = await setup();
    const big = s.graph.addFolder('Lager');
    for (let i = 0; i < 160; i++) s.graph.deliver(mail('G' + i, 1 + i / 10, { isRead: true }), big);
    const vertrag = s.graph.deliver(mail('Vertrag', 0.5, { isRead: true }));
    // The first run gives way after a page of the large folder, the second reads it to the end.
    assert.equal(await s.run({ rest: () => !s.model.all('messages').some((m) => m.folder === big) }), false);
    if (how === 'hier verschoben') await s.actions.toFolder([s.by('Vertrag')], s.model.get('folders', 'konto|' + big));
    if (how === 'dort verschoben') s.graph.move(vertrag, big);
    if (how === 'angekommen') s.graph.deliver(mail('Neu', 0.1, { isRead: true }), big);
    const name = how === 'angekommen' ? 'Neu' : 'Vertrag';
    assert.equal(await s.run(), true);
    assert.equal(s.by(name)?.folder, big, how + ', verschwunden');
    await s.run();
    assert.equal(s.by(name)?.folder, big, how);
    assert.equal(s.model.all('messages').filter((m) => m.folder === big).length, 161);
  }
});

test('Der Kopf eines Entwurfs kommt mit seinem Text, nicht aus der Liste von vorhin', async () => {
  const s = await setup();
  const m = s.graph.deliver({ subject: 'Angebot', isDraft: true, toRecipients: [recipient('ole@werft.example')], body: { contentType: 'html', content: 'Alt' } }, 'drafts');
  s.graph.deliver(mail('Post'));
  await s.run();
  s.graph.patch(m, { subject: 'Angebot 2', body: { contentType: 'html', content: 'Neu' }, toRecipients: [recipient('jan@werft.example', 'Jan')], ccRecipients: [recipient('ida@werft.example')], importance: 'high' });
  const { html, version, head } = await s.sync.body(s.by('Angebot'));
  assert.deepEqual([html, version], ['Neu', m.changeKey]);
  assert.deepEqual(head, { subject: 'Angebot 2', to: [{ name: 'Jan', address: 'jan@werft.example' }], cc: [{ name: 'ida@werft.example', address: 'ida@werft.example' }], importance: 'high' });
  const post = await s.sync.body(s.by('Post'));
  assert.ok(!post.head && !post.words, 'bei gewöhnlicher Post stünde der Text sonst doppelt im Bestand');
});

test('Am Telefon endgültig gelöscht, während hier eine Änderung wartet: sie verschwindet auch hier', async () => {
  const s = await setup();
  const m = s.graph.deliver(mail('Rundbrief'));
  s.graph.deliver(mail('Andere'));
  await s.run();
  await s.sync.body(s.by('Rundbrief'));
  await s.actions.patch([s.by('Rundbrief')], { read: true });
  s.graph.purge(m);
  // The read marks it as gone, but passes over it because a change is waiting.
  await s.sync.push();
  assert.equal(s.by('Rundbrief'), undefined);
  assert.equal(await s.store.get('bodies', 'konto|' + m.key), undefined);
  assert.equal(s.model.all('ops').length, 0);
  assert.ok(s.by('Andere'));
});
