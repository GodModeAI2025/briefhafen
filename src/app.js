// Start, state, commands, keys and the clock for syncing. The views get "app" and read everything from it.
import { browserStore, memoryStore } from './core/store.js';
import { createModel, keyOf, ROLES } from './core/model.js';
import { createActions } from './core/actions.js';
import { createClient } from './mail/graph.js';
import { createSync } from './mail/sync.js';
import { createOutbox, due } from './mail/outbox.js';
import { tokenSource, connected, finish } from './mail/login.js';
import { probeFetch } from './mail/probe.js';
import { LIMIT, splitMbox, readMessage } from './mail/files.js';
import { trialGraph, TRIAL } from './demo.js';
import { h, icon, button, iconButton, toast, dialog, ask, save } from './ui/dom.js';
import { createFolders } from './ui/folders.js';
import { createList } from './ui/list.js';
import { createReader, maySave } from './ui/reader.js';
import { createCompose } from './ui/compose.js';
import { createAccounts } from './ui/accounts.js';
import { createSettings } from './ui/settings.js';

const $ = (s) => document.querySelector(s);
const NAME = 'briefhafen';
const FILES = 'dateien';
const narrow = matchMedia('(max-width: 699px)');
const dark = matchMedia('(prefers-color-scheme: dark)');

// ---- the open mailbox ----
// model, actions, engines, trial and graph belong together and change together, see enter().
const app = { folderKey: '', narrow, commands: {} };

const accounts = () => app.model.all('accounts').sort((a, b) => (a.kind === 'file') - (b.kind === 'file') || a.name.localeCompare(b.name, 'de'));
const account = (m) => app.model.get('accounts', m.account);
// All inboxes at once. No folder of any mailbox, so it is only put together here.
const ALL = { key: 'alle', account: '', id: '', name: 'Alle Posteingänge', role: 'inbox', local: true, depth: 0, all: true };
const folder = () => (app.folderKey === ALL.key ? (online().length > 1 ? ALL : undefined) : app.model.get('folders', app.folderKey));
const places = (f) => (f?.all ? online().map((a) => app.model.role(a.key, 'inbox')).filter(Boolean) : f ? [f] : []);
const roleOf = (m) => app.model.get('folders', keyOf(m.account, m.folder))?.role || '';
const nameOf = (f) => (f.role && !f.local ? ROLES[f.role] : f.name);
const addresses = () => accounts().map((a) => a.address.toLowerCase());
const HIDDEN = ['deleteditems', 'junkemail'];

// Drafts written here and mail on its way out stand among the messages of the mailbox.
// The version of such a draft that lies on the server is a twin and stays out of sight.
let written = { version: -1 };
function locals() {
  const { model } = app;
  if (written.version === model.version && written.model === model) return written;
  written = { version: model.version, model, map: new Map(), twins: new Set() };
  for (const d of model.all('drafts')) {
    const a = model.get('accounts', d.account);
    if (!a) continue;
    const m = {
      key: 'entwurf|' + d.key, account: d.account, id: d.key, conversation: d.key, mid: '', at: d.at, subject: d.subject,
      folder: ((d.state !== 'draft' && model.role(d.account, 'outbox')) || model.role(d.account, 'drafts'))?.id || '',
      from: { name: a.name, address: a.address }, to: d.to, cc: d.cc, read: true, draft: true, local: true, state: d.state,
      flag: '', importance: d.importance, categories: [], files: d.files.length > 0, preview: d.preview || '',
      sign: [d.rev, d.state, d.sendAt, d.error, linked(a)].join(),
    };
    written.map.set(m.key, m);
    if (d.serverId) written.twins.add(keyOf(d.account, d.serverId));
  }
  return written;
}
const message = (key) => locals().map.get(key) || (locals().twins.has(key) ? undefined : app.model.get('messages', key));
function everything() {
  const { map, twins } = locals();
  const list = app.model.all('messages');
  return map.size ? [...(twins.size ? list.filter((m) => !twins.has(m.key)) : list), ...map.values()] : list;
}
function count(f) {
  const sum = { total: 0, unread: 0 };
  for (const x of places(f)) {
    const c = app.model.count(x);
    const here = (m) => m?.account === x.account && m.folder === x.id;
    sum.unread += c.unread;
    sum.total += c.total + [...locals().map.values()].filter(here).length - [...locals().twins].filter((key) => here(app.model.get('messages', key))).length;
  }
  return sum;
}

function firstFolder() {
  if (online().length > 1) return ALL.key;
  for (const a of accounts()) {
    const f = app.model.role(a.key, 'inbox') || app.model.tree(a.key)[0];
    if (f) return f.key;
  }
  return '';
}
// A search looks through everything loaded of this mailbox, but digs in the bin only when standing in it.
function scope(searching) {
  const f = folder();
  if (!f) return [];
  const at = new Map(places(f).map((x) => [x.account, x.id]));
  if (!searching || HIDDEN.includes(f.role)) return everything().filter((m) => at.get(m.account) === m.folder);
  return everything().filter((m) => at.has(m.account) && !HIDDEN.includes(roleOf(m)));
}
let talks = { version: -1, map: new Map() };
// Everything said in this conversation, in all folders but the bins, newest first.
function talk(message) {
  if (talks.version !== app.model.version) {
    talks = { version: app.model.version, map: new Map() };
    for (const m of everything()) {
      const key = keyOf(m.account, m.conversation);
      talks.map.has(key) ? talks.map.get(key).push(m) : talks.map.set(key, [m]);
    }
  }
  const list = talks.map.get(keyOf(message.account, message.conversation)) || [];
  if (list.length < 2) return list.length ? list : [message];
  return list.filter((m) => m.folder === message.folder || !HIDDEN.includes(roleOf(m))).sort((a, b) => b.at - a.at);
}

