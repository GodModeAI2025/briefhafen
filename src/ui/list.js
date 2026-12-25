// The message list. Only the rows in sight are in the document, so 20,000 messages scroll like twenty.
import { h, icon, button, iconButton, menu, below } from './dom.js';
import { buildRows, forServer, FILTERS, SORTS, shortDate } from './view.js';
import { STATES } from './compose.js';
import { bare } from '../mail/check.js';

const WORDS = ['von:', 'an:', 'betreff:', 'kategorie:', 'hat:anhang', 'ist:ungelesen', 'vor:', 'nach:'];
const AHEAD = 400;
const OUT = ['sentitems', 'drafts', 'outbox'];

// Initials on a calm colour taken from the address, so the same person always looks the same.
export function avatar(p) {
  const words = (p.name || p.address).replace(/<.*|[^\p{L}\p{N} .@-]/gu, '').split(/[\s.@-]+/).filter(Boolean);
  let hue = 7;
  for (const c of (p.address || p.name).toLowerCase()) hue = (hue * 31 + c.codePointAt(0)) % 360;
  return h('span', { class: 'avatar', style: '--hue:' + hue, 'aria-hidden': 'true' }, h('span', {}, ((words[0]?.[0] || '?') + (words.length > 1 && p.name ? words.at(-1)[0] : '')).toUpperCase()));
}
// A name that looks like an address is no name but a trap, or the address once more.
export const nameOfPerson = (p) => (p.name && !(p.address && bare(p.name).includes('@')) ? p.name : p.address) || 'Unbekannt';

