// Mail from files: EML and mbox.
import PostalMime from 'postal-mime';
import { keyOf } from '../core/model.js';
import { clean, cidOf } from './check.js';

export const LIMIT = 60 * 1024 * 1024;

// Splits at "From " lines and undoes the quoting that mbox adds to such lines in a text.
export function splitMbox(bytes) {
  const starts = [];
  const from = [70, 114, 111, 109, 32];
  const text = (i, n) => String.fromCharCode(...bytes.subarray(i, i + n));
  for (let i = 0; i < bytes.length; i = bytes.indexOf(10, i) + 1 || bytes.length) {
    if (!from.every((c, k) => bytes[i + k] === c)) continue;
    // A sentence may start with "From " as well. A separator ends in a year and is followed by a header.
    if (/^From \S.*\d{4}[^\n]*\r?\n(?:>?[!-9;-~]+:|From )/.test(text(i, 600))) starts.push(i);
  }
  if (starts[0] !== 0) return [bytes];
  return starts.map((at, n) => {
    const body = bytes.subarray(bytes.indexOf(10, at) + 1, starts[n + 1] ?? bytes.length);
    const out = new Uint8Array(body.length);
    let w = 0;
    for (let i = 0; i < body.length; ) {
      let end = body.indexOf(10, i);
      end = end < 0 ? body.length : end + 1;
      let q = i;
      while (body[q] === 62) q++;
      if (q > i && from.every((c, k) => body[q + k] === c)) i++;
      out.set(body.subarray(i, end), w);
      w += end - i;
      i = end;
    }
    return out.subarray(0, w);
  });
}

const people = (list) => (list || []).flatMap((x) => x.group || [x]).filter((x) => x.address).map((x) => ({ name: clean(x.name), address: clean(x.address) }));

export async function readMessage(bytes, account, folder) {
  const mail = await new PostalMime({ attachmentEncoding: 'base64', forceRfc822Attachments: true, maxNestingDepth: 32, maxHeadersSize: 1024 * 1024 }).parse(bytes);
  const header = (k) => mail.headers.find((h) => h.key === k)?.value || '';
  if (!mail.from?.address && !mail.subject && !mail.date && !mail.messageId) throw Error('Das ist keine Mail.');
  const mid = clean(mail.messageId);
  // Not the Message-ID alone, two different mails may carry the same. And not the bytes, mail programs write notes into the head.
  const sign = [mid, mail.date, mail.from, mail.subject, mail.text, mail.html, (mail.attachments || []).map((a) => [a.filename, a.content])];
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(sign)));
  const id = [...new Uint8Array(hash)].slice(0, 16).map((b) => b.toString(16).padStart(2, '0')).join('');
  const key = keyOf(account, id);
  const first = (mail.references || mail.inReplyTo || '').match(/<[^<>\s]+>/)?.[0];
  // In pieces, a single pattern over all of it takes minutes when a mail is made to be slow.
  const text = mail.text || (mail.html || '').split(/<(?:style|script)\b/i).map((s, i) => (i ? s.replace(/^[^]*?<\/(?:style|script)\s*>/i, ' ') : s)).join(' ').replace(/<[^<>]*>/g, ' ');
  const shown = new Set([...(mail.html || '').matchAll(/cid:([^"'\s>)]+)/gi)].map((x) => cidOf(x[1])));
  const files = (mail.attachments || []).map((a, i) => ({
    id: String(i),
    name: clean(a.filename) || 'Anhang ' + (i + 1),
    type: a.mimeType || 'application/octet-stream',
    size: Math.floor((a.content.length * 3) / 4),
    // What the sender calls "inline" counts only if the text really shows it, otherwise nobody would hear of the file.
    inline: /^image\//i.test(a.mimeType) && shown.has((a.contentId || '').replace(/^<|>$/g, '')),
    cid: (a.contentId || '').replace(/^<|>$/g, ''),
    kind: 'file',
    data: a.content,
  }));
  const at = Date.parse(mail.date);
  return {
    message: {
      key,
      account,
      id,
      folder,
      conversation: first || mid || id,
      mid,
      at: at > 0 ? at : 0,
      subject: clean(mail.subject),
      from: people([mail.from || {}])[0] || { name: clean(mail.from?.name), address: '' },
      to: people(mail.to),
      cc: people(mail.cc),
      read: true,
      draft: false,
      flag: '',
      importance: /high|^1/i.test(header('importance') || header('x-priority')) ? 'high' : 'normal',
      categories: [],
      files: files.some((f) => !f.inline),
      preview: clean(text.slice(0, 20000)).replace(/\s+/g, ' ').slice(0, 255),
    },
    body: {
      key,
      ...(mail.html ? { html: mail.html } : { text: mail.text || '' }),
      replyTo: people(mail.replyTo),
      bcc: people(mail.bcc),
      headers: mail.headers.map((h) => [h.key, h.value]),
      files,
    },
  };
}
export async function readFile(bytes, account, folder, seen = () => {}) {
  const parts = splitMbox(bytes);
  const good = [];
  let bad = 0;
  for (const [i, part] of parts.entries()) {
    try {
      good.push(await readMessage(part, account, folder));
    } catch {
      bad++;
    }
    seen(i + 1, parts.length);
  }
  return { good, bad };
}
