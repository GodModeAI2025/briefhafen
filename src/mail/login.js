// Microsoft sign-in for a page without a server: authorization code with PKCE, whole page redirect.
const HOST = 'https://login.microsoftonline.com/';
const PERSONAL = '9188040d-6c67-4c5b-b112-36a304b66dad';
// What the mail needs, asked for at the first sign-in. Renewed with exactly what was given, never with more.
const SIGN_IN = ['openid', 'profile', 'email', 'offline_access'];
const BASE = [...SIGN_IN, 'User.Read', 'Mail.ReadWrite', 'Mail.Send'];
const SHARED = ['Mail.ReadWrite.Shared', 'Mail.Send.Shared'];
// One right per area, asked for only when somebody switches the area on. An organisation may refuse any of them.
export const RIGHTS = {
  calendar: 'Calendars.ReadWrite',
  contacts: 'Contacts.ReadWrite',
  tasks: 'Tasks.ReadWrite',
  notes: 'ShortNotes.ReadWrite',
  onenote: 'Notes.Read',
  mailbox: 'MailboxSettings.ReadWrite',
};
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
  [/AADSTS90090\b/, 'Bei Microsoft ist gerade etwas gestört. Versuch es später noch einmal.'],
  [/AADSTS(9009[1-9]|900941|900981|65001)/, 'Deine Firma verlangt die Zustimmung der IT für dieses Programm.'],
  [/AADSTS(50105|53003|650052|7000112)/, 'Deine Firma sperrt dieses Programm.'],
  // The same number comes back after somebody has asked the IT for it.
  [/AADSTS65004/, 'Die Anmeldung wurde abgebrochen oder nicht freigegeben. Hast du die IT darum gebeten, warte auf ihre Antwort und versuch es dann noch einmal.'],
  [/AADSTS50126|access_denied/, 'Die Anmeldung wurde abgebrochen.'],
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
  constructor(message, { again = true, refused = false } = {}) {
    super(message);
    Object.assign(this, { kind: 'login', again, refused });
  }
}
const refusal = (error, description) => new LoginError(explain(error, description), { refused: true });

