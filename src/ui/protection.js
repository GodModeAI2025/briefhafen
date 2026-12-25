import { button, dialog, field, h, save, toast } from './dom.js';
import { check, checked, input } from './forms.js';
import { create, passwordProblem } from '../core/schutz.js';
import { verify } from '../core/protection.js';

const label = 'Kennwort oder Ersatzschlüssel';
const password = () => input('', 'password', { spellcheck: 'false', autocapitalize: 'none' });
const pause = (ms) => new Promise(ok => setTimeout(ok, ms));

// Keep the status in the modal visible to assistive technology while the fields are disabled.
function form(title, parts, submit, run, { danger, required, wait } = {}) {
  const fields = h('fieldset', { class: 'privacy' }, parts);
  const status = h('p', { role: 'status' });
  return dialog({
    title, body: [fields, status], required,
    ready(d) {
      d.tabIndex = -1;
      fields.querySelector('input')?.focus();
    },
    buttons: [
      ...required ? [] : [{ label: 'Abbrechen', cancel: true }],
      { label: submit, main: !danger, danger, wait, run: async (d) => {
        fields.disabled = true;
        d.focus();
        const progress = async (text, cancellable = true) => {
          d.toggleAttribute('data-interruptible', cancellable);
          status.textContent = text;
          await pause(40);
          return d.isConnected && d.open;
        };
        try {
          const result = await run(progress);
          await pause(50);
          if (!d.isConnected || !d.open) {
            result?.key?.fill(0);
            return false;
          }
          return result;
        } finally {
          fields.disabled = false;
          status.textContent = '';
          d.removeAttribute('data-interruptible');
        }
      } },
    ],
  });
}

export async function unlock(header, reset) {
  const secret = password();
  const forget = async () => {
    const yes = check('Ich möchte alle lokalen Inhalte unwiderruflich löschen.');
    await form('Lokale Daten löschen?', [
      h('p', {}, 'Ohne Kennwort und Ersatzschlüssel lassen sich die Daten nicht öffnen. Du kannst Briefhafen ganz zurücksetzen. Nur hier gespeicherte Mails, Anhänge, Entwürfe und ausstehende Änderungen gehen verloren. Das Postfach bei Microsoft bleibt bestehen.'), yes,
    ], 'Alle lokalen Daten löschen', async (progress) => {
      if (!checked(yes)) throw Error('Bestätige zuerst, dass alle örtlichen Daten verloren gehen dürfen.');
      if (!await progress('Örtliche Daten werden gelöscht …', false)) return false;
      await reset();
      location.reload();
    }, { danger: true, wait: true });
  };
  return form('Briefhafen entsperren', [
    h('p', {}, 'Die Daten in diesem Browser sind geschützt. Bis zum Öffnen bleiben Abgleich, Erinnerungen und Versand aus.'),
    field(label, secret), button('Beides verloren?', null, forget, { class: 'link' }),
  ], 'Entsperren', async (progress) => {
    if (!secret.value) throw Error('Gib dein Kennwort oder den Ersatzschlüssel ein.');
    if (!await progress('Kennwort wird geprüft …')) return false;
    try {
      return await verify(await header(), secret.value);
    } finally { secret.value = ''; }
  }, { required: true });
}