const box = (model, more) => ({ model, actions: createActions(model, { wake }), engines: new Map(), trial: false, graph: null, ...more });
let real = null;
async function openReal() {
  if (!real) {
    let model;
    try {
      const store = await browserStore(NAME);
      model = createModel(store, { channel: new BroadcastChannel(NAME) });
      await model.load();
    } catch {
      model = createModel(memoryStore());
      await model.load();
      notice('storage', 'Dieser Browser erlaubt hier kein dauerhaftes Speichern. Was du öffnest, ist nach dem Schließen weg.');
    }
    watch(model);
    real = box(model);
  }
  await enter(real);
}
async function openTrial() {
  if (underway()) throw Error('Im Postausgang wartet noch eine Nachricht. Öffne das Probierpostfach, sobald sie gesendet ist.');
  const model = createModel(memoryStore());
  await model.load();
  await model.commit({ accounts: { put: [TRIAL] } });
  watch(model);
  await enter(box(model, { trial: true, graph: trialGraph() }));
}
const watch = (model) => model.on(() => (paint(), arm()));
async function enter(next) {
  await compose.close(false);
  Object.assign(app, next, { folderKey: '' });
  talks.version = -1;
  undos.length = 0;
  list.reset();
  reader.show(null);
  show('list');
  if (app.trial) notice('trial', 'Probierpostfach: Hier ist alles erfunden, und nichts wird verschickt.', { label: 'Verlassen', run: openReal });
  else quiet('trial');
  paint();
  land();
  sync();
  clock();
  arm();
}
// What had the focus is gone, a button of the start page or of a message. Keys would lead nowhere, so the list takes it.
const land = () =>
  requestAnimationFrame(() => {
    // Firefox leaves the focus on a hidden button a little longer.
    if ((document.activeElement === document.body || !document.activeElement.checkVisibility()) && !$('#work').hidden && !compose.active() && !document.querySelector('dialog')) list.focus();
  });

// ---- sync ----
const linked = (a, graph = app.graph) => !!graph || connected(a);
function engine(key) {
  if (!app.engines.has(key)) {
    const { model, trial, graph } = app;
    const a = model.get('accounts', key);
    const client = createClient(graph ? { fetch: probeFetch(graph), token: async () => 'probe' } : { fetch: fetch.bind(window), token: tokenSource(a) });
    const e = { running: null, error: null };
    const notify = (n) => {
      if (n.kind === 'rejected') toast(n.text, null, 10);
      if (n.kind === 'sent') {
        // Only another run finds it among the sent ones.
        e.again = e.full = true;
        toast(trial ? 'Gesendet, aber nur im Probierpostfach. Verschickt wurde nichts.' : 'Gesendet.');
      }
      if (n.kind === 'stopped') {
        const d = model.get('drafts', n.draft.key);
        toast(`Angehalten: ${d.subject || 'Ohne Betreff'}. ${d.error}`, { label: 'Ansehen', run: () => openFolder(model.role(key, 'outbox')?.key) }, 20);
      }
    };
    const parts = { model, account: a, client, notify };
    app.engines.set(key, Object.assign(e, { sync: createSync(parts), outbox: createOutbox(parts) }));
  }
  return app.engines.get(key);
}
// Somebody waits for this mailbox in another tab. A run here gives way to it as it does to its own page, and goes on after it.
const calls = new BroadcastChannel(NAME + '.vorrang');
calls.onmessage = ({ data }) => {
  const e = real?.engines.get(data);
  if (e?.holds) e.again = true;
};
// One tab at a time per mailbox, for everything that talks to the server or takes the mailbox away.
// The trial is a mailbox of its own in every tab. Asked for by the caller, because the open one may change while a run is under way.
const alone = (key, work, trial = app.trial) => (trial || !navigator.locks ? work() : navigator.locks.request(NAME + '.sync.' + key, work));
async function syncOne(key, quick) {
  const { model, trial, graph } = app;
  if (!model.get('accounts', key)) return;
  const e = engine(key);
  if (!trial) calls.postMessage(key);
  e.full ||= !quick;
  e.again = true;
  e.running ||= (async () => {
    try {
      while (e.again) {
        e.again = false;
        const full = e.full;
        e.full = false;
        await alone(key, async () => {
          // What another tab already sent must be known here before anything goes out again.
          if (model.store.kind !== 'memory') await model.load(['accounts', 'ops', 'folders', 'drafts']);
          const a = model.get('accounts', key);
          if (!a) return;
          e.holds = true;
          const open = app.model === model ? places(folder()).filter((f) => f.account === key).map((f) => f.id) : [];
          const done = await e.sync.run({ quick: !full, open, rest: () => !e.again, ...(linked(a, graph) ? { outbox: e.outbox.run } : {}) }).finally(() => (e.holds = false));
          // It gave way to somebody who waits. After that the rest is still to come.
          if (!done) e.full ||= full;
        }, trial);
      }
      e.error = null;
    } catch (error) {
      e.error = error;
      if (!error.kind) report(error);
    } finally {
      const left = e.promised && model.all('drafts').find((d) => d.account === key && d.state === 'waiting' && due(d));
      if (left) toast(`Noch nicht gesendet. ${left.error || e.error?.message || ''} Die Nachricht wartet im Postausgang.`, null, 12);
      e.running = null;
      e.promised = false;
      paint();
    }
  })();
  paint();
  return e.running;
}
const online = () => accounts().filter((a) => a.kind === 'graph');
const sync = (quick = false) => Promise.all(online().map((a) => syncOne(a.key, quick)));
let waking = 0;
function wake() {
  clearTimeout(waking);
  waking = setTimeout(() => sync(true), 250);
}
// ---- mail on its way out ----
const waitingToGo = (d) => ['waiting', 'running'].includes(d.state) && !!account(d);
const underway = () => !app.trial && !!app.model && app.model.all('drafts').some((d) => waitingToGo(d) && linked(account(d)));
function deliver(key) {
  engine(key).promised = true;
  return syncOne(key, true);
}
let alarm = 0;
const rung = new Set();
// Rings once for every mail when its time is up. When that fails, the ordinary clock tries again.
function arm() {
  clearTimeout(alarm);
  const sign = (d) => d.key + d.sendAt;
  const left = (d) => (due(d) ? 0 : d.sendAt - Date.now());
  const next = app.model.all('drafts').filter((d) => d.state === 'waiting' && account(d) && linked(account(d)) && !rung.has(sign(d))).sort((a, b) => left(a) - left(b))[0];
  if (!next) return;
  alarm = setTimeout(() => {
    // The clock of the machine may have been moved meanwhile.
    if (due(next)) rung.add(sign(next)), deliver(next.account);
    arm();
  }, left(next) + 10);
}
function queued(d, wait) {
  if (!linked(account(d))) return toast('Liegt im Postausgang, bis das Postfach verbunden ist.', { label: 'Verbinden', run: () => attempt(() => app.reconnect(account(d))) }, 12);
  if (wait) return toast(`Wird in ${wait} Sekunden gesendet.`, { label: 'Zurückholen', run: () => attempt(() => compose.resume(d.key)) }, wait);
  toast('Wird gesendet.', null, 10);
}
// Closing would lose something. A browser without storage loses every draft, also those that are not open.
const unsafe = () => compose.unsafe() || (real?.model.store.kind === 'memory' && real.model.all('drafts').length > 0);
addEventListener('beforeunload', (e) => {
  if (!app.leaving && (unsafe() || underway())) e.preventDefault();
});
// Coming back from Microsoft with the back button may wake this page as it was.
addEventListener('pageshow', () => (app.leaving = false));

