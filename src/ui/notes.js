import { h, icon, button, field, dialog, ask } from './dom.js';
import { accountPicker, enabled, input, areaText, categories, editDialog, saveRecord } from './forms.js';
import { records, tags } from './records.js';
import { foreign, plain } from './reader.js';
import { fullDate } from './view.js';

const title = (n) => n.title || n.text?.split('\n')[0]?.slice(0, 100) || 'Ohne Titel';
const lines = [['Titel', (n) => n.title], ['Text', (n) => n.text], ['Kategorien', tags]];
const view = (app, data, name) => {
  const { text, warning } = foreign(app, data, { title: name, about: 'dieser Notiz' });
  return h('div', { class: 'card-text' }, warning, text);
};

// Erst ein Druck auf das Buch ruft OneNote auf. Bereits gelesene Abschnitte bleiben ohne Netz zugänglich.
async function notebook(app, a) {
  const books = app.engine(a.key).areas.onenote;
  const list = h('div', { class: 'notebook-tree' });
  const reader = h('div', { class: 'notebook-text' });
  const info = h('p', { class: 'soft', role: 'status' });
  const tree = () => app.model.all('onenote').filter((x) => x.account === a.key).sort((x, y) => x.order - y.order);
  let page = 0;
  let section = '';
  let current = '';
  const get = async (label, work) => {
    const n = ++page;
    info.textContent = label;
    try {
      await work();
      if (n === page) info.textContent = '';
    } catch (e) {
      if (n === page) info.textContent = e.message + ' Bereits geladene Inhalte bleiben lesbar.';
    }
    return page === n;
  };
  async function open(p) {
    current = p.key;
    reader.replaceChildren(h('h3', {}, p.name));
    draw();
    let data;
    if (!await get('Seite wird geladen …', async () => (data = await books.page(p))) || !reader.isConnected) return;
    if (p.link) reader.append(h('a', { href: p.link, rel: 'noopener noreferrer', target: '_blank' }, 'In OneNote öffnen · ', new URL(p.link).hostname));
    if (data) {
      if (data.missing) reader.append(h('p', { class: 'soft' }, 'Nicht alle Bilder sind verfügbar.'));
      reader.append(view(app, data, 'Seite aus OneNote'));
    }
    reader.querySelector('h3').scrollIntoView({ block: 'nearest' });
  }
  async function select(s) {
    section = s.id;
    current = '';
    reader.replaceChildren(h('h3', {}, s.name));
    if (!await get('Seiten werden geladen …', () => books.pages(s))) return;
    draw();
    if (!tree().some((x) => x.parent === s.id)) reader.append(h('p', {}, 'Keine Seiten geladen.'));
  }
  function draw() {
    const rows = tree();
    const before = list.contains(document.activeElement) && document.activeElement.dataset.id;
    const kids = (parent, depth) => rows.filter((x) => x.parent === parent).map((x) => {
      if (x.kind === 'page' && x.parent !== section) return null;
      const style = 'padding-left:' + Math.min(depth, 4) * 9 + 'px';
      if (['book', 'group'].includes(x.kind)) return h('div', { style }, h('b', {}, x.name), kids(x.id, depth + 1));
      return [button(x.name, x.kind === 'section' ? 'folder' : 'file-text', () => app.attempt(() => x.kind === 'section' ? select(x) : open(x)), {
        dataset: { id: x.id }, style, 'aria-current': x.key === current || (x.id === section && !current) ? 'true' : null,
      }), x.kind === 'section' && section === x.id && kids(x.id, depth + 1)];
    });
    list.replaceChildren(...kids('', 0).flat(Infinity).filter(Boolean));
    if (!list.childElementCount) list.append(h('p', {}, 'Keine Notizbücher geladen.'));
    if (before) list.querySelector('[data-id="' + CSS.escape(before) + '"]')?.focus({ preventScroll: true });
  }
  draw();
  reader.append(h('p', {}, 'Wähle einen Abschnitt und dann eine Seite. Änderungen sind in OneNote möglich.'));
  const done = dialog({
    title: 'OneNote · ' + a.address, wide: true, body: [info, h('div', { class: 'notebook' }, list, reader)],
    buttons: [{ label: 'Schließen', main: true }],
  });
  get('Notizbücher werden geladen …', () => books.tree()).then((ok) => ok && draw());
  await done;
  page++;
}

export function createNotesView(app) {
  async function edit(record, { mail, filter } = {}) {
    const mailbox = accountPicker(enabled(app, 'notes'), record?.account || mail?.account || filter?.slice(8));
    const save = saveRecord(app, 'notes', record);
    const name = input(record?.title || mail?.subject);
    const text = areaText(record?.text || mail?.preview, 10);
    const cats = categories(record || {});
    const rich = record?.styled || record?.pictures;
    const key = await editDialog({
      title: record ? 'Notiz bearbeiten' : 'Neue Notiz', focus: name,
      body: [!record && field('Postfach', mailbox), field('Titel', name),
        rich && h('p', { class: 'warning' }, 'Wenn du den Text änderst, gehen Gestaltung und Bilder verloren.'),
        field('Notiz', text, mail ? 'Aus der Nachricht wurde der Vorschautext übernommen.' : ''), cats.field],
      run: async () => {
        if (!text.value.trim() && !name.value.trim()) throw Error('Die Notiz ist noch leer.');
        if (rich && text.value !== text.defaultValue && !(await ask('Nur Text behalten?', 'Die Gestaltung und eingebettete Bilder gehen verloren.', 'Nur Text speichern'))) return false;
        return save(mailbox.value, { title: name.value.trim(), text: text.value, categories: cats.read() });
      },
    });
    if (key) app.showItem('notes', key);
  }
  app.register({
    mailNote: { label: 'Notiz aus Nachricht', icon: 'notebook', when: ({ message }) => !!message && enabled(app, 'notes').length, run: ({ message }) => edit(null, { mail: message }) },
  });
  return records(app, 'notes', {
    one: 'Notiz', newLabel: 'Neue Notiz', all: 'Kurznotizen', symbol: 'notebook', empty: 'Wähle eine Notiz aus.',
    title, lines, edit, match: (r, q) => [r.title, r.text, tags(r)].join(' ').toLowerCase().includes(q),
    order: (a, b) => (b.at || Infinity) - (a.at || Infinity) || title(a).localeCompare(title(b), 'de'),
    badge: () => icon('sticky-note'), sub: (r) => r.text || tags(r),
    draw: (n) => [
      n.at && h('p', { class: 'soft' }, 'Geändert am ' + fullDate(n.at)),
      n.pictures && h('p', { class: 'hint' }, icon('image-off'), 'Die Bilder dieser Kurznotiz sind nur in Outlook verfügbar.'),
      n.html && !n.pending ? view(app, { html: n.html }, 'Kurznotiz') : plain(n.text || ''),
      tags(n) && h('p', { class: 'soft' }, tags(n)),
    ],
    groups: (all) => [...new Set(all.flatMap((c) => c.categories || []))].sort().map((tag) => ({ key: 'tag:' + tag, label: tag, icon: 'flag', test: (c) => c.categories?.includes(tag) })),
    side: (homes) => homes.map((a) => button('OneNote' + (homes.length > 1 ? ' · ' + a.name : ''), 'notebook', () => app.attempt(async () => {
      const current = app.account({ account: a.key });
      if (!app.isOn(current, 'onenote')) await app.turn(current, 'onenote', true);
      if (app.isOn(app.account({ account: a.key }), 'onenote')) await notebook(app, current);
    }), { class: 'group-button' })),
  });
}
