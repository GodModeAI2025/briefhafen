import test from 'node:test';
import assert from 'node:assert/strict';
import { setup, day, draft, NOW, recipient } from './helpers.mjs';
import { createGraph, probeFetch } from '../src/mail/probe.js';
import { createClient } from '../src/mail/graph.js';
import { createActions } from '../src/core/actions.js';
import { parseAddresses, problems, extractImages, validAddress, createOutbox, NO_COPY } from '../src/mail/outbox.js';

const put = (s, d) => s.model.commit({ drafts: { put: [d] } });
const quiet = async (p) => p.catch((e) => { if (!e.kind) throw e; });
const blob = (n, fill = 65) => new Blob([new Uint8Array(n).fill(fill)]);
const names = (m) => m.attachments.map((a) => a.name);
// The same outbox with a clock that can be moved on.
const clocked = (s) => {
  let t = NOW;
  const { run } = createOutbox({ model: s.model, account: s.account, client: s.client, notify: (n) => s.notes.push(n), now: () => t, sleep: async () => {} });
  return { run: () => s.sync.run({ outbox: run }), pass: (minutes) => (t += minutes * 60000) };
};
// What compose.js writes for an answer: the files left in, and all the original had.
const answer = (s, subject, kind, left = () => true, more = {}) => {
  const m = s.graph.all().find((x) => x.subject === subject);
  const origin = m.attachments.map(({ id, name, size, contentId, isInline }) => ({ id, name, size, inline: isInline, cid: contentId }));
  return draft({ kind, source: m.key, subject, origin, files: origin.filter((f) => !f.inline && left(f)).map(({ id, name, size }) => ({ id, name, size })), ...more });
};

test('Über ein gemeinsames Postfach nur mit dem bestätigten Absender senden', async () => {
  for (const wrong of [false, true]) {
    const s = await setup();
    const account = { ...s.account, address: 'team@hafen.example', sharedBy: s.account.address };
    const client = { ...s.client, call: async (method, path, options) => {
      const m = await s.client.call(method, path, options);
      if (wrong && method === 'GET' && m?.isDraft) m.from = recipient(s.account.address);
      return m;
    } };
    const d = draft({ subject: 'Team' });
    await put(s, d);
    await createOutbox({ account, model: s.model, client, now: () => NOW }).run();
    if (wrong) {
      assert.equal(s.graph.outbound.length, 0);
      assert.match(s.model.get('drafts', d.key).error, /Absender/);
    } else assert.equal(s.graph.outbound[0].from.emailAddress.address, account.address);
  }
});

test('Entwurf mit Bild und Anhang ins Postfach übernehmen und auf einem zweiten Gerät bearbeiten', async () => {
  const s = await setup();
  await s.run();
  const d = draft({ state: 'draft', rev: 1, to: [], html: '<p>Hallo <img src="data:image/png;base64,iVBORw0KGgo="></p>', files: [{ name: 'plan.pdf', size: 4, blob: blob(4) }] });
  await put(s, d);
  assert.equal(await s.sync.saveDraft(d, s.outbox), true);
  assert.equal(s.model.all('drafts').length, 0);
  const second = await setup({ graph: s.graph });
  await second.run();
  const [m] = second.inFolder('drafts');
  const b = await second.sync.body(m);
  assert.match(b.html, /cid:/);
  assert.deepEqual(b.files.map((f) => f.name).sort(), ['Bild1.png', 'plan.pdf']);
  const edit = draft({ key: m.key, rev: 1, state: 'draft', kind: 'edit', subject: 'Von Gerät zwei', serverId: m.id, seen: b.version, words: b.words, had: b.files.map((f) => f.id) });
  await put(second, edit);
  assert.equal(await second.sync.saveDraft(edit, second.outbox), true);
  assert.equal((await second.sync.body(second.by('Von Gerät zwei'))).files.length, 0);
  await s.run();
  assert.deepEqual(s.inFolder('drafts').map((x) => x.subject), ['Von Gerät zwei']);
  assert.equal(s.graph.outbound.length, 0);
  assert.ok(!s.graph.log.some((x) => x.url.endsWith('/send')));
});

test('Postfachentwurf ohne Bestätigung, mit altem Stand oder früherem Versand bleibt lokal', async () => {
  const s = await setup();
  const d = draft({ state: 'draft', rev: 3 });
  await put(s, d);
  for (const change of [{ rev: 2 }, { account: 'anderes' }, { state: 'waiting' }, { former: 'unsicher' }, { attemptedAt: NOW }, { cc: [{ address: 'falsch' }] }])
    await assert.rejects(s.sync.saveDraft({ ...d, ...change }, s.outbox));
  assert.equal(s.graph.log.length, 0);
  s.graph.fail({ match: /POST .*messages$/, lost: true });
  await assert.rejects(s.sync.saveDraft(d, s.outbox));
  await s.run();
  assert.deepEqual(s.model.get('drafts', d.key), d);
  assert.equal(s.graph.outbound.length, 0);
  assert.equal(s.graph.all().length, 1, 'kein automatischer zweiter Versuch');
});

test('Weder lokale noch entfernte Änderungen beim Sichern eines Entwurfs verlieren', async () => {
  const s = await setup();
  const d = draft({ state: 'draft', rev: 2 });
  await put(s, d);
  const other = { ...d, rev: 3, subject: 'Im anderen Tab' };
  const keep = async (x) => {
    const copy = await s.outbox.keep(x);
    await s.store.write({ drafts: { put: [other] } });
    return copy;
  };
  assert.equal(await s.sync.saveDraft(d, { keep }), false);
  assert.deepEqual(s.model.get('drafts', d.key), other);
  const [m] = s.graph.all();
  const edit = { ...other, serverId: m.key, seen: m.changeKey, kind: 'edit' };
  await put(s, edit);
  s.graph.patch(m, { subject: 'Am Telefon' });
  await assert.rejects(s.sync.saveDraft(edit, s.outbox), /anderen Gerät/);
  assert.equal(m.subject, 'Am Telefon');
  assert.deepEqual(s.model.get('drafts', d.key), edit);
  assert.equal(s.graph.outbound.length, 0);
});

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
  assert.match(m.body.content, /^<p>Morgen<\/p>[\s\S]*<p>Wann\?/);
});