let ticking = 0;
function clock() {
  clearTimeout(ticking);
  ticking = setTimeout(() => {
    sync();
    clock();
  }, document.hidden ? 300000 : 60000);
}
addEventListener('online', () => sync());
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) sync();
  clock();
});
// Safari shares the store between windows opened from a file, but not the messages about changes.
if (location.protocol === 'file:') addEventListener('focus', () => real?.model.load());

const body = async (m) => {
  if (m.local) return { files: [], ...app.model.get('drafts', m.id) };
  return account(m)?.kind === 'graph' ? engine(m.account).sync.body(m) : app.model.store.get('bodies', m.key);
};
const source = async (m) => (account(m)?.kind === 'graph' ? engine(m.account).sync.source(m) : (await body(m)).raw);

// ---- mail files ----
async function openFiles(files) {
  if (app.trial) await openReal();
  const { model } = app;
  const place = (id, name, role, parent = '') => ({ key: keyOf(FILES, id), account: FILES, id, name, role, parent, unread: 0, total: 0, local: true });
  const total = { good: 0, bad: 0, known: 0 };
  const said = [];
  let target = '';
  for (const file of files) {
    if (file.size > LIMIT) {
      said.push(`„${file.name}“ ist größer als 60 MB und wurde ausgelassen.`);
      continue;
    }
    const parts = splitMbox(new Uint8Array(await file.arrayBuffer()));
    const into = parts.length > 1 ? place('mbox:' + file.name, file.name, '', 'offen') : place('offen', 'Geöffnete Mails', 'inbox');
    const found = new Map(); // the same mail twice in one file counts once
    for (const [i, part] of parts.entries()) {
      if (i % 50 === 49) toast(`${file.name}: ${i + 1} von ${parts.length} gelesen`, null, 60);
      try {
        const mail = await readMessage(part, FILES, into.id);
        // The file itself is kept too, otherwise its source could never be shown again.
        if (found.has(mail.message.key)) total.known++;
        found.set(mail.message.key, { message: mail.message, body: { ...mail.body, raw: part.slice() } });
      } catch {
        total.bad++;
      }
    }
    const put = [...found.values()];
    const fresh = put.filter((x) => !model.get('messages', x.message.key));
    total.known += put.length - fresh.length;
    total.good += fresh.length;
    if (put.length) target = fresh.length ? into.key : keyOf(FILES, model.get('messages', put[0].message.key).folder);
    if (!fresh.length) continue;
    await model.commit({
      accounts: { put: [{ key: FILES, kind: 'file', name: 'Maildateien', address: '' }] },
      folders: { put: [place('offen', 'Geöffnete Mails', 'inbox'), place('archiv', 'Archiv', 'archive'), place('weg', 'Gelöscht', 'deleteditems'), into] },
      messages: { put: fresh.map((x) => x.message) },
      bodies: { put: fresh.map((x) => x.body) },
    });
  }
  if (total.good) said.unshift(total.good === 1 ? 'Eine Mail geöffnet.' : total.good + ' Mails geöffnet.');
  if (total.known) said.push(total.known === 1 ? 'Eine war schon da.' : total.known + ' waren schon da.');
  if (total.bad) said.push(total.bad === 1 ? 'Eine Datei ließ sich nicht als Mail lesen.' : total.bad + ' Teile ließen sich nicht als Mail lesen.');
  if (target) openFolder(target);
  land();
  toast(said.join(' '), null, 10);
}
const isFiles = (e) => !e.defaultPrevented && !document.querySelector('dialog') && e.dataTransfer?.types.includes('Files');
addEventListener('dragover', (e) => {
  if (!isFiles(e)) return;
  e.preventDefault();
  $('#drop').hidden = false;
});
addEventListener('dragleave', (e) => e.relatedTarget || ($('#drop').hidden = true));
addEventListener('drop', (e) => {
  $('#drop').hidden = true;
  if (!isFiles(e)) return;
  e.preventDefault();
  attempt(() => openFiles([...e.dataTransfer.files]));
});
$('#files').addEventListener('change', (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  attempt(() => openFiles(files));
});

