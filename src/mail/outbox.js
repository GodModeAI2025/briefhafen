// Sends drafts. The rule above all others: never send twice.
import { GraphError, DIRECT_LIMIT } from './graph.js';
import { clean } from './check.js';
import { fileOf } from '../core/store.js';

export const LARGEST = 34 * 1024 * 1024;
const wrap = (list) => list.map((r) => ({ emailAddress: { address: r.address, ...(r.name ? { name: r.name } : {}) } }));
const CREATE = { reply: 'createReply', replyAll: 'createReplyAll', forward: 'createForward' };

export const validAddress = (s) => /^[^\s@<>",;:()[\]\\]+@[^\s@<>",;:()[\]\\]+\.[^\s@<>",;:()[\]\\.]+$/.test(s);
// "Mira Falk <mira@hafen.example>; ole@werft.example" and everything a paste from Outlook contains.
export function parseAddresses(text) {
  const out = [];
  for (const part of text.match(/(?:"[^"]*"|<[^<>]*>|[^,;\n"<])+/g) || []) {
    const line = part.trim();
    const at = line.lastIndexOf('<');
    const entry = at >= 0 && line.endsWith('>') ? { name: line.slice(0, at).trim().replace(/^"|"$/g, '').trim(), address: line.slice(at + 1, -1).trim() } : { name: '', address: line };
    if (entry.address) out.push(entry);
  }
  return out;
}
export function problems(d, sending = true) {
  const all = [...d.to, ...d.cc, ...d.bcc];
  const bad = all.filter((r) => !validAddress(r.address)).map((r) => r.address);
  const size = d.files.reduce((n, f) => n + f.size, 0);
  return [
    ...(all.length || !sending ? [] : ['Es fehlt ein Empfänger.']),
    ...(bad.length ? ['Keine gültige Adresse: ' + bad.join(', ')] : []),
    ...(all.length > 500 ? ['Microsoft erlaubt höchstens 500 Empfänger je Nachricht.'] : []),
    ...(size > LARGEST ? ['Die Anhänge sind zusammen größer als 34 MB. So große Nachrichten nehmen die meisten Postfächer nicht an.'] : []),
  ];
}
// Pictures in the text travel as attachments of their own, many mail programs drop data addresses.
export function extractImages(html, make = () => crypto.randomUUID()) {
  const files = [];
  const out = html.replace(/(<img\b[^>]*?\ssrc=")data:(image\/(?:png|jpeg|gif|webp));base64,([a-z0-9+/=]+)(")/gi, (_, a, type, data, z) => {
    const cid = make(files.length) + '@briefhafen.invalid';
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    files.push({ name: 'Bild' + (files.length + 1) + '.' + type.split('/')[1].replace('jpeg', 'jpg'), type, size: bytes.length, blob: new Blob([bytes], { type }), cid, inline: true });
    return a + 'cid:' + cid + z;
  });
  return { html: out, files };
}
// Long before this a wait has ended, whatever the clock says: a draft from "tomorrow" was written while it ran ahead.
export const due = (d, now = Date.now()) => d.sendAt <= now || (!d.scheduled && d.sendAt > now + 60000);
// How long an unanswered "send" stays open. Microsoft works orders off later, sometimes by minutes.
const PATIENCE = 5 * 60000;
// All a draft knows about its copy in the mailbox. Without that copy none of it may stay.
//   own        this program made the copy, it is not a draft the person had there
//   quoted     the quote Microsoft put into it
//   seen       the last version of it that is known here, written down anew after every change of our own
//   words      what stood in it then, see words()
//   had        the attachments that were on it when the person began to write here
//   kept       attachments that belong on the copy
//   drop       attachments that were on it and have to go
//   extra      attachments fetched from the original because the copies could not be told apart
//   attempted  "send" was called and its outcome is not known
//   attemptedAt  when it was last called
export const NO_COPY = Object.fromEntries(['serverId', 'own', 'quoted', 'seen', 'words', 'had', 'kept', 'drop', 'extra', 'attempted', 'attemptedAt'].map((k) => [k, undefined]));
// All a person writes in a draft, without the attachments.
const WORDS = ['subject', 'body', 'toRecipients', 'ccRecipients', 'bccRecipients', 'importance'];
export const words = (m) => JSON.stringify(WORDS.map((k) => m[k]));
// The same for a comparison across Microsoft's own changes: it tidies the markup, adds names to addresses and lets the sent mail look a little different.
const gist = (text) =>
  JSON.stringify(
    JSON.parse(text).map((x) =>
      Array.isArray(x) ? x.map((r) => r.emailAddress?.address?.toLowerCase()).sort() : String(x?.content ?? (typeof x === 'string' ? x : '')).replace(/<[^<>]*>|&nbsp;|\s/g, ''),
    ),
  );
