// OneNote, for reading only. Nothing is loaded before somebody opens it, and what was loaded stays until its page changes.
// This service counts for itself and allows little: 120 calls a minute, 400 an hour, and it does not say how long to wait.
import { keyOf } from '../core/model.js';
import { GraphError } from './graph.js';
import { clean } from './check.js';
import { at, differing, gather, link } from './read.js';
import { escaped } from './text.js';

const MINUTE = [60000, 110];
const HOUR = [36e5, 380];
const PICTURES = 30;
const NOTE = { immutable: false, patient: false, headers: { Accept: 'application/json' } };
const RESOURCE = /^https:\/\/graph\.microsoft\.com\/v1\.0\/(?:me|users\/[^/?#"]+|groups\/[^/?#"]+|sites\/[^/?#"]+)\/onenote\/resources\/[^/?#"]+\/(?:\$value|content)$/i;
const SAID = {
  10008: 'In diesem Konto liegen so viele Seiten, dass Microsoft sie nicht herausgibt.',
  10013: 'In diesem Konto liegen so viele Seiten, dass Microsoft sie nicht herausgibt.',
  20258: 'Diesen Abschnitt gibt es nur in OneNote selbst.',
  30105: 'In diesem Konto ist OneNote noch nicht eingerichtet.',
  30106: 'In diesem Konto wird OneNote gerade erst eingerichtet.',
  30108: 'In diesem Konto ist OneNote nicht freigeschaltet.',
};
const FULL = 'Microsoft lässt nur eine begrenzte Zahl von Abrufen aus OneNote zu. Versuche es in einer Weile noch einmal.';

const attribute = (tag, name) => new RegExp('\\s' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\')', 'i').exec(tag)?.slice(1).find((x) => x !== undefined) ?? '';
const without = (tag, name) => tag.replace(new RegExp('\\s' + name + '\\s*=\\s*(?:"[^"]*"|\'[^\']*\')', 'gi'), '');
// The page as Microsoft hands it out, in a form that the frame for foreign mail can show: files and films as words, ticks as signs, no fixed places.
// Returns the addresses of the pictures too, their place in the text is held by cid:1, cid:2 and so on.
export function readable(html) {
  const images = [];
  const text = String(html || '')
    .replace(/<object\b[^>]*?(?:\/>|>(?:[\s\S]*?<\/object\s*>)?)/gi, (tag) => `<p>[Datei: ${escaped(attribute(tag, 'data-attachment').replace(/&amp;/g, '&')) || 'ohne Namen'}]</p>`)
    .replace(/<iframe\b[^>]*?(?:\/>|>(?:[\s\S]*?<\/iframe\s*>)?)/gi, (tag) => {
      const to = link(attribute(tag, 'data-original-src').replace(/&amp;/g, '&'));
      return to ? `<p><a href="${escaped(to).replace(/"/g, '&quot;')}">${escaped(to)}</a></p>` : '<p>[Video]</p>';
    })
    .replace(/<img\b[^>]*>/gi, (tag) => {
      const src = attribute(tag, 'src').replace(/&amp;/g, '&');
      const bare = ['src', 'data-fullres-src', 'srcset'].reduce(without, tag);
      if (!RESOURCE.test(src)) return bare;
      if (!images.includes(src)) images.push(src);
      return bare.replace(/^<img/i, `<img src="cid:${images.indexOf(src) + 1}"`);
    })
    .replace(/<(\w+)\b[^>]*\sdata-tag\s*=\s*["'][^"']*\bto-do\b[^"']*["'][^>]*>/gi, (tag, name) => {
      const box = /to-do:completed/i.test(attribute(tag, 'data-tag')) ? '☑ ' : '☐ ';
      return /^(img|br)$/i.test(name) ? box + tag : tag + box;
    })
    .replace(/\sstyle\s*=\s*("[^"]*"|'[^']*')/gi, (whole, value) => {
      const placed = /position\s*:/i.test(value);
      const kept = value.slice(1, -1).split(';').filter((x) => !/^\s*(position|left|top|right|bottom|z-index)\s*:/i.test(x) && !(placed && /^\s*(width|height)\s*:/i.test(x))).join(';');
      return kept.trim() ? ` style=${value[0]}${kept}${value[0]}` : '';
    });
  return { html: text, images };
}
const base64 = (bytes) => {
  let text = '';
  for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(text);
};

// client: one of its own, so that its pauses do not hold up the mail.
// calls: { get, set } keeps the times of the last calls, shared by all tabs. Without it every page starts counting anew.
export function createOnenote({ model, account, client, now = () => Date.now(), calls = null }) {
  const id = account.key;
  let own = [];
  const all = (kind) => model.all('onenote').filter((x) => x.account === id && (!kind || x.kind === kind));
  const used = () => ((calls ? calls.get() : own) || []).filter((t) => t > now() - HOUR[0] && t <= now());
  const left = () => {
    const list = used();
    return Math.max(0, Math.min(HOUR[1] - list.length, MINUTE[1] - list.filter((t) => t > now() - MINUTE[0]).length));
  };
  const busy = () => Object.assign(new GraphError('busy'), { message: FULL });
  const count = () => {
    if (!left()) throw busy();
    const list = [...used(), now()];
    calls ? calls.set(list) : (own = list);
  };
  const spoken = (e) => {
    if (SAID[e.code]) return Object.assign(e, { message: SAID[e.code] });
    return e.code === '20166' ? busy() : e;
  };
  const call = async (path, options) => {
    count();
    return client.call('GET', path, { ...NOTE, ...options }).catch((e) => Promise.reject(spoken(e)));
  };
  const counted = { pages: (path, options) => (count(), client.pages(path, { ...NOTE, ...options })) };
  const put = (records, gone) =>
    model.commit(() => {
      if (!model.get('accounts', id)) return {};
      const fresh = differing(model, 'onenote', records);
      const del = gone.map((x) => x.key);
      return fresh.length || del.length ? { onenote: { put: fresh, del }, ...(del.length && { bodies: { del } }) } : {};
    });
  const base = (x, kind, parent, order) => ({ key: keyOf(id, x.id), account: id, id: x.id, kind, parent, order, name: clean(x.displayName) || 'Ohne Namen', link: link(x.links?.oneNoteWebUrl?.href) });

  // All books with their sections in one call.
  async function tree() {
    const answer = await call('/me/onenote/notebooks?expand=sections,sectionGroups(expand=sections,sectionGroups(levels=max;expand=sections))');
    const records = [];
    const walk = (x, kind, parent, order) => {
      records.push(base(x, kind, parent, order));
      (x.sections || []).forEach((s, i) => records.push(base(s, 'section', x.id, i)));
      (x.sectionGroups || []).forEach((g, i) => walk(g, 'group', x.id, 1000 + i));
    };
    (answer.value || []).forEach((b, i) => walk(b, 'book', '', i));
    const here = new Set(records.map((x) => x.id));
    await put(records, all().filter((x) => (x.kind === 'page' ? !here.has(x.parent) : !here.has(x.id))));
  }
  async function pages(section) {
    const found = await gather(counted, `/me/onenote/sections/${at(section.id)}/pages?top=100&pagelevel=true`, { background: false }).catch((e) => Promise.reject(spoken(e)));
    const records = found.map((p, i) => ({ ...base({ ...p, displayName: p.title }, 'page', section.id, p.order ?? i), level: p.level || 0, at: Date.parse(p.lastModifiedDateTime) || 0, version: p.lastModifiedDateTime || '' }));
    const here = new Set(records.map((x) => x.id));
    await put(records, all('page').filter((p) => p.parent === section.id && !here.has(p.id)));
  }
  // { html, files, missing }: made for prepare() in frame.js. missing counts the pictures that could not be fetched.
  async function page(record) {
    const cached = await model.store.get('bodies', record.key);
    if (cached && cached.version === record.version && !cached.missing) return cached;
    let bytes;
    try {
      bytes = await call('/me/onenote/pages/' + at(record.id) + '/content', { raw: true, headers: { Accept: 'text/html' }, timeout: 60000 });
    } catch (e) {
      if (cached && ['offline', 'busy', 'login'].includes(e.kind)) return cached;
      throw e;
    }
    const { html, images } = readable(new TextDecoder().decode(bytes));
    const files = [];
    // One after another, the page can be read while the last ones are still missing only once it is all here.
    for (const [i, src] of images.slice(0, PICTURES).entries()) {
      try {
        files.push({ id: String(i + 1), cid: String(i + 1), name: 'Bild ' + (i + 1), data: base64(await call(src, { raw: true, headers: { Accept: '*/*' }, timeout: 60000 })) });
      } catch (e) {
        if (!e.kind) throw e;
        if (['busy', 'offline', 'login'].includes(e.kind)) break;
      }
    }
    const result = { key: record.key, version: record.version, html, files, missing: images.length - files.length };
    await model.commit(() => (model.get('onenote', record.key) ? { bodies: { put: [result] } } : {}));
    return result;
  }
  return { tree, pages, page, left };
}
