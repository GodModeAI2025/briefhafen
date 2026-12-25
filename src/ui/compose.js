// Writing. One draft is open per tab. It is called saved only once the store has confirmed it.
import { h, icon, button, iconButton, toast, dialog, ask, field, size } from './dom.js';
import { avatar, nameOfPerson } from './list.js';
import { suggestions, answerTo, prefixed, fullDate } from './view.js';
import { prepare, frameOf, forEditor, fromEditor, rasterUrl } from './frame.js';
import { uid, keyOf } from '../core/model.js';
import { fileOf } from '../core/store.js';
import { local, tab, NOTE } from '../core/protection.js';
import { parseAddresses, problems, validAddress, NO_COPY } from '../mail/outbox.js';
import { safeLink, clean } from '../mail/check.js';
import { editDialog, input, readTime } from './forms.js';
import { wall } from '../core/times.js';

const SAVE_AFTER = 1000;
const OPEN = 'briefhafen.offen';
const WIDEST = 1600;
const PATIENCE = 2000; // less than another tab waits before it takes the draft away, see claim()
const PEOPLE = { to: 'An', cc: 'Cc', bcc: 'Bcc' };
const MENTION = /(?<!\p{L})(anhang|anhänge|anlagen?|anbei|angehängt|beigefügt)/iu;
export const STATES = { draft: 'Entwurf', waiting: 'Wartet', running: 'Wird gesendet', unsure: 'Unklar', stopped: 'Angehalten' };

const bytes = (base64) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
const lines = (text) => {
  const box = h('div');
  for (const line of text.split(/\r?\n/)) box.append(h('div', {}, line || h('br')));
  return box.innerHTML;
};
const EMPTY = '<div><br></div>';

