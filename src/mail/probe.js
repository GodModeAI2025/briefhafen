// A small Microsoft Graph for mail. It backs the trial mailbox and every test,
// so it refuses what the real service documents as an error instead of being lenient.
import { createAreas } from './probe-areas.js';
/* global TEST */
// Planned faults and the log are for the tests. The page that people get is built without them.
const HELP = typeof TEST === 'undefined' || TEST;
const ROOT = 'https://graph.microsoft.com/v1.0';
const UPLOAD = 'https://outlook.office.com/probe/upload/';
const WELL_KNOWN = [
  ['inbox', 'Posteingang'],
  ['drafts', 'Entwürfe'],
  ['sentitems', 'Gesendete Elemente'],
  ['archive', 'Archiv'],
  ['junkemail', 'Junk-E-Mail'],
  ['deleteditems', 'Gelöschte Elemente'],
  ['outbox', 'Postausgang'],
];
const PURGED = 'purged';
const DRAFT_ONLY = ['subject', 'body', 'toRecipients', 'ccRecipients', 'bccRecipients', 'replyTo', 'internetMessageId'];
const PATCHABLE = [...DRAFT_ONLY, 'isRead', 'flag', 'categories', 'importance', 'inferenceClassification', 'from', 'sender'];
const DIRECT_LIMIT = 3 * 1024 * 1024;

