// One gate for every call to Microsoft Graph: address check, pace, retries, readable errors.
export const ROOT = 'https://graph.microsoft.com/v1.0';
const UPLOAD_HOSTS = ['outlook.office.com', 'outlook.office365.com'];
const PARALLEL = 4;
const PIECE = 3276800;
export const DIRECT_LIMIT = 3 * 1024 * 1024;

const TEXT = {
  login: 'Die Anmeldung ist abgelaufen. Bitte neu verbinden.',
  right: 'Microsoft verweigert den Zugriff. Dem Zugang fehlt ein Recht, oder die Firma lässt es nicht zu.',
  gone: 'Das gibt es im Postfach nicht mehr.',
  stale: 'Der Abgleichstand ist abgelaufen.',
  busy: 'Microsoft bremst gerade.',
  offline: 'Microsoft ist nicht erreichbar. Entweder fehlt das Netz oder eine Sperre im Browser verhindert die Verbindung.',
  unsure: 'Die Antwort von Microsoft kam nicht an. Ob der Auftrag ausgeführt wurde, ist offen.',
  large: 'Die Nachricht ist für dieses Postfach zu groß.',
  refused: 'Microsoft hat den Auftrag abgelehnt.',
};
export class GraphError extends Error {
  constructor(kind, status = 0, code = '') {
    super(TEXT[kind] + (kind === 'refused' && code ? ' (' + code + ')' : ''));
    Object.assign(this, { kind, status, code });
  }
}
export function classify(status, code = '') {
  if (status === 401) return 'login';
  if (status === 403) return 'right';
  if (status === 410 || /^syncState/i.test(code)) return 'stale';
  if (status === 404) return 'gone';
  if (status === 413) return 'large';
  if ([429, 502, 503, 504].includes(status)) return 'busy';
  return 'refused';
}
const seconds = (h) => {
  const n = Number(h);
  return n > 0 && n < 86400 ? n : 0;
};

