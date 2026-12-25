import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { start, finish, tokenSource, explain, canSignIn, validTenant, connected, allowed } from '../src/mail/login.js';

const box = () => {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k), m };
};
const account = { clientId: '11111111-2222-3333-4444-555555555555', tenant: 'common' };
const jwt = (c) => 'x.' + Buffer.from(JSON.stringify(c)).toString('base64url') + '.y';
const answer = (status, data) => async () => new Response(JSON.stringify(data), { status });

async function begin(a = account, storage = box()) {
  let url;
  await start(a, { storage, go: (u) => (url = new URL(u)), redirect: 'http://localhost:4199/', now: 0 });
  return { storage, q: url.searchParams, url };
}
const back = (q, extra = {}) => '#' + new URLSearchParams({ code: 'geheim', state: q.get('state'), ...extra });
const good = (q, more = {}) => ({ access_token: 'A', refresh_token: 'R', expires_in: 3600, id_token: jwt({ nonce: q.get('nonce'), aud: account.clientId, tid: 't', oid: 'o', name: 'Mira Falk', preferred_username: 'mira@hafen.example', ...more }) });

test('Gemeinsames Postfach bindet die Anmeldung an die Person und trennt Schlüssel und Rechte', async () => {
  const { storage, q } = await begin();
  const receive = (q, extra = {}) => finish({ storage, now: 0, hash: back(q), clean() {}, fetch: answer(200, { ...good(q), ...extra }) });
  const own = await receive(q);
  const access = { ...account, sharedBy: own.address, identity: own.identity, address: 'team@hafen.example', name: 'Team' };
  const ask = async () => (await begin(access, storage)).q;
  const consent = await ask();
  assert.equal(consent.get('login_hint'), own.address);
  assert.match(consent.get('scope'), /Mail\.ReadWrite\.Shared Mail\.Send\.Shared$/);
  assert.doesNotMatch(consent.get('scope'), /Mail\.Send |Calendars|Contacts/);
  const team = await receive(consent, { access_token: 'TEAMA' });
  assert.notEqual(team.key, own.key);
  assert.equal(team.address, access.address);
  assert.deepEqual(allowed(team, storage), []);
  const token = tokenSource(team, { storage, now: () => 1, fetch: async (url, opts) => {
    assert.equal(new URLSearchParams(opts.body).get('scope'), consent.get('scope'));
    return answer(200, { access_token: 'TEAMB' })();
  } });
  assert.equal(await token(false), 'TEAMA');
  assert.equal(await token(true), 'TEAMB');
  assert.equal(await tokenSource(own, { storage, now: () => 1 })(false), 'A');
  await assert.rejects(receive(await ask(), { scope: 'Mail.ReadWrite Mail.Send' }), /Freigabe/);
  const other = await ask();
  await assert.rejects(receive(other, good(other, { oid: 'jemand-anders' })), /Postfach/);
  assert.equal(await token(false), 'TEAMB');
  assert.equal((await receive(await ask())).key, team.key);
});

test('Eine verspätete Erneuerung stellt eine gelöschte Anmeldung nicht wieder her', async () => {
  const { storage, q } = await begin();
  const a = await finish({ storage, now: 0, hash: back(q), clean() {}, fetch: answer(200, good(q)) });
  const token = tokenSource(a, { storage, now: () => 1, fetch: async () => {
    storage.removeItem('briefhafen.tokens.' + a.key);
    return answer(200, { access_token: 'spät', refresh_token: 'neu' })();
  } });
  await assert.rejects(token(true), { kind: 'login' });
  assert.equal(connected(a, storage), false);
});

