// Microsoft sign-in for a page without a server: authorization code with PKCE, whole page redirect.
const HOST = 'https://login.microsoftonline.com/';
const PERSONAL = '9188040d-6c67-4c5b-b112-36a304b66dad';
const SCOPES = ['openid', 'profile', 'email', 'offline_access', 'User.Read', 'Mail.ReadWrite', 'Mail.Send'];
const GUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const PENDING = 'briefhafen.login';
const TOKENS = 'briefhafen.tokens.';

const url64 = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const random = (n = 32) => url64(crypto.getRandomValues(new Uint8Array(n)));

export const validClient = (s) => GUID.test(s);
export const validTenant = (s) => /^(common|organizations|consumers)$/.test(s) || GUID.test(s) || /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(s);
export const redirectAddress = (l = location) => l.origin + l.pathname;
export const canSignIn = (l = location) => l.protocol === 'https:' || (l.protocol === 'http:' && l.hostname === 'localhost');

const EXPLAIN = [
  [/AADSTS(9009[0-9]|900941|65001)/, 'Deine Firma verlangt die Zustimmung der IT für dieses Programm.'],
  [/AADSTS(50105|53003|650052|7000112)/, 'Deine Firma sperrt dieses Programm.'],
  [/AADSTS(65004|50126)|access_denied/, 'Die Anmeldung wurde abgebrochen.'],
  [/AADSTS50194/, 'Diese Client-ID gilt nur für eine Firma. Trage unter „Mandant“ deren Kennung oder Domain ein.'],
  [/AADSTS(50020|500207|500208)/, 'Mit dieser Art von Konto geht diese Client-ID nicht.'],
  [/AADSTS(700016|90002)/, 'Microsoft kennt diese Client-ID oder den Mandanten nicht.'],
  [/AADSTS50011/, 'Die Umleitungsadresse stimmt nicht mit der Eintragung bei Microsoft überein.'],
  [/AADSTS9002326|Single-Page Application/, 'Die Umleitungsadresse ist bei Microsoft nicht als „Single-page application“ eingetragen.'],
  [/AADSTS(700084|700082|50173|50078|50079|50076)|invalid_grant|interaction_required|login_required/, 'Die Anmeldung ist abgelaufen. Bitte neu verbinden.'],
];
export function explain(error = '', description = '') {
  const text = error + ' ' + description;
  const number = /AADSTS\d+/.exec(description)?.[0];
  const hit = EXPLAIN.find(([p]) => p.test(text));
  return (hit ? hit[1] : 'Microsoft hat die Anmeldung abgelehnt.') + (number ? ' (' + number + ')' : '');
}
export class LoginError extends Error {
  constructor(message, { again = true } = {}) {
    super(message);
    Object.assign(this, { kind: 'login', again });
  }
}

export async function start(account, { storage = sessionStorage, go = (u) => location.assign(u), redirect = redirectAddress(), now = Date.now() } = {}) {
  if (!validClient(account.clientId) || !validTenant(account.tenant)) throw new LoginError('Client-ID oder Mandant ist ungültig.');
  const verifier = random(64);
  const state = random();
  const nonce = random();
  const challenge = url64(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  storage.setItem(PENDING, JSON.stringify({ verifier, state, nonce, redirect, at: now, account }));
  const q = new URLSearchParams({
    client_id: account.clientId,
    response_type: 'code',
    redirect_uri: redirect,
    response_mode: 'fragment',
    scope: SCOPES.join(' '),
    state,
    nonce,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    ...(account.address ? { login_hint: account.address } : { prompt: 'select_account' }),
  });
  go(HOST + account.tenant + '/oauth2/v2.0/authorize?' + q);
}

async function exchange(account, fields, fetch) {
  let res, data;
  try {
    res = await fetch(HOST + account.tenant + '/oauth2/v2.0/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: account.clientId, scope: SCOPES.join(' '), ...fields }).toString(),
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(20000),
    });
    data = await res.json();
  } catch {
    throw Object.assign(Error('Die Anmeldung bei Microsoft ist nicht erreichbar.'), { kind: 'offline' });
  }
  // Trouble at Microsoft says nothing about this sign-in, it must not cost it.
  if (res.status === 429 || res.status >= 500 || ['temporarily_unavailable', 'server_error'].includes(data.error))
    throw Object.assign(Error('Die Anmeldung bei Microsoft antwortet gerade nicht.' + (fields.code ? ' Bitte noch einmal verbinden.' : '')), { kind: 'offline' });
  if (!res.ok || !data.access_token) throw new LoginError(explain(data.error, data.error_description));
  return data;
}
const claims = (jwt) => {
  try {
    const part = jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(part), (c) => c.charCodeAt(0))));
  } catch {
    throw new LoginError('Microsoft hat keine lesbare Anmeldung geschickt.');
  }
};
const keep = (storage, key, data, now) =>
  storage.setItem(TOKENS + key, JSON.stringify({ access: data.access_token, refresh: data.refresh_token, until: now + (data.expires_in || 3600) * 1000 }));

