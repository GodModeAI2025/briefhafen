// Sends drafts. The rule above all others: never send twice.
import { GraphError, DIRECT_LIMIT } from './graph.js';

export const LARGEST = 34 * 1024 * 1024;
const wrap = (list) => list.map((r) => ({ emailAddress: { address: r.address, ...(r.name ? { name: r.name } : {}) } }));
const CREATE = { reply: 'createReply', replyAll: 'createReplyAll', forward: 'createForward' };

export const validAddress = (s) => /^[^\s@<>",;:()[\]\\]+@[^\s@<>",;:()[\]\\]+\.[^\s@<>",;:()[\]\\.]+$/.test(s);
// "Mira Falk <mira@hafen.example>; ole@werft.example" and everything a paste from Outlook contains.
export function parseAddresses(text) {
  const out = [];
  for (const part of text.match(/(?:"[^"]*"|<[^>]*>|[^,;\n"<])+/g) || []) {
    const hit = /^\s*(?:"?([^"<]*?)"?\s*)?<\s*([^>]+?)\s*>\s*$/.exec(part);
    const entry = hit ? { name: (hit[1] || '').trim(), address: hit[2] } : { name: '', address: part.trim() };
    if (entry.address) out.push(entry);
  }
  return out;
}
export function problems(d) {
  const all = [...d.to, ...d.cc, ...d.bcc];
  const bad = all.filter((r) => !validAddress(r.address)).map((r) => r.address);
  const size = d.files.reduce((n, f) => n + f.size, 0);
  return [
    ...(all.length ? [] : ['Es fehlt ein Empfänger.']),
    ...(bad.length ? ['Keine gültige Adresse: ' + bad.join(', ')] : []),
    ...(all.length > 500 ? ['Microsoft erlaubt höchstens 500 Empfänger je Nachricht.'] : []),
    ...(size > LARGEST ? ['Die Anhänge sind zusammen größer als 34 MB. So große Nachrichten nehmen die meisten Postfächer nicht an.'] : []),
  ];
}
// Pictures in the text travel as attachments of their own, many mail programs drop data addresses.
export function extractImages(html, make = () => crypto.randomUUID()) {
  const files = [];
  const out = html.replace(/(<img\b[^>]*?\ssrc=")data:(image\/(?:png|jpeg|gif|webp));base64,([a-z0-9+/=]+)(")/gi, (_, a, type, data, z) => {
    const cid = make() + '@briefhafen.invalid';
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    files.push({ name: 'Bild' + (files.length + 1) + '.' + type.split('/')[1].replace('jpeg', 'jpg'), type, size: bytes.length, blob: new Blob([bytes], { type }), cid });
    return a + 'cid:' + cid + z;
  });
  return { html: out, files };
}
const above = (mine, quoted) => (/<body[^>]*>/i.test(quoted) ? quoted.replace(/<body[^>]*>/i, (tag) => tag + mine) : mine + quoted);
async function base64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let s = '';
  for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(s);
}