// Microsoft writes the rights as addresses or bare, encoded or not, in any case.
const plain = (scope) => {
  let text = String(scope || '');
  try {
    text = decodeURIComponent(text);
  } catch {}
  return text.toLowerCase().split(/\s+/).map((s) => s.replace(/^https:\/\/graph\.microsoft\.com\//, '')).filter(Boolean).join(' ');
};
export const areasIn = (scope) => Object.keys(RIGHTS).filter((a) => plain(scope).split(' ').includes(RIGHTS[a].toLowerCase()));
const asking = (areas, account) => account?.sharedBy ? [...SIGN_IN, ...SHARED].join(' ') : [...BASE, ...Object.keys(RIGHTS).filter((a) => areas.includes(a)).map((a) => RIGHTS[a])].join(' ');
// A tab running 0.2 must not mistake a delegated token for a personal one.
const accessKey = (account) => (account.sharedBy ? 'shared.' : '') + account.key;
function requireShared(account, scope) {
  if (account.sharedBy && !SHARED.every((s) => scope.split(' ').includes(s.toLowerCase()))) {
    throw new LoginError('Die Freigabe für Lesen, Ändern und Senden im gemeinsamen Postfach fehlt.');
  }
}

// areas: those that are switched on and come along. area: the one somebody just switched on.
// Nothing here is changed before the person leaves: from some refusals Microsoft does not send anybody back.
export async function start(account, { storage = sessionStorage, go = (u) => location.assign(u), redirect = redirectAddress(), now = Date.now(), areas = [], area = '' } = {}) {
  if (!validClient(account.clientId) || !validTenant(account.tenant)) throw new LoginError('Client-ID oder Mandant ist ungültig.');
  const verifier = random(64);
  const state = random();
  const nonce = random();
  const challenge = url64(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  const scope = asking([...areas, area], account);
  storage.setItem(PENDING, JSON.stringify({ verifier, state, nonce, redirect, at: now, account, area, scope }));
  const q = new URLSearchParams({
    client_id: account.clientId,
    response_type: 'code',
    redirect_uri: redirect,
    response_mode: 'fragment',
    scope,
    state,
    nonce,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    ...(account.address ? { login_hint: account.sharedBy || account.address } : { prompt: 'select_account' }),
  });
  go(HOST + account.tenant + '/oauth2/v2.0/authorize?' + q);
}

async function exchange(account, scope, fields, fetch) {
  let res, data;
  try {
    res = await fetch(HOST + account.tenant + '/oauth2/v2.0/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: account.clientId, scope, ...fields }).toString(),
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
  if (!res.ok || !data.access_token) throw refusal(data.error, data.error_description);
  // Without a list of its own the answer holds what was asked for.
  return { ...data, scope: plain(data.scope || scope) };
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
  storage.setItem(TOKENS + key, JSON.stringify({ access: data.access_token, refresh: data.refresh_token, until: now + (data.expires_in || 3600) * 1000, scope: data.scope }));

// Called on every start. Returns null unless Microsoft just sent the person back.
export async function finish({ storage = sessionStorage, hash = location.hash, clean = () => history.replaceState(null, '', location.pathname), fetch = globalThis.fetch.bind(globalThis), now = Date.now() } = {}) {
  const q = new URLSearchParams(hash.replace(/^#/, ''));
  if (!q.has('state') || !(q.has('code') || q.has('error'))) return null;
  clean();
  const pending = JSON.parse(storage.getItem(PENDING) || 'null');
  storage.removeItem(PENDING);
  if (!pending || pending.state !== q.get('state') || now - pending.at > 15 * 60000)
    throw new LoginError('Diese Anmeldung gehört nicht zu diesem Tab oder ist zu alt. Bitte noch einmal verbinden.');
  // Whoever asked has to know for which mailbox and area it failed. The keys of the mail are still where they were.
  // extra: Microsoft itself said no, and more was asked for than the mail needs.
  return redeem(pending, q, { storage, fetch, now }).catch((e) => {
    throw Object.assign(e, { account: pending.account, area: pending.area, extra: !!e.refused && areasIn(pending.scope).length > 0 });
  });
}
async function redeem(pending, q, { storage, fetch, now }) {
  if (q.has('error')) throw refusal(q.get('error'), q.get('error_description') || '');
  const { account, area } = pending;
  const data = await exchange(
    account,
    pending.scope,
    { grant_type: 'authorization_code', code: q.get('code'), redirect_uri: pending.redirect, code_verifier: pending.verifier },
    fetch,
  );
  // The token comes straight from Microsoft over TLS, so its signature needs no second check here.
  const c = claims(data.id_token || '');
  if (c.nonce !== pending.nonce || c.aud?.toLowerCase() !== account.clientId.toLowerCase())
    throw new LoginError('Die Antwort von Microsoft passt nicht zu dieser Anmeldung.');
  const principal = c.tid + '.' + (c.oid || c.sub);
  const identity = account.sharedBy ? principal + '|' + account.address.toLowerCase() : principal;
  if (account.sharedBy && (!account.identity || c.tid === PERSONAL)) throw new LoginError('Für gemeinsame Postfächer ist ein Arbeits- oder Schulkonto erforderlich.');
  if (account.identity && account.identity !== (account.key ? identity : principal))
    throw new LoginError('Angemeldet hat sich ' + (c.preferred_username || 'ein anderes Konto') + ', dieses Postfach gehört aber zu ' + account.address + '.');
  requireShared(account, data.scope);
  const key = account.key || 'ms-' + url64(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(identity)))).slice(0, 16);
  const access = accessKey({ ...account, key });
  // With an area alone nobody can fetch mail. Then the old keys are worth more than the new ones.
  const right = !!account.sharedBy || data.scope.split(' ').includes('mail.readwrite') || !storage.getItem(TOKENS + access);
  if (right) keep(storage, access, data, now);
  return {
    ...account,
    ...(area && { area }),
    asked: areasIn(pending.scope),
    scope: right ? data.scope : plain(scopeIn(storage, access)),
    key,
    kind: 'graph',
    identity,
    personal: c.tid === PERSONAL,
    address: account.address || c.preferred_username || c.email || '',
    name: account.name || c.name || c.preferred_username || 'Microsoft',
  };
}

const stored = (storage, key) => JSON.parse(storage.getItem(TOKENS + key) || 'null');
// Keys from version 0.1 carry no list, they were given for the mail alone.
const scopeIn = (storage, key) => stored(storage, key)?.scope || asking([]);
// The areas this tab may fetch. Another tab may hold keys with more or fewer rights for the same mailbox.
export const allowed = (account, storage = sessionStorage) => (!account.sharedBy && stored(storage, account.key) ? areasIn(scopeIn(storage, account.key)) : []);

// Tokens live in this tab only and disappear when it closes.
export function tokenSource(account, { storage = sessionStorage, fetch = globalThis.fetch.bind(globalThis), now = () => Date.now() } = {}) {
  let running = null;
  const key = accessKey(account);
  const read = () => stored(storage, key);
  const renew = async () => {
    const t = read();
    if (!t?.refresh) throw new LoginError('Dieses Postfach ist in diesem Tab noch nicht verbunden.');
    const areas = allowed(account, storage);
    const ask = (areas) => exchange(account, asking(areas, account), { grant_type: 'refresh_token', refresh_token: t.refresh }, fetch);
    try {
      // A right that was taken back must not cost the mail its keys. So once more with the mail alone before anything is thrown away.
      const data = await ask(areas).catch((e) => {
        if (e.kind !== 'login' || !areas.length) throw e;
        return ask([]);
      });
      requireShared(account, data.scope);
      if (read()?.refresh !== t.refresh) throw new LoginError('Die Anmeldung hat sich zwischenzeitlich geändert.');
      keep(storage, key, { refresh_token: t.refresh, ...data }, now());
    } catch (e) {
      if (e.kind === 'login' && read()?.refresh === t.refresh) storage.removeItem(TOKENS + key);
      throw e;
    }
  };
  return async (force) => {
    const t = read();
    if (force || !t || t.until - now() < 120000) await (running ||= renew().finally(() => (running = null)));
    return read().access;
  };
}
export const connected = (account, storage = sessionStorage) => !!storage.getItem(TOKENS + accessKey(account));
export const forget = (account, storage = sessionStorage) => storage.removeItem(TOKENS + accessKey(account));
