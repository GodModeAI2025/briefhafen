import test from 'node:test';
import assert from 'node:assert/strict';
import { setup, day, draft, NOW, recipient } from './helpers.mjs';
import { createGraph } from '../src/mail/probe.js';
import { parseAddresses, problems, extractImages, validAddress } from '../src/mail/outbox.js';

const put = (s, d) => s.model.commit({ drafts: { put: [d] } });
const quiet = async (p) => p.catch((e) => { if (!e.kind) throw e; });
const blob = (n, fill = 65) => new Blob([new Uint8Array(n).fill(fill)]);

test('Neue Nachricht mit Bild im Text und Anhang', async () => {
  const s = await setup();
  await put(s, draft({ html: '<p>Hallo <img src="data:image/png;base64,iVBORw0KGgo="></p>', files: [{ name: 'plan.pdf', type: 'application/pdf', size: 4, blob: blob(4) }] }));
  await s.run();
  const [m] = s.graph.outbound;
  assert.equal(m.toRecipients[0].emailAddress.address, 'ole@werft.example');
  const picture = m.attachments.find((a) => a.isInline);
  assert.ok(m.body.content.includes('cid:' + picture.contentId));
  assert.ok(!m.body.content.includes('data:'));
  assert.equal(m.attachments.find((a) => a.name === 'plan.pdf').contentBytes, 'QUFBQQ==');
  assert.equal(s.model.all('drafts').length, 0);
  assert.equal(s.inFolder('sentitems').length, 1);
  assert.equal(s.notes.at(-1).kind, 'sent');
});

test('Antwort bleibt im Gespräch, der eigene Text steht über dem Zitat', async () => {
  const s = await setup();
  const a = s.graph.deliver({ subject: 'Frage', from: recipient('ole@werft.example'), receivedDateTime: day(1), body: { contentType: 'html', content: '<html><body class="x"><p>Wann?</p></body></html>' } });
  await s.run();
  await put(s, draft({ kind: 'reply', source: s.by('Frage').id, subject: 'AW: Frage', html: '<p>Morgen</p>' }));
  await s.run();
  const [m] = s.graph.outbound;
  assert.equal(m.conversationId, a.conversationId);
  assert.match(m.body.content, /<body class="x"><p>Morgen<\/p><p>Wann\?/);
});

test('Weiterleiten nimmt die Anhänge mit, abgewählte nicht', async () => {
  const s = await setup();
  s.graph.deliver({ subject: 'Pläne', receivedDateTime: day(1), attachments: [{ name: 'a.pdf', contentBytes: 'QQ==' }, { name: 'b.pdf', contentBytes: 'Qg==' }] });
  await s.run();
  await put(s, draft({ kind: 'forward', source: s.by('Pläne').id, files: [{ name: 'b.pdf', size: 1 }, { name: 'neu.txt', size: 2, blob: blob(2) }] }));
  await s.run();
  assert.deepEqual(s.graph.outbound[0].attachments.map((a) => a.name), ['b.pdf', 'neu.txt']);
});

test('Große Anhänge gehen in Stücken hoch', async () => {
  const s = await setup();
  await put(s, draft({ files: [{ name: 'gross.bin', type: '', size: 7e6, blob: blob(7e6, 7) }] }));
  await s.run();
  const [m] = s.graph.outbound;
  assert.equal(m.attachments[0].size, 7e6);
  assert.equal(s.graph.log.filter((l) => l.method === 'PUT').length, 3);
});

test('Wartezeit vor dem Senden wird eingehalten', async () => {
  const s = await setup();
  await put(s, draft({ sendAt: NOW + 10000 }));
  await s.run();
  assert.equal(s.graph.outbound.length, 0);
  assert.equal(s.model.all('drafts')[0].state, 'waiting');
});

test('Antwort auf das Senden ging verloren, die Mail war aber draußen: nicht noch einmal', async () => {
  const s = await setup();
  await put(s, draft());
  s.graph.fail({ match: /\/send$/, lost: true });
  await s.run();
  await s.run();
  assert.equal(s.graph.outbound.length, 1);
  assert.equal(s.model.all('drafts').length, 0);
});

