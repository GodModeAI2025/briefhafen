// The right side: one conversation, newest message on top. Foreign markup only ever goes through frame.js.
import { h, icon, button, iconButton, menu, below, ask, save, size, toast } from './dom.js';
import { avatar, nameOfPerson } from './list.js';
import { fullDate, shortDate } from './view.js';
import { prepare, frameOf } from './frame.js';
import { STATES } from './compose.js';
import { senderWarnings, fileRisk, safeLink, clean, bare, SAFE } from '../mail/check.js';
import { due } from '../mail/outbox.js';
import { inviteCard } from './events.js';
import { exchangeArea, openExchange } from './transfer.js';
import { FILE_LIMIT } from '../mail/transfer.js';

const DRAFT = ['edit', 'resend', 'delete'];
const BAR = ['reply', 'replyAll', 'forward', 'archive', 'delete', 'junk', 'move', 'flag', 'unread'];
const READ_AFTER = 700;
// Opened from a file, this page shares its store with every other page opened from one. Such an attachment could read all mail here.
const intrudes = (name) => location.protocol === 'file:' && !SAFE.test(name);
// Asks before foreign content lands on the disk under a name that can do harm.
export const maySave = async (name) =>
  !(intrudes(name) || fileRisk(name) === 'danger') || ask('Wirklich sichern?', (fileRisk(name) === 'danger'
    ? `„${name}“ kann beim Öffnen ein Programm starten.`
    : `Öffnest du „${name}“ danach in einem Browser, läuft der Inhalt womöglich als Seite und kann alles lesen und löschen, was Briefhafen hier gespeichert hat. Das liegt daran, dass Briefhafen gerade als Datei geöffnet ist.`) + ' Sichere die Datei nur, wenn du sie erwartet hast und den Absender kennst.', 'Trotzdem sichern', { danger: true });
const fileIcon = (name, risk) =>
  risk === 'danger' ? 'shield-alert' : /\.(png|jpe?g|gif|webp|heic|svg)$/i.test(name) ? 'file-image' : /\.(zip|7z|rar|gz|tgz)$/i.test(name) ? 'file-archive' : /\.(pdf|docx?|odt|txt|rtf|md)$/i.test(name) ? 'file-text' : 'file';
// Mail without colours of its own may follow the dark theme, everything else keeps its white paper.
const colourless = (root) => !root.querySelector('style,[bgcolor],[background],[color]') && ![...root.querySelectorAll('[style]')].some((e) => /color|background/i.test(e.getAttribute('style')));
const DARK = 'html{color-scheme:dark;background:#132c33;color:#e2edef}a{color:#8ad6e1}blockquote{border-color:#3c5b63}';