const scope = 'Der Schutz gilt für diesen Browser. Exporte, heruntergeladene Anhänge und der Inhalt bei Microsoft bleiben unverändert. Auf einem befallenen Gerät kann offene Post mitgelesen werden. Frühere Daten können noch auf der Festplatte liegen.';
async function manage(app, disable = false) {
  const { store } = app.model;
  const old = store.protected && password(), pass = password(), repeat = password();
  const loss = check(disable ? 'Meine lokalen Daten dürfen wieder lesbar gespeichert werden.' :
    'Mir ist klar, dass ohne Kennwort und Ersatzschlüssel alle lokalen Daten verloren sind.');
  const result = await form(disable ? 'Kennwortschutz aufheben' : old ? 'Kennwort ändern' : 'Kennwortschutz einrichten', [
    h('p', {}, disable ? 'Wer Zugang zu deinem Browserprofil hat, kann anschließend deine lokal gespeicherte Post und Entwürfe lesen.' : scope),
    old && field(label, old),
    !disable && [field('Neues Kennwort', pass, 'Mindestens 12 Zeichen. Verwende ein eigenes Kennwort für Briefhafen.'), field('Kennwort wiederholen', repeat)],
    h('p', { class: 'soft' }, 'Schließe vorher alle anderen Briefhafen-Tabs, auch ältere Fassungen. Nach der ersten Umstellung brauchst du für diesen Speicher mindestens Briefhafen 0.4.'),
    loss,
  ], disable ? 'Schutz aufheben' : 'Ersatzschlüssel erstellen', async (progress) => {
    if (!checked(loss)) throw Error('Bestätige zuerst den Hinweis.');
    const problem = !disable && passwordProblem(pass.value, repeat.value);
    if (problem) throw Error(problem);
    if (old) {
      if (!await progress('Bisheriges Kennwort wird geprüft …')) return false;
      const key = await verify(await store.header(), old.value);
      key.fill(0);
    }
    if (!disable) {
      if (!await progress('Ersatzschlüssel wird erstellt …')) return false;
      return create(pass.value);
    }
    if (await progress('Schutz wird aufgehoben …', false)) return app.rewrite(null);
    return false;
  }, { danger: disable, wait: true });
  if (!result || disable || app.stopped) return;
  const kept = check('Ich habe den Ersatzschlüssel getrennt aufbewahrt.');
  const filename = 'Briefhafen-Ersatzschluessel-' + new Date().toISOString().replace(/[:.]/g, '-') + '.txt';
  const download = () => save(new Blob(['Briefhafen\n\n', result.spare, '\n'], { type: 'text/plain' }), filename);
  try {
    const done = await form('Ersatzschlüssel aufbewahren', [
      h('p', {}, 'Noch ist nichts geändert. Dieser Schlüssel wird nur jetzt angezeigt. Er kann dein Kennwort ersetzen. Bewahre ihn getrennt von diesem Gerät auf.'),
      h('code', {}, result.spare), button('Als Datei sichern', 'download', download), kept,
      old && h('p', { class: 'soft' }, 'Nach der Umstellung gelten nur das neue Kennwort und dieser Ersatzschlüssel.'),
    ], old ? 'Kennwort wechseln' : 'Schutz einschalten', async (progress) => {
      if (!checked(kept)) throw Error('Bewahre zuerst den Ersatzschlüssel auf und bestätige das.');
      if (!await progress('Alle lokalen Einträge werden umgestellt und geprüft …', false)) return false;
      return app.rewrite(result);
    }, { wait: true });
    if (!done && !app.stopped) toast('Nichts geändert. Der eben angezeigte Ersatzschlüssel gilt nicht.', null, 12);
  } finally { result.key.fill(0); }
}

export function controls(app) {
  const store = app.model.store;
  if (store.kind === 'memory') return [];
  const act = (disable) => app.attempt(() => manage(app, disable));
  if (!store.protected) return [button('Kennwortschutz einrichten', 'lock', () => act(false))];
  return [
    button('Jetzt sperren', 'lock', () => app.attempt(app.lock)),
    button('Kennwort ändern', null, () => act(false)),
    button('Kennwortschutz aufheben', null, () => act(true)),
  ];
}

export function offer(app, none) {
  const { model } = app;
  const active = model.store.kind === 'indexeddb';
  const start = document.querySelector('#protect-start');
  start.hidden = !none || !active;
  if (!start.hidden && !start.childElementCount) start.append(...controls(app));
  const shown = document.getElementById('protect-offer');
  if (none || !active || model.store.decided || model.setting('protectionAsked', false)) return shown?.remove();
  if (!shown) document.querySelector('#notices').append(h('div', { class: 'notice', id: 'protect-offer', role: 'note' },
    h('span', {}, 'Lokale Post mit Kennwort schützen?'),
    button('Einrichten', null, () => app.attempt(() => manage(app))),
    button('Nein', null, () => app.attempt(() => model.set('protectionAsked', true)))));
}