// ---- changes and the way back ----
const undos = [];
const many = (n, text) => (typeof text === 'function' ? text(n) : n === 1 ? text : n + ' Nachrichten ' + text[0].toLowerCase() + text.slice(1));
async function adopt(messages) {
  const put = messages.filter((m) => !m.local && !app.model.get('messages', m.key));
  if (put.length) await app.model.commit({ messages: { put } });
}
const unsaved = (e) => (e instanceof DOMException ? Error('Das ließ sich nicht sichern. ' + (e.name === 'QuotaExceededError' ? 'Der Speicher des Browsers ist voll.' : e.message)) : e);
async function act(t, run, text, leaves = false) {
  const next = leaves && list.after(t);
  let back;
  try {
    // Hits of a server search are not stored yet, a change needs them here.
    await adopt(t.messages);
    back = await run(t.messages);
  } catch (e) {
    throw unsaved(e);
  }
  if (!back) return;
  // Only what really changed. Three marked ones may contain one that already was that way.
  remember(many(back.n ?? t.messages.length, text), back);
  if (leaves) list.settle(t, next);
}
function remember(text, run) {
  const step = { text, run };
  undos.push(step);
  if (undos.length > 100) undos.shift();
  toast(text, { label: 'Rückgängig', run: () => attempt(() => undo(step)) });
}
async function undo(step = undos.at(-1)) {
  const at = undos.indexOf(step);
  if (at < 0) return;
  undos.splice(at, 1);
  const n = await step.run();
  const lost = step.run.n - n;
  // What was deleted for good elsewhere in the meantime cannot come back.
  if (!n) toast('Das ließ sich nicht zurücknehmen. ' + (lost === 1 ? 'Die Nachricht gibt' : 'Die Nachrichten gibt') + ' es nicht mehr.', null, 10);
  else toast('Zurückgenommen: ' + step.text + (lost ? `. ${n === 1 ? 'Eine davon kam' : n + ' davon kamen'} zurück, ${lost === 1 ? 'die andere' : 'die anderen'} gibt es nicht mehr.` : ''));
  land();
}
async function purge(t, title, label) {
  const n = t.messages.length;
  const text = account(t.messages[0])?.kind === 'graph'
    ? (n === 1 ? 'Die Nachricht verschwindet auch vom Server und lässt sich nicht zurückholen.' : `${n} Nachrichten verschwinden auch vom Server und lassen sich nicht zurückholen.`)
    : (n === 1 ? 'Die Nachricht verschwindet aus diesem Browser.' : `${n} Nachrichten verschwinden aus diesem Browser.`) + ' Deine Datei auf der Platte bleibt, wie sie ist.';
  if (!(await ask(title, text, label, { danger: true }))) return;
  const next = list.after(t);
  await adopt(t.messages);
  await app.actions.purge(t.messages);
  list.settle(t, next);
  toast(many(n, 'Endgültig gelöscht'));
}
function chooseFolder(t) {
  const from = t.messages[0];
  const all = app.model.tree(from.account).filter((f) => f.role !== 'outbox' && !t.messages.every((m) => m.folder === f.id));
  let chosen = null;
  const find = h('input', { type: 'search', placeholder: 'Ordner suchen', 'aria-label': 'Ordner suchen', autocomplete: 'off' });
  const items = h('div', { class: 'choices' });
  return dialog({
    title: t.messages.length === 1 ? 'Nachricht verschieben' : t.messages.length + ' Nachrichten verschieben',
    body: [find, items],
    ready: (d) => {
      const fill = () => {
        const word = find.value.trim().toLowerCase();
        const hits = all.filter((f) => nameOf(f).toLowerCase().includes(word));
        items.replaceChildren(
          ...hits.map((f) =>
            h('button', { type: 'button', style: `--depth:${word ? 0 : f.depth}`, onclick: () => ((chosen = f), d.close()) }, icon(folderIcon(f)), h('span', {}, nameOf(f)))),
          ...(hits.length ? [] : [h('p', { class: 'soft' }, 'Kein Ordner heißt so.')]),
        );
      };
      find.addEventListener('input', fill);
      find.addEventListener('keydown', (e) => {
        // Without this the same key press would go on to the button that gets the focus back.
        if (e.key === 'Enter') e.preventDefault(), items.querySelector('button')?.click();
        if (e.key === 'ArrowDown') items.querySelector('button')?.focus();
      });
      items.addEventListener('keydown', (e) => {
        const to = { ArrowDown: 'nextElementSibling', ArrowUp: 'previousElementSibling' }[e.key];
        if (to) (document.activeElement[to] || find).focus();
      });
      fill();
      find.focus();
    },
  }).then(() => chosen);
}
const folderIcon = (f) => ({ inbox: 'inbox', drafts: 'pen-line', sentitems: 'send', archive: 'archive', junkemail: 'shield-alert', deleteditems: 'trash-2', outbox: 'clock-arrow-up' })[f.role] || 'folder';

