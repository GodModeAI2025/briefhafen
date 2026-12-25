// Keeps one Microsoft mailbox and the local copy in step.
// Order of a run: own changes up, outbox, folder list, then the changes of each folder down.
import { ROLES, keyOf, uid } from '../core/model.js';
import { REMOVE } from '../core/store.js';
import { GraphError } from './graph.js';
import { clean } from './check.js';
import { words } from './outbox.js';
import { addDays, dayStart, fromGraph as moment, repeatText, windowsZone } from '../core/times.js';

export const FIELDS =
  'subject,from,toRecipients,ccRecipients,receivedDateTime,isRead,isDraft,flag,importance,categories,hasAttachments,conversationId,internetMessageId,bodyPreview,parentFolderId';
const FLAGS = { notFlagged: '', flagged: 'flagged', complete: 'complete' };
const ALWAYS = ['inbox', 'drafts', 'sentitems'];
const person = (r) => ({ name: clean(r?.emailAddress?.name), address: clean(r?.emailAddress?.address) });
// An invitation, an answer to one, or a word about it such as that it was called off. Only this sign comes with every list.
const MEETINGS = { eventMessageRequest: 'request', eventMessageResponse: 'response', eventMessage: 'notice' };
const meetingOf = (m) => MEETINGS[/^#microsoft\.graph\.(\w+)$/.exec(m['@odata.type'] || '')?.[1]];
// Microsoft spells one of them in two ways.
const SAYS = { meetingRequest: 'request', meetingCancelled: 'cancelled', meetingAccepted: 'accepted', meetingTenativelyAccepted: 'tentative', meetingTentativelyAccepted: 'tentative', meetingDeclined: 'declined' };
// What stands on the card above such a mail. Everything may be missing, empty times come as the year 1 or 4501.
function inviteOf(m) {
  const day = (x) => (/^(0001|4501)-/.test(x?.dateTime || '') ? '' : x?.dateTime?.slice(0, 10) || '');
  const [first, end] = [day(m.startDateTime), day(m.endDateTime)];
  // Whether this field comes along, the page about invitations leaves open. From midnight to midnight means the same.
  const midnight = (x) => /T00:00:00/.test(x?.dateTime || '');
  const allDay = !!(first && end) && (m.isAllDay ?? (first !== end && midnight(m.startDateTime) && midnight(m.endDateTime)));
  const last = allDay ? [first, addDays(end, -1)].sort().at(-1) : '';
  return {
    says: SAYS[m.meetingMessageType] || '',
    start: !first ? null : allDay ? dayStart(first) : moment(m.startDateTime),
    end: !end ? null : allDay ? dayStart(addDays(last, 1)) : moment(m.endDateTime),
    allDay,
    first: allDay ? first : '',
    last,
    place: clean(m.location?.displayName),
    repeat: repeatText(m.recurrence),
    outdated: !!m.isOutOfDate,
    delegated: !!m.isDelegated,
    ask: m.responseRequested !== false,
    organizer: person(m.from),
  };
}

export function fromGraph(account, m, folder = m.parentFolderId) {
  return {
    key: keyOf(account, m.id),
    account,
    id: m.id,
    folder,
    conversation: m.conversationId || m.id,
    mid: m.internetMessageId || '',
    at: Date.parse(m.receivedDateTime) || 0,
    subject: clean(m.subject),
    from: person(m.from),
    to: (m.toRecipients || []).map(person),
    cc: (m.ccRecipients || []).map(person),
    read: !!m.isRead,
    draft: !!m.isDraft,
    flag: FLAGS[m.flag?.flagStatus] ?? '',
    importance: m.importance || 'normal',
    categories: m.categories || [],
    files: !!m.hasAttachments,
    preview: clean(m.bodyPreview).replace(/\s+/g, ' '),
    ...(meetingOf(m) && { meeting: meetingOf(m) }),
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
  // The areas are switched in the same record, maybe in another tab at this moment.
  const refreshAccount = (data) => model.change('accounts', id, (a) => a && { ...a, ...data });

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
        // One of these per package: looking at a second one may take a minute, and by then the first look is stale.
        if (o.unsent && part.some((x) => x.unsent)) continue;
        part.push(o);
        if (part.length === 20) break;
      }
      // The copy of a mail that may have gone out after all, or on which somebody writes elsewhere. Cleared away is only a draft as this program left it.
      for (const o of part.filter((o) => o.unsent)) {
        const m = await client.call('GET', '/me/messages/' + encodeURIComponent(o.message) + '?$select=isDraft,changeKey').catch((e) => { if (e.kind !== 'gone') throw e; });
        if (m?.isDraft && m.changeKey === o.seen) continue;
        part.splice(part.indexOf(o), 1);
        await model.commit({ ops: { del: [o.key] } });
      }
      if (!part.length && ops().length) continue;
      if (!part.length) return;
      // The same when the package itself had to wait. The next run looks again.
      const again = () => {
        if (part.some((o) => o.unsent)) throw new GraphError('busy');
      };
      const answers = await client.batch(part.map(request), { again });
      const done = [];
      const rejected = [];
      let stop = null;
      answers.forEach(({ error }, i) => {
        // Gone for a move may mean the folder. The message is still there then.
        if (!error || (error.kind === 'gone' && part[i].kind !== 'move')) done.push(part[i].key);
        else if (['refused', 'right', 'large', 'stale', 'gone'].includes(error.kind)) rejected.push({ op: part[i], error });
        else stop ||= error;
      });
      // The read may have passed over their removal, because a change was waiting.
      const lost = { del: part.filter((o, i) => o.kind !== 'move' && answers[i].error?.kind === 'gone').map((o) => keyOf(id, o.message)) };
      await model.commit({ ops: { del: done }, ...(lost.del.length ? { messages: lost, bodies: lost } : {}) });
      for (const { op, error } of rejected) {
        await restore(op, error);
        await model.commit({ ops: { del: [op.key] } });
      }
      if (stop) throw stop;
    }
  }
  // The server said no: show its version again and say so.
  async function restore(op, error) {
    let text = (error.kind === 'gone' ? 'Den Ordner, in den die Nachricht sollte, gibt es nicht mehr.' : error.message) + ' Der alte Stand ist wieder da.';
    try {
      const m = await client.call('GET', '/me/messages/' + encodeURIComponent(op.message) + '?$select=' + FIELDS);
      await model.commit({ messages: { put: [fromGraph(id, m)] } });
    } catch (e) {
      if (e.kind !== 'gone') throw e;
      text = 'Die Nachricht gibt es im Postfach nicht mehr.';
      const gone = { del: [keyOf(id, op.message)] };
      await model.commit({ messages: gone, bodies: gone });
    }
    notify({ kind: 'rejected', text });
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
  const sameWindow = (f) => f.sync?.days === days() && f.sync.since <= now() - days() * 864e5 + 36e5;
  // false: it gave way after a page and goes on from there the next time.
  async function folder(folderId, rest = () => true, again = true) {
    const key = keyOf(id, folderId);
    let f = model.get('folders', key);
    if (!f) return true;
    // A full read marks what it saw. What it did not see is dropped only once it reached the end.
    // Another window than last time means reading it all again, and what lies outside leaves this browser.
    // The same when the clock ran ahead at that time, the window would begin in the future.
    const moved = !!f.sync?.days && !sameWindow(f);
    if (!f.sync?.link || moved) f = { ...f, sync: { run: uid(), since: now() - days() * 864e5, link: null, days: days(), trim: moved } };
    let link = f.sync.link || first(f, f.sync.since);
    // The numbers from when this read began. What comes in before its end shows as other numbers in the next run.
    const begun = f.sync.begun ?? numbers(f);
    try {
      while (link) {
        const page = await client.call('GET', link, { prefer: ['odata.maxpagesize=50'], background: true });
        const next = page['@odata.nextLink'];
        const end = page['@odata.deltaLink'];
        if (!next && !end) throw new GraphError('refused', 0, 'Abgleich ohne Fortsetzung');
        const current = model.get('folders', key);
        if (!current) return true;
        const { run, since, trim } = f.sync;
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
        const unseen =
          end && run
            ? model.all('messages').filter((m) => m.account === id && m.folder === folderId && (trim || m.at >= since) && m.run !== run && !waiting.has(m.id) && !put.some((x) => x.key === m.key))
            : [];
        // Before anything is dropped, the changes since the read began. What was moved here meanwhile is among them.
        const more = next || (!f.sync.sure && (unseen.length || begun !== numbers(current)) && end);
        if (!more) del.push(...unseen.map((m) => m.key));
        const sync = { ...f.sync, link: next || end, ...(more ? { begun, sure: f.sync.sure || !next } : { run: undefined, trim: false, begun: undefined, sure: undefined, done: true, numbers: begun }) };
        f = { ...current, sync };
        // The text of a draft changes, last when it is sent. The copy here would go on showing the old one.
        const stale = put.filter((m) => m.draft || model.get('messages', m.key)?.draft).map((m) => m.key);
        await model.commit({
          folders: { put: [f] },
          ...(put.length || del.length ? { messages: { put, del } } : {}),
          ...(del.length || stale.length ? { bodies: { del: [...del, ...stale] } } : {}),
        });
        if (fresh.length) notify({ kind: 'new', messages: fresh });
        link = more;
        if (link && !rest()) return false;
      }
      return true;
    } catch (e) {
      if (e.kind === 'gone') return true;
      if (e.kind !== 'stale' || !again) throw e;
      await model.commit({ folders: { put: [{ ...model.get('folders', key), sync: null }] } });
      return folder(folderId, rest, false);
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

  async function saveDraft(d, outbox) {
    const same = (x) => x?.state === 'draft' && x.account === id && x.rev === d.rev && x.tab === d.tab;
    if (!same(await model.store.get('drafts', d.key))) throw Error('Dieser Entwurf wurde in einem anderen Tab geändert.');
    const copy = await outbox.keep(d);
    const m = await client.call('GET', '/me/messages/' + encodeURIComponent(copy.serverId) + '?$select=' + FIELDS + ',changeKey,body,bccRecipients');
    if (!m.isDraft || !m.changeKey || m.id !== copy.serverId || m.changeKey !== copy.seen || words(m) !== copy.words)
      throw Error('Microsoft hat die aktuelle Fassung nicht bestätigt.');
    const head = fromGraph(id, m);
    await model.commit({ messages: { put: [head] }, bodies: { del: [head.key] } });
    // A newer local version still belongs to its author, even when it appeared during the last request.
    return !!(await model.change('drafts', d.key, (x) => same(x) && REMOVE));
  }
  async function body(message) {
    const cached = await model.store.get('bodies', message.key);
    if (cached) return cached;
    const path = '/me/messages/' + encodeURIComponent(message.id);
    const m = await client.call('GET', path + '?$select=isDraft,subject,body,toRecipients,ccRecipients,bccRecipients,importance,replyTo,internetMessageHeaders,changeKey');
    const html = m.body?.contentType?.toLowerCase() === 'html';
    const content = m.body?.content || '';
    // Always, because "hasAttachments" is silent about files that are only called inline.
    const list = await client.call('GET', path + '/attachments?$select=id,name,contentType,size,isInline');
    const files = list.value.map((a) => ({
      id: a.id,
      name: clean(a.name) || 'Anhang',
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
    // When and where only stands in an answer that was asked for everything.
    const invite = meetingOf(m) && inviteOf(await client.call('GET', path, { prefer: ['outlook.timezone="' + windowsZone() + '"'] }));
    // Who goes on writing needs all of it from the same moment, the list may be older.
    const { subject, to, cc, importance } = fromGraph(id, m);
    const result = {
      key: message.key,
      version: m.changeKey,
      ...(m.isDraft ? { head: { subject, to, cc, importance }, words: words(m) } : {}),
      ...(html ? { html: content } : { text: content }),
      replyTo: (m.replyTo || []).map(person),
      bcc: (m.bccRecipients || []).map(person),
      headers: (m.internetMessageHeaders || []).map((h) => [h.name.toLowerCase(), h.value]),
      files,
      ...(invite && { invite }),
    };
    if (model.get('messages', message.key)) await model.commit({ bodies: { put: [result] } });
    return result;
  }
  const download = (message, file) =>
    client.call('GET', '/me/messages/' + encodeURIComponent(message.id) + '/attachments/' + encodeURIComponent(file.id) + '/$value', { raw: true, timeout: 300000 });
  const source = (message) => client.call('GET', '/me/messages/' + encodeURIComponent(message.id) + '/$value', { raw: true, timeout: 300000 });

  const numbers = (f) => f.unread + '/' + f.total;
  // rest() says whether the remaining pages and folders may go on. Somebody who waits for something comes first.
  // false: it gave way, and something is left to load.
  async function run({ open = [], quick = false, rest = () => true, outbox = async () => {} } = {}) {
    await push();
    await outbox();
    if (!quick || !model.folders(id).length) await folders();
    const wanted = model.folders(id).filter((f) => (quick ? f.role === 'inbox' : ALWAYS.includes(f.role)) || open.includes(f.id));
    wanted.sort((a, b) => open.includes(b.id) - open.includes(a.id));
    for (const f of wanted) if (!(await folder(f.id, rest))) return false;
    await refreshAccount({ syncedAt: now() });
    if (quick) return true;
    // All others once, later only those with other numbers on the server. What leaves the numbers alone shows when the folder is opened.
    for (const { key } of model.folders(id)) {
      const f = model.get('folders', key);
      if (!f || wanted.some((w) => w.key === key) || (f.sync?.done && sameWindow(f) && f.sync.numbers === numbers(f))) continue;
      // One folder that Microsoft does not hand out must not keep the others away.
      if ((await folder(f.id, rest).catch((e) => { if (!['refused', 'right'].includes(e.kind)) throw e; })) === false) return false;
      // Asked only now, so that one of them gets its turn however often somebody wants something else.
      if (!rest()) return false;
    }
    return true;
  }

  return { run, push, folders, folder, older, search, body, saveDraft, download, source, client };
}
