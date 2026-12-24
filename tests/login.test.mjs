import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { start, finish, tokenSource, explain, canSignIn, validTenant, connected } from '../src/mail/login.js';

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