// ---- commands ----
// Bars, menus, keys, the overview and the ways on the start page all come from this one table.
// compose.js, accounts.js and settings.js add theirs with register(). A command that is missing here is shown nowhere.
// A target t is { message, messages, rows }: the message in front, everything meant, and the rows of the list it came from.
const register = (more) => Object.assign(app.commands, more);
const describe = (id, t) => {
  const c = app.commands[id];
  const value = (x) => (typeof x === 'function' ? x(t) : x);
  return c && { id, key: c.key, label: value(c.label), icon: value(c.icon), off: c.when ? !c.when(t) : false };
};
// What was written here and is not sent yet can be deleted, but it has no place on the server to be moved from.
const stored = (t) => t.messages.length > 0 && !t.messages.some((m) => m.local);
const has = (role) => (t) => stored(t) && t.messages.some((m) => roleOf(m) !== role && app.model.role(m.account, role));
const all = (role) => (t) => t.messages.length > 0 && t.messages.every((m) => roleOf(m) === role);
const inJunk = all('junkemail');
const unread = (t) => t.messages.some((m) => !m.read);
const flagged = (t) => t.messages.some((m) => m.flag === 'flagged');
const single = (t) => !!t.message;
register({
  archive: { label: 'Archivieren', icon: 'archive', key: 'e', when: has('archive'), run: (t) => act(t, (l) => app.actions.toRole(l, 'archive'), 'Archiviert', true) },
  delete: {
    label: 'Löschen',
    icon: 'trash-2',
    key: 'Delete',
    // On its way it can no longer be stopped, and deleting it here would only look like it.
    when: (t) => t.messages.length > 0 && !t.messages.some((m) => ['running', 'unsure'].includes(m.state)),
    run: async (t) => {
      const gone = t.messages.filter(app.actions.inTrash);
      if (gone.length) return purge({ ...t, messages: gone }, 'Endgültig löschen?', 'Endgültig löschen');
      await act(t, async (l) => {
        const drafts = l.filter((m) => m.local).map((m) => app.model.get('drafts', m.id)).filter(Boolean);
        const steps = [drafts.length && (await compose.remove(drafts)), await app.actions.toRole(l, 'deleteditems')].filter(Boolean);
        return steps.length && Object.assign(async () => { let n = 0; for (const back of steps) n += await back(); return n; }, { n: steps.reduce((n, s) => n + s.n, 0) });
      }, 'Gelöscht', true);
    },
  },
  junk: {
    label: (t) => (inJunk(t) ? 'Kein Junk' : 'Als Junk ablegen'),
    icon: (t) => (inJunk(t) ? 'inbox' : 'shield-alert'),
    when: (t) => inJunk(t) || has('junkemail')(t),
    run: (t) => (inJunk(t) ? act(t, (l) => app.actions.toRole(l, 'inbox'), 'In den Posteingang gelegt', true) : act(t, (l) => app.actions.toRole(l, 'junkemail'), 'Als Junk abgelegt', true)),
  },
  move: {
    label: 'Verschieben',
    icon: 'folder-input',
    when: (t) => stored(t) && t.messages.every((m) => m.account === t.messages[0].account),
    run: async (t) => {
      const f = await chooseFolder(t);
      if (f) await moveTo(t, f);
    },
  },
  flag: {
    label: (t) => (flagged(t) ? 'Kennzeichen entfernen' : 'Kennzeichnen'),
    icon: 'flag',
    key: 's',
    when: stored,
    run: (t) => (flagged(t) ? act(t, (l) => app.actions.patch(l, { flag: '' }), (n) => (n === 1 ? 'Kennzeichen entfernt' : `Kennzeichen von ${n} Nachrichten entfernt`)) : act({ ...t, messages: t.heads || t.messages }, (l) => app.actions.patch(l, { flag: 'flagged' }), 'Gekennzeichnet')),
  },
  unread: {
    label: (t) => (unread(t) ? 'Als gelesen markieren' : 'Als ungelesen markieren'),
    icon: (t) => (unread(t) ? 'mail-open' : 'mail'),
    key: 'u',
    when: stored,
    run: (t) => (unread(t) ? act(t, (l) => app.actions.patch(l, { read: true }), 'Als gelesen markiert') : act({ ...t, messages: t.heads || t.messages }, (l) => app.actions.patch(l, { read: false }), 'Als ungelesen markiert')),
  },
  print: { label: 'Drucken', icon: 'printer', when: single, run: (t) => reader.print(t.message) },
  source: { label: 'Quelltext ansehen', icon: 'code', when: (t) => single(t) && stored(t), run: (t) => showSource(t.message) },
  saveEml: { label: 'Als EML sichern', icon: 'download', when: (t) => single(t) && stored(t), run: (t) => saveEml(t.message) },
  empty: {
    label: 'Ordner leeren',
    icon: 'eraser',
    when: () => HIDDEN.includes(folder()?.role) && count(folder()).total > 0,
    run: async () => {
      const f = folder();
      // Whoever empties a folder means all of it, also what was not loaded yet.
      if (account(f).kind === 'graph') while (await engine(f.account).sync.older(f.id));
      const messages = app.model.all('messages').filter((m) => m.account === f.account && m.folder === f.id);
      await purge({ messages, rows: [] }, `„${nameOf(f)}“ leeren?`, 'Ordner leeren');
    },
  },
  search: { label: 'Suchen', icon: 'search', key: '/', run: () => list.search() },
  refresh: { label: 'Jetzt abgleichen', icon: 'refresh-cw', when: () => online().length > 0, run: () => sync() },
  undo: { label: 'Rückgängig', icon: 'undo-2', when: () => undos.length > 0, run: () => undo() },
  openTrial: { label: 'Probierpostfach öffnen', hint: 'Erfundene Nachrichten zum Ausprobieren. Nichts wird verschickt, deine eigenen Daten bleiben unberührt.', icon: 'mail-open', when: () => !app.trial, run: openTrial },
  openFiles: { label: 'Maildateien öffnen', hint: 'EML oder mbox, zum Beispiel aus einem alten Archiv. Hineinziehen geht auch.', icon: 'file-text', run: () => $('#files').click() },
  help: { label: 'Tasten und Lizenzen', icon: 'keyboard', key: '?', run: help },
});
async function moveTo(t, f) {
  if (!stored(t)) throw Error('Was noch nicht gesendet ist, lässt sich nicht verschieben.');
  if (t.messages.some((m) => m.account !== f.account)) throw Error('Von einem Postfach in ein anderes lässt sich nichts verschieben.');
  await act(t, (l) => app.actions.toFolder(l, f), 'Verschoben nach „' + nameOf(f) + '“', true);
}