export function createList(app, root) {
  const start = { query: '', filter: 'all', sort: 'date', reverse: false, threads: true, hits: null, more: '' };
  const view = { ...start };
  let rows = [];
  let tops = [];
  let height = 0;
  let count = 0;
  let place = new Map(); // key of any message -> index of its row
  let current = '';
  let anchor = '';
  let picked = new Set();
  let marking = false; // 'tap' when chosen from the menu: a plain click marks until the person ends it
  let kept = new Set();
  let sign = '';
  const drawn = new Map();
  const finished = new Set(); // folders without anything older on the server

  const field = h('input', { type: 'search', placeholder: 'Suchen', 'aria-label': 'Nachrichten durchsuchen', autocomplete: 'off', spellcheck: 'false', 'aria-describedby': 'words' });
  const words = h('div', { class: 'words', id: 'words' }, h('span', {}, 'Eingrenzen mit'), WORDS.map((w) => h('button', { type: 'button', onclick: () => insert(w) }, w)));
  const title = h('h2');
  const info = h('p', { class: 'info', role: 'status' });
  const head = h('div', { class: 'list-head' });
  const sorter = iconButton('Sortieren', 'arrow-up-down', (e) => menu(sorts(), ...below(e)), { 'aria-haspopup': 'menu' });
  const tools = h('div', { class: 'tools' });
  const normal = h('div', { class: 'heading' }, iconButton('Ordner', 'menu', () => app.go('folders'), { class: 'open-side' }), h('div', {}, title, info), tools, iconButton('Neue Nachricht', 'pen-line', () => app.run('new'), { class: 'write-here' }), sorter);
  const marks = h('div', { class: 'marking', role: 'toolbar', 'aria-label': 'Markierte Nachrichten' });
  const chosen = h('b');
  const marksBar = h('div', { class: 'marks-bar' });
  marks.append(iconButton('Markierung aufheben', 'x', () => (unmark(), focus())), chosen, marksBar);
  const tabs = h('div', { class: 'tabs', role: 'group', 'aria-label': 'Filter' }, Object.entries(FILTERS).map(([k, [label]]) => h('button', { type: 'button', dataset: { filter: k }, onclick: () => set({ filter: k }) }, label)));
  const box = h('div', { class: 'rows', role: 'listbox', tabindex: '0', 'aria-multiselectable': 'true', 'aria-label': 'Nachrichten' });
  const end = h('div', { class: 'list-end' });
  const scroller = h('div', { class: 'scroller' }, box, end);
  head.append(h('div', { class: 'search' }, icon('search'), field, h('kbd', { 'aria-hidden': 'true' }, '/')), words, normal, marks, tabs);
  root.append(head, scroller);

  // ---- what is shown ----
  function set(change) {
    Object.assign(view, change);
    kept = new Set();
    scroller.scrollTop = 0;
    unmark();
    app.paint();
  }
  function reset() {
    Object.assign(view, start, { sort: view.sort, reverse: view.reverse, threads: view.threads });
    field.value = '';
    current = anchor = '';
    picked = new Set();
    marking = false;
    kept = new Set();
    sign = '';
    scroller.scrollTop = 0;
  }
  // By class and not by :focus-within. Between two focused places there is a moment without any, and in it the row was gone.
  const wording = () => head.classList.toggle('wording', !!document.activeElement?.closest('.search, .words'));
  head.addEventListener('focusin', wording);
  head.addEventListener('focusout', () => setTimeout(wording));
  let typing = 0;
  const typed = () => set({ query: field.value, hits: null, more: '' });
  field.addEventListener('input', () => {
    clearTimeout(typing);
    typing = setTimeout(typed, field.value ? 140 : 0);
  });
  field.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && field.value) {
      field.value = '';
      typed();
    } else if (e.key === 'Escape') focus();
    else if (e.key === 'ArrowDown' || e.key === 'Enter') {
      clearTimeout(typing);
      if (field.value !== view.query) typed();
      app.list.render();
      focus();
      if (!place.has(current)) step(0, e);
    } else return;
    e.preventDefault();
  });
  function insert(word) {
    field.value = (field.value.trim() + ' ' + word).trim() + (word.endsWith(':') ? '' : ' ');
    field.focus();
    typed();
  }
  const sorts = () => [
    ...Object.entries(SORTS).map(([k, [label]]) => ({ label: 'Nach ' + (k === 'from' && OUT.includes(app.folder()?.role) ? 'Empfänger' : label), one: true, on: view.sort === k, run: () => set({ sort: k }) })),
    '-',
    { label: 'Reihenfolge umkehren', on: view.reverse, run: () => set({ reverse: !view.reverse }) },
    { label: 'Gespräche zusammenfassen', on: view.threads, run: () => set({ threads: !view.threads }) },
    '-',
    { label: 'Nachrichten markieren', icon: 'check', run: () => ((marking = 'tap'), (picked = new Set()), app.paint()) },
  ];
  const grouped = () => view.threads && view.sort === 'date' && !view.query.trim();

  const size = (name) => parseFloat(getComputedStyle(root).getPropertyValue(name));
  let sizes = '';
  function compute() {
    const { model } = app;
    const measure = [size('--row'), size('--group')];
    const now = [model.version, app.folderKey, app.online().length, view.query, view.filter, view.sort, view.reverse, view.threads, view.hits?.length, view.filter === 'all' ? '' : [...kept], new Date().toDateString(), measure].join('|');
    if (now === sign) return;
    sign = now;
    sizes = measure.join();
    const query = view.query.trim();
    const pass = FILTERS[view.filter][1];
    // What is being read stays, even if it no longer fits the filter.
    const list = app.scope(!!query).filter((m) => pass(m) || kept.has(m.key));
    rows = buildRows(list, { query, sort: view.sort, reverse: view.reverse, threads: view.threads, who: (m) => nameOfPerson(person(m)) });
    if (view.hits) {
      const here = new Set(rows.flatMap((r) => (r.list || []).map((m) => m.key)));
      const extra = view.hits.map((m) => app.message(m.key) || m).filter((m) => !here.has(m.key));
      if (extra.length) rows.push({ type: 'head', key: 'head:server', label: 'Auf dem Server gefunden' }, ...extra.map((m) => ({ type: 'mail', key: m.key, message: m, list: [m] })));
    }
    place = new Map();
    tops = [];
    height = 0;
    count = 0;
    rows.forEach((r, i) => {
      tops.push(height);
      height += measure[r.type === 'head' ? 1 : 0];
      if (r.type === 'head') return;
      r.at = ++count;
      for (const m of r.list) place.set(m.key, i);
    });
    // A row is named after its newest message. When a new one arrives, marks follow to the new name.
    const renamed = (key) => rows[place.get(key)]?.key || '';
    current = renamed(current);
    anchor = renamed(anchor);
    const had = picked.size;
    picked = new Set([...picked].map(renamed).filter(Boolean));
    if (had && !picked.size) marking = false;
    box.style.height = height + 'px';
  }

  // ---- drawing ----
  const outgoing = (m) => OUT.includes(app.roleOf(m));
  const person = (m) => (outgoing(m) && m.to[0]) || m.from;
  const who = (m) => (outgoing(m) ? 'An ' + (m.to.map(nameOfPerson).join(', ') || 'niemanden') : nameOfPerson(m.from));
  function facts(r) {
    const m = r.message;
    const elsewhere = view.query.trim() && !app.places(app.folder()).some((f) => f.account === m.account && f.id === m.folder);
    return {
      who: who(m),
      person: person(m),
      subject: m.subject || 'Ohne Betreff',
      preview: m.preview,
      time: shortDate(m.at),
      n: grouped() ? app.talk(m).length : 1,
      where: elsewhere ? app.nameOf(app.model.get('folders', m.account + '|' + m.folder) || { name: '' }) : app.folder()?.all ? app.account(m)?.address : '',
      unread: r.list.some((x) => !x.read),
      flag: r.list.some((x) => x.flag === 'flagged'),
      later: r.list.some((x) => app.remind.mailDate(x)),
      files: r.list.some((x) => x.files),
      high: r.list.some((x) => x.importance === 'high'),
      draft: m.draft && (STATES[m.state] || 'Entwurf'),
    };
  }
  let ids = 0;
  function paintRow(r, i) {
    const f = facts(r);
    const on = picked.has(r.key);
    const at = r.key === current;
    const look = JSON.stringify([f, on, at, marking, count, r.at]);
    let d = drawn.get(r.key);
    if (!d) {
      d = { element: h('div', { id: 'row' + ++ids, role: 'option', draggable: true, dataset: { key: r.key } }), look: '' };
      drawn.set(r.key, d);
    }
    const e = d.element;
    if (d.look !== look) {
      d.look = look;
      e.className = 'row' + (f.unread ? ' unread' : '') + (on ? ' on' : '') + (at ? ' at' : '');
      e.setAttribute('aria-selected', String(on));
      e.setAttribute('aria-posinset', r.at);
      e.setAttribute('aria-setsize', count);
      e.replaceChildren(
        ...[
          h('i', { class: 'dot' }),
          h('span', { class: 'spoken' }, [f.unread && 'Ungelesen', f.high && 'Wichtig', f.flag && 'Gekennzeichnet', f.later && 'Wiedervorlage', f.files && 'Mit Anhang'].filter(Boolean).join(', ')),
          h('span', { class: 'pick' }, avatar(f.person), h('span', { class: 'tick' }, icon('check'))),
          h('span', { class: 'who' }, h('b', {}, f.who), f.n > 1 && h('span', { class: 'n' }, String(f.n), h('span', { class: 'spoken' }, ' Nachrichten'))),
          h('span', { class: 'signs' }, f.high && h('span', { class: 'high' }, icon('circle-alert')), f.flag && h('span', { class: 'flagged' }, icon('flag')), f.later && h('span', { title: 'Wiedervorlage' }, icon('clock')), f.files && icon('paperclip'), h('time', {}, f.time)),
          h('span', { class: 'subject' }, f.draft && h('em', {}, f.draft + ' '), f.subject),
          h('span', { class: 'preview' }, f.where && h('span', { class: 'where' }, f.where), f.preview),
        ].filter(Boolean),
      );
    }
    if (d.top !== tops[i]) e.style.transform = 'translateY(' + (d.top = tops[i]) + 'px)';
    return e;
  }
  function paintHead(r, i) {
    let d = drawn.get(r.key);
    if (!d) drawn.set(r.key, (d = { element: h('div', { class: 'group', role: 'presentation' }, r.label) }));
    if (d.top !== tops[i]) d.element.style.transform = 'translateY(' + (d.top = tops[i]) + 'px)';
    return d.element;
  }
  // First row that reaches below y.
  const rowAt = (y) => {
    let low = 0;
    let high = tops.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      tops[middle] <= y ? (low = middle) : (high = middle - 1);
    }
    return low;
  };
  function fill() {
    const y = scroller.scrollTop;
    const seen = new Set();
    let before = null;
    for (let i = rowAt(y - AHEAD); i < rows.length && tops[i] < y + scroller.clientHeight + AHEAD; i++) {
      const r = rows[i];
      const e = r.type === 'head' ? paintHead(r, i) : paintRow(r, i);
      seen.add(r.key);
      const spot = before ? before.nextSibling : box.firstChild;
      if (spot !== e) box.insertBefore(e, spot);
      before = e;
    }
    for (const [key, d] of drawn)
      if (!seen.has(key)) {
        d.element.remove();
        drawn.delete(key);
      }
    const a = drawn.get(current)?.element.id;
    a ? box.setAttribute('aria-activedescendant', a) : box.removeAttribute('aria-activedescendant');
  }
  scroller.addEventListener('scroll', fill, { passive: true });
  new ResizeObserver(() => requestAnimationFrame(() => (sizes !== [size('--row'), size('--group')].join() ? app.paint() : fill()))).observe(scroller);

  function render() {
    const f = app.folder();
    compute();
    const query = view.query.trim();
    title.textContent = query ? 'Suche' : f ? app.nameOf(f) : 'Nachrichten';
    const c = app.count(f);
    const says = query
      ? (count === 1 ? 'Ein Treffer' : count.toLocaleString('de-DE') + ' Treffer') + (view.hits ? '' : ' im Geladenen')
      : (c.total === 1 ? 'Eine Nachricht' : c.total.toLocaleString('de-DE') + ' Nachrichten') + (c.unread && !['sentitems', 'deleteditems'].includes(f?.role) ? ', ' + c.unread.toLocaleString('de-DE') + ' ungelesen' : '');
    if (info.textContent !== says) info.textContent = says;
    head.classList.toggle('searching', !!query);
    head.classList.toggle('marked', marking);
    chosen.textContent = picked.size + ' markiert';
    if (marking) app.bar(marksBar, ['archive', 'delete', 'move', 'flag', 'unread', 'junk'], app.target());
    app.bar(tools, query ? [] : ['empty'], app.target());
    tools.hidden = !!tools.querySelector(':disabled') || !tools.firstChild;
    for (const b of tabs.children) b.setAttribute('aria-pressed', String(b.dataset.filter === view.filter));
    fill();
    finish(f, query);
  }
  // Below the last row: nothing there, still loading, older ones, or the search on the server.
  let endSign = '';
  function finish(f, query) {
    const online = app.places(f).filter((x) => app.account(x)?.kind === 'graph');
    const engines = online.map((x) => app.engine(x.account));
    const failed = engines.some((e) => e.error);
    const waiting = online.some((x) => !x.sync?.done);
    const older = waiting || query ? [] : online.filter((x) => !finished.has(x.key) && x.total > app.model.count(x).total);
    const wish = query ? forServer(query) : null;
    const missing = query ? online.flatMap((x) => app.model.folders(x.account)).filter((x) => !x.sync?.done && !app.HIDDEN.includes(x.role)).length : 0;
    const now = JSON.stringify([f?.key, count, waiting, failed, older.length, query, view.filter, view.more, !!view.hits, missing]);
    if (now === endSign) return;
    endSign = now;
    const parts = [];
    if (!count) {
      const text = waiting && !query ? (failed ? 'Dieser Ordner war hier noch nie geladen.' : 'Nachrichten werden geholt') : query ? 'Nichts Passendes im Geladenen' : view.filter !== 'all' ? 'Nichts davon in diesem Ordner' : 'Hier liegt nichts';
      parts.push(h('p', { class: 'nothing' }, icon(waiting && !query ? (failed ? 'cloud-off' : 'refresh-cw') : query ? 'search' : 'mail-check'), text));
    }
    if (online.length && query && !view.hits) {
      if (wish.text) parts.push(button(view.more || 'Auf dem Server suchen', 'server', () => server(f, engines, query, wish), { disabled: !!view.more }));
      parts.push(h('small', {}, `Bisher durchsucht: die letzten ${app.model.setting('days', 90)} Tage und was du an Älterem geladen hast.`
        + (missing ? (missing === 1 ? ' Ein Ordner fehlt noch.' : ` ${missing} Ordner fehlen noch.`) : '')
        + (wish.text ? '' : ' Nur danach kann der Server nicht suchen, nimm ein Wort dazu.')));
    }
    if (query && view.hits && (view.full || !view.hits.length)) parts.push(h('small', {}, view.full ? 'Mehr als 100 Treffer schickt der Server nicht auf einmal. Mit einem Wort mehr werden es weniger.' : 'Auch auf dem Server ist nichts zu finden.'));
    if (older.length)
      parts.push(button(view.more || 'Ältere Nachrichten laden', 'chevron-down', async () => {
        view.more = 'Wird geladen';
        app.paint();
        await app.attempt(async () => {
          for (const x of older) if (!(await app.engine(x.account).sync.older(x.id))) finished.add(x.key);
        });
        view.more = '';
        app.paint();
      }, { disabled: !!view.more }));
    end.replaceChildren(...parts);
    end.classList.toggle('alone', !count);
  }
  async function server(f, engines, query, wish) {
    view.more = 'Der Server sucht';
    app.paint();
    await app.attempt(async () => {
      const found = await Promise.all(engines.map((e) => e.sync.search(wish.text)));
      const hits = found.flat().filter(wish.fits).sort((a, b) => b.at - a.at);
      // The person may have typed on or gone elsewhere in the meantime.
      if (view.query.trim() === query && app.folderKey === f.key) Object.assign(view, { hits, full: found.some((l) => l.length >= 100) });
    });
    view.more = '';
    app.paint();
  }

  // ---- choosing ----
  const mails = () => rows.filter((r) => r.type === 'mail');
  const rowOf = (key) => rows[place.get(key)];
  function pick(key, { quick = false, stay = false } = {}) {
    const r = rowOf(key);
    if (!r) return;
    // A letter being written makes room for the message, saved.
    if (!stay) app.attempt(() => app.compose.close());
    current = anchor = r.key;
    picked = new Set([r.key]);
    marking = false;
    kept = new Set(r.list.map((m) => m.key));
    reveal(place.get(key));
    app.reader.show(r, quick);
    app.paint();
  }
  function mark(keys, at) {
    marking = marking === 'tap' ? 'tap' : keys.length > 0;
    picked = new Set(marking ? keys : at ? [at] : []);
    if (at) current = at;
    app.paint();
  }
  // The first tick starts empty. With Cmd or Ctrl the message being read counts as chosen already.
  function toggle(key, add = marking) {
    const next = new Set(add ? picked : []);
    next.has(key) ? next.delete(key) : next.add(key);
    anchor = key;
    mark([...next], key);
  }
  function range(key) {
    const list = mails().map((r) => r.key);
    const [a, b] = [list.indexOf(anchor || key), list.indexOf(key)].sort((x, y) => x - y);
    mark(list.slice(Math.max(a, 0), b + 1), key);
    reveal(place.get(key));
  }
  function unmark() {
    if (!marking) return;
    marking = false;
    picked = new Set(current ? [current] : []);
    app.paint();
  }
  function reveal(i) {
    // The group title above the very first row belongs to it.
    const top = i > 0 && rows[i - 1].type === 'head' ? tops[i - 1] : tops[i];
    const bottom = tops[i] + size('--row');
    if (top < scroller.scrollTop) scroller.scrollTop = top;
    else if (bottom > scroller.scrollTop + scroller.clientHeight) scroller.scrollTop = bottom - scroller.clientHeight;
  }
  const focus = () => box.focus({ preventScroll: true });
  function step(by, e) {
    const list = mails();
    if (!list.length) return;
    const from = list.indexOf(rowOf(current));
    const to = list[from < 0 && by < 1e9 ? 0 : Math.max(0, Math.min(list.length - 1, from + by))].key;
    if (e.shiftKey && from >= 0) range(to);
    else pick(to, { quick: e.repeat });
  }
  function key(e) {
    const page = Math.max(1, Math.floor(scroller.clientHeight / size('--row')) - 1);
    const by = { ArrowDown: 1, ArrowUp: -1, PageDown: page, PageUp: -page, Home: -1e9, End: 1e9 }[e.key];
    const mod = e.metaKey || e.ctrlKey;
    if (by && !mod && !e.altKey) step(by, e);
    else if (mod && !e.altKey && e.key.toLowerCase() === 'a') mark(mails().map((r) => r.key));
    else if (e.ctrlKey && e.key === ' ' && current) toggle(current);
    else if (e.key === 'Enter' && !mod && current) return e.preventDefault(), app.openMessage();
    else return;
    e.preventDefault();
    focus();
  }
  box.addEventListener('keydown', key);
  box.addEventListener('click', (e) => {
    const k = e.target.closest('.row')?.dataset.key;
    if (!k) return;
    focus();
    if (e.shiftKey) range(k);
    else if (e.metaKey || e.ctrlKey) toggle(k, true);
    else if (e.target.closest('.pick') || marking === 'tap' || (marking && app.narrow.matches)) toggle(k);
    else {
      pick(k);
      if (app.narrow.matches) app.openMessage();
    }
  });
  box.addEventListener('dblclick', (e) => !marking && e.target.closest('.row') && !e.target.closest('.pick') && app.openMessage());
  box.addEventListener('contextmenu', (e) => {
    const k = e.target.closest('.row')?.dataset.key || current;
    if (!k) return;
    e.preventDefault();
    if (!picked.has(k)) pick(k);
    const r = drawn.get(k)?.element.getBoundingClientRect();
    menu(app.entries(app.MESSAGE_MENU, app.target()), e.clientX || r?.left + 60, e.clientY || r?.bottom);
  });
  box.addEventListener('dragstart', (e) => {
    const k = e.target.closest?.('.row')?.dataset.key;
    if (!k) return;
    if (!picked.has(k)) pick(k);
    e.dataTransfer.setData('application/x-briefhafen', '1');
    e.dataTransfer.effectAllowed = 'move';
    const n = app.target().messages.length;
    const note = h('div', { class: 'dragged' }, icon('mail'), n === 1 ? 'Eine Nachricht' : n + ' Nachrichten');
    document.body.append(note);
    e.dataTransfer.setDragImage(note, -8, -8);
    setTimeout(() => note.remove());
  });

  // ---- after a change ----
  // The row to go to when the target leaves the list: the one below, otherwise the one above.
  function after(t) {
    const list = mails();
    const leaving = new Set(t.rows.map((r) => r.key));
    const last = list.findLastIndex((r) => leaving.has(r.key));
    return (list.slice(last + 1).find((r) => !leaving.has(r.key)) || list.slice(0, Math.max(last, 0)).findLast((r) => !leaving.has(r.key)))?.key || '';
  }
  function settle(t, next) {
    const gone = new Set(t.messages.map((m) => m.key));
    if (view.hits) view.hits = view.hits.filter((m) => !gone.has(m.key));
    kept = new Set();
    sign = '';
    const was = current;
    compute();
    if (t.rows.some((r) => r.list.some((m) => !gone.has(m.key) && place.has(m.key))) && current) return app.paint();
    marking = false;
    if (app.narrow.matches) {
      current = anchor = '';
      picked = new Set();
      app.reader.show(null);
      app.back();
    } else if (next && place.has(next)) pick(next, { stay: true });
    else if (was) app.reader.show(null);
    app.paint();
  }
  return {
    render,
    reset,
    pick,
    key,
    focus,
    after,
    settle,
    rowOf,
    grouped,
    unmark,
    marked: () => (marking ? mails().filter((r) => picked.has(r.key)) : null),
    search: () => (app.compose.active() || app.back(), field.focus(), field.select()),
  };
}
