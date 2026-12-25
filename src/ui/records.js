// Adressbuch, Aufgaben und Notizen haben dieselbe Liste mit einer Karte rechts daneben.
import { h, icon, button, iconButton, ask } from './dom.js';
import { enabled, removed } from './forms.js';
import { pendingBox } from './pending.js';
import { dayOf } from '../core/times.js';

export const editable = (r) => !!r && !['running', 'lost', 'ask'].includes(r.pending?.state);
export const tags = (x) => (x.categories || []).join(', ');
export const fact = (name, value) => !!value && [h('dt', {}, name), h('dd', {}, value)];
export function records(app, area, spec) {
  const { name } = app.AREAS[area];
  const { one, title, draw, match, order, edit, lines, symbol, buttons = [] } = spec;
  let current = '', filter = '', last = '', detail = '', left = '', limit = 100;
  const control = (id) => id + area;
  const create = control('new');
  const side = h('div', { class: 'tree record-side', hidden: true });
  const field = h('input', { type: 'search', placeholder: name + ' suchen', 'aria-label': name + ' suchen', autocomplete: 'off', spellcheck: 'false' });
  const top = h('div', { class: 'record-head' },
    iconButton(name + ' auswählen', 'menu', () => app.go('folders'), { class: 'open-side' }),
    h('div', { class: 'search' }, icon('search'), field, h('kbd', { 'aria-hidden': 'true' }, '/')),
    iconButton(spec.newLabel, 'plus', () => app.run(create), { class: 'write-here' }));
  const items = h('div', { class: 'scroller record-rows', role: 'group', 'aria-label': name });
  const count = h('div', { role: 'status', class: 'record-count' });
  const heading = h('h2');
  const master = h('div', { class: 'record-list' }, top, heading, count, items);
  const actions = h('div', { class: 'inline-actions' });
  const sheet = h('div', { class: 'sheet', tabindex: '0', role: 'region', 'aria-label': one });
  const pane = h('div', { class: 'record-view' },
    h('div', { class: 'bar' }, iconButton('Zurück zur Liste', 'arrow-left', () => app.back(), { class: 'back' }), actions), sheet);
  const element = h('section', { id: area, 'aria-label': name, class: 'records', hidden: true }, master, pane);
  const accountOn = (r) => app.isOn(app.account(r), area);
  const active = () => {
    const r = current && app.one(area, current);
    return r && accountOn(r) ? r : null;
  };
  const target = () => ({ record: active(), filter });
  const focus = () => (items.querySelector('[aria-current=true],button') || field).focus({ preventScroll: true });
  function choose(key) {
    filter = key;
    current = field.value = '';
    last = '';
    limit = 100;
    render();
    if (document.body.dataset.pane === 'folders') app.back();
    else focus();
  }
  function showItem(key) {
    current = key;
    const r = active();
    if (!r) return;
    if (!items.querySelector('[data-item="' + CSS.escape(r.key) + '"]')) {
      filter = field.value = last = '';
      limit = 100;
    }
    render();
    if (app.narrow.matches) app.go('reader');
    sheet.focus({ preventScroll: true });
  }
  function render() {
    if (app.here !== area) return;
    const homes = enabled(app, area);
    if (!app.view[area] && homes.length) {
      app.view = { [area]: true };
      app.sync(true);
    }
    const query = field.value.trim().toLowerCase();
    const today = dayOf(Date.now());
    const errors = homes.map((a) => {
      const e = app.engine(a.key);
      const error = e.areas.errors.get(area) || e.error;
      return error?.message || (!app.linked(a) ? 'Nicht verbunden' : '');
    });
    const sign = JSON.stringify([app.model.version, filter, query, limit, today, errors]);
    if (last !== sign) {
      last = sign;
      const all = app.shown(area).filter(accountOn);
      const groups = [
        { key: '', label: spec.all, icon: symbol, test: () => true },
        ...spec.groups(all, today),
        ...homes.map((a) => ({ key: 'account:' + a.key, account: a.key, label: a.address, icon: 'user', test: (r) => r.account === a.key })),
      ];
      const chosen = groups.find((g) => g.key === filter) || groups[0];
      filter = chosen.key;
      const nav = JSON.stringify([filter, groups.map((g) => [g.key, g.label]), errors, app.online().map((a) => a.areas?.[area]?.on)]);
      if (nav !== left) {
        left = nav;
        const before = side.contains(document.activeElement) && document.activeElement.dataset.group;
        side.replaceChildren(h('h2', {}, name), ...groups.map((g) => button(g.label, g.icon, () => choose(g.key), {
          class: 'group-button', dataset: { group: g.key }, 'aria-current': g.key === filter ? 'true' : null,
        })), ...app.online().filter((a) => !app.isOn(a, area)).map((a) =>
          h('div', { class: 'apart' }, h('span', {}, a.name), button('Einschalten', null, () => app.attempt(() => app.turn(a, area, true)), { 'aria-label': name + ' einschalten für ' + a.name }))),
          ...(spec.side?.(homes) || []));
        if (typeof before === 'string') side.querySelector('[data-group="' + CSS.escape(before) + '"]')?.focus();
      }
      const list = all.filter((r) => chosen.test(r) && (!query || match(r, query))).sort(order);
      const i = list.findIndex((r) => r.key === current || (current && r.former === current));
      if (i !== -1) limit = Math.max(i + 1, limit);
      const old = items.contains(document.activeElement) && document.activeElement.dataset.item;
      const y = items.scrollTop;
      heading.textContent = chosen.label;
      count.replaceChildren(h('span', {}, list.length.toLocaleString('de-DE') + (query ? ' Treffer im Geladenen' : ' geladen')),
        ...errors.map((e, i) => e && h('p', {}, homes[i].name + ' · ' + e)).filter(Boolean));
      items.replaceChildren(...list.slice(0, limit).map((r) => {
        const node = h('button', { type: 'button', class: 'record-row', dataset: { item: r.key }, onclick: () => showItem(r.key) },
          spec.badge(r, today), h('span', { class: 'record-words' }, h('b', {}, title(r)), h('small', {}, spec.sub(r, today) || app.account(r).address)),
          r.pending && h('span', { title: 'Noch nicht bei Microsoft' }, icon(r.pending.error ? 'triangle-alert' : 'clock'), h('span', { class: 'spoken' }, 'Wartet')));
        return node;
      }));
      if (!list.length) items.append(h('div', { class: 'nothing' }, icon(symbol), h('p', {}, homes.length ? query ? 'Kein Treffer im Geladenen.' : 'Hier ist noch nichts geladen.' : name + ' sind ausgeschaltet.'), !homes.length && button('Einstellungen', 'settings', () => app.run('settings'))));
      if (limit < list.length) items.append(button('Mehr anzeigen', 'chevron-down', () => {
        const index = limit;
        limit += 100;
        render();
        items.children[index]?.focus();
      }, { class: 'list-end' }));
      items.scrollTop = y;
      if (old) items.querySelector('[data-item="' + CSS.escape(old) + '"]')?.focus({ preventScroll: true });
      field.disabled = !homes.length;
      top.querySelector('.write-here').disabled = !homes.length;
    }
    const r = active();
    if (r) current = r.key;
    else if (current) {
      current = '';
      if (document.body.dataset.pane === 'reader') app.back();
    }
    for (const b of items.querySelectorAll('[data-item]')) {
      if (b.dataset.item === current) b.setAttribute('aria-current', 'true');
      else b.removeAttribute('aria-current');
    }
    app.bar(actions, r ? [...buttons, control('edit'), control('delete')] : [], target(), (c, go) => button(c.label, c.icon, go));
    const next = JSON.stringify([r, r?.pending && app.model.get('jobs', r.pending.key), r?.pending && errors, app.dark(), today]);
    if (next === detail) return;
    detail = next;
    if (!r) return sheet.replaceChildren(h('div', { class: 'blank' }, icon(symbol), h('p', {}, spec.empty)));
    const held = sheet.contains(document.activeElement);
    const y = sheet.dataset.last === current ? sheet.scrollTop : 0;
    sheet.dataset.last = current;
    sheet.replaceChildren(h('article', { class: 'card' },
      h('header', {}, h('h2', {}, title(r)), h('p', { class: 'about' }, app.account(r).address)),
      pendingBox(app, r, lines), draw(r, today)));
    sheet.scrollTop = y;
    if (held) sheet.focus({ preventScroll: true });
  }
  field.addEventListener('input', () => { limit = 100; render(); });
  field.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'Enter') e.preventDefault(), items.querySelector('button')?.focus();
    if (e.key === 'Escape' && !field.value) focus();
  });
  items.addEventListener('keydown', (e) => {
    const all = [...items.querySelectorAll('button')];
    const i = all.indexOf(e.target);
    const to = { ArrowUp: Math.max(0, i - 1), ArrowDown: i + 1, Home: 0, End: all.length - 1 }[e.key];
    if (to !== undefined) e.preventDefault(), all[to]?.focus();
  });
  app.register({
    [create]: { label: spec.newLabel, icon: 'plus', area, key: 'n', when: () => enabled(app, area).length > 0, run: ({ imported }) => edit(null, { filter, imported }) },
    [control('find')]: { label: name + ' suchen', icon: 'search', area, key: '/', run: () => (field.focus(), field.select()) },
    [control('edit')]: { label: 'Bearbeiten', icon: 'pen-line', area, key: 'b', when: (t) => editable(t.record), run: (t) => edit(t.record) },
    [control('delete')]: { label: 'Löschen', icon: 'trash-2', area, key: 'Delete', when: (t) => editable(t.record), run: async ({ record: r }) => {
      if (await ask(one + ' löschen?', '„' + title(r) + '“ ' + (r.local ? 'wird verworfen.' : 'wird auch im Postfach gelöscht.'), 'Löschen', { danger: true })) removed(app, await app.changes.remove(area, r), one);
    } },
  });
  return {
    icon: symbol, element, side, create, target, render, focus, showItem,
    keys: [[['↑', '↓'], 'Durch die Liste gehen'], ['Eingabe', one + ' öffnen'], ['Escape', 'Zurück zur Liste']],
    escape() { if (document.body.dataset.pane === 'list') return focus(), true; },
    leave() { app.view = {}; },
    reset() {
      field.value = current = filter = left = last = detail = '';
      items.replaceChildren();
      sheet.replaceChildren();
      side.replaceChildren();
      limit = 100;
    },
  };
}
