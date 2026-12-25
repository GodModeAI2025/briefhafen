// The left column: accounts with their folders, below them the state of the sync.
import { h, icon, button, iconButton, menu } from './dom.js';
import { shortDate } from './view.js';

const ALL = ['drafts', 'outbox', 'junkemail'];
const NONE = ['sentitems', 'deleteditems'];

export function createFolders(app, root) {
  const tree = h('div', { class: 'tree', onkeydown: walk });
  const top = h('div', { class: 'side-top' });
  const offer = h('div', { class: 'offer', hidden: true });
  const foot = h('div', { class: 'side-foot' });
  const sign = document.querySelector('#start .sign').cloneNode(true);
  root.append(
    h('header', { class: 'side-head' }, sign, h('b', {}, 'Briefhafen'), iconButton('Spalte schließen', 'x', app.back, { class: 'close-side' })),
    top,
    tree,
    offer,
    foot,
  );

  function walk(e) {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!step) return;
    const list = [...tree.querySelectorAll('.folder')];
    list[list.indexOf(document.activeElement.closest('.node')?.querySelector('.folder')) + step]?.focus();
    e.preventDefault();
  }
  const number = (f, closed) => {
    if (NONE.includes(f.role)) return [0, false];
    const c = app.count(f);
    if (ALL.includes(f.role)) return [c.total, false];
    return [c.unread + (closed ? inside(f).reduce((n, x) => n + number(x)[0], 0) : 0), true];
  };
  // What a closed folder hides still counts.
  function inside(f) {
    const list = app.model.tree(f.account);
    const at = list.findIndex((x) => x.id === f.id);
    const end = list.findIndex((x, i) => i > at && x.depth <= list[at].depth);
    return list.slice(at + 1, end < 0 ? undefined : end);
  }

  function node(f, closed, parent) {
    const [n, unread] = number(f, closed);
    const name = app.nameOf(f);
    const here = f.key === app.folderKey;
    const accepts = (e) => e.dataTransfer.types.includes('application/x-briefhafen') && !here && !f.all && f.role !== 'outbox';
    const b = h('button', {
      type: 'button', class: 'folder', 'aria-current': here ? 'true' : null, dataset: { folder: f.key },
      onclick: () => app.openFolder(f.key),
      ondragover: (e) => accepts(e) && (e.preventDefault(), b.classList.add('over')),
      ondragleave: () => b.classList.remove('over'),
      ondrop: (e) => {
        b.classList.remove('over');
        if (!accepts(e)) return;
        e.preventDefault();
        app.attempt(() => app.moveTo(app.target(), f));
      },
    }, icon(here && !f.role ? 'folder-open' : app.folderIcon(f)), h('span', { class: 'name' }, name), n > 0 && h('span', { class: unread ? 'number unread' : 'number' }, n.toLocaleString('de-DE')), n > 0 && h('span', { class: 'spoken' }, unread ? 'ungelesen' : n === 1 ? 'Nachricht' : 'Nachrichten'));
    return h('div', { class: 'node' + (unread && n ? ' has-unread' : ''), style: '--depth:' + f.depth },
      parent && iconButton(closed ? name + ' aufklappen' : name + ' zuklappen', closed ? 'chevron-right' : 'chevron-down', () => toggle(f, !closed), { class: 'twist', 'aria-expanded': String(!closed) }),
      b);
  }
  function toggle(f, close) {
    const closed = new Set(app.model.setting('closed', []));
    close ? closed.add(f.key) : closed.delete(f.key);
    app.attempt(() => app.model.set('closed', [...closed]));
  }
  function state() {
    const all = app.online().map((a) => [a, app.engine(a.key)]);
    if (!all.length) return null;
    if (all.some(([, e]) => e.running)) return ['Wird abgeglichen', 'busy'];
    const bad = all.find(([, e]) => e.error)?.[1].error;
    if (bad?.kind === 'login') return ['Nicht verbunden', 'off', bad.message];
    if (bad) return [bad.kind === 'offline' ? 'Offline' : 'Abgleich unterbrochen', 'off', bad.message + ' Der nächste Versuch kommt von selbst.'];
    const at = Math.min(...all.map(([a]) => a.syncedAt || 0));
    return at ? ['Stand ' + shortDate(at), 'ok'] : ['Noch nicht abgeglichen', 'off'];
  }

  // Said once and quietly: there is more than mail. Whoever has switched something on or off knows already.
  function offering() {
    const list = app.trial || app.here !== 'mail' || app.model.setting('offered', false) ? [] : app.online().filter((a) => app.linked(a) && !Object.keys(a.areas || {}).length);
    const names = list.length ? app.offered(list[0]).map((k) => app.AREAS[k].name) : [];
    offer.hidden = !names.length;
    if (offer.hidden || offer.dataset.names === names.join()) return;
    offer.dataset.names = names.join();
    const said = names.length > 1 ? names.slice(0, -1).join(', ') + ' und ' + names.at(-1) : names[0];
    offer.replaceChildren(
      h('p', {}, 'Neu neben der Post: ', h('b', {}, said), '. Einschalten kannst du das in den Einstellungen.'),
      h('div', {}, button('Einstellungen öffnen', null, () => app.run('settings')), button('Ausblenden', null, () => app.attempt(() => app.model.set('offered', true)))));
  }

  let last = '';
  function render() {
    const mail = app.here === 'mail';
    app.bar(top, [mail ? 'new' : app.create()].filter(Boolean), app.target(), (c, go) => button(c.label, c.icon, go, { class: 'main' }));
    tree.hidden = !mail;
    root.setAttribute('aria-label', mail ? 'Ordner' : app.AREAS[app.here].name + ', Auswahl');
    offering();
    if (mail) folders();
    footer();
  }
  function folders() {
    const closed = new Set(app.model.setting('closed', []));
    const accounts = app.accounts();
    const groups = accounts.map((a) => {
      const shown = [];
      let under = 99;
      const list = app.model.tree(a.key);
      list.forEach((f, i) => {
        if (f.depth > under) return;
        under = closed.has(f.key) ? f.depth : 99;
        shown.push([f, closed.has(f.key), list[i + 1]?.depth > f.depth]);
      });
      return [a, shown];
    });
    const every = app.online().length > 1 ? app.ALL : null;
    const alone = (a) => a.kind === 'graph' && !app.linked(a);
    const mark = JSON.stringify([app.folderKey, app.trial, every && number(every), groups.map(([a, l]) => [a.name, a.address, alone(a), l.map(([f, c, p]) => [f.key, f.name, f.depth, c, p, number(f, c)])])]);
    if (mark === last) return;
    last = mark;
    const focus = tree.contains(document.activeElement) ? document.activeElement : null;
    const key = focus?.closest('.node')?.querySelector('.folder').dataset.folder;
    const twist = focus?.classList.contains('twist');
    const y = tree.scrollTop;
    tree.replaceChildren(
      ...(every ? [h('section', { 'aria-label': 'Alle Postfächer' }, node(every))] : []),
      ...groups.map(([a, list]) =>
        h('section', { 'aria-label': a.name },
          h('h2', { title: a.address }, h('span', {}, a.name), a.address && h('small', {}, a.address)),
          // Calm on purpose: everything already here can still be read.
          alone(a) && h('p', { class: 'apart' }, h('span', {}, 'Nicht verbunden'), button('Verbinden', null, () => app.attempt(() => app.reconnect(a)), { 'aria-label': a.name + ' verbinden' })),
          list.map(([f, c, p]) => node(f, c, p)),
          !list.length && !alone(a) && h('p', { class: 'waiting' }, 'Ordner werden geholt'))),
    );
    tree.scrollTop = y;
    if (key) {
      const again = tree.querySelector(`[data-folder="${CSS.escape(key)}"]`);
      (twist ? again?.closest('.node').querySelector('.twist') : again)?.focus();
    }
  }
  let stood = '';
  function footer() {
    const now = state();
    const mark = JSON.stringify([now, app.trial]);
    if (mark === stood) return;
    stood = mark;
    const focus = foot.contains(document.activeElement) && document.activeElement.getAttribute('aria-label');
    foot.replaceChildren(
      ...[
        now && h('p', { class: 'state ' + now[1], title: now[2] || '' }, h('i'), h('span', {}, now[0])),
        now && iconButton('Jetzt abgleichen', 'refresh-cw', () => app.run('refresh'), { class: now[1] === 'busy' ? 'spin' : '' }),
        iconButton('Öffnen', 'plus', (e) => {
          const r = e.currentTarget.getBoundingClientRect();
          menu(app.entries(['connect', 'openFiles', 'openTrial'], app.target()), r.left, r.top - 8 - 44 * 3);
        }, { 'aria-haspopup': 'menu' }),
        iconButton('Einstellungen', 'settings', () => app.run('settings')),
      ].filter(Boolean),
    );
    if (focus) foot.querySelector(`[aria-label="${focus}"]`)?.focus();
  }
  return { render };
}
