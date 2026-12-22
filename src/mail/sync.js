// Keeps one Microsoft mailbox and the local copy in step.
// Order of a run: own changes up, outbox, folder list, then the changes of each folder down.
import { ROLES, keyOf, uid } from '../core/model.js';
import { GraphError } from './graph.js';

export const FIELDS =
  'subject,from,toRecipients,ccRecipients,receivedDateTime,isRead,isDraft,flag,importance,categories,hasAttachments,conversationId,internetMessageId,bodyPreview,parentFolderId';
const FLAGS = { notFlagged: '', flagged: 'flagged', complete: 'complete' };
const ALWAYS = ['inbox', 'drafts', 'sentitems'];
const person = (r) => ({ name: r?.emailAddress?.name || '', address: r?.emailAddress?.address || '' });

export function fromGraph(account, m, folder = m.parentFolderId) {
  return {
    key: keyOf(account, m.id),
    account,
    id: m.id,
    folder,
    conversation: m.conversationId || m.id,
    mid: m.internetMessageId || '',
    at: Date.parse(m.receivedDateTime) || 0,
    subject: m.subject || '',
    from: person(m.from),
    to: (m.toRecipients || []).map(person),
    cc: (m.ccRecipients || []).map(person),
    read: !!m.isRead,
    draft: !!m.isDraft,
    flag: FLAGS[m.flag?.flagStatus] ?? '',
    importance: m.importance || 'normal',
    categories: m.categories || [],
    files: !!m.hasAttachments,
    preview: (m.bodyPreview || '').replace(/\s+/g, ' ').trim(),
  };
}

