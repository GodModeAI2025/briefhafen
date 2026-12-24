// Shows foreign HTML. Three walls: cleaned markup, a sandbox without scripts, a policy inside the frame.
import DOMPurify from 'dompurify';
import { safeLink, linkLies, cidOf } from '../mail/check.js';

const RASTER = [['iVBOR', 'png'], ['/9j/', 'jpeg'], ['R0lGOD', 'gif'], ['UklGR', 'webp']];
export const rasterUrl = (base64) => {
  const type = RASTER.find(([sign]) => base64.startsWith(sign))?.[1];
  return type ? 'data:image/' + type + ';base64,' + base64 : null;
};
const isRaster = (url) => /^data:image\/(png|jpe?g|gif|webp);base64,/i.test(url);
// Written anew, because what cannot be decoded would only fail when the letter goes out.
const sound = (url) => {
  try {
    return rasterUrl(btoa(atob(url.slice(url.indexOf(',') + 1))));
  } catch {
    return null;
  }
};
const REMOTE = /url\(\s*(?:['"]\s*)?(?:https?:)?\/\//i;

// With a list of allowed addresses of its own the cleaner tests every other attribute against it as well and would
// drop width, align or colspan. These never load or run anything.
const LAYOUT = ['align', 'valign', 'width', 'height', 'cellpadding', 'cellspacing', 'border', 'bgcolor', 'color', 'face', 'size', 'colspan', 'rowspan', 'span', 'nowrap', 'dir', 'lang', 'start', 'type', 'reversed', 'clear', 'hspace', 'vspace', 'noshade', 'scope', 'headers', 'datetime'];

function clean(html) {
  const p = DOMPurify(window);
  return p.sanitize(html, {
    WHOLE_DOCUMENT: true,
    RETURN_DOM: true,
    USE_PROFILES: { html: true },
    ADD_TAGS: ['style'],
    FORBID_TAGS: ['form', 'input', 'button', 'select', 'textarea', 'option', 'dialog', 'audio', 'video', 'source', 'picture', 'track', 'base', 'meta', 'link', 'title', 'template', 'slot', 'map', 'area'],
    FORBID_ATTR: ['srcset', 'ping', 'autofocus', 'contenteditable', 'popover', 'usemap', 'target', 'id', 'name'],
    ALLOW_DATA_ATTR: false,
    ALLOW_UNKNOWN_PROTOCOLS: false,
    ADD_URI_SAFE_ATTR: LAYOUT,
    // Pictures by cid: are resolved below, everything else that is not on the list goes.
    ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|tel:|cid:|data:image\/(?:png|jpe?g|gif|webp);)/i,
  });
}

export function prepare({ html, files = [], remote = false }) {
  const root = clean(html);
  const parts = new Map(files.filter((f) => f.cid && f.data).map((f) => [f.cid, f]));
  const used = new Set();
  let blocked = 0;
  const lies = [];
  for (const img of root.querySelectorAll('img')) {
    const src = (img.getAttribute('src') || '').trim();
    if (/^cid:/i.test(src)) {
      const f = parts.get(cidOf(src.slice(4)));
      const url = f && rasterUrl(f.data);
      if (url) used.add(f.id);
      url ? img.setAttribute('src', url) : img.removeAttribute('src');
    } else if (/^https?:/i.test(src)) {
      if (remote) img.setAttribute('src', src.replace(/^http:/i, 'https:'));
      else {
        img.removeAttribute('src');
        blocked++;
      }
    } else if (!isRaster(src)) img.removeAttribute('src');
    if (!img.hasAttribute('src')) img.classList.add('briefhafen-bild');
  }
  for (const e of root.querySelectorAll('[background]')) {
    if (!remote) blocked++;
    if (!remote || !/^https:/i.test(e.getAttribute('background'))) e.removeAttribute('background');
  }
  if (!remote) for (const e of root.querySelectorAll('[style],style')) if (REMOTE.test(e.getAttribute('style') || e.textContent)) blocked++;
  for (const a of root.querySelectorAll('a[href]')) {
    const raw = a.getAttribute('href').trim();
    const u = safeLink(raw);
    if (!u) {
      a.removeAttribute('href');
      continue;
    }
    if (linkLies(a.textContent, raw)) lies.push({ text: a.textContent, whole: a.textContent, host: u.hostname });
    a.setAttribute('href', u.href);
    a.setAttribute('target', '_blank');
    a.setAttribute('rel', 'noopener noreferrer');
    // A title further inside would cover the one that tells the truth.
    for (const e of a.querySelectorAll('[title]')) e.removeAttribute('title');
    a.setAttribute('title', u.href.slice(0, 300));
  }
  return { root, blocked, lies, used };
}
const policy = (remote) => `default-src 'none'; style-src 'unsafe-inline'; img-src data:${remote ? ' https:' : ''}; form-action 'none'; base-uri 'none'`;
// Text that a style sheet writes belongs to no element, so nobody could compare it with where the link leads. The first layer wins among what is important.
const BASE = `@layer briefhafen{a::before,a::after,a *::before,a *::after{content:none!important}}html{color-scheme:light;background:#fff;color:#1b1f23}body{margin:0;padding:16px 18px;font:15px/1.5 system-ui,sans-serif;overflow-wrap:anywhere}img{max-width:100%;height:auto}.briefhafen-bild{min-width:24px;min-height:18px;border:1px dashed #9aa5ad;font-size:12px;color:#57636c}table{max-width:100%}blockquote{margin-left:.6em;padding-left:.8em;border-left:3px solid #cfd8dc}pre{white-space:pre-wrap}`;

// The text of a link as somebody reads it. Pieces that are hidden can break an address up or put another one in front.
// shortcut: text covered by something else, or as pale as a picture behind it, still counts as visible. Compare pixels once that turns up.
const rgba = (c) => /^rgba?\(([\d.]+), ([\d.]+), ([\d.]+)(?:, ([\d.]+))?\)$/.exec(c)?.slice(1).map((x) => Number(x ?? 1));
function readable(a) {
  const page = a.ownerDocument;
  const { getComputedStyle } = page.defaultView;
  const texts = page.createTreeWalker(a, NodeFilter.SHOW_TEXT);
  const range = page.createRange();
  const pale = (e) => {
    const ink = rgba(getComputedStyle(e).color);
    if (!ink) return false;
    if (ink[3] < 0.1) return true;
    for (; e; e = e.parentElement) {
      const s = getComputedStyle(e);
      const paper = rgba(s.backgroundColor);
      if (s.backgroundImage !== 'none' || !paper) return false;
      if (paper[3] > 0.5) return [0, 1, 2].every((i) => Math.abs(ink[i] - paper[i]) < 16);
    }
    return false;
  };
  const shown = (n) => {
    range.selectNodeContents(n);
    const { width, right, bottom } = range.getBoundingClientRect();
    const own = getComputedStyle(n.parentNode);
    if (width < 1 || right <= 0 || bottom <= 0 || parseFloat(own.fontSize) < 4 || own.visibility !== 'visible' || pale(n.parentNode)) return false;
    for (let e = n.parentNode; ; e = e.parentNode) {
      const s = getComputedStyle(e);
      const box = e.getBoundingClientRect();
      if (s.opacity < 0.1 || (s.overflow !== 'visible' && s.display !== 'inline' && (box.width < 2 || box.height < 2))) return false;
      if (e === a) return true;
    }
  };
  let text = '';
  while (texts.nextNode()) if (shown(texts.currentNode)) text += texts.currentNode.data;
  return text;
}

// lying() is called when the finished page shows a link that names another address than it leads to. Before that nobody can know what is hidden.
export function frameOf(prepared, { remote = false, title = 'Nachricht', lying } = {}) {
  const { root } = prepared;
  const page = root.ownerDocument;
  const head = root.querySelector('head') || root.insertBefore(page.createElement('head'), root.firstChild);
  const meta = (attrs) => {
    const m = page.createElement('meta');
    for (const [k, v] of Object.entries(attrs)) m.setAttribute(k, v);
    return m;
  };
  const style = page.createElement('style');
  style.textContent = BASE;
  head.prepend(meta({ charset: 'utf-8' }), meta({ 'http-equiv': 'Content-Security-Policy', content: policy(remote) }), meta({ name: 'referrer', content: 'no-referrer' }), style);
  const frame = document.createElement('iframe');
  // The origin is kept so that the height can be read. Without allow-scripts nothing inside can use it.
  frame.setAttribute('sandbox', 'allow-same-origin allow-popups allow-popups-to-escape-sandbox');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.title = title;
  frame.className = 'mail-frame';
  const fit = () => {
    const d = frame.contentDocument;
    const room = frame.clientWidth;
    // Out of sight there is nothing to measure, and the frame for printing keeps its full size.
    if (!d?.body || room < 100) return;
    // A letter wider than the pane gets smaller as a whole. Below half its size nobody could read it, then it scrolls sideways.
    const all = d.documentElement;
    d.body.style.zoom = '';
    let zoom = 1;
    // Twice and with a little to spare, because text does not shrink to the exact pixel.
    for (let i = 0; i < 2 && zoom > 0.5 && all.scrollWidth > room; i++) d.body.style.zoom = zoom = Math.max(0.5, Math.floor(((zoom * (room - 3)) / all.scrollWidth) * 1000) / 1000);
    const wide = all.scrollWidth > room;
    // Browsers disagree on the inner height of a zoomed body, the box around it is plain in all of them.
    const need = Math.max(zoom < 1 ? all.offsetHeight : Math.max(d.body.scrollHeight, d.body.offsetHeight), 40) + (wide ? 18 : 0);
    if (Math.abs(need - frame.offsetHeight) > 1) frame.style.height = Math.min(need, 60000) + 'px';
    if (!lying) return;
    const { lies } = prepared;
    let news = false;
    // shortcut: a letter built to take forever is looked at for a moment only, the rest of its links as in prepare(). Ask per link under the pointer once that turns up.
    const until = performance.now() + 300;
    // Without elements inside, all of a link is shown or nothing.
    for (const a of d.querySelectorAll('a[href]:has(*)')) {
      if (performance.now() > until) break;
      const text = readable(a);
      if (!linkLies(text, a.href)) continue;
      let lie = lies.find((l) => l.whole === a.textContent && l.host === a.hostname);
      if (!lie) lies.push((lie = { whole: a.textContent, host: a.hostname }));
      news ||= lie.text !== text;
      lie.text = text;
    }
    if (news) lying();
  };
  frame.addEventListener('load', () => {
    fit();
    for (const ms of [120, 600, 2500]) setTimeout(fit, ms);
    for (const img of frame.contentDocument?.images || []) if (!img.complete) img.addEventListener('load', fit);
  });
  let width = 0;
  new ResizeObserver(([e]) => {
    if (e.contentRect.width !== width) {
      width = e.contentRect.width;
      requestAnimationFrame(fit);
    }
  }).observe(frame);
  frame.srcdoc = '<!doctype html>' + root.outerHTML;
  return frame;
}

// Stricter: this markup lands in the page itself, inside the editor.
const STYLE = ['color', 'background-color', 'font-weight', 'font-style', 'text-decoration-line', 'text-align'];
export function forEditor(html, files = []) {
  const p = DOMPurify(window);
  const parts = new Map(files.filter((f) => f.cid && f.data).map((f) => [f.cid, f.data]));
  const root = p.sanitize(html, {
    RETURN_DOM: true,
    ALLOWED_TAGS: ['p', 'div', 'br', 'span', 'b', 'strong', 'i', 'em', 'u', 's', 'a', 'ul', 'ol', 'li', 'blockquote', 'pre', 'code', 'hr', 'h1', 'h2', 'h3', 'table', 'thead', 'tbody', 'tr', 'td', 'th', 'img', 'sub', 'sup'],
    ALLOWED_ATTR: ['href', 'src', 'alt', 'width', 'height', 'colspan', 'rowspan', 'dir', 'style', 'start'],
    ADD_URI_SAFE_ATTR: LAYOUT,
    ALLOW_DATA_ATTR: false,
    ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|tel:|cid:|data:image\/(?:png|jpe?g|gif|webp);)/i,
  });
  for (const e of root.querySelectorAll('[style]')) {
    const keep = STYLE.map((k) => [k, e.style.getPropertyValue(k)]).filter(([, v]) => v && !/url|var|expression/i.test(v));
    e.removeAttribute('style');
    for (const [k, v] of keep) e.style.setProperty(k, v);
  }
  for (const img of root.querySelectorAll('img')) {
    const src = img.getAttribute('src') || '';
    if (/^cid:/i.test(src)) {
      const cid = cidOf(src.slice(4));
      const url = parts.has(cid) && rasterUrl(parts.get(cid));
      if (!url) img.remove();
      else {
        img.setAttribute('src', url);
        img.dataset.cid = cid;
      }
    } else {
      const url = isRaster(src) && sound(src);
      url ? img.setAttribute('src', url) : img.remove();
    }
  }
  for (const a of root.querySelectorAll('a[href]')) if (!safeLink(a.getAttribute('href'))) a.removeAttribute('href');
  return root.innerHTML;
}
export function fromEditor(element) {
  const copy = element.cloneNode(true);
  for (const img of copy.querySelectorAll('img[data-cid]')) {
    img.setAttribute('src', 'cid:' + img.dataset.cid);
    img.removeAttribute('data-cid');
  }
  return copy.innerHTML;
}