// Errors of a person's own action are said where the person looks, everything else goes to report().
async function attempt(work) {
  try {
    await work();
  } catch (e) {
    toast(e.message, null, 12);
  }
}
function run(id, t = target()) {
  const c = app.commands[id];
  if (!c || (c.when && !c.when(t))) return;
  attempt(() => c.run(t));
}
// What the person means right now: the marked rows, otherwise what is open on the right.
function target() {
  const rows = list.marked() || reader.rows();
  const messages = rows.flatMap((r) => r.list);
  return { rows, messages, heads: rows.map((r) => r.message), message: rows.length === 1 ? rows[0].message : null };
}
const hint = (c) => c.label + (c.key ? ' (' + (c.key === 'Delete' ? 'Entf' : c.key.toUpperCase()) + ')' : '');
// Fills a bar with those of the ids that exist. Unchanged bars stay as they are, so the focus does too.
function bar(element, ids, t, make = (c, go) => iconButton(c.label, c.icon, go, { title: hint(c) })) {
  const shown = ids.map((id) => describe(id, t)).filter(Boolean);
  const sign = JSON.stringify(shown);
  if (element.sign === sign) return;
  element.sign = sign;
  const focus = element.contains(document.activeElement) ? document.activeElement.dataset.command : '';
  element.replaceChildren(
    ...shown.map((c) => {
      const b = make(c, () => run(c.id));
      b.dataset.command = c.id;
      b.disabled = c.off;
      return b;
    }),
  );
  if (focus) element.querySelector(`[data-command="${focus}"]`)?.focus();
}
const entries = (ids, t) =>
  ids
    .map((id) => {
      if (id === '-') return '-';
      const c = describe(id, t);
      return c && !c.off && { label: c.label, icon: c.icon, key: c.key && (c.key === 'Delete' ? 'Entf' : c.key.toUpperCase()), run: () => run(id, t) };
    })
    .filter(Boolean)
    .filter((e, i, l) => e !== '-' || (i > 0 && i < l.length - 1 && l[i - 1] !== '-'));
const MESSAGE_MENU = ['edit', 'resend', 'reply', 'replyAll', 'forward', '-', 'unread', 'flag', '-', 'archive', 'move', 'junk', 'delete', '-', 'print', 'source', 'saveEml'];

async function saveEml(m) {
  const name = (m.subject || 'Nachricht').slice(0, 100) + '.eml';
  if (await maySave(name)) save(new Blob([await source(m)], { type: 'message/rfc822' }), name);
}
async function showSource(m) {
  const bytes = await source(m);
  const text = new TextDecoder().decode(bytes.subarray(0, 400000));
  dialog({
    title: 'Quelltext',
    wide: true,
    body: [h('pre', { class: 'source', tabindex: '0', 'aria-label': 'Quelltext der Nachricht' }, text), bytes.length > 400000 && h('p', { class: 'soft' }, 'Hier steht nur der Anfang. Die gesicherte Datei ist vollständig.')],
    buttons: [{ label: 'Als EML sichern', run: () => (attempt(() => saveEml(m)), false) }, { label: 'Schließen', main: true }],
  });
}
function help() {
  const line = (key, text) => [h('dt', {}, [].concat(key).map((k) => h('kbd', {}, k))), h('dd', {}, text)];
  const mod = /Mac|iP/.test(navigator.platform) ? '⌘' : 'Strg';
  const t = { messages: [], rows: [], message: null };
  dialog({
    title: 'Tasten',
    body: [
      h('dl', { class: 'keys' },
        line(['↑', '↓'], 'Durch die Liste gehen, mit Umschalt markieren'),
        line(['Pos1', 'Ende'], 'Anfang und Ende der Liste'),
        line('Eingabe', 'Nachricht öffnen'),
        line('Leertaste', 'In der Nachricht blättern, mit Umschalt zurück'),
        line('Escape', 'Aus der Nachricht zurück in die Liste'),
        Object.keys(app.commands).map((id) => describe(id, t)).filter((c) => c.key).map((c) => line(c.key === 'Delete' ? 'Entf' : c.key.toUpperCase(), c.id === 'unread' ? 'Gelesen oder ungelesen' : c.label)),
        line([mod, 'Eingabe'], 'Nachricht senden'),
        line([mod, 'A'], 'Alles in der Liste markieren'),
        line([mod, 'Z'], 'Letzten Schritt zurücknehmen'),
        line([mod, 'P'], 'Nachricht drucken')),
      h('details', {}, h('summary', {}, 'Lizenzen der eingebauten Bausteine'), h('pre', { class: 'source', tabindex: '0', 'aria-label': 'Lizenztexte' }, $('#licences').textContent.replace(/&lt;/g, '<').replace(/&amp;/g, '&'))),
    ],
    buttons: [{ label: 'Schließen', main: true }],
  });
}