export function createSync({ model, account, client, now = () => Date.now(), notify = () => {} }) {
  const id = account.key;
  const days = () => model.setting('days', 90);
  const ops = () =>
    model
      .all('ops')
      .filter((o) => o.account === id)
      .sort((a, b) => a.at - b.at || a.order - b.order);
  const pending = () => {
    const map = new Map();
    for (const o of ops()) map.set(o.message, { ...map.get(o.message), ...(o.kind === 'patch' ? o.local : { folder: true }) });
    return map;
  };
  const refreshAccount = (data) => model.commit({ accounts: { put: [{ ...model.get('accounts', id), ...data }] } });

  // ---- up ----
  const request = (o) => {
    const path = '/me/messages/' + encodeURIComponent(o.message);
    if (o.kind === 'patch') return { method: 'PATCH', path, body: o.data };
    if (o.kind === 'move') return { method: 'POST', path: path + '/move', body: { destinationId: o.folder } };
    return { method: 'POST', path: path + '/permanentDelete' };
  };
  async function push() {
    for (;;) {
      // One request per message and package, because Graph runs the parts of a package in any order.
      const part = [];
      const busy = new Set();
      for (const o of ops()) {
        if (busy.has(o.message)) continue;
        busy.add(o.message);
        part.push(o);
        if (part.length === 20) break;
      }
      if (!part.length) return;
      const answers = await client.batch(part.map(request));
      const done = [];
      const rejected = [];
      let stop = null;
      answers.forEach(({ error }, i) => {
        if (!error || error.kind === 'gone') done.push(part[i].key);
        else if (['refused', 'right', 'large', 'stale'].includes(error.kind)) rejected.push({ op: part[i], error });
        else stop ||= error;
      });
      await model.commit({ ops: { del: [...done, ...rejected.map((r) => r.op.key)] } });
      for (const { op, error } of rejected) await restore(op, error);
      if (stop) throw stop;
    }
  }
  // The server said no: show its version again and say so.
  async function restore(op, error) {
    notify({ kind: 'rejected', text: error.message });
    try {
      const m = await client.call('GET', '/me/messages/' + encodeURIComponent(op.message) + '?$select=' + FIELDS);
      await model.commit({ messages: { put: [fromGraph(id, m)] } });
    } catch (e) {
      if (e.kind !== 'gone') throw e;
      await model.commit({ messages: { del: [keyOf(id, op.message)] } });
    }
  }

  // ---- folders ----
  async function folders() {
    let roles = model.get('accounts', id).roles;
    if (!roles) {
      const names = Object.keys(ROLES);
      const found = await client.batch(names.map((n) => ({ method: 'GET', path: '/me/mailFolders/' + n + '?$select=id' })));
      roles = {};
      found.forEach((r, i) => {
        if (r.body) roles[r.body.id] = names[i];
        else if (r.error.kind !== 'gone') throw r.error;
      });
      await refreshAccount({ roles });
    }
    const list = [];
    for await (const page of client.pages('/me/mailFolders/delta?$select=displayName,parentFolderId,unreadItemCount,totalItemCount,isHidden', {
      prefer: ['odata.maxpagesize=100'],
      background: true,
    }))
      list.push(...page.value.filter((f) => !f['@removed'] && !f.isHidden));
    const old = new Map(model.folders(id).map((f) => [f.id, f]));
    const put = list.map((f) => ({
      ...old.get(f.id),
      key: keyOf(id, f.id),
      account: id,
      id: f.id,
      name: f.displayName || 'Ohne Namen',
      parent: f.parentFolderId || '',
      role: roles[f.id] || '',
      unread: f.unreadItemCount || 0,
      total: f.totalItemCount || 0,
    }));
    const here = new Set(put.map((f) => f.id));
    const gone = [...old.values()].filter((f) => !here.has(f.id));
    const lost = new Set(gone.map((f) => f.id));
    const orphans = lost.size ? model.all('messages').filter((m) => m.account === id && lost.has(m.folder)).map((m) => m.key) : [];
    await model.commit({ folders: { put, del: gone.map((f) => f.key) }, ...(orphans.length ? { messages: { del: orphans }, bodies: { del: orphans } } : {}) });
  }

  // ---- down ----
  const first = (f, since) =>
    '/me/mailFolders/' + encodeURIComponent(f.id) + '/messages/delta?' + new URLSearchParams({
      $select: FIELDS,
      $filter: 'receivedDateTime ge ' + new Date(since).toISOString().replace(/\.\d+Z$/, 'Z'),
      $orderby: 'receivedDateTime desc',
    });
  async function folder(folderId, again = true) {
    const key = keyOf(id, folderId);
    let f = model.get('folders', key);
    if (!f) return;
    // A full read marks what it saw. What it did not see is dropped only once it reached the end.
    if (!f.sync?.link) f = { ...f, sync: { run: uid(), since: now() - days() * 864e5, link: null } };
    let link = f.sync.link || first(f, f.sync.since);
    try {
      while (link) {
        const page = await client.call('GET', link, { prefer: ['odata.maxpagesize=50'], background: true });
        const next = page['@odata.nextLink'];
        const end = page['@odata.deltaLink'];
        if (!next && !end) throw new GraphError('refused', 0, 'Abgleich ohne Fortsetzung');
        const current = model.get('folders', key);
        if (!current) return;
        const { run, since } = f.sync;
        const waiting = pending();
        const put = [];
        const del = [];
        const fresh = [];
        for (const x of page.value) {
          const old = model.get('messages', keyOf(id, x.id));
          if (x['@removed']) {
            // It only left this folder. If it already sits elsewhere, that is where it went.
            if (old && old.folder === folderId && !waiting.has(x.id)) del.push(old.key);
            continue;
          }
          const wait = waiting.get(x.id);
          if (x.receivedDateTime === undefined) {
            // Bare read marks also arrive for messages that were never loaded.
            if (old && x.isRead !== undefined && wait?.read === undefined) put.push({ ...old, read: x.isRead });
            continue;
          }
          const m = { ...fromGraph(id, x, folderId), ...(run ? { run } : old?.run ? { run: old.run } : {}) };
          if (wait) {
            for (const k of ['read', 'flag', 'categories']) if (wait[k] !== undefined && old) m[k] = old[k];
            if (wait.folder) {
              // Moved or deleted here, but the server does not know yet.
              if (!old) continue;
              m.folder = old.folder;
            }
          }
          if (!old && !run && !m.read && f.role === 'inbox') fresh.push(m);
          put.push(m);
        }
        const sync = { link: next || end, run: next ? run : undefined, since, done: f.sync.done || !!end };
        if (end && run)
          for (const m of model.all('messages'))
            if (m.account === id && m.folder === folderId && m.at >= since && m.run !== run && !waiting.has(m.id) && !put.some((x) => x.key === m.key))
              del.push(m.key);
        f = { ...current, sync };
        await model.commit({
          folders: { put: [f] },
          ...(put.length || del.length ? { messages: { put, del } } : {}),
          ...(del.length ? { bodies: { del } } : {}),
        });
        if (fresh.length) notify({ kind: 'new', messages: fresh });
        link = next;
      }
    } catch (e) {
      if (e.kind === 'gone') return;
      if (e.kind !== 'stale' || !again) throw e;
      await model.commit({ folders: { put: [{ ...model.get('folders', key), sync: null }] } });
      return folder(folderId, false);
    }
  }
  // Older than the window: an ordinary list, page by page, on request.
  async function older(folderId) {
    const mine = model.all('messages').filter((m) => m.account === id && m.folder === folderId);
    const edge = mine.reduce((t, m) => Math.min(t, m.at), now());
    const page = await client.call(
      'GET',
      '/me/mailFolders/' + encodeURIComponent(folderId) + '/messages?' + new URLSearchParams({
        $select: FIELDS,
        $filter: 'receivedDateTime le ' + new Date(edge).toISOString().replace(/\.\d+Z$/, 'Z'),
        $orderby: 'receivedDateTime desc',
        $top: '100',
      }),
    );
    const put = page.value.filter((x) => !model.get('messages', keyOf(id, x.id))).map((x) => fromGraph(id, x, folderId));
    if (put.length) await model.commit({ messages: { put } });
    return put.length;
  }
  // Hits are shown but not stored: a stored one would never hear about later changes in its folder.
  async function search(text) {
    const words = text.replace(/["\\]/g, ' ').trim();
    if (!words) return [];
    const page = await client.call('GET', '/me/messages?' + new URLSearchParams({ $search: '"' + words + '"', $select: FIELDS, $top: '100' }));
    return page.value.map((x) => fromGraph(id, x));
  }

  async function body(message) {
    const cached = await model.store.get('bodies', message.key);
    if (cached) return cached;
    const path = '/me/messages/' + encodeURIComponent(message.id);
    const m = await client.call('GET', path + '?$select=body,replyTo,bccRecipients,internetMessageHeaders');
    const html = m.body?.contentType?.toLowerCase() === 'html';
    const content = m.body?.content || '';
    let files = [];
    if (message.files || /\bcid:/i.test(content)) {
      const list = await client.call('GET', path + '/attachments?$select=id,name,contentType,size,isInline');
      files = list.value.map((a) => ({
        id: a.id,
        name: a.name || 'Anhang',
        type: a.contentType || 'application/octet-stream',
        size: a.size || 0,
        inline: !!a.isInline,
        kind: /itemAttachment/i.test(a['@odata.type']) ? 'item' : /referenceAttachment/i.test(a['@odata.type']) ? 'link' : 'file',
      }));
      if (/\bcid:/i.test(content))
        for (const a of files.filter((x) => x.kind === 'file' && x.size < 5e6 && (x.inline || /^image\//.test(x.type)))) {
          const full = await client.call('GET', path + '/attachments/' + encodeURIComponent(a.id));
          if (full.contentId) Object.assign(a, { cid: full.contentId.replace(/^<|>$/g, ''), data: full.contentBytes });
        }
    }
    const result = {
      key: message.key,
      ...(html ? { html: content } : { text: content }),
      replyTo: (m.replyTo || []).map(person),
      bcc: (m.bccRecipients || []).map(person),
      headers: (m.internetMessageHeaders || []).map((h) => [h.name.toLowerCase(), h.value]),
      files,
    };
    if (model.get('messages', message.key)) await model.commit({ bodies: { put: [result] } });
    return result;
  }
  const download = (message, file) =>
    client.call('GET', '/me/messages/' + encodeURIComponent(message.id) + '/attachments/' + encodeURIComponent(file.id) + '/$value', { raw: true, timeout: 300000 });
  const source = (message) => client.call('GET', '/me/messages/' + encodeURIComponent(message.id) + '/$value', { raw: true, timeout: 300000 });

  async function run({ open = [], quick = false, outbox = async () => {} } = {}) {
    await push();
    await outbox();
    if (!quick || !model.folders(id).length) await folders();
    const wanted = model.folders(id).filter((f) => (quick ? f.role === 'inbox' : ALWAYS.includes(f.role)) || open.includes(f.id));
    wanted.sort((a, b) => open.includes(b.id) - open.includes(a.id));
    for (const f of wanted) await folder(f.id);
    await refreshAccount({ syncedAt: now() });
  }

  return { run, push, folders, folder, older, search, body, download, source, client };
}