test('Weiterleiten nimmt die Anhänge mit, abgewählte nicht', async () => {
  const s = await setup();
  s.graph.deliver({ subject: 'Pläne', receivedDateTime: day(1), attachments: [{ name: 'a.pdf', contentBytes: 'QQ==' }, { name: 'b.pdf', contentBytes: 'Qg==' }] });
  await s.run();
  const d = answer(s, 'Pläne', 'forward', (f) => f.name === 'b.pdf');
  await put(s, { ...d, files: [...d.files, { name: 'neu.txt', size: 2, blob: blob(2) }] });
  await s.run();
  assert.deepEqual(names(s.graph.outbound[0]), ['b.pdf', 'neu.txt']);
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
  const c = clocked(s);
  await put(s, draft());
  s.graph.fail({ match: /\/send$/, status: 504 });
  await c.run();
  c.pass(6);
  await c.run();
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
    const c = clocked(later);
    c.pass(6);
    await c.run();
    assert.equal(s.graph.outbound.length, arrived ? 1 : 0);
    assert.equal(later.model.all('drafts').length, arrived ? 0 : 1);
  }
});

test('In einem anderen Tab zurückgeholt oder schon gesendet: der Postausgang richtet sich nach dem Bestand, nicht nach seiner alten Kopie', async () => {
  for (const change of [(d) => ({ put: [{ ...d, state: 'draft' }] }), (d) => ({ del: [d.key] })]) {
    const s = await setup();
    const d = draft();
    await put(s, d);
    // Written past this tab's memory, as another tab does.
    await s.store.write({ drafts: change(d) });
    assert.equal(s.model.get('drafts', d.key).state, 'waiting');
    await s.run();
    assert.equal(s.graph.outbound.length, 0);
    assert.equal(s.graph.all().length, 0);
    assert.equal(s.model.get('drafts', d.key)?.state, (await s.store.get('drafts', d.key))?.state, 'danach stimmt auch das Gedächtnis wieder');
  }
});

