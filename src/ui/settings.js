// Every choice counts at once, there is nothing to confirm.
import { h, icon, button, dialog, size } from './dom.js';
import { avatar } from './list.js';
import { controls } from './protection.js';
import { manageFolders, manageRules, manageReplies } from './mailbox.js';

export function createSettings(app, { turn, shared, remove, wipe }) {
  async function open() {
    const { model } = app;
    let error = null;
    // Messages at the edge of the window would lie behind the dialog.
    const attempt = async (work) => {
      error.textContent = '';
      try {
        await work();
      } catch (e) {
        error.textContent = app.unsaved(e).message;
      }
    };
    const choice = (label, key, normal, options, { hint, after = () => {} } = {}) =>
      h('fieldset', { class: 'choice' },
        h('legend', {}, label),
        h('div', { class: 'segments' }, options.map(([value, text]) =>
          h('label', {}, h('input', { type: 'radio', name: key, checked: model.setting(key, normal) === value, onchange: () => attempt(async () => (await model.set(key, value), after())) }), h('span', {}, text)))),
        hint && h('small', {}, hint));
    const part = (title, ...kids) => h('section', {}, h('h3', {}, title), kids);

    // One switch per area. Beside one that is off stands why, if somebody else switched it off.
    const areas = (a) => {
      const list = app.offered(a);
      return list.length > 0 && h('fieldset', { class: 'choice' }, h('legend', {}, 'Neben der Post'), list.map((area) => {
        const { name, under } = app.AREAS[area];
        const { on = false, why = '' } = a.areas?.[area] || {};
        const id = a.key + '-' + area;
        const flip = (to) => attempt(async () => {
          try {
            await turn(app.account({ account: a.key }), area, to);
          } finally {
            draw();
            document.getElementById(id)?.focus();
          }
        });
        return h('div', { class: 'switch' + (under ? ' under' : '') },
          h('label', { class: 'check' }, h('input', { type: 'checkbox', role: 'switch', id, checked: on, 'aria-describedby': why && id + '-why', onchange: (e) => flip(e.target.checked) }), h('span', {}, name)),
          why && h('p', { class: 'soft', id: id + '-why' }, why),
          why && button('Noch einmal', null, () => flip(true), { 'aria-label': name + ' noch einmal einschalten' }));
      }));
    };
    const boxes = h('div');
    const draw = () => boxes.replaceChildren(...app.accounts().map((a) => {
      const signature = a.kind === 'graph' && h('textarea', { rows: '3', oninput: (e) => attempt(() => model.set('signature.' + a.key, e.target.value.trimEnd())) }, model.setting('signature.' + a.key, ''));
      return h('div', { class: 'box' },
        h('div', { class: 'box-head' }, avatar({ name: a.name, address: a.address }),
          h('p', {}, h('b', {}, a.name), h('small', {}, a.kind === 'file' ? 'Geöffnete Maildateien' : a.address + (app.linked(a) ? ', verbunden' : ', nicht verbunden'))),
          a.kind === 'graph' && !app.linked(a) && button('Verbinden', null, () => attempt(() => app.reconnect(a)), { 'aria-label': a.name + ' verbinden' }),
          !app.trial && button('Entfernen', null, () => attempt(async () => (await remove(a)) && (draw(), (boxes.querySelector('button') || boxes.closest('dialog').querySelector('button')).focus())), { 'aria-label': a.name + ' entfernen' })),
        a.sharedBy && h('small', {}, 'Freigegebenes Postfach. Angemeldet über ' + a.sharedBy + '.'),
        a.kind === 'graph' && areas(a),
        a.kind === 'graph' && app.linked(a) && h('div', { class: 'inline-actions' },
          button('Ordner verwalten', 'folder', () => attempt(() => manageFolders(app, a))),
          !app.trial && !a.personal && !a.sharedBy && a.identity && a.address &&
            button('Freigegebenes Postfach öffnen', 'mail', () => attempt(() => shared(a))),
          app.isOn(a, 'mailbox') && [
            button('Posteingangsregeln', null, () => attempt(() => manageRules(app, a))),
            button('Automatische Antworten', null, () => attempt(() => manageReplies(app, a))),
          ]),
        app.isOn(a, 'mailbox') && h('small', {}, 'Regeln und Antworten laufen bei Microsoft weiter, auch wenn du hier den Zugriff ausschaltest.'),
        signature && h('label', { class: 'field' }, h('span', {}, 'Signatur'), signature));
    }));
    draw();
    const { usage } = (!app.trial && (await navigator.storage?.estimate?.().catch(() => null))) || {};

    await dialog({
      title: 'Einstellungen',
      body: h('div', { class: 'settings' },
        part('Postfächer', boxes, app.commands.connect.when() && button('Microsoft-Konto verbinden', 'log-in', () => attempt(() => app.reconnect()))),
        part('Abgleich und Senden',
          choice('Nachrichten laden aus den letzten', 'days', 90, [[30, '30 Tagen'], [90, '90 Tagen'], [365, '365 Tagen']], { hint: 'Ältere bleiben bei Microsoft. Du findest sie über die Suche auf dem Server.', after: () => void app.sync() }),
          choice('Zeit zum Zurückholen nach dem Senden', 'wait', 10, [[0, 'Keine'], [5, '5 s'], [10, '10 s'], [30, '30 s']], { hint: 'So lange muss Briefhafen offen bleiben, damit die Nachricht hinausgeht.' })),
        part('Erinnerungen', app.bells.options()),
        part('Aussehen',
          choice('Farben', 'theme', '', [['', 'Wie das System'], ['light', 'Hell'], ['dark', 'Dunkel']]),
          choice('Zeilen der Liste', 'density', '', [['dense', 'Dicht'], ['', 'Normal'], ['airy', 'Luftig']])),
        part('Tastatur',
          h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: model.setting('keys', true), onchange: (e) => attempt(() => model.set('keys', e.target.checked)) }), h('span', {}, 'Einzelne Buchstaben als Tasten verwenden, zum Beispiel E für Archivieren')),
          button('Tasten und Lizenzen', 'keyboard', () => app.run('help'))),
        !app.trial && part('Dieser Browser',
          h('p', { class: 'soft' }, model.store.kind === 'memory' ? 'Dieser Tab speichert die Inhalte nur bis zum Schließen.' :
            'Postfächer, Entwürfe und Einstellungen liegen ' + (model.store.protected ? 'verschlüsselt' : 'unverschlüsselt') + ' in diesem Browser' + (usage > 1e5 ? ', zusammen etwa ' + size(usage) : '') +
            (model.store.protected ? '. Sperren beendet Abgleich, Versand und Erinnerungen, bis du wieder entsperrst. Sichere offene Formulare in anderen Tabs vorher.' : '. Wer Zugang zu deinem Benutzerkonto auf diesem Rechner hat, kann sie lesen.')),
          h('div', { class: 'inline-actions' }, controls(app)),
          location.protocol === 'file:' && h('p', { class: 'warning' }, icon('triangle-alert'), h('span', {}, 'Briefhafen ist gerade als Datei geöffnet. In Chrome, Edge und Safari teilen sich alle so geöffneten Seiten einen Speicher: Jede andere Datei, die dort als Seite läuft, könnte deine Mails lesen und löschen. Für echte Post nimm „npm start“ oder eine eigene Adresse mit https.')),
          button('Alles Örtliche löschen', 'trash-2', () => attempt(wipe)))),
      buttons: [{ label: 'Fertig', main: true }],
      ready: (d) => (error = d.querySelector('.dialog-error')),
    });
  }
  app.register({ settings: { label: 'Einstellungen', area: '*', icon: 'settings', run: open } });
}