function framed(app, p, remote, title, lying) {
  const simple = colourless(p.root);
  const style = p.root.ownerDocument.createElement('style');
  // A letter laid out in tables brings its own margins.
  style.textContent = simple ? (app.dark() ? DARK : 'a{color:#0d5f6e}') : p.root.querySelector('body>table,body>center,body>div>table') ? 'body{padding:0}' : '';
  p.root.querySelector('head').append(style);
  const frame = frameOf(p, { remote, title, lying });
  frame.classList.toggle('paper', !simple);
  // Keys pressed after a click into the text would otherwise end in the frame.
  frame.addEventListener('load', () => frame.contentDocument?.addEventListener('keydown', app.onKey));
  return frame;
}
// Plain text goes into the page as text, only web addresses become links.
export function plain(text) {
  const out = h('div', { class: 'plain-text' });
  let at = 0;
  for (const hit of text.matchAll(/https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]]/g)) {
    const url = safeLink(hit[0]);
    out.append(text.slice(at, hit.index), url ? h('a', { href: url.href, target: '_blank', rel: 'noopener noreferrer' }, hit[0]) : hit[0]);
    at = hit.index + hit[0].length;
  }
  out.append(text.slice(at));
  return out;
}
// What somebody else wrote, in a mail or in an event: { warning, pictures, text } to put on the page, and the files the text shows itself.
// remote: pictures from the net may come, load: what the button does that allows it. warnings: () => what is known beside the text.
export function foreign(app, { html, text, files = [] }, { remote = false, load, title, about, warnings = () => [] }) {
  const p = html === undefined ? null : prepare({ html, files, remote });
  const careful = () => {
    const list = [...warnings(), ...(p?.lies || []).slice(0, 5).map(({ text, host }) => `Ein Link zeigt „${bare(text).replace(/\s+/g, ' ').trim().slice(0, 80)}“, führt aber zu ${host}.`)];
    return h('div', { class: 'warning', role: 'note', 'aria-label': 'Warnung', hidden: !list.length }, icon('triangle-alert'), h('div', {}, h('b', {}, 'Vorsicht bei ' + about), h('ul', {}, list.map((w) => h('li', {}, w)))));
  };
  let warning = careful();
  return {
    used: p?.used,
    warning,
    pictures: p?.blocked && !remote ? h('div', { class: 'hint pictures' }, icon('image-off'), h('p', {}, 'Bilder aus dem Netz sind gesperrt. Beim Laden erfährt der Absender, wann und von wo du liest.'), button('Bilder laden', null, load)) : null,
    text: p ? framed(app, p, remote, title, () => (warning.replaceWith((warning = careful())))) : plain(text || ''),
  };
}