// Called on every start. Returns null unless Microsoft just sent the person back.
export async function finish({ storage = sessionStorage, hash = location.hash, clean = () => history.replaceState(null, '', location.pathname), fetch = globalThis.fetch.bind(globalThis), now = Date.now() } = {}) {
  const q = new URLSearchParams(hash.replace(/^#/, ''));
  if (!q.has('state') || !(q.has('code') || q.has('error'))) return null;
  clean();
  const pending = JSON.parse(storage.getItem(PENDING) || 'null');
  storage.removeItem(PENDING);
  if (!pending || pending.state !== q.get('state') || now - pending.at > 15 * 60000)
    throw new LoginError('Diese Anmeldung gehört nicht zu diesem Tab oder ist zu alt. Bitte noch einmal verbinden.');
  if (q.has('error')) throw new LoginError(explain(q.get('error'), q.get('error_description') || ''));
  const { account } = pending;
  const data = await exchange(
    account,
    { grant_type: 'authorization_code', code: q.get('code'), redirect_uri: pending.redirect, code_verifier: pending.verifier },
    fetch,
  );
  // The token comes straight from Microsoft over TLS, so its signature needs no second check here.
  const c = claims(data.id_token || '');
  if (c.nonce !== pending.nonce || c.aud?.toLowerCase() !== account.clientId.toLowerCase())
    throw new LoginError('Die Antwort von Microsoft passt nicht zu dieser Anmeldung.');
  const identity = c.tid + '.' + (c.oid || c.sub);
  if (account.identity && account.identity !== identity)
    throw new LoginError('Angemeldet hat sich ' + (c.preferred_username || 'ein anderes Konto') + ', dieses Postfach gehört aber zu ' + account.address + '.');
  const key = account.key || 'ms-' + url64(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(identity)))).slice(0, 16);
  keep(storage, key, data, now);
  return {
    ...account,
    key,
    kind: 'graph',
    identity,
    personal: c.tid === PERSONAL,
    address: account.address || c.preferred_username || c.email || '',
    name: account.name || c.name || c.preferred_username || 'Microsoft',
  };
}

// Tokens live in this tab only and disappear when it closes.
export function tokenSource(account, { storage = sessionStorage, fetch = globalThis.fetch.bind(globalThis), now = () => Date.now() } = {}) {
  let running = null;
  const read = () => JSON.parse(storage.getItem(TOKENS + account.key) || 'null');
  const renew = async () => {
    const t = read();
    if (!t?.refresh) throw new LoginError('Dieses Postfach ist in diesem Tab noch nicht verbunden.');
    try {
      keep(storage, account.key, { refresh_token: t.refresh, ...(await exchange(account, { grant_type: 'refresh_token', refresh_token: t.refresh }, fetch)) }, now());
    } catch (e) {
      if (e.kind === 'login') storage.removeItem(TOKENS + account.key);
      throw e;
    }
  };
  return async (force) => {
    const t = read();
    if (force || !t || t.until - now() < 120000) await (running ||= renew().finally(() => (running = null)));
    return read().access;
  };
}
export const connected = (account, storage = sessionStorage) => !!storage.getItem(TOKENS + account.key);
export const forget = (account, storage = sessionStorage) => storage.removeItem(TOKENS + account.key);
