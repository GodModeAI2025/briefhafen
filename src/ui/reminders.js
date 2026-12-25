import { h, icon, button, dialog, field, toast } from './dom.js';
import { fullDate } from './view.js';
import { input, pick, readTime } from './forms.js';
import { wall, addDays, dayOf } from '../core/times.js';

export function createReminderView(app) {
  const box = h('div', { class: 'notice reminder', role: 'status', hidden: true });
  document.querySelector('#notices').append(box);
  let wake;
  let model;
  let tick;
  let seen = '';
  let open;
  const mine = new Set();
  let planned = false;
  const contents = () => planned ? app.remind.planned() : app.reminders().due;
  const kind = (r) => ({ mail: 'Nachricht', task: 'Aufgabe', event: 'Termin' })[r.kind];
  const title = (r) => r.title || kind(r);
  const label = (n) => n === 1 ? 'Eine Erinnerung' : n + ' Erinnerungen';
  const inspect = (item) => item.kind === 'mail' ? app.showMail(item.record) : app.showItem(item.kind === 'task' ? 'tasks' : 'calendar', item.record.key);
  const hint = 'Meldet nur, solange Briefhafen in einem Tab offen ist. Der Browser kann einen ruhenden Tab verzögern.';
  async function schedule(record) {
    const here = app.model;
    const before = app.remind.mailDate(record);
    const date = input(wall(before ?? Date.now() + 3600000).slice(0, 16), 'datetime-local', { required: true });
    const save = async (at) => {
      if (app.model !== here || !await here.store.get('messages', record.key)) throw Error('Die Nachricht ist nicht mehr verfügbar.');
      if (!await app.remind.mail(record, at, before)) throw Error('Die Wiedervorlage wurde in einem anderen Tab geändert. Öffne sie erneut.');
      toast(at ? 'Wiedervorlage am ' + fullDate(at) : 'Wiedervorlage entfernt');
    };
    return dialog({
      title: 'Wiedervorlage',
      body: h('div', { class: 'editor-fields' },
        h('p', {}, record.subject || 'Ohne Betreff'),
        field('Erinnern am', date, 'Ortszeit auf diesem Gerät'),
        h('div', { class: 'inline-actions' },
          button('In einer Stunde', null, () => { date.value = wall(Date.now() + 3600000).slice(0, 16); }),
          button('Morgen um 9', null, () => { date.value = addDays(dayOf(Date.now()), 1) + 'T09:00'; })),
        h('p', { class: 'soft' }, 'Die Nachricht bleibt im Ordner. Nur dieser Browser erinnert dich. ' + hint)),
      buttons: [
        { label: 'Abbrechen', cancel: true },
        ...(before ? [{ label: 'Entfernen', run: () => save(null) }] : []),
        { label: 'Speichern', main: true, run: () => save(readTime(date.value)) },
      ], ready: () => date.focus(),
    });
  }
  app.register({
    followUp: {
      label: 'Wiedervorlage', icon: 'clock', when: ({ message }) => !!message && !message.local && !message.draft,
      run: async ({ message }) => { await app.adopt([message]); return schedule(message); },
    },
  });
  function show(allMail = false) {
    if (open?.isConnected) return;
    planned = allMail;
    const body = open = h('div', { class: 'editor-fields' });
    dialog({ title: planned ? 'Wiedervorlagen' : 'Fällige Erinnerungen', body, buttons: [{ label: 'Schließen', main: true }] });
    rows(contents());
  }
  function rows(due) {
    if (!open?.isConnected) return;
    const focus = [...open.children].findIndex((el) => el.contains(document.activeElement));
    open.replaceChildren(...due.map((item) => {
      const row = h('div', { class: 'due-item' });
      const time = pick([['5', '5 Minuten'], ['10', '10 Minuten'], ['15', '15 Minuten'], ['30', '30 Minuten'], ['60', '1 Stunde']], '10');
      time.setAttribute('aria-label', 'Schlummerdauer für ' + title(item));
      const act = (run) => () => app.attempt(async () => {
        if (row.inert) return;
        const r = contents().find((x) => x.id === item.id);
        if (!r || r.at !== item.at) return rows(contents());
        row.inert = true;
        try {
          await run(r);
        } finally {
          row.inert = false;
          app.paint();
        }
      });
      row.append(h('h3', {}, title(item)),
        h('p', { class: 'soft' }, kind(item) + ' · ', fullDate(item.start || item.at), item.place && ' · ' + item.place, ' · ', app.account(item.record).address || 'Maildateien'),
        h('div', { class: 'inline-actions' }, button('Öffnen', 'eye', act((r) => {
          for (const d of [...document.querySelectorAll('dialog[open]')].reverse()) d.close();
          return inspect(r);
        })), planned && button('Ändern', 'clock', act((r) => schedule(r.record))), button('Wegnehmen', 'check', act(app.remind.dismiss))),
        !planned && h('div', { class: 'pair' }, time, button('Schlummern', 'clock', act((r) => app.remind.snooze(r, Number(time.value))))));
      return row;
    }), h('p', { class: 'soft' }, (due.length ? '' : 'Nichts fällig. ') + hint));
    if (due.some((r) => r.kind === 'task')) open.append(h('small', {}, 'Schlummern verschiebt die Erinnerung in To Do. Wegnehmen gilt für Aufgaben nur in diesem Browser.'));
    if (focus !== -1) (open.children[Math.min(focus, due.length - 1)]?.querySelector('button') || open.closest('dialog').querySelector('footer button')).focus();
  }
  function render() {
    if (model !== app.model) {
      model = app.model;
      seen = '';
      mine.clear();
    }
    const { due, next } = app.reminders();
    if (tick !== next) {
      clearTimeout(wake);
      tick = next;
      if (next != null) wake = setTimeout(() => { tick = null; app.paint(); }, Math.max(50, Math.min(2147483000, next - Date.now() + 20)));
    }
    const id = (r) => r.id + '/' + r.at;
    const sign = JSON.stringify([due.map((r) => [id(r), r.title, r.start, r.place]), planned && open?.isConnected && app.remind.planned().map(id)]);
    if (sign !== seen) {
      seen = sign;
      box.hidden = !due.length;
      const all = new Set(due.map(id));
      for (const k of mine) if (!all.has(k)) mine.delete(k);
      if (due.length) {
        box.replaceChildren(icon('bell'), h('span', {}, label(due.length) + ' · ' + title(due[0])), button('Ansehen', null, () => show(), { 'aria-label': 'Fällige Erinnerungen ansehen' }));
      } else box.replaceChildren();
      rows(planned ? app.remind.planned() : due);
      const here = model;
      for (const r of due.filter((r) => !r.told)) app.attempt(async () => {
        if (!await app.remind.claim(r) || here !== app.model || !app.reminders().due.some((x) => id(x) === id(r))) return;
        mine.add(id(r));
        app.paint();
        if (app.trial || !here.setting('notify', false) || window.Notification?.permission !== 'granted') return;
        try {
          const message = here.store.protected ? new Notification('Briefhafen', { body: 'Eine Erinnerung ist fällig.' }) :
            new Notification('Briefhafen · ' + title(r), { body: fullDate(r.start || r.at), tag: id(r) });
          message.onclick = () => { window.focus(); message.close(); if (app.model === here) show(); };
        } catch {
          await here.set('notify', false);
          app.notice('notifications', 'Dieser Browser kann keine Systemmeldungen anzeigen. Die Erinnerungen bleiben hier sichtbar.');
        }
      });
    }
    return mine.size ? '🔔 ' + mine.size + ' · ' : '';
  }
  function options() {
    const can = !app.trial && window.Notification && window.isSecureContext;
    const enabled = can && Notification.permission === 'granted' && app.model.setting('notify', false);
    const switcher = h('input', { type: 'checkbox', checked: !!enabled, disabled: !can });
    const text = h('small', {}, hint);
    switcher.onchange = async () => {
      const on = switcher.checked;
      switcher.disabled = true;
      try {
        const yes = on && await Notification.requestPermission() === 'granted';
        switcher.checked = yes;
        await app.model.set('notify', yes);
        text.textContent = on && !yes ? 'Systemmeldungen sind blockiert. Du kannst sie im Browser erlauben.' : hint;
      } catch {
        switcher.checked = !on;
        text.textContent = 'Die Einstellung konnte nicht gespeichert werden.';
      } finally {
        switcher.disabled = false;
      }
    };
    return [h('label', { class: 'check' }, switcher, h('span', {}, app.model.store.protected ? 'Systemmeldungen ohne persönliche Angaben' : 'Systemmeldungen mit Titel und Uhrzeit', !can && (app.trial ? ' (im Probierpostfach aus)' : ' (hier nicht verfügbar)'))), text,
      h('div', { class: 'inline-actions' }, button('Fällige Erinnerungen', 'bell', () => show()), button('Wiedervorlagen', 'clock', () => show(true)))];
  }
  return { render, options };
}