test('Hin und zurück mit PKCE', async () => {
  const { storage, q, url } = await begin();
  assert.equal(url.origin + url.pathname, 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize');
  assert.equal(q.get('code_challenge_method'), 'S256');
  assert.match(q.get('scope'), /offline_access.*Mail\.ReadWrite Mail\.Send/);
  let cleaned = false, sent;
  const a = await finish({
    storage,
    now: 1000,
    hash: back(q),
    clean: () => (cleaned = true),
    fetch: async (u, o) => ((sent = { u, p: new URLSearchParams(o.body) }), answer(200, good(q))()),
  });
  assert.ok(cleaned, 'der Code verschwindet aus der Adresszeile');
  assert.equal(createHash('sha256').update(sent.p.get('code_verifier')).digest('base64url'), q.get('code_challenge'));
  assert.equal(sent.p.get('redirect_uri'), 'http://localhost:4199/');
  assert.equal(a.address, 'mira@hafen.example');
  assert.equal(a.personal, false);
  assert.ok(connected(a, storage));
  assert.equal(JSON.stringify(a).includes('geheim'), false);
  assert.equal(await finish({ storage, hash: '', clean() {} }), null);
});

test('Störung bei Microsoft: beim ersten Verbinden kommt nichts von selbst, das steht dann auch da', async () => {
  const { storage, q } = await begin();
  await assert.rejects(finish({ storage, now: 0, hash: back(q), clean() {}, fetch: answer(503, { error: 'x' }) }), (e) => /noch einmal verbinden/.test(e.message) && !/von selbst/.test(e.message));
  storage.setItem('briefhafen.tokens.k', JSON.stringify({ access: 'alt', refresh: 'R1', until: 0 }));
  await assert.rejects(tokenSource({ ...account, key: 'k' }, { storage, now: () => 1e9, fetch: answer(503, { error: 'x' }) })(), (e) => /antwortet gerade nicht/.test(e.message) && !/verbinden|von selbst/.test(e.message));
});

test('Fremde oder alte Rückkehr wird abgelehnt', async () => {
  const no = () => assert.fail('kein Abruf erwartet');
  const a = await begin();
  await assert.rejects(finish({ storage: a.storage, now: 0, hash: '#code=x&state=fremd', clean() {}, fetch: no }), /gehört nicht/);
  await assert.rejects(finish({ storage: a.storage, now: 0, hash: back(a.q), clean() {}, fetch: no }), /gehört nicht/, 'nur ein Versuch je Anmeldung');
  const b = await begin();
  await assert.rejects(finish({ storage: b.storage, now: 9e6, hash: back(b.q), clean() {}, fetch: no }), /zu alt/);
  const c = await begin();
  await assert.rejects(finish({ storage: c.storage, now: 0, hash: back(c.q), clean() {}, fetch: answer(200, good(c.q, { nonce: 'anders' })) }), /passt nicht/);
});

test('Ein anderes Konto kommt nicht in ein vorhandenes Postfach', async () => {
  const { storage, q } = await begin({ ...account, key: 'ms-1', identity: 't.andere', address: 'ida@hafen.example' });
  assert.equal(q.get('login_hint'), 'ida@hafen.example');
  await assert.rejects(finish({ storage, now: 0, hash: back(q), clean() {}, fetch: answer(200, good(q)) }), /gehört aber zu ida/);
  assert.ok(![...storage.m.keys()].some((k) => k.includes('tokens')));
});

test('Verlängern: ein Abruf für alle, abgelaufen heißt neu verbinden', async () => {
  const storage = box();
  storage.setItem('briefhafen.tokens.k', JSON.stringify({ access: 'alt', refresh: 'R1', until: 0 }));
  let calls = 0;
  const token = tokenSource({ ...account, key: 'k' }, { storage, now: () => 1e6, fetch: async () => (calls++, answer(200, { access_token: 'neu', refresh_token: 'R2', expires_in: 3600 })()) });
  assert.deepEqual(await Promise.all([token(), token(), token()]), ['neu', 'neu', 'neu']);
  assert.equal(calls, 1);
  assert.equal(JSON.parse(storage.getItem('briefhafen.tokens.k')).refresh, 'R2');
  const late = tokenSource({ ...account, key: 'k' }, { storage, now: () => 1e9, fetch: answer(400, { error: 'invalid_grant', error_description: 'AADSTS700084: geheimes Detail' }) });
  await assert.rejects(late(), (e) => e.kind === 'login' && /abgelaufen/.test(e.message) && !/Detail/.test(e.message));
  assert.ok(!connected({ key: 'k' }, storage));
  storage.setItem('briefhafen.tokens.k', JSON.stringify({ access: 'alt', refresh: 'R1', until: 0 }));
  const offline = tokenSource({ ...account, key: 'k' }, { storage, now: () => 1e9, fetch: async () => { throw new TypeError(); } });
  await assert.rejects(offline(), { kind: 'offline' });
  assert.ok(connected({ key: 'k' }, storage), 'ohne Netz bleibt die Anmeldung erhalten');
  for (const [status, error] of [[503, 'x'], [429, 'x'], [400, 'temporarily_unavailable'], [400, 'server_error']]) {
    const busy = tokenSource({ ...account, key: 'k' }, { storage, now: () => 1e9, fetch: answer(status, { error }) });
    await assert.rejects(busy(), { kind: 'offline' }, status + ' ' + error);
    assert.ok(connected({ key: 'k' }, storage), 'eine Störung bei Microsoft wirft sie nicht weg');
  }
});

test('Fehlernummern in Sätzen', () => {
  assert.match(explain('access_denied', 'AADSTS90094: x'), /IT/);
  assert.match(explain('access_denied', ''), /abgebrochen/);
  assert.match(explain('unauthorized_client', 'AADSTS50194: x'), /Mandant/);
  assert.match(explain('x', 'AADSTS999999: x'), /abgelehnt.*AADSTS999999/);
  assert.ok(canSignIn(new URL('http://localhost:4199/')) && canSignIn(new URL('https://x.example/')));
  assert.ok(!canSignIn(new URL('file:///x/index.html')) && !canSignIn(new URL('http://127.0.0.1/')));
  assert.ok(validTenant('firma.example') && !validTenant('../x') && !validTenant('a/b'));
});

// ---- rights per area ----
const TOKENS = 'briefhafen.tokens.';
const known = { ...account, key: 'k', identity: 't.o', address: 'mira@hafen.example' };
const held = (storage, key = 'k') => JSON.parse(storage.getItem(TOKENS + key));
const old = (storage, more = {}, key = 'k') => storage.setItem(TOKENS + key, JSON.stringify({ access: 'alt', refresh: 'R1', until: 1e12, ...more }));
const MAIL = 'openid profile email offline_access User.Read Mail.ReadWrite Mail.Send';
async function ask(a, options, storage) {
  let url;
  await start(a, { storage, go: (u) => (url = new URL(u)), redirect: 'http://localhost:4199/', now: 0, ...options });
  return url.searchParams;
}

test('Bereich dazu: gefragt wird nach der Post, den eingeschalteten und dem einen neuen Bereich, nach keinem weiteren', async () => {
  const storage = box();
  old(storage);
  const q = await ask(known, { areas: ['contacts'], area: 'calendar' }, storage);
  assert.equal(q.get('scope'), MAIL + ' Calendars.ReadWrite Contacts.ReadWrite');
  assert.equal(held(storage).refresh, 'R1', 'die alten Schlüssel bleiben, bis die neuen da sind');
  let sent;
  const a = await finish({
    storage, now: 0, hash: back(q), clean() {},
    fetch: async (u, o) => ((sent = new URLSearchParams(o.body)), answer(200, { ...good(q), refresh_token: 'R2', scope: 'https%3A%2F%2Fgraph.microsoft.com%2FMail.ReadWrite%20https%3A%2F%2Fgraph.microsoft.com%2Fcalendars.readwrite Contacts.ReadWrite User.Read' })()),
  });
  assert.equal(sent.get('scope'), q.get('scope'), 'eingelöst wird mit denselben Rechten');
  assert.deepEqual([a.area, a.asked], ['calendar', ['calendar', 'contacts']]);
  assert.equal(a.scope, 'mail.readwrite calendars.readwrite contacts.readwrite user.read');
  assert.deepEqual(allowed(known, storage), ['calendar', 'contacts']);
  assert.equal(held(storage).refresh, 'R2');
});

test('Erste Anmeldung wie bisher: nur die Rechte der Post, ohne Liste in der Antwort gelten die gefragten', async () => {
  const { storage, q } = await begin();
  assert.equal(q.get('scope'), MAIL);
  const a = await finish({ storage, now: 0, hash: back(q), clean() {}, fetch: answer(200, good(q)) });
  assert.equal(a.scope, MAIL.toLowerCase());
  assert.equal('area' in a, false);
  assert.deepEqual(allowed(a, storage), []);
});

test('Absage für einen Bereich: die Schlüssel der Post bleiben unberührt, auf jedem der vier Wege', async () => {
  const denied = { state: '', error: 'access_denied', error_description: 'AADSTS65004: x' };
  // extra: with fewer rights it would work. That helps nobody whose net is gone or who took the wrong account.
  for (const [name, reply, hash, extra] of [
    ['abgelehnt', () => assert.fail('kein Abruf erwartet'), (q) => '#' + new URLSearchParams({ ...denied, state: q.get('state') }), true],
    ['beim Einlösen verweigert', answer(400, { error: 'invalid_grant', error_description: 'AADSTS65001: x' }), back, true],
    ['Störung', answer(503, { error: 'x' }), back, false],
    ['falsches Konto', null, back, false],
  ]) {
    const storage = box();
    old(storage);
    const before = storage.getItem(TOKENS + 'k');
    const q = await ask(known, { area: 'tasks' }, storage);
    await assert.rejects(
      finish({ storage, now: 0, hash: hash(q), clean() {}, fetch: reply || answer(200, good(q, { oid: 'jemand' })) }),
      (e) => e.area === 'tasks' && e.account.key === 'k' && e.extra === extra,
      name,
    );
    assert.equal(storage.getItem(TOKENS + 'k'), before, name);
  }
});

test('Antwort ohne das Recht der Post: die alten Schlüssel sind mehr wert', async () => {
  const storage = box();
  old(storage, { scope: 'mail.readwrite mail.send' });
  const q = await ask(known, { area: 'tasks' }, storage);
  const a = await finish({ storage, now: 0, hash: back(q), clean() {}, fetch: answer(200, { ...good(q), scope: 'Tasks.ReadWrite' }) });
  assert.equal(held(storage).access, 'alt');
  assert.equal(a.scope, 'mail.readwrite mail.send', 'das neue Recht gibt es damit nicht');
});

test('Erneuern nach einer Absage verlangt nur, was gegeben wurde', async () => {
  const storage = box();
  old(storage, { until: 0, scope: 'mail.readwrite mail.send user.read' });
  const sent = [];
  const token = tokenSource(known, { storage, now: () => 1e9, fetch: async (u, o) => (sent.push(new URLSearchParams(o.body).get('scope')), answer(200, { access_token: 'neu', expires_in: 3600 })()) });
  assert.equal(await token(), 'neu');
  assert.deepEqual(sent, [MAIL]);
  assert.equal(held(storage).refresh, 'R1');
});

test('Alte Anmeldung aus 0.1 ohne Liste der Rechte wird mit denen der Post erneuert', async () => {
  const storage = box();
  old(storage, { until: 0 });
  assert.deepEqual(allowed(known, storage), []);
  let scope;
  const token = tokenSource(known, { storage, now: () => 1e9, fetch: async (u, o) => ((scope = new URLSearchParams(o.body).get('scope')), answer(200, { access_token: 'neu', refresh_token: 'R2', expires_in: 3600 })()) });
  assert.equal(await token(), 'neu');
  assert.equal(scope, MAIL);
});

test('Ein zurückgenommenes Recht meldet die Post nicht ab', async () => {
  const storage = box();
  old(storage, { until: 0, scope: 'mail.readwrite calendars.readwrite' });
  const sent = [];
  const token = tokenSource(known, {
    storage,
    now: () => 1e9,
    fetch: async (u, o) => {
      const scope = new URLSearchParams(o.body).get('scope');
      sent.push(scope);
      return /Calendars/.test(scope) ? answer(400, { error: 'invalid_grant', error_description: 'AADSTS65001: x' })() : answer(200, { access_token: 'neu', refresh_token: 'R2', expires_in: 3600, scope: 'Mail.ReadWrite Mail.Send' })();
    },
  });
  assert.equal(await token(), 'neu');
  assert.deepEqual(sent, [MAIL + ' Calendars.ReadWrite', MAIL]);
  assert.deepEqual(allowed(known, storage), []);
  assert.ok(connected(known, storage));
});

test('Zwei Postfächer mit verschiedenen Bereichen erneuern jedes für sich', async () => {
  const storage = box();
  old(storage, { until: 0, scope: 'mail.readwrite contacts.readwrite' }, 'a');
  old(storage, { until: 0, refresh: 'R9', scope: 'mail.readwrite notes.read shortnotes.readwrite' }, 'b');
  const sent = {};
  const fetch = async (u, o) => {
    const p = new URLSearchParams(o.body);
    sent[p.get('refresh_token')] = p.get('scope');
    return answer(200, { access_token: 'neu', expires_in: 3600 })();
  };
  for (const key of ['a', 'b']) await tokenSource({ ...account, key }, { storage, now: () => 1e9, fetch })();
  assert.deepEqual(sent, { R1: MAIL + ' Contacts.ReadWrite', R9: MAIL + ' ShortNotes.ReadWrite Notes.Read' });
  assert.deepEqual([allowed({ key: 'a' }, storage), allowed({ key: 'b' }, storage)], [['contacts'], ['notes', 'onenote']]);
});

test('Wartet die IT oder ist Microsoft gestört, steht das Richtige da', () => {
  assert.match(explain('consent_required', 'AADSTS900981: x'), /IT/);
  assert.match(explain('server_error', 'AADSTS90090: x'), /gestört/);
  assert.match(explain('consent_required', 'AADSTS65004: x'), /warte auf ihre Antwort/);
});