export function createOutbox({ model, account, client, notify = () => {}, now = () => Date.now(), sleep = (ms) => new Promise((ok) => setTimeout(ok, ms)) }) {
  const mine = () => model.all('drafts').filter((d) => d.account === account.key);
  const save = async (d, data) => {
    const next = { ...model.get('drafts', d.key), ...data };
    await model.commit({ drafts: { put: [next] } });
    return next;
  };
  const path = (id) => '/me/messages/' + encodeURIComponent(id);

  async function finished(d) {
    await model.commit({ drafts: { del: [d.key] } });
    notify({ kind: 'sent', draft: d });
  }
  // Has the server already sent it? Only its own answer counts.
  async function settle(d) {
    try {
      const m = await client.call('GET', path(d.serverId) + '?$select=isDraft');
      if (!m.isDraft) return finished(d);
    } catch (e) {
      // The copy is no longer a draft and was not kept, so it went out.
      if (e.kind === 'gone') return finished(d);
      return void (await save(d, { state: 'unsure', error: e.message }));
    }
    await save(d, {
      state: 'stopped',
      attempted: false,
      error: 'Microsoft hat den Versand nicht bestätigt. Die Nachricht liegt noch als Entwurf im Postfach. Du kannst sie noch einmal senden.',
    });
    notify({ kind: 'stopped', draft: d });
  }

  async function send(d) {
    d = await save(d, { state: 'running', error: '' });
    const { html, files: pictures } = extractImages(d.html);
    const files = [...pictures.map((f) => ({ ...f, inline: true })), ...d.files.filter((f) => f.blob)];
    let quoted = d.quoted || '';
    if (!d.serverId) {
      const answer = d.source && CREATE[d.kind];
      const made = answer
        ? await client.call('POST', path(d.source) + '/' + answer, { body: {} })
        : await client.call('POST', '/me/messages', { body: { subject: d.subject } });
      quoted = answer && d.quote !== false ? made.body?.content || '' : '';
      d = await save(d, { serverId: made.id, quoted, own: true });
      if (d.kind === 'forward') await dropRemoved(d);
    }
    await client.call('PATCH', path(d.serverId), {
      body: {
        subject: d.subject,
        body: { contentType: 'html', content: above(html, quoted) },
        toRecipients: wrap(d.to),
        ccRecipients: wrap(d.cc),
        bccRecipients: wrap(d.bcc),
        importance: d.importance || 'normal',
      },
    });
    if (files.length) await attach(d, files);
    // From here on a lost answer may hide a sent mail. Written down first, in case the tab dies.
    d = await save(d, { attempted: true });
    await client.call('POST', path(d.serverId) + '/send', { timeout: 60000 });
    await finished(d);
  }
  async function dropRemoved(d) {
    const { value } = await client.call('GET', path(d.serverId) + '/attachments?$select=id,name,size,isInline');
    const keep = d.files.filter((f) => !f.blob).map((f) => f.name);
    for (const a of value) {
      if (a.isInline) continue;
      const at = keep.indexOf(a.name);
      if (at >= 0) keep.splice(at, 1);
      else await client.call('DELETE', path(d.serverId) + '/attachments/' + encodeURIComponent(a.id));
    }
    if (keep.length) throw new GraphError('refused', 0, 'Anhang fehlt: ' + keep[0]);
  }
  async function attach(d, files) {
    // After an interruption some files may already be there. Match by name and size, each one once.
    const { value } = await client.call('GET', path(d.serverId) + '/attachments?$select=id,name,size,isInline');
    const there = d.uploading ? value.slice() : [];
    d = await save(d, { uploading: true });
    for (const f of files) {
      const at = there.findIndex((a) => a.name === f.name && Math.abs(a.size - f.size) < 1024);
      if (at >= 0 && !f.inline) {
        there.splice(at, 1);
        continue;
      }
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
          body: { AttachmentItem: { attachmentType: 'file', name: f.name, size: f.size, contentType: f.type || 'application/octet-stream' } },
        });
        await client.upload(s.uploadUrl, f.blob, (part) => notify({ kind: 'progress', draft: d, file: f.name, part }));
      }
    }
  }

  async function run() {
    for (const { key } of mine()) {
      const d = model.get('drafts', key);
      if (!d) continue;
      if (d.state === 'unsure' || (d.state === 'running' && d.attempted)) {
        await settle(d);
        continue;
      }
      if (d.state !== 'running' && !(d.state === 'waiting' && d.sendAt <= now())) continue;
      try {
        await send(d);
      } catch (e) {
        const current = model.get('drafts', key);
        if (!current) throw e;
        if (current.attempted && !['refused', 'right', 'large', 'login'].includes(e.kind)) {
          await sleep(3000);
          await settle(current);
        } else if (['refused', 'right', 'large', 'gone', 'stale'].includes(e.kind)) {
          await save(current, { state: 'stopped', attempted: false, error: e.message });
          notify({ kind: 'stopped', draft: current });
        } else {
          await save(current, { state: 'waiting', attempted: false, error: e.message || 'Unbekannter Fehler' });
          if (e.kind === 'login' || e.kind === 'offline') throw e;
          if (!e.kind) throw e;
        }
      }
    }
  }
  return { run };
}