export function createCompose(app, root) {
  // What is open: { model, d, typed, stored, saving, timer, release, ... }. d is the draft as last stored,
  // typed and stored count the changes, so nothing typed during a save is taken for saved.
  let open = null;
  const dirty = (o = open) => !!o && o.typed !== o.stored;
  // The trial and a browser without storage forget everything on closing.
  const forgets = (model) => model.store.kind === 'memory';
  const wire = new BroadcastChannel('briefhafen.entwurf');

  // ---- one tab writes, the others know ----
  // Resolves with the way to let go, or null. The lock dies with the tab, whatever happens to it.
  const grab = (key, options) =>
    new Promise((ok, no) => navigator.locks.request('briefhafen.entwurf.' + key, options, (lock) => (lock ? new Promise((free) => ok(free)) : ok(null))).catch(no));
  const lockless = () => app.trial || !navigator.locks;
  async function claim(key) {
    if (lockless()) return () => {};
    const free = await grab(key, { ifAvailable: true });
    if (free) return free;
    if (!(await ask('Dieser Entwurf ist schon offen', 'Er wird gerade in einem anderen Tab geschrieben. Machst du hier weiter, wird er dort gesichert und geschlossen.', 'Hier weiterschreiben'))) return null;
    wire.postMessage(key);
    // A tab that sleeps does not answer. The counter in put() keeps it from writing over this one later.
    return grab(key, { signal: AbortSignal.timeout(3000) }).catch(() => grab(key, { steal: true }));
  }
  wire.onmessage = async ({ data }) => {
    if (open?.d.key !== data || app.trial) return;
    let lost = '';
    await app.attempt(async () => (lost = await close(false)));
    if (!open) toast('Der Entwurf wird jetzt in einem anderen Tab geschrieben. Hier ist er gesichert und geschlossen. ' + lost, null, 15);
  };

  // ---- saving ----
  function changed() {
    if (!open) return;
    open.typed++;
    open.asked = open.busy ? delay(open) : [];
    says();
    open.timer ||= setTimeout(() => save().catch(() => {}), SAVE_AFTER);
  }
  function save() {
    const o = open;
    if (!o) return Promise.resolve();
    clearTimeout(o.timer);
    o.timer = 0;
    return turn(o, () => dirty(o) && !o.out && put(o));
  }
  // Reading a file or shrinking a picture takes its time. Sending waits for it, closing only a moment, and both stop when it fails.
  function hold(o, work) {
    const p = work().finally(() => (o.holds.delete(p), says()));
    o.holds.add(p);
    says();
    return p;
  }
  const settled = async (o) => {
    while (o.holds.size) for (const r of await Promise.allSettled([...o.holds])) if (r.reason) throw r.reason;
  };
  // The files in it that are not read yet. From the cloud without a network they never will be.
  const unread = (o) => [...o.files.filter((f) => f.reading), ...o.pasting].map((f) => `„${f.name}“`);
  // To whom and what, in words. A picture that arrives, or an address that turns into a chip, changes nothing about it.
  const meaning = (o) => {
    const d = o.collect();
    return JSON.stringify([...Object.keys(PEOPLE).map((k) => [...d[k], ...parseAddresses(d.rest[k])].map((p) => p.address)), d.subject, o.editor.textContent.replace(/\s/g, '')]);
  };
  const AGAIN = 'Du hast weitergeschrieben. Zum Senden noch einmal drücken.';
  // Why it has not gone out yet, although "Senden" was pressed.
  function delay(o) {
    if (meaning(o) !== o.meant) return [AGAIN];
    const late = unread(o);
    return late.length ? [late.join(', ') + (late.length === 1 ? ' wird' : ' werden') + ' noch gelesen, danach geht die Nachricht hinaus.' + (o.pasting.size ? '' : ' Dauert es zu lange, nimm die Datei wieder heraus.')] : [];
  }
  // Saving and sending wait for each other.
  const turn = (o, work) => (o.saving = o.saving.catch(() => {}).then(work));
  // A second version of a draft stands on its own, two of them must not work on the same message in the mailbox.
  const apart = (d) => ({ ...d, key: uid(), rev: 1, state: 'draft', ...(d.kind === 'edit' ? { kind: 'new', ...NO_COPY, files: d.files.filter((f) => f.blob) } : {}) });
  async function put(o, data = {}) {
    const at = o.typed;
    const next = { ...o.collect(), ...data, rev: o.d.rev + 1, tab: o.tab };
    try {
      let d = await o.model.change('drafts', next.key, (x) => ((x ? x.rev === o.d.rev && x.state === 'draft' : !o.d.rev) ? next : undefined));
      const conflict = !d;
      if (conflict) {
        // Somebody else changed, sent or deleted it. Both versions stay, and nothing goes out on its own.
        d = apart(o.collect());
        o.files = d.files;
        o.drawFiles();
        if (!(await o.model.change('drafts', d.key, () => d))) {
          // Not even that: its mailbox was removed in another tab. That ends the sheet.
          await o.model.load(['accounts', 'drafts']);
          end(o);
          return false;
        }
        o.release();
        o.release = lockless() ? () => {} : (await grab(d.key, { ifAvailable: true })) || (() => {});
        if (!forgets(o.model)) tab.setItem(OPEN, d.key);
        toast('Der Entwurf wurde in einem anderen Tab geändert oder gesendet. Deine Fassung liegt jetzt als eigener Entwurf daneben.', null, 20);
      }
      if (!forgets(o.model)) local.removeItem(NOTE + next.key);
      Object.assign(o, { d, stored: at, error: '', out: d.state !== 'draft' });
      says();
      return !conflict;
    } catch (e) {
      o.error = app.unsaved(e).message;
      says();
      // Not lost yet: the next key press tries again, and so does the clock.
      if (open === o) o.timer ||= setTimeout(() => save().catch(() => {}), 5000);
      throw Error(o.error);
    }
  }
  function says() {
    const o = open;
    if (!o?.state) return;
    const time = new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
    o.state.textContent = o.holds.size ? 'Datei wird gelesen' : dirty() ? 'Wird gesichert' : !o.d.rev ? '' : forgets(o.model) ? 'Nur bis zum Schließen gemerkt' : 'Lokal gesichert ' + (app.narrow.matches ? '' : 'um ') + time;
    o.state.dataset.saved = String(!dirty() && !!o.d.rev);
    complain(o.error ? [o.error + ' Der Text steht nur noch in diesem Fenster.'] : o.asked || []);
  }
  function complain(list) {
    const o = open;
    const sign = list.join();
    if (o.complained === sign) return;
    o.complained = sign;
    o.trouble.replaceChildren(...(list.length ? [icon('triangle-alert'), h('div', {}, list.map((t) => h('p', {}, t)))] : []));
  }
  // A database write that starts while the page goes away is lost in most browsers, measured in Chromium and WebKit.
  // This copy is written at once. Attached files are not in it, they are stored the moment they are added.
  function stash() {
    const o = open;
    if (!dirty(o) || forgets(o.model)) return;
    const d = o.collect();
    d.files = d.files.map(({ blob, ...f }) => ({ ...f, here: !!blob }));
    for (const html of [d.html, d.html.replace(/<img\b[^>]*>/gi, '')])
      try {
        return local.setItem(NOTE + d.key, JSON.stringify({ ...d, html, tab: o.tab }));
      } catch {}
  }
  addEventListener('pagehide', stash);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) return;
    stash();
    save().catch(() => {});
  });
  // Puts what a closed tab left behind back into the drafts.
  async function gather(model) {
    if (forgets(model)) return;
    for (const row of local.entries()) {
      if (!row.item?.key.startsWith(NOTE)) continue;
      let note = null;
      try {
        note = JSON.parse(row.item.value);
      } catch {}
      // Whoever put it there, it must not keep the program from starting.
      if (!note?.key || row.item.key !== NOTE + note.key || !Array.isArray(note.files)) continue;
      if (!model.get('accounts', note.account)) {
        local.remove(row);
        continue;
      }
      const free = lockless() ? () => {} : await grab(note.key, { ifAvailable: true });
      if (!free) continue; // that tab is still alive
      const fill = (x) => ({
        ...note, state: 'draft',
        rev: (x?.rev || note.rev) + 1,
        files: note.files.map(({ here, ...f }) => (here ? x?.files.find((y) => y.id === f.id) : f)).filter(Boolean),
      });
      const mine = (x) => (x ? x.state === 'draft' && (x.rev === note.rev || (x.rev === note.rev + 1 && x.tab === note.tab)) : !note.rev);
      try {
        const back = await model.change('drafts', note.key, (x) => (mine(x) ? fill(x) : undefined));
        if (!back) {
          const copy = apart(fill(model.get('drafts', note.key)));
          if (!await model.change('drafts', copy.key, () => copy)) continue;
        }
        local.remove(row);
      } finally { free(); }
    }
  }

  // ---- opening and closing ----
  async function write(d) {
    app.openArea('mail');
    if (open?.d.key === d.key) return open.focus();
    await close(false, true);
    const { model } = app;
    try {
      const release = await claim(d.key);
      if (!release) return;
      // The other tab may just have saved its last words, or sent it.
      if (!lockless()) await model.load(['drafts']);
      const now = model.get('drafts', d.key);
      if (open || app.model !== model) return release();
      if (now ? now.state !== 'draft' : d.rev) {
        release();
        throw Error('Diesen Entwurf gibt es nicht mehr, er wurde in einem anderen Tab gesendet oder verworfen.');
      }
      show(now || d, model, release);
    } finally {
      if (!open) leave();
    }
  }
  const leave = () => document.body.dataset.pane === 'compose' && app.back();
  function end(o, stay = false) {
    if (open !== o) return;
    open = null;
    clearTimeout(o.timer);
    o.release();
    if (!forgets(o.model)) {
      local.removeItem(NOTE + o.d.key);
      tab.removeItem(OPEN);
    }
    delete document.body.dataset.writing;
    document.documentElement.classList.remove('typing');
    root.replaceChildren();
    if (!stay) leave();
    app.paint();
  }
  async function close(say = true, stay = false) {
    const o = open;
    if (!o) return '';
    const late = (await Promise.race([settled(o), new Promise((ok) => setTimeout(() => ok(unread(o)), PATIENCE))])) || [];
    while (open === o && !o.out && dirty(o)) await save();
    // It is being sent right now, that closes it as well.
    if (open !== o || o.out) return '';
    end(o, stay);
    const lost = !late.length ? '' : late.join(', ') + (late.length === 1 ? ' war noch nicht gelesen und fehlt im Entwurf.' : ' waren noch nicht gelesen und fehlen im Entwurf.');
    const kept = say && o.d.rev ? (forgets(o.model) ? 'Der Entwurf liegt in „Entwürfe“, aber nur bis zum Schließen. ' : 'Der Entwurf ist gesichert. ') : '';
    if (kept || lost) toast(kept + lost, o.d.rev ? { label: 'Weiterschreiben', run: () => app.attempt(() => resume(o.d.key)) } : null, lost ? 15 : 6);
    return lost;
  }
  async function resume(key) {
    let d = app.model.get('drafts', key);
    if (d && d.state !== 'draft') d = await fetchBack(d);
    if (!d) throw Error('Diesen Entwurf gibt es nicht mehr.');
    await write(d);
  }
  // After a reload or on the way back from Microsoft the draft lies open again.
  async function reopen(model) {
    const key = tab.getItem(OPEN);
    if (model.get('drafts', key)?.state !== 'draft') return;
    const free = lockless() ? () => {} : await grab(key, { signal: AbortSignal.timeout(1000) }).catch(() => null);
    if (free && !open && app.model === model) show(model.get('drafts', key), model, free);
    else free?.();
  }

  // ---- starting points ----
  const signature = (account) => {
    const text = app.model.setting('signature.' + account, '');
    return text ? '<div>' + lines(text) + '</div>' : '';
  };
  const blank = (account, more) => ({
    key: uid(), account, kind: 'new', to: [], cc: [], bcc: [], rest: {}, subject: '', html: EMPTY + (signature(account) && EMPTY + signature(account)), files: [], importance: 'normal', state: 'draft', rev: 0, ...more,
  });
  function sender() {
    const at = app.online().find((a) => a.key === app.folder()?.account) || app.online()[0];
    if (!at) throw Error('Zum Schreiben braucht es ein verbundenes Postfach. Maildateien allein können nichts verschicken.');
    return at;
  }
  async function answer(kind, m) {
    const from = app.account(m).kind === 'graph' ? app.account(m) : null;
    const by = from || sender();
    const body = (await app.body(m)) || { files: [] };
    const people = kind === 'forward' ? { to: [], cc: [] } : answerTo(m, body, from ? [from.address.toLowerCase()] : app.own(), kind === 'replyAll');
    const d = blank(by.key, {
      to: people.to.filter((p) => p.address),
      cc: people.cc,
      subject: prefixed(kind === 'forward' ? 'WG' : 'AW', m.subject),
    });
    // A file belongs to the text only if the text shows it. Everything else is listed and can be taken out, whatever the sender calls it.
    // Microsoft puts the quote and the files under an answer itself. A mail from a file is unknown there, so both come from here.
    if (from) {
      const { used } = prepare({ html: body.html || '', files: body.files });
      const origin = body.files.map(({ id, name, type, size, kind, cid }) => ({ id, name, type, size, kind, cid, inline: used.has(id) }));
      Object.assign(d, { kind, source: m.id, origin, files: kind === 'forward' ? origin.filter((f) => !f.inline).map(({ id, name, type, size }) => ({ id, name, type, size })) : [] });
    } else {
      const html = body.html === undefined ? lines(body.text || '') : forEditor(body.html, body.files);
      if (kind === 'forward') d.files = body.files.filter((f) => !within(html, f)).map((f) => ({ id: uid(), name: f.name, type: f.type, size: f.size, blob: fileOf(bytes(f.data), f.type) }));
      d.html += EMPTY + cite(kind, m, html);
    }
    await write(d);
    // Whoever answers has read it.
    if (!m.read) await app.attempt(async () => (await app.adopt([m]), await app.actions.patch([m], { read: true })));
  }
  const within = (html, f) => !!f.cid && html.includes(`data-cid="${f.cid}"`);
  function cite(kind, m, html) {
    const head = h('div', {}, kind === 'forward'
      ? [['Von', nameOfPerson(m.from)], ['Datum', fullDate(m.at)], ['An', m.to.map(nameOfPerson).join(', ')], ['Betreff', m.subject]].map(([k, v]) => h('div', {}, h('b', {}, k + ': '), v))
      : `Am ${fullDate(m.at)} schrieb ${nameOfPerson(m.from)}:`);
    return head.outerHTML + '<blockquote>' + html + '</blockquote>';
  }
  // A draft that already lies in the mailbox. The copy here gets the same key, so there is never a second one of it.
  async function edit(m) {
    if (m.local) return resume(m.id);
    const known = app.model.get('drafts', m.key);
    if (known) return resume(m.key);
    const body = await app.body(m);
    const html = body.html === undefined ? lines(body.text || '') : forEditor(body.html, body.files);
    // Everything from the same moment. The list may be older than a change made on the phone.
    const { to, cc, subject, importance } = body.head || m;
    await write(blank(m.account, {
      key: m.key, kind: 'edit', serverId: m.id, seen: body.version, words: body.words, had: body.files.map((f) => f.id), to, cc, bcc: body.bcc || [], subject, importance,
      // Pictures in the text travel anew with it, all other files stay where they are until the person takes them out.
      html: html.replace(/ data-cid="[^"]*"/g, '') || EMPTY,
      files: body.files.filter((f) => !within(html, f)).map(({ id, name, type, size }) => ({ id, name, type, size })),
    }));
  }

  // ---- out and back ----
  // Back to a draft, in one step with the check, because the outbox of any tab may be about to send it.
  async function fetchBack({ key }) {
    let left = null;
    const d = await app.model.change('drafts', key, (x) => {
      if (!['draft', 'waiting', 'stopped'].includes(x?.state) || x.attempted) return;
      const { own, serverId, seen, words, had } = x;
      left = own ? { message: serverId, seen } : null;
      return {
        ...x, ...NO_COPY, error: '', sendAt: 0, scheduled: false, state: 'draft', rev: x.rev + 1,
        ...(serverId && !own ? { serverId, seen, words, had } : {}),
        // An unanswered "send" may still be worked off. Before the next one the outbox looks what became of this copy.
        ...(x.attemptedAt ? { former: serverId } : {}),
      };
    });
    if (!d) throw Error('Zu spät, die Nachricht ist schon unterwegs.');
    // The copy that an interrupted attempt made on the server is stale now, the next attempt makes a new one.
    if (left) await app.model.commit({ ops: { put: [{ key: uid(), account: d.account, ...left, at: Date.now(), order: 0, kind: 'purge', unsent: true }] } });
    return d;
  }
  // Throws drafts away and returns the way back.
  async function remove(list) {
    const gone = [];
    for (const d of list) gone.push(d.rev ? await fetchBack(d) : d);
    if (open && gone.some((d) => d.key === open.d.key)) end(open);
    await app.model.commit({ drafts: { del: gone.map((d) => d.key) } });
    const back = await app.actions.toRole(gone.map((d) => app.model.get('messages', keyOf(d.account, d.serverId))).filter(Boolean), 'deleteditems');
    return Object.assign(async () => {
      const moved = (await back?.()) || 0;
      const put = gone.filter((d) => d.rev && app.model.get('accounts', d.account));
      await app.model.commit({ drafts: { put } });
      return Math.max(moved, put.length);
    }, { n: gone.length });
  }
  async function discard() {
    const o = open;
    await save().catch(() => {});
    if (open !== o || (!o.d.rev && !o.d.serverId)) return end(o);
    const back = await remove([o.d]);
    end(o);
    app.remember('Entwurf verworfen', back);
  }
  async function plan() {
    const o = open;
    if (!o || o.busy) return;
    const time = input(wall(Date.now() + 36e5).slice(0, 16), 'datetime-local');
    const at = await editDialog({
      title: 'Später senden', wide: false, action: 'Versand planen', focus: time,
      body: [field('Datum und Uhrzeit', time), h('p', {}, 'Die Nachricht wartet in diesem Browser. Zum Versenden muss Briefhafen offen und verbunden sein. Sonst geht sie erst beim nächsten Abgleich hinaus.')],
      run: () => {
        const when = readTime(time.value);
        if (when <= Date.now()) throw Error('Wähle einen Zeitpunkt in der Zukunft.');
        return when;
      },
    });
    if (at && o === open) return send(at);
  }
  const addresses = (d) => Object.fromEntries(Object.keys(PEOPLE).map((k) => [k, [...d[k], ...parseAddresses(d.rest[k])]]));
  async function saveToMailbox() {
    const o = open;
    if (!o || o.busy || o.keeping) return;
    const a = app.account(o.collect());
    if (!a || !app.linked(a)) throw Error('Verbinde zuerst dieses Postfach. Der Entwurf bleibt hier.');
    const done = await editDialog({
      title: 'Entwurf im Postfach sichern?', wide: false, action: 'Im Postfach sichern',
      body: [
        h('p', {}, app.trial ? 'Das Probierpostfach bleibt in diesem Tab. Beim Schließen geht der Entwurf verloren.' :
          'Text, Adressen und Anhänge werden in „Entwürfe“ bei ' + a.address + ' gespeichert. Du kannst dort auf einem anderen Gerät weiterschreiben.'),
        a.sharedBy && h('p', {}, 'Andere Personen mit Zugriff auf das gemeinsame Postfach können auch diesen Entwurf lesen und bearbeiten.'),
        h('p', {}, 'Die Nachricht wird dabei nicht gesendet.'),
      ],
      run: async () => {
        await settled(o);
        if (open !== o || o.busy || o.collect().account !== a.key) throw Error('Der Entwurf ist nicht mehr hier geöffnet.');
        o.keeping = true;
        try {
          if (!(await turn(o, () => put(o))) || open !== o) throw Error('Der Entwurf hat sich geändert. Bitte öffne ihn erneut.');
          const d = { ...o.d, ...addresses(o.d), html: forEditor(o.d.html) };
          const e = app.engine(d.account);
          const removed = await app.alone(d.account, () => e.sync.saveDraft(d, e.outbox));
          if (open === o) end(o);
          const folder = o.model.role(d.account, 'drafts');
          if (folder && app.model === o.model) app.openFolder(folder.key);
          toast(removed ? 'Im Postfach gesichert.' : 'Im Postfach gesichert. Eine andere lokale Fassung bleibt erhalten.', null, 10);
        } catch (error) {
          throw Error(error.message + ' Nichts wurde gesendet. Prüfe vor einem neuen Versuch, ob schon eine Kopie im Postfach liegt.');
        } finally {
          o.keeping = false;
        }
      },
    });
    if (!done && open === o) o.focus();
  }
  async function send(planned = 0) {
    const o = open;
    if (!o || o.keeping) return;
    // Pressed again while it waits: now what stands there by now is meant.
    o.meant = meaning(o);
    o.asked = delay(o);
    says();
    if (o.busy) return;
    o.busy = true;
    const same = () => {
      if (meaning(o) !== o.meant) throw Error(AGAIN);
    };
    try {
      await settled(o).finally(() => ((o.asked = []), says()));
      if (open !== o) return;
      same();
      const d = o.collect();
      const all = addresses(d);
      o.asked = problems({ ...d, ...all });
      complain(o.asked);
      if (o.asked.length) return void o.people.to.focus();
      const doubts = [
        !d.subject.trim() && 'Der Betreff ist leer.',
        !d.files.length && MENTION.test(o.editor.innerText) && 'Im Text ist von einem Anhang die Rede, es hängt aber keiner an der Nachricht.',
      ].filter(Boolean);
      if (doubts.length && !(await ask('Trotzdem senden?', doubts.join(' '), 'Trotzdem senden'))) return;
      const sender = app.account(d);
      if (sender?.personal && !(await ask('Mit privatem Microsoft-Konto senden?', 'Die Zustellung mit privaten Microsoft-Konten ist noch nicht erprobt. Prüfe sie zunächst mit einer Testnachricht. Eine Annahme durch Microsoft bestätigt noch keinen Eingang beim Empfänger.', planned ? 'Versand planen' : 'Senden'))) return;
      if (sender?.sharedBy && !(await ask('Über das gemeinsame Postfach senden?', 'Als Absender ist „' + sender.address + '“ gewählt. Exchange kann zusätzlich „' + sender.sharedBy + '“ als sendende Person anzeigen. Der Entwurf und die gesendete Post können für andere mit Zugriff sichtbar sein.', planned ? 'Versand planen' : 'Senden'))) return;
      const wait = o.model.setting('wait', 10);
      await save().catch(() => {});
      if (open === o) same();
      if (planned && planned <= Date.now()) throw Error('Der gewählte Zeitpunkt ist schon vorbei. Bitte plane den Versand erneut.');
      if (open !== o || !(await turn(o, () => put(o, { ...all, html: forEditor(d.html), rest: {}, state: 'waiting', scheduled: !!planned, sendAt: planned || Date.now() + wait * 1000 })))) return;
      end(o);
      app.queued(o.d, wait);
    } finally {
      o.busy = false;
    }
  }

  // ---- the sheet ----
  function show(d, model, release) {
    const o = (open = { holds: new Set(), pasting: new Set(), model, d, release, typed: 0, stored: 0, saving: Promise.resolve(), timer: 0, tab: uid(), error: '', asked: [], files: d.files });
    o.state = h('span', { class: 'saved' });
    o.trouble = h('div', { class: 'trouble', role: 'alert' });
    o.people = Object.fromEntries(Object.entries(PEOPLE).map(([k, label]) => [k, recipients(k, label, d[k], d.rest?.[k] || '')]));
    const subject = h('input', { id: 'c-subject', value: d.subject, autocomplete: 'off', spellcheck: 'true', oninput: changed, onkeydown: (e) => e.key === 'Enter' && !e.metaKey && !e.ctrlKey && (e.preventDefault(), o.editor.focus()) });
    const from = d.kind === 'new' && app.online().length > 1
      && h('select', { id: 'c-from', onchange: (e) => (resign(e.target.value), changed()) }, app.online().map((a) => h('option', { value: a.key, selected: a.key === d.account }, `${a.name} <${a.address}>`)));
    const high = iconButton('Als wichtig kennzeichnen', 'circle-alert', () => (high.setAttribute('aria-pressed', String(high.getAttribute('aria-pressed') !== 'true')), changed()), { 'aria-pressed': String(d.importance === 'high'), class: 'important' });
    const quote = d.source && d.kind !== 'forward' && h('input', { type: 'checkbox', checked: d.quote !== false, onchange: changed });
    const more = h('button', { type: 'button', class: 'plain copies', onclick: () => (showCopies(true), o.people.cc.focus()) }, 'Cc/Bcc');
    const row = (k, label, control, extra) => h('div', { class: 'line', dataset: { line: k } }, h('label', { for: control.id || 'c-' + k }, label), control, extra);
    const copies = [o.people.cc, o.people.bcc].map((p, i) => row(['cc', 'bcc'][i], ['Cc', 'Bcc'][i], p.element));
    const showCopies = (on) => {
      for (const c of copies) c.hidden = !on;
      more.hidden = on;
    };
    showCopies(!!(d.cc.length || d.bcc.length || d.rest?.cc || d.rest?.bcc));
    const files = h('ul', { class: 'files', 'aria-label': 'Anhänge' });
    const chooser = (id, more) => h('input', { type: 'file', id, multiple: true, hidden: true, onchange: (e) => { const list = [...e.target.files]; e.target.value = ''; app.attempt(() => (id === 'c-files' ? attach(list) : pictures(list))); }, ...more });
    const chooseFiles = chooser('c-files');
    const choosePictures = chooser('c-pictures', { accept: 'image/png,image/jpeg,image/gif,image/webp' });
    o.editor = editor(d.html);
    o.collect = () => {
      return {
        ...o.d,
        account: from ? from.value : o.d.account,
        ...Object.fromEntries(Object.keys(PEOPLE).map((k) => [k, o.people[k].list()])),
        rest: Object.fromEntries(Object.keys(PEOPLE).map((k) => [k, o.people[k].rest()])),
        subject: subject.value,
        html: fromEditor(o.editor),
        preview: o.editor.innerText.replace(/\s+/g, ' ').trim().slice(0, 255),
        importance: high.getAttribute('aria-pressed') === 'true' ? 'high' : o.d.importance === 'high' ? 'normal' : o.d.importance,
        ...(quote ? { quote: quote.checked } : {}),
        files: o.files.filter((f) => !f.reading),
        at: Date.now(),
      };
    };
    o.drawFiles = () => {
      const sum = o.files.reduce((n, f) => n + f.size, 0);
      files.replaceChildren(...o.files.map((f) => h('li', { class: 'file' }, icon('paperclip'), h('span', {}, h('b', {}, f.name), h('small', {}, f.reading ? 'Wird gelesen' : size(f.size))), iconButton(f.name + ' entfernen', 'x', () => {
        const at = o.files.indexOf(f);
        o.files = o.files.filter((x) => x !== f);
        f.stop?.();
        o.drawFiles();
        (files.querySelectorAll('button')[Math.min(at, o.files.length - 1)] || root.querySelector('.attach')).focus();
        changed();
      }))), ...(o.files.length > 1 ? [h('li', { class: 'sum' }, 'Zusammen ' + size(sum))] : []));
      files.hidden = !o.files.length;
    };
    o.drawFiles();
    o.focus = () => (o.people.to.list().length || o.people.to.rest() ? o.editor : o.people.to).focus();
    root.replaceChildren(
      h('div', { class: 'bar' },
        iconButton('Sichern und zurück', 'arrow-left', () => app.attempt(close), { class: 'back' }),
        button('Senden', 'send', () => app.attempt(send), { class: 'main', title: 'Senden (' + (/Mac|iP/.test(navigator.platform) ? '⌘' : 'Strg') + ' und Eingabe)' }),
        iconButton('Später senden', 'clock-arrow-up', () => app.attempt(plan)),
        iconButton('Dateien anhängen', 'paperclip', () => chooseFiles.click(), { class: 'attach' }),
        high,
        o.state,
        iconButton('Im Postfach sichern', 'cloud-upload', () => app.attempt(saveToMailbox), { class: 'save-mail' }),
        iconButton('Entwurf verwerfen', 'trash-2', () => app.attempt(discard)),
        iconButton('Sichern und schließen', 'x', () => app.attempt(close), { class: 'shut' })),
      tools(() => choosePictures.click()),
      h('div', { class: 'sheet' }, h('div', { class: 'letter' },
        o.trouble,
        from ? row('from', 'Von', from) : app.account(d)?.sharedBy && h('p', { class: 'soft' }, 'Von ' + app.account(d).address + ' · Freigegebenes Postfach'),
        row('to', 'An', o.people.to.element, more),
        copies,
        row('subject', 'Betreff', subject),
        files, chooseFiles, choosePictures,
        o.editor,
        d.source && quoted(d, quote))),
    );
    document.body.dataset.writing = '';
    if (!forgets(model)) tab.setItem(OPEN, d.key);
    app.go('compose');
    says();
    app.paint();
    fitView();
    o.focus();
  }
  // Another sender signs differently. A signature the person has changed stays.
  function resign(account) {
    const o = open;
    const old = signature(o.signed || o.d.account).slice(5, -6);
    const next = signature(account);
    o.signed = account;
    const found = old && [...o.editor.children].findLast((e) => e.innerHTML === old);
    if (found) next ? (found.innerHTML = next.slice(5, -6)) : found.remove();
    else if (next && !old) o.editor.insertAdjacentHTML('beforeend', EMPTY + next);
  }
  function quoted(d, keep) {
    const m = app.model.get('messages', keyOf(d.account, d.source));
    const box = h('div', { class: 'preview-box' });
    let filled = false;
    const look = h('details', {
      ontoggle: () => {
        if (filled || !look.open) return;
        filled = true;
        app.body(m).then((body) => {
          const p = prepare({ html: body.html ?? h('pre', {}, body.text || '').outerHTML, files: body.files });
          const frame = frameOf(p, { title: 'Ursprüngliche Nachricht' });
          frame.classList.add('paper');
          box.replaceChildren(frame);
        }).catch((e) => box.replaceChildren(h('p', { class: 'soft' }, 'Der Text ist gerade nicht hier. ' + e.message)));
      },
    }, h('summary', {}, m ? `${nameOfPerson(m.from)}, ${fullDate(m.at)}` : 'Ursprüngliche Nachricht'), box);
    return h('section', { class: 'quoted', 'aria-label': 'Zitat' }, keep ? h('label', { class: 'check' }, keep, h('span', {}, 'Ursprüngliche Nachricht darunter mitschicken')) : h('p', { class: 'soft' }, 'Darunter folgt die weitergeleitete Nachricht.'), m && look);
  }

  // ---- addresses ----
  // Only valid addresses become chips. Everything else stays as text in the field, where it can be corrected.
  function recipients(name, label, start, rest) {
    let list = start.slice();
    let hits = [];
    let at = -1;
    const id = 'c-' + name;
    const input = h('input', {
      id, type: 'text', inputmode: 'email', role: 'combobox', 'aria-expanded': 'false', 'aria-autocomplete': 'list', 'aria-controls': id + '-hits', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', value: rest,
      oninput: () => (look(), changed()),
      onblur: () => (take(), look(false)),
      onpaste: (e) => {
        const text = e.clipboardData.getData('text/plain');
        if (!/[@,;\n]/.test(text)) return;
        e.preventDefault();
        input.setRangeText(text.replace(/\s*\n\s*/g, '; '), input.selectionStart, input.selectionEnd, 'end');
        take();
        changed();
      },
      onkeydown: (e) => {
        if (e.isComposing) return;
        const valid = parseAddresses(input.value).some((p) => validAddress(p.address));
        const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
        if (step && hits.length) mark((at + step + hits.length) % hits.length);
        else if (['Enter', 'Tab'].includes(e.key) && hits[at] && !e.metaKey && !e.ctrlKey) {
          add([hits[at]], true);
          if (e.key === 'Tab') return;
        } else if ((e.key === 'Enter' && !e.metaKey && !e.ctrlKey) || ([',', ';', ' '].includes(e.key) && valid)) take();
        else if (e.key === 'Escape' && hits.length) look(false);
        else if (e.key === 'Backspace' && !input.value && list.length) {
          list.pop();
          draw();
          changed();
        } else return;
        e.preventDefault();
        e.stopPropagation();
      },
    });
    const box = h('div', { id: id + '-hits', class: 'hits', role: 'listbox', 'aria-label': 'Vorschläge für ' + label, hidden: true });
    const chips = h('div', { class: 'chips', onclick: (e) => e.target === chips && input.focus() }, input);
    const has = (p) => list.some((x) => x.address.toLowerCase() === p.address.toLowerCase());
    function add(people, clear) {
      for (const p of people) if (!has(p)) list.push({ name: p.name || '', address: p.address });
      if (clear) input.value = '';
      draw();
      look(false);
      changed();
    }
    function take() {
      const found = parseAddresses(input.value);
      const good = found.filter((p) => validAddress(p.address));
      if (!good.length) return;
      input.value = found.filter((p) => !good.includes(p)).map((p) => (p.name ? `${p.name} <${p.address}>` : p.address)).join(', ');
      add(good);
    }
    function look(on = true) {
      const text = input.value;
      hits = on
        ? suggestions(app.model.all('messages').filter((m) => !app.HIDDEN.includes(app.roleOf(m))), text, { sent: (m) => app.roleOf(m) === 'sentitems', own: app.own(), contacts: app.shown('contacts').filter((c) => c.account === open?.d.account && app.isOn(app.account(c), 'contacts')) }).filter((p) => !has(p)).slice(0, 6)
        : [];
      box.replaceChildren(...hits.map((p, i) => h('div', { role: 'option', id: `${id}-hit-${i}`, onmousedown: (e) => e.preventDefault(), onclick: () => (add([p], true), input.focus()) }, avatar(p), h('span', {}, h('b', {}, nameOfPerson(p)), p.name && h('small', {}, p.address)))));
      box.hidden = !hits.length;
      input.setAttribute('aria-expanded', String(!!hits.length));
      // Whoever typed a whole address means that one.
      mark(hits.length && !validAddress(text.trim()) ? 0 : -1);
    }
    function mark(to) {
      at = to;
      [...box.children].forEach((e, i) => e.setAttribute('aria-selected', String(i === at)));
      at < 0 ? input.removeAttribute('aria-activedescendant') : input.setAttribute('aria-activedescendant', `${id}-hit-${at}`);
    }
    function draw() {
      const had = document.activeElement === input;
      for (const e of chips.querySelectorAll('.chip')) e.remove();
      chips.prepend(...list.map((p) => h('span', { class: 'chip', title: p.address }, h('span', {}, nameOfPerson(p)), iconButton(nameOfPerson(p) + ' entfernen', 'x', () => {
        list = list.filter((x) => x !== p);
        draw();
        input.focus();
        changed();
      }))));
      if (had) input.focus();
    }
    draw();
    return { element: h('div', { class: 'people-field' }, chips, box), list: () => list.slice(), rest: () => input.value.trim(), focus: () => input.focus() };
  }

  // ---- text ----
  let spot = null; // where the caret was, because buttons and dialogs take the focus
  const caret = () => {
    const s = getSelection();
    return open && s.rangeCount && open.editor.contains(s.anchorNode) ? s.getRangeAt(0) : null;
  };
  document.addEventListener('selectionchange', press);
  function back(range) {
    const { editor } = open;
    if (!range && document.activeElement === editor && caret()) return;
    range ||= spot;
    editor.focus({ preventScroll: true });
    if (!editor.contains(range?.startContainer)) return;
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  }
  // execCommand is called outdated, but it is the only way that keeps the browser's own undo working, in all three.
  function format(command, value) {
    back();
    // Making a list of a line puts the caret at its beginning in Chrome. Counted in letters, because the line gets new elements.
    const at = /List$/.test(command) && caret();
    let left = -1;
    if (at?.collapsed && at.startContainer.nodeType === 3 && at.startOffset) {
      const before = document.createRange();
      before.setStart(open.editor, 0);
      before.setEnd(at.startContainer, at.startOffset);
      left = before.toString().length;
    }
    document.execCommand(command, false, value);
    const texts = document.createTreeWalker(open.editor, NodeFilter.SHOW_TEXT);
    while (left > 0 && texts.nextNode()) {
      const n = texts.currentNode;
      if (n.length >= left) getSelection().collapse(n, left);
      left -= n.length;
    }
    press();
  }
  const insert = (html) => format('insertHTML', html);
  const around = (tag) => {
    const n = spot?.startContainer;
    const hit = (n?.nodeType === 1 ? n : n?.parentElement)?.closest(tag);
    return hit && open.editor.contains(hit) ? hit : null;
  };
  const TOOLS = [
    ['bold', 'Fett', 'bold'],
    ['italic', 'Kursiv', 'italic'],
    ['underline', 'Unterstrichen', 'underline'],
    ['insertUnorderedList', 'Liste', 'list'],
    ['insertOrderedList', 'Nummerierte Liste', 'list-ordered'],
  ];
  function tools(choosePicture) {
    const tool = (label, name, run, id) => iconButton(label, name, () => app.attempt(run), { onmousedown: (e) => e.preventDefault(), 'aria-pressed': 'false', dataset: { tool: id } });
    return h('div', { class: 'tools-bar', role: 'toolbar', 'aria-label': 'Text gestalten' },
      TOOLS.map(([command, label, name]) => tool(label, name, () => format(command), command)),
      tool('Zitat', 'text-quote', cited, 'quote'),
      tool('Link', 'link', link, 'link'),
      iconButton('Bild in den Text einfügen', 'image', choosePicture, { onmousedown: (e) => e.preventDefault() }));
  }
  function press() {
    if (!caret()) return;
    spot = caret().cloneRange();
    for (const b of root.querySelectorAll('[data-tool]')) {
      const id = b.dataset.tool;
      const on = id === 'quote' ? !!around('blockquote') : id === 'link' ? !!around('a') : document.queryCommandState(id);
      b.setAttribute('aria-pressed', String(on));
    }
  }
  // Quotes are what the browsers use to indent. They only differ in the margins they add, so those go.
  function cited() {
    format(around('blockquote') ? 'outdent' : 'indent');
    for (const q of open.editor.querySelectorAll('blockquote')) for (const name of ['style', 'dir']) q.removeAttribute(name);
  }
  async function link() {
    const old = around('a');
    const chosen = getSelection().toString();
    const input = h('input', { type: 'text', inputmode: 'url', value: old?.getAttribute('href') || '', placeholder: 'https://', autocomplete: 'off', spellcheck: 'false' });
    const o = open;
    const at = spot;
    const href = await dialog({
      title: 'Link',
      body: field('Adresse', input),
      buttons: [
        ...(old ? [{ label: 'Link entfernen', value: '-' }] : [{ label: 'Abbrechen', value: 0 }]),
        { label: 'Einsetzen', main: true, run: () => {
          const text = input.value.trim();
          const url = safeLink(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : validAddress(text) ? 'mailto:' + text : 'https://' + text);
          if (!text || !url || (/^http/.test(url.protocol) && !url.hostname.includes('.'))) throw Error('Das ist keine Webadresse und keine Mailadresse.');
          return url.href;
        } },
      ],
      ready: () => input.select(),
    });
    if (typeof href !== 'string' || open !== o) return;
    if (old?.isConnected) at.selectNodeContents(old);
    back(at);
    if (href === '-') format('unlink');
    else if (chosen || old) format('createLink', href);
    else insert(h('a', { href }, href.replace(/^mailto:|^https?:\/\/|\/$/g, '')).outerHTML + '&nbsp;');
    changed();
  }
  function editor(html) {
    let own = false; // text dragged within the letter itself
    const e = h('div', {
      class: 'editor', contenteditable: 'true', role: 'textbox', 'aria-multiline': 'true', 'aria-label': 'Text der Nachricht', spellcheck: 'true', lang: 'de',
      oninput: changed,
      onpaste: (x) => (x.preventDefault(), taken(x.clipboardData)),
      ondragstart: () => (own = true),
      ondragend: () => (own = false),
      ondrop: (x) => {
        if (own || x.dataTransfer.files.length) return;
        x.preventDefault();
        const at = document.caretPositionFromPoint?.(x.clientX, x.clientY);
        const range = at ? document.createRange() : document.caretRangeFromPoint?.(x.clientX, x.clientY);
        if (at) range.setStart(at.offsetNode, at.offset);
        if (range) back(range);
        taken(x.dataTransfer);
      },
    });
    document.execCommand('defaultParagraphSeparator', false, 'div');
    document.execCommand('styleWithCSS', false, false);
    // Stored text is foreign as well, it may come from a mailbox or from an answer.
    e.innerHTML = forEditor(html);
    return e;
  }
  // The one way into the letter for everything from outside.
  function taken(data) {
    const files = [...data.files];
    const html = data.getData('text/html');
    const text = data.getData('text/plain');
    if (html) {
      const clean = forEditor(html);
      if (clean.trim()) return insert(clean);
    }
    if (text) return insert(/[\r\n]/.test(text) ? lines(text) : h('span', {}, text).innerHTML);
    const [seen, others] = [files.filter((f) => /^image\/(png|jpeg|gif|webp)$/.test(f.type)), files.filter((f) => !/^image\/(png|jpeg|gif|webp)$/.test(f.type))];
    const o = open;
    app.attempt(() => Promise.all([seen.length && pictures(seen, o), others.length && attach(others, o)]));
  }

  // ---- files and pictures ----
  const attach = (list, o = open) => hold(o, () => take(o, list));
  async function take(o, list) {
    // Shown at once, so that nobody sends before they are read.
    const fresh = list.map((f) => {
      const row = { id: uid(), name: clean(f.name.split(/[\\/]/).pop()) || 'Datei', type: f.type, size: f.size, reading: true };
      row.gone = new Promise((ok) => (row.stop = ok));
      return row;
    });
    o.files = [...o.files, ...fresh];
    o.drawFiles();
    const failed = [];
    await Promise.all(list.map(async (f, i) => {
      // Read now. The file on the disk may be gone or changed when the mail goes out.
      const read = f.arrayBuffer().catch(() => null);
      // Nobody waits any longer for one that was taken out.
      const data = await Promise.race([read, fresh[i].gone]);
      const { reading, gone, stop, ...row } = fresh[i];
      if (data === null) failed.push(`„${row.name}“`);
      const done = data && { ...row, size: data.byteLength, blob: fileOf(data, f.type) };
      o.files = o.files.map((x) => (x === fresh[i] ? done : x)).filter(Boolean);
      fresh[i] = done;
      if (open === o) o.drawFiles();
    }));
    // The others stay. Said at the end, and as an error, so that a mail that waits does not go out without it.
    const refuse = () => {
      if (failed.length) throw Error(failed.join(', ') + (failed.length === 1 ? ' ließ' : ' ließen') + ' sich nicht lesen. Ordner lassen sich nicht anhängen.');
    };
    if (open !== o || !fresh.some(Boolean)) return refuse();
    changed();
    try {
      await save();
    } catch {
      // The text must stay savable, so files the browser refuses are taken out again.
      o.files = o.files.filter((f) => !fresh.includes(f));
      o.drawFiles();
      changed();
      await save().catch(() => {});
      throw Error((fresh.filter(Boolean).length === 1 ? 'Der Anhang ließ sich' : 'Die Anhänge ließen sich') + ' nicht sichern. Vielleicht ist der Speicher des Browsers voll.');
    }
    o.asked = o.busy ? delay(o) : problems(o.collect()).filter((t) => /Anhänge/.test(t));
    says();
    refuse();
  }
  const pictures = (list, o = open) => {
    for (const f of list) o.pasting.add(f);
    return hold(o, () => paste(o, list).finally(() => list.forEach((f) => o.pasting.delete(f))));
  };
  async function paste(o, list) {
    const failed = [];
    for (const f of list) await picture(o, f).catch((e) => failed.push(e.message));
    if (open === o) changed();
    if (failed.length) throw Error(failed.join(' '));
  }
  async function picture(o, f) {
    const url = await new Promise((ok, no) => {
      Object.assign(new FileReader(), { onload: (e) => ok(e.target.result), onerror: () => ok('') }).readAsDataURL(f);
      // There is no line to take it out again, so the waiting has to end by itself.
      setTimeout(() => no(Error(`„${f.name}“ ließ sich nicht lesen.`)), 30000);
    });
    const raster = rasterUrl(url.split(',')[1] || '');
    const image = raster && Object.assign(new Image(), { src: raster });
    await image?.decode?.().catch(() => {});
    if (!image?.naturalWidth) throw Error(`„${f.name}“ geht nicht als Bild im Text. PNG, JPEG, GIF und WebP gehen, alles andere als Anhang.`);
    let src = raster;
    // Straight from a camera a picture is far larger than any mail shows it. Animations would stand still, they stay as they are.
    if (image.naturalWidth > WIDEST && !raster.startsWith('data:image/gif')) {
      const canvas = h('canvas', { width: WIDEST, height: Math.round((image.naturalHeight * WIDEST) / image.naturalWidth) });
      canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
      src = canvas.toDataURL(raster.startsWith('data:image/png') ? 'image/png' : 'image/jpeg', 0.88);
    }
    // Meanwhile another letter may be open, the picture is not meant for that one.
    if (open !== o) return;
    insert(h('img', { src, alt: f.name.replace(/\.\w+$/, ''), width: String(Math.min(image.naturalWidth, 600)) }).outerHTML);
  }

  // ---- keys, files from outside, small screens ----
  root.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.isComposing) return;
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) app.attempt(send);
    else if (e.key === 'Escape') app.attempt(close);
    else return;
    e.preventDefault();
  });
  const isFiles = (e) => e.dataTransfer?.types.includes('Files');
  root.addEventListener('dragover', (e) => {
    if (!isFiles(e)) return;
    e.preventDefault();
    document.querySelector('#drop').hidden = true;
    root.classList.add('over');
  });
  root.addEventListener('dragleave', (e) => root.contains(e.relatedTarget) || root.classList.remove('over'));
  root.addEventListener('drop', (e) => {
    root.classList.remove('over');
    if (!isFiles(e)) return;
    e.preventDefault();
    app.attempt(() => attach([...e.dataTransfer.files]));
  });
  // The keyboard of a phone covers the page without telling the layout. The visible part is measured, so that
  // "Senden" stays on top and the buttons for the text sit right above the keys.
  const view = window.visualViewport;
  function fitView() {
    const { classList, style, clientHeight } = document.documentElement;
    const on = !!open && app.narrow.matches && !!view && view.scale < 1.05 && clientHeight - view.height > 100;
    classList.toggle('typing', on);
    if (!on) return;
    style.setProperty('--view', view.height + 'px');
    style.setProperty('--shift', view.offsetTop + 'px');
    const line = document.activeElement === open.editor && caret()?.getBoundingClientRect();
    const sheet = root.querySelector('.sheet');
    const room = sheet.getBoundingClientRect();
    if (line?.height && line.bottom > room.bottom - 8) sheet.scrollTop += line.bottom - room.bottom + 24;
  }
  view?.addEventListener('resize', fitView);
  view?.addEventListener('scroll', fitView);

  const loose = (t) => !!t.message && (t.message.local ? ['draft', 'waiting', 'stopped'].includes(t.message.state) : t.message.draft);
  const answerable = (t) => !!t.message && !t.message.draft;
  app.register({
    new: { label: 'Neue Nachricht', icon: 'pen-line', key: 'n', run: async () => write(blank(sender().key)) },
    edit: { label: (t) => (t.message?.state === 'waiting' ? 'Zurückholen' : 'Bearbeiten'), icon: (t) => (t.message?.state === 'waiting' ? 'undo-2' : 'pen-line'), when: loose, run: (t) => edit(t.message) },
    resend: {
      label: 'Erneut senden',
      icon: 'send',
      when: (t) => t.message?.state === 'stopped',
      run: async (t) => {
        const d = await app.model.change('drafts', t.message.id, (x) => (x?.state === 'stopped' ? { ...x, state: 'waiting', sendAt: Date.now(), error: '' } : undefined));
        if (d) app.queued(d, 0);
      },
    },
    reply: { label: 'Antworten', icon: 'reply', key: 'r', when: answerable, run: (t) => answer('reply', t.message) },
    replyAll: { label: 'Allen antworten', icon: 'reply-all', key: 'a', when: answerable, run: (t) => answer('replyAll', t.message) },
    forward: { label: 'Weiterleiten', icon: 'forward', key: 'f', when: answerable, run: (t) => answer('forward', t.message) },
  });
  return {
    write,
    to: (account, person) => write(blank(account, { to: [person] })),
    close,
    resume,
    reopen,
    gather,
    stash,
    remove,
    save: () => (dirty() ? save() : open?.saving || Promise.resolve()),
    // Its mailbox was removed, here or in another tab.
    stray: () => open && !open.model.get('accounts', open.d.account) && end(open),
    active: () => !!open,
    // Closing the tab would lose something that even the copy in stash() does not hold.
    unsafe: () => !!open && !app.trial && (!!open.keeping || (forgets(open.model) ? dirty() : !!open.error || open.holds.size > 0)),
  };
}