// ---- panes ----
// Below 700 pixels one pane fills the screen. The browser's own back button walks through them.
const slim = matchMedia('(max-width: 999px)');
let left = ''; // the folder that was open when the side with the folders came in
function show(pane) {
  document.body.dataset.pane = pane;
  const side = pane === 'folders';
  // What lies behind it cannot be seen, so the keyboard must not get there either.
  for (const id of ['#list', '#reader', '#compose']) $(id).inert = side;
  if (!side) return;
  left = app.folderKey;
  $('#folders [aria-current]')?.focus();
}
slim.addEventListener('change', () => slim.matches || document.body.dataset.pane !== 'folders' || back());
function go(pane) {
  if (document.body.dataset.pane === pane) return;
  // The side with the folders closes for good when something else is opened from it.
  history[document.body.dataset.pane === 'folders' ? 'replaceState' : 'pushState']({ pane }, '');
  show(pane);
}
const back = () => document.body.dataset.pane !== 'list' && history.back();
addEventListener('popstate', (e) => {
  const was = document.body.dataset.pane;
  const to = e.state?.pane || 'list';
  // A letter that is closed does not come back through the history.
  show(to === 'compose' && !compose.active() ? 'list' : to);
  if (was === 'compose' && to !== 'folders') attempt(() => compose.close());
  // Closed without choosing, it goes back to where it was opened.
  if (was === 'folders' && to === 'list' && left === app.folderKey) $('.open-side').focus();
  else if (was !== 'list') list.focus();
  paint();
});
function openFolder(key) {
  app.folderKey = key;
  list.reset();
  if (!narrow.matches) reader.show(null);
  if (document.body.dataset.pane !== 'compose') back();
  paint();
  for (const f of places(folder())) if (account(f)?.kind === 'graph') syncOne(f.account, true);
}
// Enter, double click and a tap on a phone. A draft goes back to where it is written.
// Mail on its way out does not: looking at it must not stop it.
function openMessage() {
  const t = target();
  if (t.message?.draft && (!t.message.local || t.message.state === 'draft')) return run('edit', t);
  if (narrow.matches) go('reader');
  reader.focus();
}

// ---- notices ----
function notice(id, text, action) {
  quiet(id);
  $('#notices').append(
    h('div', { class: 'notice', dataset: { notice: id }, role: id === 'trial' ? 'note' : 'alert' }, h('span', {}, text), action && button(action.label, null, () => attempt(action.run)), id !== 'trial' && iconButton('Hinweis schließen', 'x', () => quiet(id))),
  );
}
const quiet = (id) => $(`[data-notice="${id}"]`)?.remove();
// Only the kind of the error. Its text could quote a mail.
const report = (error) => notice('error', `Da ist etwas schiefgegangen (${error?.name || 'Fehler'}). Was schon gesichert war, bleibt erhalten.`, { label: 'Neu laden', run: () => location.reload() });
addEventListener('error', (e) => /ResizeObserver/.test(e.message) || report(e.error));
addEventListener('unhandledrejection', (e) => report(e.reason));

// ---- keys ----
function onKey(e) {
  if (e.defaultPrevented || document.querySelector('dialog[open],.menu') || $('#work').hidden) return;
  const at = e.target.closest ? e.target : document.body;
  if (at.closest('input:not([type=checkbox]),textarea,select,[contenteditable=""],[contenteditable=true]')) return;
  // While a letter is open, keys only reach the list and the folders from within them.
  if (compose.active() && !at.closest('#list,#folders')) return;
  const take = (work) => (e.preventDefault(), work());
  if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) {
    const key = e.key.toLowerCase();
    if (key === 'z' && undos.length) take(() => run('undo'));
    if (key === 'p' && target().message) take(() => run('print'));
    return;
  }
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  // Out of the message back into the list, also where both stand side by side.
  if (e.key === 'Escape') return take(() => (list.marked() ? list.unmark() : document.body.dataset.pane === 'list' ? list.focus() : back()));
  const pressable = at.closest('button,a,summary,[role=separator]');
  if (e.key === ' ' && !pressable) return take(() => reader.page(e.shiftKey ? -1 : 1));
  if (/^(Arrow(Up|Down)|Home|End|Enter)$/.test(e.key) && at === document.body) return list.key(e);
  if (e.key.length === 1 && !app.model.setting('keys', true)) return;
  const key = e.key === 'Backspace' ? 'delete' : e.key.toLowerCase();
  const id = Object.keys(app.commands).find((id) => app.commands[id].key?.toLowerCase() === key);
  if (id && !e.repeat) take(() => run(id));
}
document.addEventListener('keydown', onKey);

// ---- drawing ----
Object.assign(app, { unsafe, accounts, account, folder, places, count, message, roleOf, nameOf, folderIcon, own: addresses, scope, talk, body, engine, linked, alone, calls, online, sync, syncOne, openFolder, openMessage, moveTo, adopt, unsaved, remember, queued, target, run, register, bar, entries, describe, attempt, go, back, onKey, notice, ALL, HIDDEN, MESSAGE_MENU });
const compose = (app.compose = createCompose(app, $('#compose')));
const mailboxes = createAccounts(app);
app.reconnect = mailboxes.connect;
createSettings(app, mailboxes);
const folders = createFolders(app, $('#folders'));
const list = (app.list = createList(app, $('#list')));
const reader = (app.reader = createReader(app, $('#reader')));