export function createReader(app, root) {
  const bar = h('div', { class: 'bar', role: 'toolbar', 'aria-label': 'Nachricht' });
  const main = h('div', { class: 'bar-main' });
  const more = iconButton('Mehr', 'ellipsis', (e) => menu(app.entries(app.MESSAGE_MENU, app.target()), ...below(e)), { 'aria-haspopup': 'menu' });
  bar.append(iconButton('Zurück zur Liste', 'arrow-left', app.back, { class: 'back' }), main, more);
  const sheet = h('div', { class: 'sheet', tabindex: '0', role: 'region', 'aria-label': 'Nachricht' });
  root.append(bar, sheet);

  let open = null; // { key, first, single }: what the person chose, everything else is read from the model
  let cards = new Map();
  let shown = '';
  let wasDark = null;
  let timer = 0;
  let waiting = 0;
  const heading = h('h2');
  const about = h('p', { class: 'about' });
  const stack = h('div', { class: 'stack' });

  const fresh = (m) => app.message(m.key) || (open?.hit && open.first.key === m.key ? open.first : null);
  // The row of the list, or the message on its own when a filter or a search hides it there.
  function rows() {
    if (!open) return [];
    const row = app.list.rowOf(open.key);
    if (row) return [row];
    const m = fresh(open.first);
    return m ? [{ key: m.key, message: m, list: [m] }] : [];
  }

  // Holding an arrow key runs through the list. The heads follow at once, texts are only fetched where it stops.
  function show(row, quick = false) {
    clearTimeout(timer);
    timer = 0;
    clearTimeout(waiting);
    waiting = quick ? setTimeout(() => {
      waiting = 0;
      for (const c of cards.values()) if (c.open && !c.body) load(c);
    }, 140) : 0;
    open = row && { key: row.key, first: row.message, hit: !app.message(row.key), single: !app.list.grouped() };
    cards = new Map();
    shown = '';
    stack.replaceChildren();
    sheet.scrollTop = 0;
    app.paint();
  }
  const messages = () => {
    const m = fresh(open.first) || app.list.rowOf(open.key)?.message;
    return m ? (open.single ? [m] : app.talk(m)) : [];
  };

  function render() {
    const marked = app.list.marked();
    const t = app.target();
    if (t.message?.draft) app.bar(main, DRAFT.filter((id) => !app.describe(id, t)?.off), t, (c, go) => (c.id === 'delete' ? iconButton : button)(c.label, c.icon, go));
    else app.bar(main, BAR, t);
    bar.hidden = !t.messages.length;
    more.disabled = !t.messages.length;
    if (marked) return several(marked);
    const list = open ? messages() : [];
    if (!list.length) {
      open = null;
      if (shown !== 'empty') sheet.replaceChildren(nothing());
      shown = 'empty';
      return;
    }
    if (shown !== 'talk') sheet.replaceChildren(h('header', { class: 'subject-line' }, heading, about), stack);
    shown = 'talk';
    const top = list[0];
    const subject = (list.find((m) => m.key === open.key) || top).subject || 'Ohne Betreff';
    if (heading.textContent !== subject) heading.textContent = subject;
    const places = [...new Set(list.map((m) => app.model.get('folders', m.account + '|' + m.folder)).filter(Boolean).map(app.nameOf))];
    const says = (list.length > 1 ? list.length + ' Nachrichten in ' : '') + places.join(', ');
    if (about.textContent !== says) about.textContent = says;
    if (wasDark !== app.dark()) {
      wasDark = app.dark();
      for (const c of cards.values()) if (c.body) fillBody(c);
    }
    const keys = new Set(list.map((m) => m.key));
    for (const [key, c] of cards) if (!keys.has(key)) (c.element.remove(), cards.delete(key));
    const first = !cards.size;
    let before = null;
    for (const m of list) {
      let c = cards.get(m.key);
      let was;
      if (c && c.message.sign !== m.sign) {
        // Written here, and written on or on its way by now. It stays as open as it was.
        was = c.open;
        c.element.remove();
        c = null;
      }
      if (!c) {
        // Open are the chosen one and everything unread, the rest stays one line high.
        cards.set(m.key, (c = { message: m, open: was ?? (first ? m.key === open.key || list.length === 1 || !m.read : !m.read), remote: false, body: null, fresh: !m.read }));
        c.element = h('article', { class: 'mail' });
        build(c, list.length > 1);
      } else if (c.message !== m) {
        const redraw = c.message.read !== m.read || c.message.flag !== m.flag || JSON.stringify(c.message.categories) !== JSON.stringify(m.categories);
        c.message = m;
        if (redraw) drawHead(c, list.length > 1);
      }
      if (c.several !== list.length > 1) drawHead(c, list.length > 1);
      const spot = before ? before.nextSibling : stack.firstChild;
      if (spot !== c.element) stack.insertBefore(c.element, spot);
      before = c.element;
    }
    // Something lay over it when its moment was up. Now it gets another one.
    if (!timer && [...cards.values()].some((c) => c.fresh && c.open && c.body)) seen();
  }
  const nothing = () => h('div', { class: 'blank' }, document.querySelector('#start .sign').cloneNode(true), h('p', {}, 'Keine Nachricht ausgewählt'), h('small', {}, 'Mit den Pfeiltasten geht es durch die Liste, ', h('kbd', {}, '?'), ' zeigt alle Tasten.'));
  function several(marked) {
    const sign = 'several' + marked.map((r) => r.key).join();
    if (shown === sign) return;
    shown = sign;
    sheet.replaceChildren(
      h('div', { class: 'blank several' }, h('div', { class: 'fan' }, marked.slice(0, 3).map((r) => h('div', {}, avatar(r.message.from), h('span', {}, h('b', {}, nameOfPerson(r.message.from)), r.message.subject || 'Ohne Betreff')))), h('p', {}, !marked.length ? 'Noch nichts markiert' : marked.length === 1 ? 'Eine Zeile markiert' : marked.length + ' Zeilen markiert'), h('small', {}, 'Die Knöpfe oben wirken auf alle. Escape hebt die Markierung auf.')),
    );
  }

  // ---- one message ----
  function build(c, several) {
    c.head = h('header', { class: 'mail-head' });
    c.box = h('div', { class: 'mail-body' });
    c.element.replaceChildren(c.head, c.box);
    drawHead(c, several);
    if (c.open && !waiting) load(c);
  }
  const list = (people) => people.map(nameOfPerson).join(', ') || 'niemanden';
  const exact = (people) => people.map((p) => (p.name && p.name !== p.address ? `${p.name} <${p.address}>` : p.address)).join(', ');
  function drawHead(c, several) {
    const m = c.message;
    c.several = several;
    c.element.className = 'mail' + (c.open ? ' open' : '') + (m.read ? '' : ' unread');
    c.element.setAttribute('aria-label', 'Nachricht von ' + nameOfPerson(m.from) + ', ' + fullDate(m.at));
    const flip = () => {
      c.open = !c.open;
      drawHead(c, several);
      if (c.open && !c.body) load(c);
    };
    const act = (id) => {
      const d = app.describe(id, one(c));
      return d && iconButton(d.label, d.icon, () => app.run(id, one(c)), { dataset: { command: id } });
    };
    const to = m.to.length || m.cc.length ? 'an ' + list([...m.to, ...m.cc].slice(0, 3)) + (m.to.length + m.cc.length > 3 ? ` und ${m.to.length + m.cc.length - 3} weitere` : '') : 'ohne Empfänger';
    const focus = c.head.contains(document.activeElement) && document.activeElement.className;
    c.head.replaceChildren(
      ...[
        avatar(m.from),
        h('div', { class: 'people' },
          h('p', {}, h('b', {}, nameOfPerson(m.from)), m.draft && h('em', {}, STATES[m.state] || 'Entwurf')),
          c.open && nameOfPerson(m.from) !== m.from.address && h('p', { class: 'address' }, m.from.address),
          c.open && !!m.categories?.length && h('p', { class: 'address mail-tags' }, icon('tag'), ' ', m.categories.join(' · ')),
          c.open
            ? h('button', { type: 'button', class: 'to', 'aria-expanded': String(!!c.details), onclick: () => ((c.details = !c.details), drawHead(c, several)) }, h('span', {}, to), icon('chevron-down'))
            : h('p', { class: 'peek' }, m.preview)),
        h('div', { class: 'when' }, m.importance === 'high' && h('span', { class: 'high', title: 'Wichtig' }, icon('circle-alert')), m.flag === 'flagged' && h('span', { class: 'flagged', title: 'Gekennzeichnet' }, icon('flag')), h('time', { title: fullDate(m.at) }, c.open ? fullDate(m.at) : shortDate(m.at))),
        c.open && !m.draft && act('reply'),
        c.open && iconButton('Mehr zu dieser Nachricht', 'ellipsis', (e) => menu(app.entries(app.MESSAGE_MENU, one(c)), ...below(e)), { class: 'more', 'aria-haspopup': 'menu' }),
        several && iconButton(c.open ? 'Zuklappen' : 'Aufklappen', c.open ? 'chevron-down' : 'chevron-right', flip, { class: 'flip', 'aria-expanded': String(c.open) }),
        c.open && c.details && h('dl', { class: 'details' }, details(c).filter(([, v]) => v).map(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])),
      ].filter(Boolean),
    );
    // The whole line opens a closed message, the button is there for the keyboard.
    c.head.onclick = several && !c.open ? (e) => e.target.closest('button') || flip() : null;
    if (focus) c.head.querySelector('.' + focus.trim().split(' ').at(-1))?.focus();
  }
  const details = (c) => [
    ['Von', exact([c.message.from])],
    ['An', exact(c.message.to)],
    ['Cc', exact(c.message.cc)],
    ['Bcc', exact(c.body?.bcc || [])],
    ['Antwort an', exact(c.body?.replyTo || [])],
    ['Datum', fullDate(c.message.at)],
  ];
  const one = (c) => ({ message: c.message, messages: [c.message], heads: [c.message], rows: rows() });

  async function load(c) {
    const slow = setTimeout(() => c.box.replaceChildren(h('div', { class: 'skeleton', role: 'status', 'aria-label': 'Nachricht wird geholt' }, h('i'), h('i'), h('i'))), 150);
    try {
      c.body = (await app.body(c.message)) || { text: '', files: [] };
      clearTimeout(slow);
      fillBody(c);
      if (c.details) drawHead(c, c.several);
      seen();
    } catch (e) {
      clearTimeout(slow);
      c.box.replaceChildren(h('div', { class: 'hint', role: 'alert' }, icon('cloud-off'), h('p', {}, 'Der Text ist noch nicht hier. ' + e.message), button('Noch einmal', null, () => load(c))));
    }
  }
  // Read is what was really in view for a moment. This is no step to take back,
  // and it never touches a message that the person marked as unread meanwhile.
  function seen() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = 0;
      if (document.hidden || !root.offsetParent || app.list.marked()) return;
      const messages = [...cards.values()].filter((c) => c.fresh && c.open && c.body).map((c) => ((c.fresh = false), c.message)).filter((m) => !m.read);
      if (messages.length) app.attempt(async () => (await app.adopt(messages), await app.actions.patch(messages, { read: true })));
    }, READ_AFTER);
  }

  function fillBody(c) {
    const { message: m, body } = c;
    const load = () => {
      c.remote = true;
      fillBody(c);
      sheet.focus({ preventScroll: true });
      if (app.trial) toast('Im Probierpostfach führen die Bildadressen ins Leere, deshalb bleiben die Felder grau.');
    };
    const { used, warning, pictures, text } = foreign(app, body, { remote: c.remote, load, title: 'Text der Nachricht', about: 'dieser Nachricht', warnings: () => (m.local ? [] : senderWarnings(m, body)) });
    const files = body.files.filter((f) => !used?.has(f.id));
    c.box.replaceChildren(...[
      m.local && m.state !== 'draft' && state(m),
      warning,
      body.invite && inviteCard(app, m, body.invite),
      pictures,
      files.length > 0 && h('ul', { class: 'files', 'aria-label': 'Anhänge' }, files.map((f) => h('li', {}, attachment(m, f)))),
      text,
    ].filter(Boolean));
  }
  // What the outbox is doing with it, in words.
  function state(m) {
    const d = app.model.get('drafts', m.id);
    const a = app.account(m);
    const apart = m.state !== 'stopped' && !app.linked(a);
    const says = apart
      ? m.state === 'waiting'
        ? 'Die Nachricht geht hinaus, sobald das Postfach verbunden ist.'
        : 'Der Versand wurde unterbrochen. Verbinde das Postfach, dann klärt Briefhafen, ob sie hinausging.'
      : m.state === 'waiting'
        ? d.error
          ? d.error + ' Briefhafen versucht es von selbst wieder, solange diese Seite offen ist.'
          : due(d)
            ? 'Wird gleich gesendet.'
            : d.scheduled
              ? 'Versand geplant für ' + fullDate(d.sendAt) + '. Bis dahin kannst du sie zurückholen. Briefhafen muss zum Versand offen sein.'
              : `Wird um ${new Date(d.sendAt).toLocaleTimeString('de-DE')} Uhr gesendet. Bis dahin kannst du sie zurückholen.`
        : {
            running: 'Die Nachricht ist gerade auf dem Weg zu Microsoft und lässt sich nicht mehr zurückholen.',
            unsure: 'Beim Senden ist die Verbindung abgerissen. Ob die Nachricht hinausging, klärt Briefhafen in den nächsten Minuten. Bis dahin sendet es sie nicht noch einmal, sonst käme sie womöglich doppelt an.',
            stopped: 'Angehalten. ' + (d.error || ''),
          }[m.state];
    return h('div', { class: m.state === 'stopped' ? 'warning' : 'hint', role: 'note' }, icon(m.state === 'stopped' ? 'triangle-alert' : 'clock-arrow-up'), h('p', {}, says), apart && button('Verbinden', null, () => app.attempt(() => app.reconnect(a))));
  }

  function attachment(m, f) {
    const name = clean(f.name) + (f.kind === 'item' && !/\.eml$/i.test(f.name) ? '.eml' : '');
    const risk = !intrudes(name) ? fileRisk(name) : fileRisk(name) ? 'danger' : 'careful';
    const note = f.kind === 'link' ? 'liegt in der Cloud, nur über Outlook erreichbar' : size(f.size) + (risk === 'danger' ? ', kann Schaden anrichten' : risk === 'careful' ? ', nur aus sicherer Quelle öffnen' : '');
    const face = [icon(fileIcon(name, risk)), h('span', {}, h('b', {}, name), h('small', {}, note))];
    // In a draft from the mailbox some files are known by name only.
    if (f.kind === 'link' || (m.local && !f.blob)) return h('div', { class: 'file' }, face);
    const download = h('button', { type: 'button', class: 'file ' + risk, title: name + ' sichern', onclick: () => app.attempt(() => keep(m, f, name)) }, face, icon('download'));
    const area = exchangeArea(name);
    if (!area || f.size > FILE_LIMIT || !app.online().some(a => app.isOn(a, area))) return download;
    return h('div', { class: 'inline-actions' }, download, button(area === 'calendar' ? 'Termin ansehen' : 'vCard ansehen', area === 'calendar' ? 'calendar-days' : 'user', () => app.attempt(async () => {
      const current = app.model;
      const blob = await attachmentData(m, f);
      if (app.model === current) await openExchange(app, area, blob);
    })));
  }
  async function attachmentData(m, f) {
    const bytes = f.blob ? f.blob : f.data === undefined ? await app.engine(m.account).sync.download(m, f) : Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0));
    return new Blob([bytes], { type: 'application/octet-stream' });
  }
  async function keep(m, f, name) {
    if (await maySave(name)) save(await attachmentData(m, f), name);
  }

  // Prints from a frame of its own, so only the message ends up on paper. Without scripts inside it may open the print dialog.
  async function print(m) {
    const body = await app.body(m);
    const remote = !!cards.get(m.key)?.remote;
    const text = h('pre', {}, body.text || '').outerHTML;
    const p = prepare({ html: body.html ?? text, files: body.files, remote });
    const doc = p.root.ownerDocument;
    const head = doc.createElement('div');
    // In a tree of its own, where the styles of the letter do not reach. On the outside every property is taken, so none is left to hide it with.
    // shortcut: a letter that lays something over the whole page still covers it, a second page for the head would end that.
    const own = 'shadowRootMode' in HTMLTemplateElement.prototype;
    const inside = own ? head.appendChild(doc.createElement('template')) : null;
    if (own) {
      inside.setAttribute('shadowrootmode', 'open');
      head.setAttribute('style', 'all:initial!important;display:block!important');
    }
    const paper = own ? inside.content.appendChild(doc.createElement('div')) : head;
    paper.setAttribute('style', 'font:13px/1.5 system-ui,sans-serif;color:#000;border-bottom:1px solid #999;margin:0 0 16px;padding:0 0 10px');
    const line = (tag, value) => {
      const e = doc.createElement(tag);
      e.textContent = value;
      paper.append(e);
    };
    line('h1', m.subject || 'Ohne Betreff');
    paper.firstChild.setAttribute('style', 'font-size:20px;margin:0 0 8px');
    for (const [k, v] of details({ message: m, body })) if (v && k !== 'Antwort an') line('div', k + ': ' + v);
    p.root.querySelector('body').prepend(head);
    const frame = frameOf(p, { remote, title: 'Druckansicht' });
    frame.setAttribute('sandbox', 'allow-same-origin allow-modals');
    frame.className = 'print-frame';
    frame.tabIndex = -1;
    frame.setAttribute('aria-hidden', 'true');
    frame.addEventListener('load', () => {
      frame.contentWindow.focus();
      frame.contentWindow.print();
    });
    document.querySelector('.print-frame')?.remove();
    document.body.append(frame);
  }

  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  return {
    show,
    render,
    rows,
    print,
    focus: () => sheet.focus({ preventScroll: true }),
    page: (by) => sheet.scrollBy({ top: by * sheet.clientHeight * 0.86, behavior: calm.matches ? 'auto' : 'smooth' }),
  };
}