class Refusal extends Error {
  constructor(status, code, message = code, headers = {}) {
    super(message);
    Object.assign(this, { status, code, headers });
  }
}
const refuse = (status, code, message, headers) => {
  throw new Refusal(status, code, message, headers);
};
const iso = (t) => new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');
const strip = (html) =>
  String(html || '')
    .replace(/<(style|script|title)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
const bytesOf = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
export const recipient = (address, name = '') => ({ emailAddress: { name: name || address, address } });

export function createGraph({
  now = () => Date.now(),
  user = { id: 'probe', displayName: 'Mira Falk', mail: 'mira@hafen.example', userPrincipalName: 'mira@hafen.example' },
  tokens = () => true,
  sentDelay = 0,
  // The rights beyond the mail this mailbox was given, such as "Calendars.ReadWrite".
  rights = [],
  assume = {},
} = {}) {
  let counter = 0;
  let sequence = 0;
  let oldestDelta = 0;
  const running = { mail: 0, onenote: 0 };
  const folders = new Map();
  const messages = new Map();
  const uploads = new Map();
  const rules = new Map();
  let replies = { status: 'disabled', externalAudience: 'none', internalReplyMessage: '', externalReplyMessage: '' };
  const changes = [];
  const outbound = [];
  const failures = [];
  const log = [];
  const next = (p) => p + String(++counter).padStart(6, '0');

  const addFolder = (displayName, parentFolderId = 'root', wellKnown = '') => {
    const id = next('F');
    folders.set(id, { id, displayName, parentFolderId, wellKnown });
    return id;
  };
  for (const [name, title] of WELL_KNOWN) addFolder(title, 'root', name);
  const folder = (ref) => {
    const id = decodeURIComponent(ref);
    const hit = folders.get(id) || [...folders.values()].find((f) => f.wellKnown && f.wellKnown === id.toLowerCase());
    return hit || refuse(404, 'ErrorItemNotFound', 'Ordner nicht gefunden: ' + id);
  };
  const inFolder = (id) => [...messages.values()].filter((m) => m.parentFolderId === id);
  const showFolder = (f) => {
    const list = inFolder(f.id);
    return {
      id: f.id,
      displayName: f.displayName,
      parentFolderId: f.parentFolderId,
      childFolderCount: [...folders.values()].filter((x) => x.parentFolderId === f.id).length,
      unreadItemCount: list.filter((m) => !m.isRead).length,
      totalItemCount: list.length,
      isHidden: false,
    };
  };
  const changed = (m, folderId, kind) => {
    changes.push({ seq: ++sequence, folderId, id: m.key, kind });
    m.changeKey = 'K' + sequence;
  };
  // Without the immutable preference an ID dies with the next move, as documented.
  const shortId = (m) => 'M' + m.key.slice(1) + '-' + m.moves;
  const find = (ref) => {
    const id = decodeURIComponent(ref);
    const m = messages.get(id) || [...messages.values()].find((x) => shortId(x) === id);
    return m && m.parentFolderId !== PURGED ? m : refuse(404, 'ErrorItemNotFound', 'Nachricht nicht gefunden.');
  };
  const show = (m, o = {}) => {
    const { select, immutable, text, expand } = o;
    const full = {
      id: immutable ? m.key : shortId(m),
      changeKey: m.changeKey,
      parentFolderId: m.parentFolderId,
      conversationId: m.conversationId,
      internetMessageId: m.internetMessageId,
      receivedDateTime: m.receivedDateTime,
      sentDateTime: m.sentDateTime,
      subject: m.subject,
      from: m.from,
      sender: m.from,
      toRecipients: m.toRecipients,
      ccRecipients: m.ccRecipients,
      bccRecipients: m.bccRecipients,
      replyTo: m.replyTo,
      isRead: m.isRead,
      isDraft: m.isDraft,
      flag: m.flag,
      importance: m.importance,
      categories: m.categories,
      inferenceClassification: m.inferenceClassification,
      hasAttachments: m.attachments.some((a) => !a.isInline),
      bodyPreview: strip(m.body.content).slice(0, 255),
      body: text ? { contentType: 'text', content: strip(m.body.content) } : m.body,
      internetMessageHeaders: m.internetMessageHeaders,
      webLink: 'https://outlook.office365.com/owa/?ItemID=' + m.key + '&exvsurl=1&viewmodel=ReadMessageItem',
    };
    for (const k of select || []) if (!(k in full)) refuse(400, 'RequestBroker--ParseUri', 'Unbekanntes Feld: ' + k);
    const out = select ? Object.fromEntries(['id', ...select].map((k) => [k, full[k]])) : full;
    if (!select) delete out.internetMessageHeaders;
    if (expand === 'attachments') out.attachments = m.attachments.map(showAttachment);
    // The kind stands in every answer, the fields of an invitation only in those that ask for no selection.
    if (m.meeting) Object.assign(out, { '@odata.type': '#microsoft.graph.' + m.meeting.kind }, !select && areas.meeting(m, o));
    if (expand === 'event') out.event = areas.eventOf(m, o);
    return structuredClone(out);
  };
  const showAttachment = ({ contentBytes, ...a }) => ({ '@odata.type': '#microsoft.graph.fileAttachment', ...a });
  const addMessage = (data, place = 'inbox') => {
    const key = next('I');
    const at = data.receivedDateTime || iso(now());
    const m = {
      key,
      moves: 0,
      subject: '',
      from: recipient(user.mail, user.displayName),
      toRecipients: [recipient(user.mail, user.displayName)],
      ccRecipients: [],
      bccRecipients: [],
      replyTo: [],
      isRead: false,
      isDraft: false,
      flag: { flagStatus: 'notFlagged' },
      importance: 'normal',
      categories: [],
      inferenceClassification: 'focused',
      body: { contentType: 'html', content: '' },
      internetMessageHeaders: [],
      conversationId: next('C'),
      internetMessageId: '<' + key + '@probe.example>',
      sentDateTime: at,
      ...structuredClone(data),
      receivedDateTime: at,
      parentFolderId: folder(place).id,
      attachments: (data.attachments || []).map((a) => ({
        id: next('A'),
        contentType: 'application/octet-stream',
        isInline: false,
        contentId: null,
        size: a.contentBytes ? bytesOf(a.contentBytes).length : 0,
        ...a,
      })),
    };
    if (place === 'inbox' && !m.isDraft) {
      for (const r of rules.values()) {
        if (!r.isEnabled) continue;
        const c = r.conditions;
        if (c.fromAddresses && !c.fromAddresses.some((p) => p.emailAddress.address.toLowerCase() === m.from?.emailAddress?.address?.toLowerCase())) continue;
        if (c.subjectContains && !c.subjectContains.some((s) => m.subject.toLowerCase().includes(s.toLowerCase()))) continue;
        if (r.actions.markAsRead) m.isRead = true;
        if (folders.has(r.actions.moveToFolder)) m.parentFolderId = r.actions.moveToFolder;
        if (r.actions.stopProcessingRules) break;
      }
    }
    messages.set(key, m);
    changed(m, m.parentFolderId, 'full');
    return m;
  };
  const move = (m, target) => {
    if (m.parentFolderId === target) return m;
    changed(m, m.parentFolderId, 'full');
    m.parentFolderId = target;
    m.moves++;
    changed(m, target, 'full');
    return m;
  };
  const patch = (m, data) => {
    const keys = Object.keys(data).filter((k) => !k.startsWith('@odata'));
    for (const k of keys) {
      if (!PATCHABLE.includes(k)) refuse(400, 'RequestBodyRead', 'Feld nicht änderbar: ' + k);
      if (DRAFT_ONLY.includes(k) && !m.isDraft) refuse(400, 'ErrorInvalidPropertySet', 'Nur bei Entwürfen änderbar: ' + k);
    }
    if (data.flag && !['notFlagged', 'complete', 'flagged'].includes(data.flag.flagStatus))
      refuse(400, 'ErrorInvalidPropertySet', 'Unbekanntes Kennzeichen.');
    if (data.flag?.dueDateTime && !data.flag.startDateTime)
      refuse(400, 'ErrorInvalidPropertySet', 'Fälligkeit nur zusammen mit Beginn.');
    Object.assign(m, structuredClone(data));
    changed(m, m.parentFolderId, keys.length === 1 && keys[0] === 'isRead' ? 'read' : 'full');
    return m;
  };
  const send = (m) => {
    if (!m.isDraft) refuse(400, 'ErrorInvalidOperation', 'Nur Entwürfe lassen sich senden.');
    const all = [...m.toRecipients, ...m.ccRecipients, ...m.bccRecipients];
    if (!all.length) refuse(400, 'ErrorInvalidRecipients', 'Kein Empfänger.');
    if (all.some((r) => !/^[^\s@]+@[^\s@]+$/.test(r.emailAddress?.address || '')))
      refuse(400, 'ErrorInvalidRecipients', 'Ungültige Adresse.');
    outbound.push(structuredClone(m));
    m.isDraft = false;
    m.isRead = true;
    m.receivedDateTime = m.sentDateTime = iso(now());
    // 202 means accepted. The copy in Sent Items may appear later.
    move(m, folder('outbox').id);
    const settle = () => move(m, folder('sentitems').id);
    if (sentDelay) setTimeout(settle, sentDelay);
    else settle();
  };
  const reply = (m, kind, data) => {
    if (data.comment !== undefined && data.message?.body) refuse(400, 'ErrorInvalidRequest', 'comment und body schließen sich aus.');
    const back = m.replyTo.length ? m.replyTo : [m.from];
    const mine = (r) => r.emailAddress.address.toLowerCase() === user.mail.toLowerCase();
    const to = kind === 'createForward' ? [] : kind === 'createReply' ? back : [...back, ...m.toRecipients.filter((r) => !mine(r))];
    const prefix = kind === 'createForward' ? 'WG: ' : 'AW: ';
    const draft = addMessage(
      {
        isDraft: true,
        isRead: true,
        subject: /^(aw|re|wg|fw|fwd):/i.test(m.subject) ? m.subject : prefix + m.subject,
        toRecipients: to,
        ccRecipients: kind === 'createReplyAll' ? m.ccRecipients.filter((r) => !mine(r)) : [],
        conversationId: m.conversationId,
        body: { contentType: 'html', content: '<hr>' + m.body.content },
        internetMessageHeaders: [{ name: 'In-Reply-To', value: m.internetMessageId }],
        attachments: kind === 'createForward' ? m.attachments.map(({ id, ...a }) => a) : [],
      },
      'drafts',
    );
    if (data.message) patch(draft, data.message);
    return draft;
  };

  const page = (items, base, size, offset, last) => {
    const slice = items.slice(offset, offset + size);
    const more = offset + size < items.length;
    return { value: slice, ...(more ? { '@odata.nextLink': base(offset + size) } : last || {}) };
  };
  const token = (data) => btoa(JSON.stringify(data)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  const untoken = (s) => {
    try {
      return JSON.parse(atob(s.replace(/-/g, '+').replace(/_/g, '/')));
    } catch {
      return refuse(400, 'syncStateInvalid', 'Ungültiger Abgleichstand.');
    }
  };
  const delta = (f, q, o) => {
    const base = ROOT + '/me/mailFolders/' + f.id + '/messages/delta?';
    let s;
    if (q.has('$deltatoken')) {
      s = untoken(q.get('$deltatoken'));
      if (s.seq < oldestDelta)
        refuse(410, 'syncStateNotFound', 'Der Abgleichstand ist abgelaufen.', { Location: base + '$deltatoken=' });
      s = { ...s, from: s.seq, to: sequence, offset: 0 };
    } else if (q.has('$skiptoken')) s = untoken(q.get('$skiptoken'));
    else {
      const filter = q.get('$filter');
      const since = filter && /^receivedDateTime (ge|gt) (\S+)$/.exec(filter);
      if (filter && !since) refuse(400, 'ErrorInvalidUrlQueryFilter', 'Dieser Filter geht im Deltaabgleich nicht.');
      const order = q.get('$orderby');
      if (order && order !== 'receivedDateTime desc') refuse(400, 'ErrorInvalidUrlQuery', 'Diese Sortierung geht hier nicht.');
      for (const k of q.keys())
        if (!['$select', '$top', '$filter', '$orderby', '$expand', 'changeType'].includes(k))
          refuse(400, 'ErrorInvalidUrlQuery', 'Nicht unterstützt: ' + k);
      s = { select: q.get('$select')?.split(','), since: since?.[2] || '', from: -1, to: sequence, offset: 0 };
    }
    const size = o.pageSize || 10;
    let items;
    if (s.from < 0)
      items = inFolder(f.id)
        .filter((m) => !s.since || m.receivedDateTime >= s.since)
        .sort((a, b) => b.receivedDateTime.localeCompare(a.receivedDateTime))
        .slice(0, s.since ? 5000 : undefined)
        .map((m) => show(m, { ...o, select: s.select }));
    else {
      const latest = new Map();
      for (const c of changes)
        if (c.folderId === f.id && c.seq > s.from && c.seq <= s.to)
          latest.set(c.id, latest.get(c.id) === 'full' ? 'full' : c.kind);
      items = [...latest].flatMap(([id, kind]) => {
        const m = messages.get(id);
        const ref = o.immutable ? id : shortId(m);
        if (m.parentFolderId !== f.id) return [{ id: ref, '@removed': { reason: 'deleted' } }];
        // Read state events ignore the filter and carry nothing but the flag.
        if (kind === 'read') return [{ id: ref, isRead: m.isRead }];
        return s.since && m.receivedDateTime < s.since ? [] : [show(m, { ...o, select: s.select })];
      });
    }
    const { select, since, from, to } = s;
    return page(items, (offset) => base + '$skiptoken=' + token({ select, since, from, to, offset }), size, s.offset, {
      '@odata.deltaLink': base + '$deltatoken=' + token({ select, since, seq: to }),
    });
  };
  const list = (source, q, o, path) => {
    let items = source;
    const search = q.get('$search');
    if (search !== null) {
      if (!/^".*"$/s.test(search)) refuse(400, 'BadRequest', '$search braucht Anführungszeichen.');
      if (q.has('$orderby') || q.has('$filter')) refuse(400, 'SearchWithOrderBy', '$search verträgt sich nicht mit Filter oder Sortierung.');
      const words = search.slice(1, -1).toLowerCase().split(/\s+/).filter(Boolean);
      items = items
        .filter((m) => {
          const hay = [m.subject, m.from.emailAddress.name, m.from.emailAddress.address, strip(m.body.content)].join(' ').toLowerCase();
          return words.every((w) => hay.includes(w.replace(/^\w+:/, '')));
        })
        .slice(0, 1000);
    }
    const filter = q.get('$filter');
    if (filter) {
      const range = /^receivedDateTime (lt|le|ge|gt) (\S+)$/.exec(filter);
      if (!range) refuse(400, 'ErrorInvalidUrlQueryFilter', 'Filter nicht nachgebaut: ' + filter);
      const [, op, edge] = range;
      items = items.filter((m) => {
        const c = m.receivedDateTime.localeCompare(edge);
        return op === 'lt' ? c < 0 : op === 'le' ? c <= 0 : op === 'ge' ? c >= 0 : c > 0;
      });
    }
    items = [...items].sort((a, b) => b.receivedDateTime.localeCompare(a.receivedDateTime));
    const top = Math.min(Number(q.get('$top')) || 10, 1000);
    const skip = Number(q.get('$skip')) || 0;
    const select = q.get('$select')?.split(',');
    const base = (offset) => {
      const p = new URLSearchParams(q);
      p.set('$skip', offset);
      return ROOT + path + '?' + p;
    };
    return page(items.map((m) => show(m, { ...o, select })), base, top, skip);
  };

  const mime = (m) => {
    const addr = (r) => r.map((x) => x.emailAddress.address).join(', ');
    return [
      'From: ' + addr([m.from]),
      'To: ' + addr(m.toRecipients),
      'Subject: =?UTF-8?B?' + btoa(String.fromCharCode(...new TextEncoder().encode(m.subject))) + '?=',
      'Date: ' + new Date(m.receivedDateTime).toUTCString(),
      'Message-ID: ' + m.internetMessageId,
      'MIME-Version: 1.0',
      'Content-Type: text/html; charset=utf-8',
      '',
      m.body.content,
    ].join('\r\n');
  };
  const json = (status, data, headers = {}) => ({ status, headers: { 'content-type': 'application/json', ...headers }, body: data });

  async function route(method, path, q, data, o) {
    let hit;
    const is = (verb, pattern) => method === verb && (hit = pattern.exec(path));
    if (is('GET', /^\/me$/)) return json(200, user);
    if (/^\/me\/(mailboxSettings|mailFolders\/inbox\/messageRules)/i.test(path)) {
      if (!rights.includes('MailboxSettings.ReadWrite')) refuse(403, 'ErrorAccessDenied', 'Postfacheinstellungen gesperrt.');
      if (is('GET', /^\/me\/mailboxSettings\/automaticRepliesSetting$/i)) return json(200, replies);
      if (is('PATCH', /^\/me\/mailboxSettings$/i)) {
        replies = { ...replies, ...data.automaticRepliesSetting };
        return json(200, { automaticRepliesSetting: replies });
      }
      if (is('GET', /^\/me\/mailFolders\/inbox\/messageRules$/i)) return json(200, { value: [...rules.values()] });
      if (is('POST', /^\/me\/mailFolders\/inbox\/messageRules$/i)) {
        if (data.actions.moveToFolder) folder(data.actions.moveToFolder);
        const id = next('R');
        rules.set(id, { ...data, id });
        return json(201, rules.get(id));
      }
      if ((hit = /^\/me\/mailFolders\/inbox\/messageRules\/([^/]+)$/i.exec(path))) {
        const id = decodeURIComponent(hit[1]);
        if (!rules.has(id)) refuse(404, 'ErrorItemNotFound', 'Diese Regel gibt es nicht mehr.');
        if (method === 'PATCH') return json(200, Object.assign(rules.get(id), data));
        if (method === 'DELETE') {
          rules.delete(id);
          return { status: 204, headers: {}, body: null };
        }
      }
    }
    if (is('GET', /^\/me\/mailFolders\/delta$/i)) {
      const all = [...folders.values()].map(showFolder);
      const offset = Number(q.get('$skiptoken')) || 0;
      return json(
        200,
        page(all, (n) => ROOT + '/me/mailFolders/delta?$skiptoken=' + n, o.pageSize || 10, offset, {
          '@odata.deltaLink': ROOT + '/me/mailFolders/delta?$deltatoken=' + sequence,
        }),
      );
    }
    if (is('POST', /^\/me\/mailFolders(?:\/([^/]+)\/childFolders)?$/i)) {
      const parent = hit[1] ? folder(hit[1]).id : 'root';
      const name = String(data.displayName || '').trim();
      if (!name) refuse(400, 'ErrorInvalidRequest', 'Name fehlt.');
      if ([...folders.values()].some((f) => f.parentFolderId === parent && f.displayName.toLowerCase() === name.toLowerCase()))
        refuse(409, 'ErrorFolderExists', 'Diesen Ordner gibt es schon.');
      return json(201, showFolder(folders.get(addFolder(name, parent))));
    }
    if (is('GET', /^\/me\/mailFolders\/([^/]+)$/i)) return json(200, showFolder(folder(hit[1])));
    if (is('PATCH', /^\/me\/mailFolders\/([^/]+)$/i)) {
      const f = folder(hit[1]);
      if (f.wellKnown) refuse(400, 'ErrorInvalidOperation', 'Standardordner behalten ihren Namen.');
      f.displayName = data.displayName;
      return json(200, showFolder(f));
    }
    if (is('POST', /^\/me\/mailFolders\/([^/]+)\/move$/i)) {
      const f = folder(hit[1]);
      if (f.wellKnown) refuse(400, 'ErrorMoveDistinguishedFolder', 'Standardordner lassen sich nicht verschieben.');
      f.parentFolderId = data.destinationId === 'msgfolderroot' ? 'root' : folder(data.destinationId).id;
      return json(201, showFolder(f));
    }
    if (is('DELETE', /^\/me\/mailFolders\/([^/]+)$/i)) {
      const f = folder(hit[1]);
      if (f.wellKnown) refuse(400, 'ErrorDeleteDistinguishedFolder', 'Standardordner lassen sich nicht löschen.');
      const drop = (id) => {
        for (const x of [...folders.values()].filter((x) => x.parentFolderId === id)) drop(x.id);
        for (const m of inFolder(id)) move(m, PURGED);
        folders.delete(id);
      };
      drop(f.id);
      return { status: 204, headers: {}, body: null };
    }
    if (is('GET', /^\/me\/mailFolders\/([^/]+)\/messages\/delta$/i)) return json(200, delta(folder(hit[1]), q, o));
    if (is('GET', /^\/me\/mailFolders\/([^/]+)\/messages$/i)) return json(200, list(inFolder(folder(hit[1]).id), q, o, path));
    if (is('GET', /^\/me\/messages$/i))
      return json(200, list([...messages.values()].filter((m) => m.parentFolderId !== PURGED), q, o, path));
    if (is('POST', /^\/me\/messages$/i)) {
      const { attachments, ...rest } = data;
      const m = addMessage({ isDraft: true, isRead: true, toRecipients: [], attachments }, 'drafts');
      patch(m, rest);
      return json(201, show(m, o));
    }
    if (is('GET', /^\/me\/messages\/([^/]+)$/i))
      return json(200, show(find(hit[1]), { ...o, select: q.get('$select')?.split(','), expand: { attachments: 'attachments', 'microsoft.graph.eventMessage/event': 'event' }[(q.get('$expand') || '').replace(/\(.*/, '')] }));
    if (is('GET', /^\/me\/messages\/([^/]+)\/\$value$/i))
      return { status: 200, headers: { 'content-type': 'text/plain' }, body: mime(find(hit[1])) };
    if (is('PATCH', /^\/me\/messages\/([^/]+)$/i)) return json(200, show(patch(find(hit[1]), data), o));
    if (is('DELETE', /^\/me\/messages\/([^/]+)$/i)) {
      const m = find(hit[1]);
      move(m, m.parentFolderId === folder('deleteditems').id || m.isDraft ? PURGED : folder('deleteditems').id);
      return { status: 204, headers: {}, body: null };
    }
    if (is('POST', /^\/me\/messages\/([^/]+)\/(move|permanentDelete|send|createReply|createReplyAll|createForward)$/i)) {
      const m = find(hit[1]);
      const verb = hit[2];
      if (verb === 'move') return json(201, show(move(m, folder(data.destinationId || '').id), o));
      if (verb === 'permanentDelete') {
        move(m, PURGED);
        return { status: 204, headers: {}, body: null };
      }
      if (verb === 'send') {
        send(m);
        return { status: 202, headers: {}, body: null };
      }
      return json(201, show(reply(m, verb, data || {}), o));
    }
    if (is('GET', /^\/me\/messages\/([^/]+)\/attachments$/i)) return json(200, { value: find(hit[1]).attachments.map(showAttachment) });
    if (is('POST', /^\/me\/messages\/([^/]+)\/attachments$/i)) {
      const m = find(hit[1]);
      if (data['@odata.type'] !== '#microsoft.graph.fileAttachment') refuse(400, 'ErrorInvalidRequest', '@odata.type fehlt.');
      const size = bytesOf(data.contentBytes || '').length;
      if (size >= DIRECT_LIMIT) refuse(413, 'ErrorAttachmentSizeLimitExceeded', 'Ab 3 MB braucht es eine uploadSession.');
      const { '@odata.type': type, ...rest } = data;
      const a = { id: next('A'), contentType: 'application/octet-stream', isInline: false, contentId: null, ...rest, size };
      m.attachments.push(a);
      changed(m, m.parentFolderId, 'full');
      return json(201, showAttachment(a));
    }
    if (is('DELETE', /^\/me\/messages\/([^/]+)\/attachments\/([^/]+)$/i)) {
      const m = find(hit[1]);
      const at = m.attachments.findIndex((a) => a.id === decodeURIComponent(hit[2]));
      if (at < 0) refuse(404, 'ErrorItemNotFound', 'Anhang nicht gefunden.');
      m.attachments.splice(at, 1);
      changed(m, m.parentFolderId, 'full');
      return { status: 204, headers: {}, body: null };
    }
    if (is('POST', /^\/me\/messages\/([^/]+)\/attachments\/createUploadSession$/i)) {
      const item = data.AttachmentItem || {};
      if (!(item.size >= DIRECT_LIMIT)) refuse(400, 'ErrorAttachmentSizeShouldNotBeLessThanMinimumSize', 'Unter 3 MB direkt hochladen.');
      if (item.size > 150 * 1024 * 1024) refuse(413, 'ErrorAttachmentSizeLimitExceeded', 'Über 150 MB.');
      const id = next('U');
      uploads.set(id, { message: find(hit[1]), item, bytes: new Uint8Array(item.size), at: 0 });
      return json(201, { uploadUrl: UPLOAD + id, nextExpectedRanges: ['0-'], expirationDateTime: iso(now() + 36e5) });
    }
    if (is('GET', /^\/me\/messages\/([^/]+)\/attachments\/([^/]+?)(\/\$value)?$/i)) {
      const a = find(hit[1]).attachments.find((x) => x.id === decodeURIComponent(hit[2]));
      if (!a) refuse(404, 'ErrorItemNotFound', 'Anhang nicht gefunden.');
      return hit[3]
        ? { status: 200, headers: { 'content-type': a.contentType }, body: bytesOf(a.contentBytes) }
        : json(200, { ...showAttachment(a), contentBytes: a.contentBytes });
    }
    return (await areas.route(method, path, q, data, o)) || refuse(501, 'NotImplemented', 'Im Nachbau nicht vorhanden: ' + method + ' ' + path);
  }
  const areas = createAreas({ HELP, now, user, refuse, json, page, token, untoken, strip, bytesOf, rights: new Set(rights), assume });

  function upload(method, id, headers, body) {
    const u = uploads.get(id) || refuse(404, 'ErrorItemNotFound', 'Unbekannte Übertragung.');
    if (headers.authorization) refuse(401, 'InvalidAudience', 'Hier darf kein Authorization mitkommen.');
    const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(headers['content-range'] || '');
    if (method !== 'PUT' || !range) refuse(400, 'ErrorInvalidRequest', 'Content-Range fehlt.');
    const [start, end, total] = range.slice(1).map(Number);
    if (start !== u.at || total !== u.item.size || end - start + 1 !== body.length) refuse(416, 'ErrorInvalidRange', 'Falscher Bereich.');
    if (body.length > 4 * 1024 * 1024) refuse(413, 'ErrorInvalidRange', 'Stück über 4 MB.');
    u.bytes.set(body, start);
    u.at = end + 1;
    if (u.at < total) return json(200, { nextExpectedRanges: [u.at + '-'] });
    let text = '';
    for (let i = 0; i < u.bytes.length; i += 32768) text += String.fromCharCode(...u.bytes.subarray(i, i + 32768));
    u.message.attachments.push({
      id: next('A'),
      name: u.item.name,
      contentType: u.item.contentType || 'application/octet-stream',
      isInline: !!u.item.isInline,
      contentId: u.item.contentId || null,
      size: total,
      contentBytes: btoa(text),
    });
    changed(u.message, u.message.parentFolderId, 'full');
    uploads.delete(id);
    return { status: 201, headers: { location: UPLOAD + 'fertig' }, body: null };
  }

  async function handle({ method = 'GET', url, headers = {}, body = null }) {
    headers = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
    if (HELP) log.push({ method, url, headers, body });
    const planned = !HELP ? -1 : failures.findIndex((f) => (!f.match || f.match.test(method + ' ' + url)) && !f.after--);
    // OneNote counts for itself, five at a time.
    const side = /\/me\/onenote\//.test(url) ? 'onenote' : 'mail';
    running[side]++;
    try {
      if (HELP && planned >= 0) {
        const f = failures[planned];
        f.after = 0;
        if (--f.times <= 0) failures.splice(planned, 1);
        if (f.offline) throw new TypeError('Failed to fetch');
        if (f.lost) await dispatch(method, url, headers, body);
        if (f.lost) throw new TypeError('Failed to fetch');
        refuse(f.status, f.code || 'Probe', 'Geplanter Fehler', f.headers);
      }
      if (running.mail > 4) refuse(429, 'ApplicationThrottled', 'Mehr als vier Anfragen gleichzeitig.', { 'Retry-After': '1' });
      if (running.onenote > 5) refuse(429, '20166', 'Too many requests.');
      return await dispatch(method, url, headers, body);
    } catch (e) {
      if (!(e instanceof Refusal)) throw e;
      return json(e.status, { error: { code: e.code, message: e.message } }, e.headers);
    } finally {
      running[side]--;
    }
  }
  async function dispatch(method, url, headers, body) {
    await null;
    if (url.startsWith(UPLOAD)) return upload(method, url.slice(UPLOAD.length), headers, body);
    if (!url.startsWith(ROOT + '/')) refuse(404, 'BadHost', 'Fremde Adresse.');
    const bearer = /^Bearer (.+)$/.exec(headers.authorization || '');
    if (!bearer || !tokens(bearer[1])) refuse(401, 'InvalidAuthenticationToken', 'Token fehlt oder ist abgelaufen.');
    const u = new URL(url);
    const path = u.pathname.slice('/v1.0'.length);
    const wishes = (headers) => {
      const prefer = headers.prefer || '';
      return {
        headers,
        immutable: /IdType="ImmutableId"/.test(prefer),
        text: /outlook\.body-content-type="text"/.test(prefer),
        pageSize: Number(/odata\.maxpagesize=(\d+)/.exec(prefer)?.[1]) || 0,
        zone: /outlook\.timezone="([^"]+)"/.exec(prefer)?.[1] || '',
      };
    };
    const o = wishes(headers);
    if (typeof body === 'string' && body && !/^application\/json/.test(headers['content-type'] || ''))
      refuse(415, 'UnsupportedMediaType', 'Content-Type application/json fehlt.');
    const data = typeof body === 'string' && body ? JSON.parse(body) : {};
    if (path === '/$batch') {
      const list = data.requests || [];
      if (!list.length || list.length > 20) refuse(400, 'BadRequest', 'Ein Paket fasst 1 bis 20 Anfragen.');
      const responses = [];
      for (const r of list) {
        const inner = Object.fromEntries(Object.entries(r.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
        if (r.body && !inner['content-type']) refuse(400, 'BadRequest', 'Im Paket fehlt Content-Type.');
        const failure = !HELP ? -1 : failures.findIndex((f) => f.inner?.test(r.method + ' ' + r.url));
        try {
          if (HELP && failure >= 0) {
            const f = failures[failure];
            if (--f.times <= 0) failures.splice(failure, 1);
            refuse(f.status, f.code || 'Probe', 'Geplanter Fehler', f.headers);
          }
          const x = new URL(ROOT + r.url);
          const io = wishes(inner);
          const a = await route(r.method, x.pathname.slice('/v1.0'.length), x.searchParams, r.body || {}, io);
          responses.push({ id: r.id, status: a.status, headers: a.headers, body: a.body });
        } catch (e) {
          if (!(e instanceof Refusal)) throw e;
          responses.push({ id: r.id, status: e.status, headers: e.headers, body: { error: { code: e.code, message: e.message } } });
        }
      }
      return json(200, { responses: responses.reverse() });
    }
    return route(method, path, u.searchParams, data, o);
  }

  return {
    handle,
    user,
    folder: (ref) => folder(ref),
    addFolder,
    deliver: addMessage,
    message: (key) => messages.get(key),
    all: () => [...messages.values()],
    patch,
    move: (m, ref) => move(m, folder(ref).id),
    purge: (m) => move(m, PURGED),
    outbound,
    ...areas.help,
    ...(HELP && {
      log,
      expireDelta: () => (oldestDelta = ++sequence),
      // { status, times, after, match, inner, headers, offline, lost }
      fail: (f) => failures.push({ times: 1, after: 0, ...(f.inner ? { match: /^$/ } : {}), ...f }),
    }),
  };
}

// Lets the application talk to the trial mailbox through the same fetch it uses for Microsoft.
export const probeFetch = (graph) => async (url, init = {}) => {
  const headers = Object.fromEntries(new Headers(init.headers));
  const body = init.body instanceof Blob ? new Uint8Array(await init.body.arrayBuffer()) : init.body;
  const a = await graph.handle({ method: init.method || 'GET', url: String(url), headers, body });
  const plain = a.body === null || typeof a.body === 'string' || a.body instanceof Uint8Array;
  return new Response(plain ? a.body : JSON.stringify(a.body), { status: a.status, headers: a.headers });
};