const label = (f) => (clean(f.name) || 'Anhang').normalize('NFC');
const CHANGED = 'Dieser Entwurf wurde inzwischen an einem anderen Gerät geändert, oder eine Antwort von Microsoft ging verloren. Die andere Fassung liegt in „Entwürfe“. Vergleiche beide, bevor du diese hier sendest.';
const REPLACED = 'Dieser Entwurf wurde schon an einem anderen Gerät gesendet. Deine Fassung von hier ist nicht hinausgegangen. Sende sie nur, wenn sie zusätzlich ankommen soll.';
const missing = (f) => new GraphError('refused', 0, 'Anhang fehlt: ' + f.name);
async function base64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let s = '';
  for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(s);
}

export function createOutbox({ model, account, client, notify = () => {}, now = () => Date.now(), sleep = (ms) => new Promise((ok) => setTimeout(ok, ms)) }) {
  const mine = () => model.all('drafts').filter((d) => d.account === account.key);
  const save = async (d, data) => {
    // Saving to the mailbox never puts a draft in the outbox. Its working copy lives for this call only.
    if (d.state === 'draft') return { ...d, ...data };
    const next = { ...model.get('drafts', d.key), ...data };
    await model.commit({ drafts: { put: [next] } });
    return next;
  };
  const path = (id) => '/me/messages/' + encodeURIComponent(id);
  // Another tab may have taken it back or sent it since this one last looked. The store decides, in one step.
  const claim = (d) =>
    model.change('drafts', d.key, (x) => (x && (x.state === 'running' ? !x.attempted : x.state === 'waiting' && due(x, now())) ? { ...x, state: 'running', error: '' } : undefined));
  // What became of a message in the mailbox. null: it is not there (any more).
  const absent = (e) => {
    if (e.kind !== 'gone') throw e;
    return null;
  };
  const look = (id) => client.call('GET', path(id) + '?$select=isDraft,changeKey,' + WORDS + (account.sharedBy ? ',from' : '')).catch(absent);
  const strange = (d, m) => m.changeKey !== d.seen && words(m) !== d.words;
  // Every change of our own makes a new version. As long as the text is the known one, it is ours. null: it is not.
  // Written down only once the attachments are counted, because clearing the copy away trusts what is written there.
  const ours = async (d) => {
    const m = await look(d.serverId);
    return m?.isDraft && words(m) === d.words ? { ...d, seen: m.changeKey } : null;
  };
  // Asked after every wait within a call. The next run starts with all checks and finds out what happened.
  // body: what the call writes. On a copy of our own it may be repeated when its answer got lost and either the old text is there or already this one.
  const still = (d, body) => async (lost) => {
    const m = await look(d.serverId);
    if (m?.changeKey === d.seen) return;
    if (!lost || !d.own || !m?.isDraft || (words(m) !== d.words && !(body && gist(words(m)) === gist(words(body))))) throw new GraphError('busy');
  };
  const listed = async (d) => (await client.call('GET', path(d.serverId) + '/attachments?$select=id,name,size,isInline')).value.map((a) => ({ ...a, name: clean(a.name) || 'Anhang' }));
  // The attachments and the version they belong to. Read in this order: when the version is still the known one afterwards, so is the list.
  const current = async (d, seen = d.seen) => {
    for (let i = 0; i < 3; i++) {
      const there = await listed(d).catch(absent);
      const m = there && (await look(d.serverId));
      if (!m?.isDraft || strange({ ...d, seen }, m)) break;
      if (m.changeKey === seen) return { there, seen, from: m.from?.emailAddress?.address };
      seen = m.changeKey;
    }
    throw new GraphError('busy');
  };
  // The size Microsoft names is not that of the bytes, an upload needs the real one.
  const load = async (message, f) => {
    const blob = fileOf(await client.call('GET', path(message) + '/attachments/' + encodeURIComponent(f.id) + '/$value', { raw: true, timeout: 300000 }), f.type || 'application/octet-stream');
    return { ...f, size: blob.size, blob };
  };

  async function finished(d) {
    await model.commit({ drafts: { del: [d.key] } });
    notify({ kind: 'sent', draft: d });
  }
  async function stop(d, error, data) {
    await save(d, { ...data, state: 'stopped', attempted: false, error });
    notify({ kind: 'stopped', draft: d });
  }
  // It is no draft any more. Whether it was this version that went out, only the text tells.
  const went = (d, m) =>
    !d.words || gist(words(m)) === gist(d.words)
      ? finished(d)
      : part({ ...d, attemptedAt: undefined }, 'Gesendet wurde eine andere Fassung dieses Entwurfs als die von hier. Sieh in „Gesendet“ nach, bevor du diese noch einmal sendest.');
  // Has the server already sent it? Only its own answer counts, and "still a draft" only after a while.
  async function settle(d) {
    let m;
    try {
      m = await look(d.serverId);
      if (m && !m.isDraft) return await went(d, m);
    } catch (e) {
      if (!e.kind) throw e;
      return void (await save(d, { state: 'unsure', error: e.message }));
    }
    // Without a copy it may have gone out as well: the one in Sent Items is not always there at once.
    if (Math.abs(now() - d.attemptedAt) < PATIENCE)
      return void (await save(d, { state: 'unsure', error: 'Microsoft hat den Versand noch nicht bestätigt. Briefhafen sieht jede Minute nach.' }));
    await stop(
      d,
      m
        ? 'Microsoft hat den Versand nicht bestätigt. Die Nachricht liegt noch als Entwurf im Postfach. Du kannst sie noch einmal senden.'
        : 'Ob diese Nachricht hinausging, ließ sich nicht klären, ihre Kopie im Postfach ist weg. Sieh in „Gesendet“ nach, bevor du sie noch einmal sendest.',
    );
  }

  async function send(d) {
    if (d.former) {
      const before = await look(d.former);
      d = await save(d, { former: undefined });
      const text = 'Die frühere Fassung ging doch noch hinaus. Sende diese nur, wenn sie zusätzlich ankommen soll.';
      // A draft of the person's own is that earlier version, so this one needs a message of its own now.
      if (before && !before.isDraft) return d.serverId ? part(d, text) : stop(d, text);
    }
    d = await prepare(d);
    if (!d) return;
    // From here on a lost answer may hide a sent mail. Written down first, in case the tab dies.
    d = await save(d, { attempted: true, attemptedAt: now() });
    await client.call('POST', path(d.serverId) + '/send', { timeout: 60000, again: still(d) });
    await finished(d);
  }
  async function keep(d) {
    if (d.account !== account.key || d.state !== 'draft' || d.own || d.former || d.attempted || d.attemptedAt)
      throw Error('Dieser Entwurf gehört zu einem anderen Konto oder einem früheren Versand. Bitte zuerst den Postausgang prüfen.');
    const errors = problems(d, false);
    if (errors.length) throw Error(errors.join(' '));
    return prepare(d);
  }
  async function prepare(d) {
    // The same name for a picture in every attempt, so that one already up there is recognised.
    if (!d.mark) d = await save(d, { mark: crypto.randomUUID() });
    const { html, files: pictures } = extractImages(d.html, (n) => d.mark + '.' + n);
    let there = [];
    let seen;
    if (d.serverId) {
      const m = await look(d.serverId);
      if (!m) {
        if (d.state === 'draft') throw Error('Dieser Entwurf wurde inzwischen aus dem Postfach entfernt.');
        // Deleted there. What it held is lost, the text is not.
        const lost = !d.own && d.files.find((f) => !f.blob);
        if (lost) throw missing(lost);
        d = await save(d, { ...NO_COPY, ...(d.own ? {} : { kind: 'new' }) });
      } else if (!m.isDraft) return d.attemptedAt ? went(d, m) : part(d, REPLACED);
      else if (strange(d, m)) return part(d, CHANGED);
      else {
        seen = m.changeKey;
        d = await save(d, { words: words(m) });
      }
    }
    if (!d.serverId) d = await create(d);
    if (seen || !d.kept) ({ there, seen } = await current(d, seen));
    if (!d.kept) {
      if (foreign(d, there, seen)) return part(d, CHANGED);
      d = await plan(d, there, seen);
    // Not stored: whether that version is the known one is only settled once attach() has looked at its files.
    } else if (seen) d = { ...d, seen };
    const files = [...pictures, ...(d.extra || []), ...d.files.filter((f) => f.blob)];
    // First what only adds. When somebody writes on the draft meanwhile, that version has lost nothing.
    const attached = await attach(d, files, there);
    if (!attached) return part(d, CHANGED);
    d = attached;
    const body = {
      subject: d.subject,
      ...(account.sharedBy && { from: { emailAddress: { address: account.address } } }),
      // In front of everything, so it ends up at the top of the body. The quote is foreign, searching it for the place is a trap.
      body: { contentType: 'html', content: html + (d.quoted || '') },
      toRecipients: wrap(d.to),
      ccRecipients: wrap(d.cc),
      bccRecipients: wrap(d.bcc),
      importance: d.importance || 'normal',
    };
    if (d.state === 'draft' && !d.own) await still(d)();
    const written = await client.call('PATCH', path(d.serverId), { again: still(d, body), body });
    d = { ...(await save(d, { words: words(written) })), seen: written.changeKey };
    return (await detach(d, files)) || part(d, CHANGED);
  }
  // The draft in the mailbox has moved on without this one. From now on they are two, with everything each of them needs.
  async function part(d, error) {
    if (d.state === 'draft') throw Error(error);
    const apart = { ...NO_COPY, ...(d.attemptedAt ? { former: d.serverId } : {}) };
    // A copy this program made is left to whoever changed it. All it was made of is still here.
    if (d.own) return stop(d, error, apart);
    const files = [];
    for (const f of d.files)
      files.push(f.blob ? f : await load(d.serverId, f).catch((e) => { if (e.kind !== 'gone') throw e; return f; }));
    const own = { ...model.get('drafts', d.key), ...apart, key: crypto.randomUUID(), kind: 'new', files, state: 'stopped', error };
    await model.commit({ drafts: { put: [own], del: [d.key] } });
    notify({ kind: 'stopped', draft: own });
  }
  async function create(d) {
    const answer = d.source && CREATE[d.kind];
    const lost = !answer && d.files.find((f) => !f.blob);
    if (lost) throw missing(lost);
    let made;
    if (!answer) {
      made = await client.call('POST', '/me/messages', { body: { subject: d.subject, ...(account.sharedBy && { from: { emailAddress: { address: account.address } } }) } });
      return save(d, { serverId: made.id, own: true, seen: made.changeKey, words: words(made), kept: [], drop: [] });
    }
    try {
      made = await client.call('POST', path(d.source) + '/' + answer, { body: {} });
    } catch (e) {
      if (e.kind !== 'gone') throw e;
      await save(d, { kind: 'new', source: undefined });
      throw Object.assign(new GraphError('refused'), { message: 'Die ursprüngliche Nachricht gibt es im Postfach nicht mehr. Sendest du noch einmal, geht dein Text ohne das Zitat hinaus.' });
    }
    return save(d, { serverId: made.id, own: true, seen: made.changeKey, words: words(made), quoted: d.quote === false ? '' : made.body?.content || '' });
  }
  // Before anything is planned: are these the attachments the person saw here? On a copy just made only a version of somebody else's leaves a doubt.
  const foreign = (d, there, seen) => {
    const list = (all, k) => all.map((a) => a[k]).sort().join('\n');
    if (seen === d.seen) return false;
    if (!d.own) return !d.had || list(there, 'id') !== [...d.had].sort().join('\n');
    // An answer brings only the pictures of the text along. What Microsoft calls inline may be something else.
    const all = d.kind === 'forward';
    const brought = (d.origin || []).filter((o) => all || o.inline);
    return there.some((a) => !a.isInline && !brought.some((o) => o.name === a.name)) || (all && brought.some((o) => !there.some((a) => a.name === o.name)));
  };
  // Which of the attachments there belong to it and which have to go. Decided once, while nobody else has put any there.
  async function plan(d, there, seen) {
    const stay = d.files.filter((f) => !f.blob);
    let kept = [];
    const extra = [];
    if (d.own) {
      const origin = d.origin || [];
      const lost = stay.find((f) => !origin.some((o) => o.id === f.id));
      if (lost) throw missing(lost);
      const wanted = (o) => (o.inline ? d.quote !== false : stay.some((f) => f.id === o.id));
      for (const name of new Set([...origin, ...there].map((x) => x.name))) {
        const same = origin.filter((o) => o.name === name);
        const copies = there.filter((a) => a.name === name);
        if (same.length === copies.length ? same.every(wanted) : !same.length && copies.every((a) => a.isInline) && d.quote !== false) kept.push(...copies);
        // Copies have new keys. With one of two namesakes taken out only the original tells which is which.
        else for (const o of same.filter(wanted)) {
          if (o.kind && o.kind !== 'file') throw new GraphError('refused', 0, 'Anhang nicht eindeutig: ' + o.name);
          extra.push(await load(d.source, o).catch((e) => { throw e.kind === 'gone' ? missing(o) : e; }));
        }
      }
    } else {
      const lost = stay.find((f) => !there.some((a) => a.id === f.id));
      if (lost) throw missing(lost);
      kept = there.filter((a) => stay.some((f) => f.id === a.id));
    }
    return save(d, { seen, kept: kept.map((a) => a.id), drop: there.filter((a) => !kept.includes(a)).map((a) => a.id), extra });
  }
  // Exactly the attachments that belong there. The new ones by name: Microsoft names other sizes than those of the bytes.
  // shortcut: a file exchanged elsewhere for another one of the same name goes unnoticed. Compare the content once somebody runs into it.
  const whole = (d, list, files) =>
    d.kept.every((id) => list.some((a) => a.id === id)) &&
    list.filter((a) => !d.kept.includes(a.id)).map(label).sort().join('\n') === files.map(label).sort().join('\n');
  // Puts on what is missing. null: somebody else was there too.
  async function attach(d, files, there) {
    // Whatever is there beyond the planned ones an interrupted attempt of this draft has uploaded, in this order.
    // shortcut: a foreign file of the same name and almost the same size counts as such an upload.
    const more = there.filter((a) => !d.kept.includes(a.id) && !d.drop.includes(a.id));
    const up = files.filter((f) => {
      const at = more.findIndex((a) => label(a) === label(f) && !!a.isInline === !!f.inline && Math.abs(a.size - f.size) < 1024);
      return at < 0 || !more.splice(at, 1);
    });
    if (more.length || d.kept.some((id) => !there.some((a) => a.id === id))) return null;
    for (const f of up) {
      if (f.size < DIRECT_LIMIT)
        await client.call('POST', path(d.serverId) + '/attachments', {
          timeout: 120000,
          body: {
            '@odata.type': '#microsoft.graph.fileAttachment',
            name: f.name,
            contentType: f.type || 'application/octet-stream',
            contentBytes: await base64(f.blob),
            ...(f.inline ? { isInline: true, contentId: f.cid } : {}),
          },
        });
      else {
        const s = await client.call('POST', path(d.serverId) + '/attachments/createUploadSession', {
          body: { AttachmentItem: { attachmentType: 'file', name: f.name, size: f.size, contentType: f.type || 'application/octet-stream', ...(f.inline ? { isInline: true, contentId: f.cid } : {}) } },
        });
        await client.upload(s.uploadUrl, f.blob, (part) => notify({ kind: 'progress', draft: d, file: f.name, part }));
      }
      if (!(d = await ours(d))) return null;
    }
    return up.length ? counted(d, files) : d;
  }
  // The last look before the next step. null as above.
  async function counted(d, files) {
    const { there, seen, from } = await current(d);
    if (account.sharedBy && from?.toLowerCase() !== account.address.toLowerCase()) {
      throw new GraphError('refused', 0, 'Absender des gemeinsamen Postfachs nicht bestätigt');
    }
    return whole(d, there.filter((a) => !d.drop.includes(a.id)), files) ? save(d, { seen, drop: d.drop }) : null;
  }
  // Takes off what has to go, now that the text on it is the one from here. null as above.
  async function detach(d, files) {
    if (d.drop.length && !(d = await ours(d))) return null;
    for (const id of d.drop) {
      await client.call('DELETE', path(d.serverId) + '/attachments/' + encodeURIComponent(id), { again: still(d) }).catch(absent);
      if (!(d = await ours(d))) return null;
    }
    // Also when nothing had to go: a file may have come just before the text.
    return counted({ ...d, drop: [] }, files);
  }

  async function run() {
    for (const { key } of mine()) {
      const d = model.get('drafts', key);
      if (!d) continue;
      if (d.state === 'unsure' || (d.state === 'running' && d.attempted)) {
        await settle(d);
        continue;
      }
      if (d.state !== 'running' && !(d.state === 'waiting' && due(d, now()))) continue;
      try {
        const mine = await claim(d);
        if (mine) await send(mine);
      } catch (e) {
        const current = model.get('drafts', key);
        if (!current) throw e;
        if (current.attempted && (!e.kind || e.kind === 'unsure')) {
          await sleep(3000);
          await settle(current);
        } else if (!e.kind) await stop(current, 'Diese Nachricht ließ sich nicht zusammenstellen. Öffne sie zum Bearbeiten und sieh die Bilder und Anhänge durch.');
        else if (current.attempted && e.kind === 'gone') await stop(current, 'Microsoft fand die Nachricht beim Senden nicht mehr, sie ging nicht hinaus. Dein Text ist noch hier, du kannst sie noch einmal senden.', NO_COPY);
        else if (['refused', 'right', 'large', 'gone', 'stale'].includes(e.kind)) {
          // After an earlier "send" a refusal may only mean that it went out in the meantime.
          const m = current.attemptedAt && (await look(current.serverId).catch(() => null));
          if (m && !m.isDraft) await settle(current);
          else await stop(current, e.message);
        } else {
          // Nothing has gone out: before "send" a lost answer only means that a draft may lie there.
          await save(current, { state: 'waiting', attempted: false, error: e.kind === 'unsure' ? 'Die Verbindung zu Microsoft ist abgerissen.' : e.message });
          if (e.kind === 'login' || e.kind === 'offline') throw e;
        }
      }
    }
  }
  return { run, keep };
}