app.dark = () => (app.model.setting('theme', '') || (dark.matches ? 'dark' : 'light')) === 'dark';
let asked = 0;
// What is drawn anew between pressing and releasing loses its click. After a second it is drawn anyway, a release can get lost.
let pressed = 0;
addEventListener('pointerdown', () => (pressed = performance.now() + 1000), true);
for (const end of ['pointerup', 'pointercancel', 'dragend']) addEventListener(end, () => (pressed = 0), true);
function paint() {
  asked ||= requestAnimationFrame(() => {
    asked = 0;
    performance.now() < pressed ? paint() : draw();
  });
}
app.paint = paint;
dark.addEventListener('change', paint);
narrow.addEventListener('change', paint);
function draw() {
  const root = document.documentElement;
  root.dataset.theme = app.model.setting('theme', '');
  root.dataset.density = app.model.setting('density', '');
  compose.stray();
  const none = !accounts().length;
  $('#start').hidden = !none;
  $('#work').hidden = none;
  if (none) {
    document.title = 'Briefhafen';
    return bar($('#ways'), ['openTrial', 'connect', 'openFiles'], { messages: [], rows: [] }, (c, go) =>
      h('button', { type: 'button', class: 'way', onclick: go }, icon(c.icon), h('span', {}, h('b', {}, c.label), h('small', {}, app.commands[c.id].hint))));
  }
  if (!folder()) app.folderKey = firstFolder();
  const f = folder();
  const n = f && !HIDDEN.includes(f.role) ? count(f).unread : 0;
  document.title = (n ? '(' + n + ') ' : '') + (f ? nameOf(f) + ', ' : '') + 'Briefhafen';
  widths();
  folders.render();
  list.render();
  reader.render();
}
const READER = 440;
const WIDTH = { folders: [180, 236, 340], list: [280, 392, 620] };
let dragged = null;
addEventListener('resize', () => app.model && !$('#work').hidden && widths());
function widths() {
  const saved = app.model.setting('widths', {});
  // The message keeps enough room for its buttons, whatever the other two were pulled to.
  let room = $('#work').clientWidth - READER;
  for (const [name, [low, normal, high]] of Object.entries(WIDTH)) {
    if (name === 'folders' && slim.matches) continue;
    const most = Math.max(low, Math.min(high, name === 'folders' ? room - WIDTH.list[0] : room));
    const w = Math.max(low, Math.min(most, dragged?.[name] ?? saved[name] ?? normal));
    room -= w;
    $('#work').style.setProperty('--w-' + name, w + 'px');
    const s = $('#split-' + name);
    s.setAttribute('aria-valuenow', w);
    s.setAttribute('aria-valuemax', most);
  }
}
for (const [name, [low]] of Object.entries(WIDTH)) {
  const s = $('#split-' + name);
  for (const [k, v] of Object.entries({ role: 'separator', tabindex: '0', 'aria-orientation': 'vertical', 'aria-label': name === 'list' ? 'Breite der Liste' : 'Breite der Ordnerspalte', 'aria-valuemin': low })) s.setAttribute(k, v);
  const now = () => Number(s.getAttribute('aria-valuenow'));
  const keep = () => {
    const value = { ...app.model.setting('widths', {}), [name]: now() };
    attempt(async () => {
      await app.model.set('widths', value);
      dragged = null;
    });
  };
  s.addEventListener('pointerdown', (e) => {
    const from = e.clientX - now();
    s.setPointerCapture(e.pointerId);
    const move = (x) => {
      dragged = { [name]: x.clientX - from };
      widths();
    };
    s.addEventListener('pointermove', move);
    s.addEventListener('lostpointercapture', () => {
      s.removeEventListener('pointermove', move);
      if (dragged) keep();
    }, { once: true });
  });
  s.addEventListener('keydown', (e) => {
    const step = { ArrowLeft: -16, ArrowRight: 16 }[e.key];
    if (!step) return;
    e.preventDefault();
    dragged = { [name]: now() + step };
    widths();
    keep();
  });
}

if (TEST) window.briefhafen = { app, trialGraph };
async function begin() {
  // Takes the answer of a Microsoft sign-in out of the address before anything else runs. Waiting for it comes later.
  const answer = finish().then((account) => ({ account }), (error) => ({ error }));
  history.replaceState(null, '');
  await openReal();
  const { model, engines } = real;
  await compose.gather(model);
  await compose.reopen(model);
  const { account: a, error } = await answer;
  if (a) {
    await model.commit({ accounts: { put: [{ ...model.get('accounts', a.key), ...a }] } });
    engines.delete(a.key);
    if (app.model === model) syncOne(a.key);
    land();
  }
  if (error) notice('login', error.message, { label: 'Noch einmal', run: () => (quiet('login'), run('connect')) });
  const stuck = model.all('drafts').filter((d) => ['waiting', 'running', 'unsure'].includes(d.state) && model.get('accounts', d.account) && !connected(model.get('accounts', d.account))).sort((x, y) => (x.state === 'waiting') - (y.state === 'waiting'))[0];
  if (stuck && !error) notice('login', stuck.state === 'waiting' ? 'Im Postausgang wartet Post. Sie geht hinaus, sobald das Postfach verbunden ist.' : 'Der Versand einer Nachricht wurde unterbrochen. Verbinde das Postfach, dann klärt Briefhafen, ob sie hinausging.', { label: 'Verbinden', run: () => app.reconnect(model.get('accounts', stuck.account)) });
}
begin().catch(report);