test('Senden kam nie an: anhalten und fragen statt blind wiederholen', async () => {
  const s = await setup();
  await put(s, draft());
  s.graph.fail({ match: /\/send$/, status: 504 });
  await s.run();
  await s.run();
  assert.equal(s.graph.outbound.length, 0);
  const d = s.model.all('drafts')[0];
  assert.equal(d.state, 'stopped');
  assert.match(d.error, /nicht bestätigt/);
  await put(s, { ...d, state: 'waiting' });
  await s.run();
  assert.equal(s.graph.outbound.length, 1, 'auf ausdrücklichen Wunsch geht sie dann genau einmal');
  assert.equal(s.graph.all().length, 1, 'und es bleibt kein zweiter Entwurf liegen');
});

test('Der Tab stirbt zwischen Senden und Bestätigung: beim nächsten Start wird nachgesehen', async () => {
  for (const arrived of [true, false]) {
    const s = await setup();
    await put(s, draft());
    const { write } = s.store;
    // The process ends right after the note "attempted" was stored, so nothing is written any more.
    let dead = false;
    s.store.write = async (c) => {
      if (dead) throw Error('Absturz');
      await write(c);
      dead = !!c.drafts?.put?.[0]?.attempted;
      if (dead) throw Error('Absturz');
    };
    await assert.rejects(s.run());
    s.store.write = write;
    if (arrived) await s.client.call('POST', '/me/messages/' + s.graph.all()[0].key + '/send');
    const later = await setup({ graph: s.graph, store: s.store });
    await later.run();
    assert.equal(s.graph.outbound.length, arrived ? 1 : 0);
    assert.equal(later.model.all('drafts').length, arrived ? 0 : 1);
  }
});

test('Netz weg vor dem Senden: bleibt im Postausgang und geht später einmal hinaus', async () => {
  const s = await setup();
  await put(s, draft({ files: [{ name: 'a.txt', size: 3, blob: blob(3) }] }));
  s.graph.fail({ match: /attachments$/, offline: true });
  await quiet(s.run());
  assert.equal(s.model.all('drafts')[0].state, 'waiting');
  await s.run();
  assert.equal(s.graph.outbound.length, 1);
  assert.equal(s.graph.outbound[0].attachments.length, 1);
  assert.equal(s.graph.all().length, 1);
});

test('Anhang war schon oben, nur die Antwort ging verloren: nicht doppelt anhängen', async () => {
  const s = await setup();
  await put(s, draft({ files: [{ name: 'a.txt', size: 3, blob: blob(3) }] }));
  s.graph.fail({ match: /POST .*attachments$/, lost: true });
  await quiet(s.run());
  await s.run();
  assert.equal(s.graph.outbound[0].attachments.length, 1);
});

test('Eine abgelehnte Nachricht hält die nächste nicht auf', async () => {
  const s = await setup();
  await put(s, draft({ to: [{ address: 'kaputt' }], subject: 'schlecht' }));
  await put(s, draft({ subject: 'gut' }));
  await s.run();
  assert.deepEqual(s.graph.outbound.map((m) => m.subject), ['gut']);
  assert.equal(s.model.all('drafts')[0].state, 'stopped');
});

test('Die Kopie in Gesendet darf später kommen', async () => {
  const s = await setup({ graph: createGraph({ now: () => NOW, sentDelay: 20 }) });
  await put(s, draft());
  await s.run();
  assert.equal(s.model.all('drafts').length, 0);
  await new Promise((ok) => setTimeout(ok, 40));
  await s.run();
  assert.equal(s.inFolder('sentitems').length, 1);
});

test('Adressen lesen', () => {
  assert.deepEqual(parseAddresses('Mira Falk <mira@hafen.example>; ole@werft.example, "Falk, Ida" <ida@hafen.example>'), [
    { name: 'Mira Falk', address: 'mira@hafen.example' },
    { name: '', address: 'ole@werft.example' },
    { name: 'Falk, Ida', address: 'ida@hafen.example' },
  ]);
  for (const good of ['a@b.de', 'a.b+c@sub.b.example']) assert.ok(validAddress(good), good);
  for (const bad of ['a@b', 'a b@c.de', '@c.de', 'a@@c.de', 'a@c.de.', 'a@c.de>']) assert.ok(!validAddress(bad), bad);
  assert.equal(problems(draft()).length, 0);
  assert.equal(problems(draft({ to: [], files: [{ size: 4e7 }] })).length, 2);
  assert.equal(extractImages('<img alt="x" src="data:image/svg+xml;base64,AAAA">').files.length, 0);
});