test('Entwurf aus dem Postfach: was man herausgenommen hat, geht nicht mehr mit', async () => {
  const s = await setup();
  const m = s.graph.deliver({ subject: 'Halb fertig', isDraft: true, receivedDateTime: day(1), attachments: [{ name: 'bleibt.txt', contentBytes: 'QQ==' }, { name: 'weg.txt', contentBytes: 'Qg==' }, { name: 'bild.png', contentBytes: 'Qw==', isInline: true, contentId: 'x' }] }, 'drafts');
  const files = [{ id: m.attachments[0].id, name: 'bleibt.txt', size: 1 }, { id: 'neu', name: 'neu.txt', size: 2, blob: blob(2) }];
  await put(s, draft({ kind: 'edit', serverId: m.key, seen: m.changeKey, files }));
  // The first try ends in the upload, the second after it. Nothing is attached twice.
  s.graph.fail({ match: /POST .*attachments$/, lost: true });
  await quiet(s.run());
  s.graph.fail({ match: /PATCH|send$/, offline: true, times: 3 });
  await quiet(s.run());
  await s.run();
  assert.equal(s.graph.outbound.length, 1);
  assert.deepEqual(s.graph.outbound[0].attachments.map((a) => a.name), ['bleibt.txt', 'neu.txt']);
  assert.equal(s.graph.all().length, 1, 'es bleibt dieselbe Nachricht');
  // Attachments that vanished meanwhile are said, not silently left out.
  const n = s.graph.deliver({ subject: 'Noch einer', isDraft: true, receivedDateTime: day(1) }, 'drafts');
  await put(s, draft({ kind: 'edit', serverId: n.key, seen: n.changeKey, files: [{ id: 'fort', name: 'plan.pdf', size: 3 }] }));
  await s.run();
  assert.equal(s.graph.outbound.length, 1);
  assert.match(s.model.all('drafts')[0].error, /plan\.pdf/);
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

test('Weiterleiten: ein herausgenommener Anhang bleibt auch nach einer Unterbrechung draußen', async () => {
  for (const fail of [
    { match: /GET .*attachments\?/, offline: true, times: 3 },
    { match: /DELETE .*attachments/, offline: true, times: 3 },
    { match: /DELETE .*attachments/, lost: true, times: 3 },
  ]) {
    const s = await setup();
    s.graph.deliver({ subject: 'Akte', receivedDateTime: day(1), attachments: [{ name: 'geheim.pdf', contentBytes: 'QQ==' }, { name: 'offen.pdf', contentBytes: 'Qg==' }, { name: 'geheim2.pdf', contentBytes: 'Qw==' }] });
    await s.run();
    await put(s, answer(s, 'Akte', 'forward', (f) => f.name === 'offen.pdf'));
    s.graph.fail(fail);
    await quiet(s.run());
    // The next tab knows nothing but the store.
    const later = await setup({ graph: s.graph, store: s.store });
    await later.run();
    assert.equal(s.graph.outbound.length, 1);
    assert.deepEqual(names(s.graph.outbound[0]), ['offen.pdf']);
  }
});

test('Gleichnamige Anhänge: hinaus geht genau der, der im Entwurf stand', async () => {
  for (const [one, two] of [['QQ==', 'QkJCQkJC'], ['QQ==', 'Qg==']]) {
    const s = await setup();
    s.graph.deliver({ subject: 'Zwei Scans', receivedDateTime: day(1), attachments: [{ name: 'Scan.pdf', contentBytes: one }, { name: 'Scan.pdf', contentBytes: two }, { name: 'logo.png', contentBytes: 'Qw==', isInline: true, contentId: 'logo' }] });
    await s.run();
    const [first] = s.graph.all()[0].attachments;
    await put(s, answer(s, 'Zwei Scans', 'forward', (f) => f.id !== first.id));
    await s.run();
    assert.deepEqual(s.graph.outbound[0].attachments.filter((a) => a.name === 'Scan.pdf').map((a) => a.contentBytes), [two]);
    assert.ok(names(s.graph.outbound[0]).includes('logo.png'), 'Bilder im Zitat bleiben');
  }
});

test('Eine neue Datei mit dem Namen einer mitgenommenen kommt auch nach einem Abriss an', async () => {
  const s = await setup();
  s.graph.deliver({ subject: 'Angebot', receivedDateTime: day(1), attachments: [{ name: 'Angebot.pdf', contentBytes: 'QQ==' }] });
  await s.run();
  const d = answer(s, 'Angebot', 'forward');
  await put(s, { ...d, files: [...d.files, { name: 'Angebot.pdf', size: 2, blob: blob(2, 66) }] });
  s.graph.fail({ match: /POST .*attachments$/, offline: true });
  await quiet(s.run());
  await s.run();
  assert.deepEqual(s.graph.outbound[0].attachments.map((a) => a.contentBytes).sort(), ['QQ==', 'QkI=']);
});

test('Antwort ohne Zitat: auch dessen Bilder bleiben zurück', async () => {
  const s = await setup();
  s.graph.deliver({ subject: 'Mit Logo', receivedDateTime: day(1), attachments: [{ name: 'logo.png', contentBytes: 'Qw==', isInline: true, contentId: 'logo' }, { name: 'start.exe', contentBytes: 'QQ==' }] });
  await s.run();
  // Exchange takes along what the quote shows, the stand-in does not.
  const { call } = s.client;
  s.client.call = async (method, path, o) => {
    const made = await call(method, path, o);
    if (/createReply$/.test(path)) s.graph.message(made.id).attachments = structuredClone(s.graph.all().find((m) => m.subject === 'Mit Logo').attachments);
    return made;
  };
  await put(s, answer(s, 'Mit Logo', 'reply', () => false));
  await put(s, answer(s, 'Mit Logo', 'reply', () => false, { quote: false }));
  await s.run();
  assert.deepEqual(s.graph.outbound.map(names), [['logo.png'], []]);
});

test('Microsoft arbeitet den Auftrag erst später ab: bis dahin bleibt es unklar, gesendet wird einmal', async () => {
  const s = await setup();
  const c = clocked(s);
  await put(s, draft());
  s.graph.fail({ match: /\/send$/, offline: true });
  await c.run();
  c.pass(3);
  await c.run();
  assert.equal(s.model.all('drafts')[0].state, 'unsure');
  assert.ok(!s.notes.some((n) => n.kind === 'stopped'), 'noch behauptet niemand, sie sei nicht hinausgegangen');
  await s.client.call('POST', '/me/messages/' + s.graph.all()[0].key + '/send');
  await c.run();
  assert.equal(s.model.all('drafts').length, 0);
  assert.equal(s.graph.outbound.length, 1);
});

test('Noch später: „Erneut senden“ merkt, dass sie schon draußen ist', async () => {
  const s = await setup();
  const c = clocked(s);
  await put(s, draft());
  s.graph.fail({ match: /\/send$/, offline: true });
  await c.run();
  c.pass(6);
  await c.run();
  const [d] = s.model.all('drafts');
  assert.equal(d.state, 'stopped');
  const again = { ...d, state: 'waiting' };
  // Between the look and the change it goes out after all.
  const { call } = s.client;
  s.client.call = async (method, path, o) => {
    if (method === 'PATCH') await call('POST', '/me/messages/' + d.serverId + '/send');
    return call(method, path, o);
  };
  await put(s, again);
  await c.run();
  s.client.call = call;
  assert.equal(s.graph.outbound.length, 1);
  assert.equal(s.model.all('drafts').length, 0);
  assert.equal(s.notes.at(-1).kind, 'sent');
  await put(s, again);
  await c.run();
  assert.equal(s.graph.outbound.length, 1);
  assert.equal(s.model.all('drafts').length, 0);
});

test('Zurückgeholt und geändert, während die frühere Fassung doch noch hinausging: die neue wartet auf ein Wort', async () => {
  const s = await setup();
  const m = s.graph.deliver({ subject: 'Alt', isDraft: true, toRecipients: [recipient('ole@werft.example')] }, 'drafts');
  await put(s, draft({ former: m.key, subject: 'Neu' }));
  await s.client.call('POST', '/me/messages/' + m.key + '/send');
  await s.run();
  assert.equal(s.graph.outbound.length, 1);
  const [d] = s.model.all('drafts');
  assert.match(d.error, /frühere Fassung ging doch noch hinaus/);
  await put(s, { ...d, state: 'waiting' });
  await s.run();
  assert.deepEqual(s.graph.outbound.map((x) => x.subject), ['Alt', 'Neu']);
});

test('404 auf das Senden heißt nicht gesendet, der Text bleibt', async () => {
  const s = await setup();
  await put(s, draft());
  const { call } = s.client;
  s.client.call = async (method, path, o) => {
    if (/\/send$/.test(path)) s.graph.purge(s.graph.all()[0]);
    return call(method, path, o);
  };
  await s.run();
  s.client.call = call;
  assert.equal(s.graph.outbound.length, 0);
  const [d] = s.model.all('drafts');
  assert.equal(d.state, 'stopped');
  assert.match(d.error, /Dein Text ist noch hier/);
  await put(s, { ...d, state: 'waiting' });
  await s.run();
  assert.equal(s.graph.outbound.length, 1, 'erneut senden legt eine neue an');
});

test('Die Kopie ist beim Nachsehen weg: unklar bleibt unklar, entscheiden muss der Mensch', async () => {
  const s = await setup();
  const c = clocked(s);
  await put(s, draft());
  s.graph.fail({ match: /\/send$/, offline: true });
  // The first look belongs to the count before "send".
  s.graph.fail({ match: /select=isDraft/, status: 404, times: 2, after: 1 });
  await c.run();
  assert.equal(s.model.all('drafts')[0]?.state, 'unsure', 'die Kopie in Gesendet kommt manchmal später');
  c.pass(6);
  await c.run();
  const [d] = s.model.all('drafts');
  assert.equal(d.state, 'stopped');
  assert.match(d.error, /Sieh in „Gesendet“ nach/);
});

test('Gebremst beim Senden: nichts ging hinaus, der nächste Lauf versucht es wieder', async () => {
  const s = await setup();
  await put(s, draft());
  s.graph.fail({ match: /\/send$/, status: 429, times: 4 });
  await s.run();
  assert.equal(s.model.all('drafts')[0].state, 'waiting');
  await s.run();
  assert.equal(s.graph.outbound.length, 1);
});

test('Fortgesetzter Entwurf, der inzwischen anderswo geändert, gesendet oder gelöscht wurde', async () => {
  const begin = async (left = true) => {
    const s = await setup();
    const m = s.graph.deliver({ subject: 'Halb fertig', isDraft: true, receivedDateTime: day(1), attachments: [{ name: 'plan.txt', contentBytes: 'QQ==' }] }, 'drafts');
    await s.run();
    await put(s, draft({ kind: 'edit', subject: 'Von hier', serverId: m.key, seen: m.changeKey, files: left ? [{ id: m.attachments[0].id, name: 'plan.txt', size: 1 }] : [] }));
    return [s, m];
  };
  // Changed
  let [s, m] = await begin();
  s.graph.patch(m, { subject: 'Vom Telefon' });
  m.attachments.push({ id: 'neu', name: 'preise.xlsx', contentBytes: 'Qg==', size: 1 });
  await s.run();
  assert.equal(s.graph.outbound.length, 0);
  assert.deepEqual([m.subject, names(m)], ['Vom Telefon', ['plan.txt', 'preise.xlsx']], 'die andere Fassung bleibt unberührt');
  let [d] = s.model.all('drafts');
  assert.equal(d.state, 'stopped');
  assert.match(d.error, /an einem anderen Gerät geändert/);
  await put(s, { ...d, state: 'waiting' });
  await s.run();
  assert.deepEqual(s.graph.outbound.map((x) => [x.subject, names(x)]), [['Von hier', ['plan.txt']]]);
  assert.equal(m.isDraft, true);
  // Sent
  [s, m] = await begin(false);
  await s.client.call('PATCH', '/me/messages/' + m.key, { body: { toRecipients: [recipient('ole@werft.example')] } });
  await s.client.call('POST', '/me/messages/' + m.key + '/send');
  await s.run();
  assert.equal(s.graph.outbound.length, 1);
  assert.deepEqual(names(m), ['plan.txt'], 'aus der gesendeten Nachricht wird nichts gelöscht');
  [d] = s.model.all('drafts');
  assert.match(d.error, /schon an einem anderen Gerät gesendet/);
  // Deleted. Without files of its own it goes out as a new mail, otherwise the missing file is named.
  [s, m] = await begin(false);
  s.graph.purge(m);
  await s.run();
  assert.deepEqual(s.graph.outbound.map((x) => x.subject), ['Von hier']);
  [s, m] = await begin();
  s.graph.purge(m);
  await s.run();
  assert.equal(s.graph.outbound.length, 0);
  assert.match(s.model.all('drafts')[0].error, /plan\.txt/);
});

test('Ein eigener unterbrochener Versuch ist keine fremde Änderung', async () => {
  const s = await setup();
  const m = s.graph.deliver({ subject: 'Halb fertig', isDraft: true, receivedDateTime: day(1), attachments: [{ name: 'weg.txt', contentBytes: 'QQ==' }] }, 'drafts');
  await s.run();
  await put(s, draft({ kind: 'edit', serverId: m.key, seen: m.changeKey, files: [{ name: 'a.txt', size: 1, blob: blob(1) }] }));
  s.graph.fail({ match: /\/send$/, status: 429, times: 4 });
  s.graph.fail({ match: /POST .*attachments$/, lost: true });
  await quiet(s.run());
  await quiet(s.run());
  await s.run();
  assert.deepEqual(s.graph.outbound.map(names), [['a.txt']]);
});

// Everything that can end an attempt, and what somebody else does to the same draft before the next one.
const BREAKS = {
  'Text kam nicht an': { match: /PATCH .*messages/, offline: true, times: 3 },
  'Anhang kam nicht an': { match: /POST .*attachments$/, offline: true },
  'Antwort auf den Anhang verloren': { match: /POST .*attachments$/, lost: true },
  'Senden verweigert': { match: /\/send$/, status: 403 },
};
const phone = (s, m) => {
  s.graph.patch(m, { subject: 'Vom Telefon', body: { contentType: 'html', content: '<p>Neuer Text</p>' } });
  m.attachments.push({ id: 'neu', name: 'preise.xlsx', contentType: 'x/y', contentBytes: 'Qg==', size: 1 });
};
const started = async (more = {}) => {
  const s = await setup();
  const m = s.graph.deliver({ subject: 'Halb fertig', isDraft: true, receivedDateTime: day(1), attachments: [{ name: 'plan.txt', contentBytes: 'QQ==' }] }, 'drafts');
  await s.run();
  await put(s, draft({ kind: 'edit', subject: 'Von hier', serverId: m.key, seen: m.changeKey, files: [{ id: m.attachments[0].id, name: 'plan.txt', size: 1 }, { name: 'a.txt', size: 1, blob: blob(1) }], ...more }));
  return [s, m];
};
const again = async (s) => {
  const [d] = s.model.all('drafts');
  if (d.state === 'stopped') await put(s, { ...d, state: 'waiting' });
  await quiet(s.run());
};

test('Nach einem Fehlversuch am Telefon weitergeschrieben: nichts wird überschrieben, nichts Fremdes geht mit', async () => {
  for (const [what, fault] of Object.entries(BREAKS)) {
    const [s, m] = await started();
    s.graph.fail(fault);
    await quiet(s.run());
    assert.equal(s.graph.outbound.length, 0, what);
    phone(s, m);
    await again(s);
    assert.equal(s.graph.outbound.length, 0, what);
    assert.deepEqual([m.subject, m.body.content, names(m).includes('preise.xlsx')], ['Vom Telefon', '<p>Neuer Text</p>', true], what);
    const [d] = s.model.all('drafts');
    assert.equal(d.state, 'stopped', what);
    assert.match(d.error, /an einem anderen Gerät geändert/, what);
    // On its own it goes out complete, and the other one stays where it is.
    await again(s);
    assert.deepEqual(s.graph.outbound.map((x) => [x.subject, names(x)]), [['Von hier', ['plan.txt', 'a.txt']]], what);
    assert.equal(m.isDraft, true, what);
  }
});

test('Nur ein fremder Anhang kam dazu oder einer fehlt: auch dann anhalten', async () => {
  for (const change of [(m) => m.attachments.push({ id: 'neu', name: 'preise.xlsx', contentBytes: 'Qg==', size: 1 }), (m) => m.attachments.shift()])
    for (const [what, fault] of Object.entries(BREAKS)) {
      const [s, m] = await started();
      s.graph.fail(fault);
      await quiet(s.run());
      change(m);
      m.changeKey = 'fremd';
      await again(s);
      assert.equal(s.graph.outbound.length, 0, what);
      assert.match(s.model.all('drafts')[0].error, /an einem anderen Gerät geändert/, what);
    }
});

test('Die Antwort auf den eigenen Text ging verloren: ob er von hier ist, weiß niemand, also anhalten', async () => {
  const [s, m] = await started();
  s.graph.fail({ match: /PATCH .*messages/, lost: true });
  await quiet(s.run());
  await quiet(s.run());
  assert.equal(s.graph.outbound.length, 0);
  const [d] = s.model.all('drafts');
  assert.equal(d.state, 'stopped');
  assert.match(d.error, /Antwort von Microsoft ging verloren/);
  assert.deepEqual([m.isDraft, d.subject, d.files.every((f) => f.blob)], [true, 'Von hier', true], 'beide Fassungen sind vollständig da');
});

test('Auch die eigene Kopie einer neuen Nachricht kann jemand am Telefon weiterschreiben', async () => {
  for (const kind of ['new', 'forward']) {
    const s = await setup();
    s.graph.deliver({ subject: 'Akte', receivedDateTime: day(1), attachments: [{ name: 'akte.pdf', contentBytes: 'QQ==' }] });
    await s.run();
    await put(s, kind === 'new' ? draft({ files: [{ name: 'a.txt', size: 1, blob: blob(1) }] }) : answer(s, 'Akte', 'forward'));
    s.graph.fail({ match: /\/send$/, status: 403 });
    await s.run();
    const m = s.graph.all().find((x) => x.isDraft);
    phone(s, m);
    await again(s);
    assert.equal(s.graph.outbound.length, 0, kind);
    assert.equal(m.subject, 'Vom Telefon', kind);
    assert.match(s.model.all('drafts')[0].error, /an einem anderen Gerät geändert/, kind);
    await again(s);
    assert.deepEqual(s.graph.outbound.map(names), [[kind === 'new' ? 'a.txt' : 'akte.pdf']], kind);
    assert.equal(m.isDraft, true, kind);
  }
});

test('Während des Hochladens oder während einer Wartezeit geändert: nichts Fremdes geht mit', async () => {
  // Changed while the attachment is on its way. What was taken out here stays on the other version.
  let [s, m] = await started({ files: [{ name: 'a.txt', size: 1, blob: blob(1) }] });
  const { call } = s.client;
  s.client.call = async (method, path, o) => {
    const made = await call(method, path, o);
    if (method === 'POST' && /attachments$/.test(path)) phone(s, m);
    return made;
  };
  await quiet(s.run());
  s.client.call = call;
  assert.equal(s.graph.outbound.length, 0);
  assert.equal(m.subject, 'Vom Telefon');
  assert.ok(names(m).includes('plan.txt') && names(m).includes('preise.xlsx'), names(m).join());
  assert.equal(s.model.all('drafts')[0].state, 'stopped');
  // Changed while Microsoft makes this program wait, before the text and before the sending
  for (const match of [/PATCH .*messages/, /\/send$/]) {
    [s, m] = await started();
    s.graph.fail({ match, status: 429, headers: { 'Retry-After': '20' } });
    let slept = false;
    const waits = s.waits.push.bind(s.waits);
    s.waits.push = (ms) => {
      if (!slept) phone(s, m);
      slept = true;
      return waits(ms);
    };
    await quiet(s.run());
    await quiet(s.run());
    assert.ok(slept);
    assert.equal(s.graph.outbound.length, 0, String(match));
    assert.deepEqual([m.subject, names(m).includes('preise.xlsx')], ['Vom Telefon', true], String(match));
    assert.match(s.model.all('drafts')[0].error, /an einem anderen Gerät geändert/, String(match));
  }
});

test('Ohne fremde Änderung geht nach jedem Fehlversuch genau eine vollständige hinaus', async () => {
  for (const [what, fault] of Object.entries(BREAKS)) {
    const [s, m] = await started();
    s.graph.fail(fault);
    await quiet(s.run());
    await again(s);
    assert.deepEqual(s.graph.outbound.map((x) => [x.subject, names(x)]), [['Von hier', ['plan.txt', 'a.txt']]], what);
    assert.equal(m.isDraft, false, what);
  }
});

test('Die Nachricht, auf die geantwortet wird, gibt es nicht mehr: der Text geht auf Wunsch ohne Zitat hinaus', async () => {
  const s = await setup();
  const m = s.graph.deliver({ subject: 'Frage', receivedDateTime: day(1) });
  await s.run();
  await put(s, answer(s, 'Frage', 'reply'));
  s.graph.purge(m);
  await s.run();
  const [d] = s.model.all('drafts');
  assert.match(d.error, /ohne das Zitat/);
  await put(s, { ...d, state: 'waiting' });
  await s.run();
  assert.equal(s.graph.outbound.length, 1);
});

test('Geplanter Versand bleibt auch nach Neustart bis zur gewählten Minute im Postausgang', async () => {
  const s = await setup();
  await put(s, draft({ scheduled: true, sendAt: NOW + 864e5 }));
  await s.run();
  assert.equal(s.graph.outbound.length, 0);
  const c = clocked(s);
  c.pass(1439);
  await c.run();
  assert.equal(s.graph.outbound.length, 0);
  c.pass(1);
  await c.run();
  await c.run();
  assert.equal(s.graph.outbound.length, 1);
});

test('Sendezeit weit in der Zukunft, weil die Uhr falsch ging: gleich senden', async () => {
  const s = await setup();
  await put(s, draft({ sendAt: NOW + 864e5 }));
  await s.run();
  assert.equal(s.graph.outbound.length, 1);
});

test('Ein kaputter Entwurf hält weder den nächsten noch den Abgleich auf', async () => {
  const s = await setup();
  s.graph.deliver({ subject: 'Neue Post', receivedDateTime: day(0) });
  await put(s, draft({ subject: 'kaputt', html: '<img src="data:image/png;base64,iVBORw0KG=o">' }));
  await put(s, draft({ subject: 'heil' }));
  await s.run();
  assert.deepEqual(s.graph.outbound.map((m) => m.subject), ['heil']);
  assert.ok(s.by('Neue Post'));
  const [d] = s.model.all('drafts');
  assert.equal(d.state, 'stopped');
  assert.match(d.error, /^[^a-z]*[A-ZÄÖÜ].*zusammenstellen/, 'auf Deutsch');
});

test('Wackelige Verbindung: ein Bild im Text kommt einmal an und wird auch gezeigt', async () => {
  const s = await setup();
  await put(s, draft({ html: '<img src="data:image/png;base64,iVBORw0KGgo=">', files: [{ name: 'a.txt', size: 1, blob: blob(1) }] }));
  s.graph.fail({ match: /POST .*attachments$/, lost: true });
  s.graph.fail({ match: /POST .*attachments$/, after: 1, offline: true, times: 2 });
  for (let i = 0; i < 5; i++) await quiet(s.run());
  const [m] = s.graph.outbound;
  assert.deepEqual(names(m), ['Bild1.png', 'a.txt']);
  assert.ok(m.body.content.includes('cid:' + m.attachments[0].contentId));
});

test('Großer Anhang nach einem Abriss: nur einmal, und was schon oben ist, wird nicht noch einmal geschickt', async () => {
  const s = await setup();
  await put(s, draft({ files: [{ name: 'gross.bin', type: '', size: 5e6, blob: blob(5e6, 7) }, { name: 'a.txt', size: 1, blob: blob(1) }] }));
  s.graph.fail({ match: /POST .*attachments$/, offline: true });
  await quiet(s.run());
  await s.run();
  assert.deepEqual(names(s.graph.outbound[0]).sort(), ['a.txt', 'gross.bin']);
  assert.equal(s.graph.log.filter((l) => l.method === 'PUT').length, 2);
});

test('Ein Bild im Text über 3 MB bleibt ein Bild im Text', async () => {
  const s = await setup();
  const png = Buffer.concat([Buffer.from('iVBORw0KGgo=', 'base64'), Buffer.alloc(3.2e6)]).toString('base64');
  await put(s, draft({ html: `<img src="data:image/png;base64,${png}">` }));
  await s.run();
  const [m] = s.graph.outbound;
  assert.equal(m.attachments[0].isInline, true);
  assert.ok(m.body.content.includes('cid:' + m.attachments[0].contentId));
});

// Somebody else with the same mailbox, who uses a wait.
const PHONE = {
  Text: (g, m) => g.patch(m, { body: { contentType: 'html', content: '<p>Vom Telefon</p>' } }),
  'Datei dazu': (g, m) => (m.attachments.push({ id: 'fremd', name: 'preise.xlsx', contentBytes: 'Qg==', size: 1 }), g.patch(m, {})),
  'Datei getauscht': (g, m) => (m.attachments.splice(-1, 1, { id: 'fremd', name: 'preise.xlsx', contentBytes: 'Qg==', size: 1 }), g.patch(m, {})),
  Betreff: (g, m) => g.patch(m, { subject: 'Vom Telefon' }),
};
const fresh = (name) => ({ name, size: 1, blob: blob(1) });
const SCENES = {
  'neu': () => draft({ subject: 'Von hier' }),
  'neu mit Datei': () => draft({ subject: 'Von hier', files: [fresh('a.txt')] }),
  'fortgesetzt, neue Datei': (g) => mine(g, (l) => [l[0], l[1], fresh('a.txt')]),
  'fortgesetzt, Datei heraus': (g) => mine(g, (l) => [l[0]]),
  'fortgesetzt, unverändert': (g) => mine(g, (l) => l),
  'weitergeleitet, neue Datei': (g) => akte(g, (l) => [...l, fresh('a.txt')]),
  'weitergeleitet, Datei heraus': (g) => akte(g, (l) => [l[0]]),
};
const two = [{ name: 'plan.txt', contentBytes: 'QQ==' }, { name: 'alt.txt', contentBytes: 'QQ==' }];
const known = (m) => m.attachments.map(({ id, name, size }) => ({ id, name, size }));
const mine = (g, files) => {
  const m = g.deliver({ subject: 'Halb fertig', isDraft: true, body: { contentType: 'html', content: '<p>Alt</p>' }, attachments: two }, 'drafts');
  return draft({ kind: 'edit', subject: 'Von hier', serverId: m.key, seen: m.changeKey, had: known(m).map((a) => a.id), files: files(known(m)) });
};
const akte = (g, files) => {
  const m = g.deliver({ subject: 'Akte', receivedDateTime: day(1), attachments: two });
  return draft({ kind: 'forward', source: m.key, subject: 'Von hier', origin: known(m), files: files(known(m)) });
};
// Unlike in setup() the clock moves on while the program waits.
async function world(scene, fault, act) {
  let t = NOW;
  const graph = createGraph({ now: () => t });
  const s = await setup({ graph });
  const d = SCENES[scene](graph);
  await put(s, d);
  const w = { s, graph, done: null, copy: () => graph.all().find((m) => m.isDraft) };
  const client = createClient({
    fetch: probeFetch(graph),
    token: async () => 'gut',
    now: () => t,
    sleep: async (ms) => {
      t += ms;
      const m = !w.done && w.copy();
      if (m && act) act(graph, (w.done = m));
    },
  });
  const outbox = createOutbox({ model: s.model, account: s.account, client, notify: (n) => s.notes.push(n), now: () => t, sleep: async () => {} });
  w.run = () => quiet(outbox.run());
  graph.log.length = 0;
  if (fault) graph.fail(fault);
  w.want = d.files.map((f) => f.name).sort().join();
  return w;
}
test('An jeder Stelle, an der gewartet wird, darf jemand am Telefon weiterschreiben: nichts Fremdes geht mit, nichts wird überschrieben', async () => {
  const bad = [];
  let tried = 0;
  for (const scene of Object.keys(SCENES)) {
    const plain = await world(scene);
    await plain.run();
    assert.equal(plain.graph.outbound.length, 1, scene);
    // Refused at once, refused as a lost cause, and carried out but never answered.
    for (const fault of [{ status: 429, headers: { 'Retry-After': '60' } }, { status: 503, headers: { 'Retry-After': '60' } }, { lost: true }])
      for (let after = 0; after < plain.graph.log.length; after++)
        for (const [what, act] of Object.entries(PHONE)) {
          const w = await world(scene, { match: /./, after, ...fault }, act);
          for (let i = 0; i < 4; i++) await w.run();
          if (!w.done) continue;
          tried++;
          const { outbound } = w.graph;
          const [d] = w.s.model.all('drafts');
          const wrong = [
            outbound.length > 1 && 'doppelt',
            outbound.some((m) => m.subject !== 'Von hier' || !m.body.content.startsWith('<p>Text</p>') || names(m).sort().join() !== w.want) && 'falsche Fassung ging hinaus',
            !w.done.isDraft && 'die vom Telefon ging hinaus',
            !outbound.length && !['stopped', 'waiting'].includes(d?.state) && 'der Text von hier ist weg',
            what === 'Text' && w.done.body.content !== '<p>Vom Telefon</p>' && 'Text vom Telefon überschrieben',
            what === 'Betreff' && w.done.subject !== 'Vom Telefon' && 'Betreff vom Telefon überschrieben',
            /^Datei/.test(what) && !names(w.done).includes('preise.xlsx') && 'Datei vom Telefon gelöscht',
          ].filter(Boolean);
          if (wrong.length) bad.push([scene, fault.status || 'Antwort verloren', 'nach ' + after, what, ...wrong].join(', '));
        }
  }
  assert.ok(tried > 200, 'nur ' + tried + ' Fälle');
  assert.deepEqual(bad, []);
});
test('Unmittelbar vor dem eigenen Text hängt das Telefon eine Datei an: gezählt wird auch, wenn nichts herauszunehmen ist', async () => {
  for (const scene of ['neu', 'fortgesetzt, unverändert', 'weitergeleitet, neue Datei']) {
    const w = await world(scene);
    const { patch } = w.graph;
    let done = false;
    const handle = w.graph.handle;
    w.graph.handle = async (r) => {
      if (!done && r.method === 'PATCH') (done = true), PHONE['Datei dazu'](w.graph, w.copy());
      return handle(r);
    };
    for (let i = 0; i < 3; i++) await w.run();
    assert.ok(done && patch);
    assert.equal(w.graph.outbound.length, 0, scene);
    assert.match(w.s.model.all('drafts')[0].error, /an einem anderen Gerät geändert/, scene);
  }
});
test('Ohne fremde Hand führt jede einzelne Störung zu genau einer vollständigen Mail oder hält an', async () => {
  const stopped = new Set();
  for (const scene of Object.keys(SCENES)) {
    const plain = await world(scene);
    await plain.run();
    for (const fault of [{ status: 429, headers: { 'Retry-After': '60' } }, { status: 503 }, { lost: true }, { offline: true }])
      for (let after = 0; after < plain.graph.log.length; after++) {
        const w = await world(scene, { match: /./, after, ...fault });
        for (let i = 0; i < 4; i++) await w.run();
        const { outbound } = w.graph;
        const where = [scene, JSON.stringify(fault), after].join(', ');
        if (outbound.length) assert.deepEqual([outbound.length, names(outbound[0]).sort().join()], [1, w.want], where);
        else {
          const [d] = w.s.model.all('drafts');
          assert.ok(['stopped', 'unsure'].includes(d.state), where + ' ' + d.state);
          stopped.add(scene.split(',')[0] + ': ' + w.graph.log[after].method + ' ' + (fault.lost ? 'verloren' : fault.offline ? 'ohne Netz' : fault.status));
        }
      }
  }
  // Only where nobody can know: a draft of the person's own whose text changed without an answer, and "send" itself.
  assert.deepEqual([...stopped].filter((x) => !/POST (ohne Netz|503)$/.test(x)), ['fortgesetzt: PATCH verloren']);
});

test('Verworfen und zurückgeholt: eine neue Fassung mit demselben Inhalt ist keine fremde', async () => {
  for (const added of [false, true]) {
    const s = await setup();
    const d = mine(s.graph, (l) => l);
    const m = s.graph.message(d.serverId);
    await s.run();
    const { version, words } = await s.sync.body(s.by('Halb fertig'));
    s.graph.move(m, 'deleteditems');
    s.graph.move(m, 'drafts');
    if (added) PHONE['Datei dazu'](s.graph, m);
    assert.notEqual(m.changeKey, version);
    await put(s, { ...d, words });
    await s.run();
    assert.equal(s.graph.outbound.length, added ? 0 : 1);
    if (added) assert.match(s.model.all('drafts')[0].error, /an einem anderen Gerät geändert/);
  }
});
test('Am Telefon umgeschrieben und von dort gesendet: das zählt nicht als gesendet, der Text von hier bleibt', async () => {
  for (const fault of [{ offline: true }, { status: 403 }])
    for (const rewritten of [true, false]) {
      const s = await setup();
      const c = clocked(s);
      await put(s, draft({ subject: 'Von hier', files: [fresh('a.txt')] }));
      s.graph.fail({ match: /\/send$/, ...fault });
      await c.run();
      const m = s.graph.all().find((x) => x.isDraft);
      // Outlook puts its own markup around a text it sends.
      s.graph.patch(m, { body: { contentType: 'html', content: rewritten ? '<p>Vom Telefon</p>' : '<html><body>\r\n<p class="x">Text</p></body></html>' } });
      await s.client.call('POST', '/me/messages/' + m.key + '/send');
      c.pass(1);
      const [d] = s.model.all('drafts');
      if (d.state === 'stopped') await s.model.commit({ drafts: { put: [{ ...d, state: 'waiting' }] } });
      await c.run();
      const [left] = s.model.all('drafts');
      if (!rewritten) {
        assert.equal(left, undefined);
        assert.equal(s.notes.at(-1).kind, 'sent');
        continue;
      }
      assert.equal(left?.state, 'stopped');
      assert.match(left.error, /andere Fassung.*Sieh in „Gesendet“ nach/);
      assert.ok(!s.notes.some((n) => n.kind === 'sent'));
      await s.model.commit({ drafts: { put: [{ ...left, state: 'waiting' }] } });
      await c.run();
      assert.deepEqual(s.graph.outbound.map((x) => [x.body.content, names(x).join()]), [['<p>Vom Telefon</p>', 'a.txt'], ['<p>Text</p>', 'a.txt']]);
    }
});

test('Datei vom Telefon nach einem Abriss, dann fehlt das Netz beim Aufteilen: sie geht nicht verloren', async () => {
  const s = await setup();
  const c = clocked(s);
  const m = s.graph.deliver({ subject: 'Alt', isDraft: true, body: { contentType: 'html', content: '<p>Alt</p>' }, toRecipients: [recipient('ole@werft.example')], attachments: [{ name: 'plan.txt', contentBytes: 'QUFB' }] }, 'drafts');
  await s.run();
  const { version, words } = await s.sync.body(s.by('Alt'));
  const had = m.attachments.map((a) => a.id);
  await put(s, draft({ kind: 'edit', serverId: m.key, seen: version, words, had, files: [{ id: had[0], name: 'plan.txt', size: 3 }, fresh('neu.txt')] }));
  let cut = /^PATCH .*\/me\/messages\/[^/?]+$/;
  s.graph.fail({ match: { test: (what) => cut?.test(what) }, times: 99, offline: true });
  await quiet(c.run());
  await s.client.call('POST', '/me/messages/' + m.key + '/attachments', { body: { '@odata.type': '#microsoft.graph.fileAttachment', name: 'preise.xlsx', contentBytes: 'QUFB' } });
  cut = /\$value$/;
  c.pass(1);
  await quiet(c.run());
  cut = null;
  // Taken back and sent again, as the button does it.
  const [d] = s.model.all('drafts');
  await s.model.commit({ drafts: { put: [{ ...d, ...NO_COPY, serverId: d.serverId, seen: d.seen, words: d.words, had: d.had, state: 'waiting', error: '' }] } });
  c.pass(1);
  await quiet(c.run());
  assert.ok(names(m).includes('preise.xlsx'), 'im Postfach: ' + names(m));
  assert.equal(s.graph.outbound.length, 0);
  assert.ok(s.model.all('drafts').some((x) => /an einem anderen Gerät geändert/.test(x.error)));
});
test('Eine eigene Antwort, an der am Telefon nur das Kennzeichen gesetzt wurde, geht hinaus', async () => {
  for (const [kind, inline, act, out] of [
    ['reply', false, 'flag', 1],
    ['forward', true, 'flag', 1],
    ['forward', false, 'flag', 1],
    ['reply', false, 'fremd.txt', 0],
    // The name of a file of the original does not make it one: an answer brings none along.
    ['reply', false, 'plan.pdf', 0],
    ['forward', false, 'fremd.txt', 0],
    ['forward', false, 'weg', 0],
  ]) {
    const s = await setup();
    s.graph.deliver({ subject: 'Akte', receivedDateTime: day(1), attachments: [{ name: 'plan.pdf', isInline: inline, contentBytes: 'QQ==' }] });
    await s.run();
    const source = s.graph.all().find((x) => x.subject === 'Akte');
    // What is called inline there may still be no picture of the text. The person then sees it as a file.
    const origin = source.attachments.map(({ id, name, size }) => ({ id, name, size, inline: false }));
    await put(s, draft({ kind, source: source.key, origin, files: kind === 'forward' ? origin.map(({ id, name, size }) => ({ id, name, size })) : [] }));
    let done = false;
    const { run } = createOutbox({
      model: s.model, account: s.account, notify: () => {}, now: () => NOW, sleep: async () => {},
      client: { ...s.client, call: async (method, path, o) => {
        if (!done && method === 'GET' && /attachments\?/.test(path)) {
          done = true;
          const m = s.graph.all().find((x) => x.isDraft);
          if (act === 'flag') s.graph.patch(m, { flag: { flagStatus: 'flagged' } });
          else if (act === 'weg') await s.client.call('DELETE', '/me/messages/' + m.key + '/attachments/' + m.attachments[0].id);
          else await s.client.call('POST', '/me/messages/' + m.key + '/attachments', { body: { '@odata.type': '#microsoft.graph.fileAttachment', name: act, contentBytes: 'QUFB' } });
        }
        return s.client.call(method, path, o);
      } },
    });
    await s.sync.run({ outbox: run });
    assert.equal(s.graph.outbound.length, out, [kind, inline, act, s.model.all('drafts')[0]?.error].join(', '));
  }
});