export function createClient({ fetch, token, mailbox = null, sleep = (ms) => new Promise((ok) => setTimeout(ok, ms)), now = () => Date.now() }) {
  // Keep the address fixed for a delegated mailbox, including each part of a batch and all delta links.
  function mailPath(path) {
    const reject = () => { throw new GraphError('refused', 0, 'fremdes Postfach'); };
    if (!mailbox || typeof path !== 'string' || path.includes('#')) reject();
    const relative = path.startsWith(ROOT + '/') ? path.slice(ROOT.length) : path;
    const target = /^\/(me|users\/([^/?]+))(\/(?:messages|mailFolders)(?:[/?].*)?)$/i.exec(relative);
    if (!target) reject();
    if (target[2]) {
      let actual;
      try { actual = decodeURIComponent(target[2]); } catch { reject(); }
      if (actual.toLowerCase() !== mailbox.toLowerCase()) reject();
    }
    const root = '/users/' + encodeURIComponent(mailbox);
    const scoped = root + target[3];
    if (new URL(ROOT + scoped).pathname !== '/v1.0' + scoped.split('?')[0]) reject();
    return scoped;
  }
  let active = 0;
  let pausedUntil = 0;
  const queue = [];
  const release = () => {
    active--;
    queue.shift()?.();
  };
  // Two of the four slots stay free for what the person just clicked.
  const enter = async (background) => {
    while (active >= (background ? PARALLEL - 2 : PARALLEL)) await new Promise((ok) => (background ? queue.push(ok) : queue.unshift(ok)));
    active++;
  };

  // patient: false gives up instead of waiting. The areas beside the mail ask that way, their next turn comes by itself and the mail must not wait for them.
  async function call(method, path, { body, prefer = [], headers: more = {}, immutable = true, background = false, patient = true, repeat = method !== 'POST', raw = false, timeout = 30000, again = () => {} } = {}) {
    if (mailbox !== null) {
      if (path === '/$batch' && method === 'POST' && Array.isArray(body?.requests)) {
        body = { requests: body.requests.map((r) => ({ ...r, url: mailPath(r.url) })) };
      } else path = mailPath(path);
    }
    const url = path.startsWith('https:') ? path : ROOT + path;
    // Links from responses are followed too, so the token must never leave this host.
    if (!url.startsWith(ROOT + '/')) throw new GraphError('refused', 0, 'fremde Adresse');
    const wishes = [...(immutable ? ['IdType="ImmutableId"'] : []), ...prefer].join(', ');
    const headers = {
      ...(wishes && { Prefer: wishes }),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...more,
    };
    let renewed = false;
    let lost = false;
    for (let attempt = 1; ; attempt++) {
      const paused = pausedUntil > now();
      if (paused && !patient) throw new GraphError('busy');
      if (paused) await sleep(Math.min(pausedUntil - now(), 60000));
      // What the caller checked may no longer hold after a wait. again() looks once more and throws when it does not.
      if (paused || attempt > 1) await again(lost);
      headers.Authorization = 'Bearer ' + (await token(false));
      await enter(background);
      let res, data;
      try {
        res = await fetch(url, {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
          redirect: 'error',
          cache: 'no-store',
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          signal: AbortSignal.timeout(timeout),
        });
        if (res.ok && raw) return new Uint8Array(await res.arrayBuffer());
        const text = await res.text();
        data = text ? JSON.parse(text) : null;
        if (res.ok) return data;
      } catch {
        // Nothing readable came back. Repeating is only safe when a second run changes nothing.
        if (!repeat) throw new GraphError('unsure');
        if (attempt >= 3 || !patient) throw new GraphError('offline');
        res = null;
      } finally {
        release();
      }
      lost ||= !res || res.status >= 500;
      if (!res) {
        await sleep(500 * 2 ** attempt);
        continue;
      }
      const code = data?.error?.code || '';
      const kind = classify(res.status, code);
      if (kind === 'login' && !renewed) {
        renewed = true;
        await token(true);
        continue;
      }
      if (kind === 'busy') {
        // 429 is refused before any work is done, the gateway errors may hide a finished job.
        if (res.status !== 429 && !repeat) throw new GraphError('unsure', res.status, code);
        const pause = seconds(res.headers.get('Retry-After'));
        if (pause) pausedUntil = Math.max(pausedUntil, now() + pause * 1000);
        if (attempt >= 4 || pause > 60 || !patient) throw new GraphError('busy', res.status, code);
        if (!pause) await sleep(1000 * 2 ** (attempt - 1));
        continue;
      }
      throw new GraphError(kind, res.status, code);
    }
  }

  // Returns one entry per request, in order: { body } or { error }.
  async function batch(requests, options = {}) {
    const out = [];
    for (let start = 0; start < requests.length; start += 20) {
      const part = requests.slice(start, start + 20);
      const answer = await call('POST', '/$batch', {
        ...options,
        repeat: true,
        body: {
          requests: part.map((r, i) => ({
            id: String(i),
            method: r.method,
            url: r.path,
            headers: { Prefer: 'IdType="ImmutableId"', ...(r.body ? { 'Content-Type': 'application/json' } : {}) },
            ...(r.body ? { body: r.body } : {}),
          })),
        },
      });
      const byId = new Map();
      for (const r of answer?.responses || []) byId.set(r.id, byId.has(r.id) ? null : r);
      part.forEach((_, i) => {
        const r = byId.get(String(i));
        if (!r) return out.push({ error: new GraphError('unsure') });
        if (r.status >= 200 && r.status < 300) return out.push({ body: r.body });
        const code = r.body?.error?.code || '';
        const kind = classify(r.status, code);
        const pause = seconds(r.headers?.['Retry-After'] ?? r.headers?.['retry-after']);
        if (kind === 'busy' && pause) pausedUntil = Math.max(pausedUntil, now() + pause * 1000);
        out.push({ error: new GraphError(kind, r.status, code) });
      });
    }
    return out;
  }

  async function* pages(path, options) {
    const seen = new Set();
    let next = path;
    while (next) {
      if (seen.has(next) || seen.size > 400) throw new GraphError('refused', 0, 'Seitenfolge');
      seen.add(next);
      const data = await call('GET', next, options);
      yield data;
      next = data['@odata.nextLink'];
    }
  }

  // The upload address is itself the key, an Authorization header is refused there.
  async function upload(address, blob, progress = () => {}) {
    const u = new URL(address);
    if (u.protocol !== 'https:' || !UPLOAD_HOSTS.includes(u.hostname)) throw new GraphError('refused', 0, 'fremde Adresse');
    for (let at = 0; at < blob.size; at += PIECE) {
      const end = Math.min(at + PIECE, blob.size);
      let res;
      try {
        res = await fetch(address, {
          method: 'PUT',
          headers: { 'Content-Range': `bytes ${at}-${end - 1}/${blob.size}` },
          body: blob.slice(at, end, 'application/octet-stream'),
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          redirect: 'error',
          signal: AbortSignal.timeout(300000),
        });
      } catch {
        throw new GraphError('unsure');
      }
      if (!res.ok) throw new GraphError(classify(res.status), res.status);
      progress(end / blob.size);
    }
  }

  return { call, batch, pages, upload };
}
