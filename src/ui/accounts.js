// Connecting a mailbox, taking it out again, and wiping everything in this browser.
import { h, icon, button, dialog, ask, field, toast } from './dom.js';
import { keyOf } from '../core/model.js';
import { OWNED } from '../core/store.js';
import { clearMarks } from '../core/remind.js';
import { areasOn, waiting } from '../mail/areas.js';
import { validAddress } from '../mail/outbox.js';
import { RIGHTS, allowed, start, forget, canSignIn, redirectAddress, validClient, validTenant } from '../mail/login.js';

const SCOPES = ['User.Read', 'Mail.ReadWrite', 'Mail.Send'];
// What each area asks Microsoft for and what for, said before the page goes there.
const ASKS = {
  calendar: ['deine Kalender lesen und ändern', 'Damit siehst du hier deine Termine und kannst welche anlegen, ändern und Einladungen beantworten.'],
  contacts: ['deine Kontakte lesen und ändern', 'Damit siehst du hier dein Adressbuch, und beim Schreiben werden Adressen daraus vorgeschlagen.'],
  tasks: ['deine Aufgaben aus Microsoft To Do lesen und ändern', 'Damit siehst du hier deine Erinnerungen und kannst sie abhaken. In vielen Firmen muss die IT dieses Recht erst freigeben.'],
  notes: ['deine Kurznotizen aus Outlook lesen und ändern', 'Damit kannst du sie hier lesen und weiterschreiben.'],
  onenote: ['deine Notizbücher in OneNote lesen', 'Ändern kann Briefhafen dort nichts.'],
  mailbox: ['deine Postfacheinstellungen lesen und ändern', 'Damit kannst du Regeln für neue Nachrichten und automatische Antworten bei Microsoft verwalten. Beides wirkt auch bei geschlossenem Briefhafen.'],
};
const count = (n, one, many) => n > 0 && (n === 1 ? one : n + ' ' + many);

export function createAccounts(app) {
  // Microsoft takes over the whole page. Everything typed must be stored before that.
  async function go(account, options) {
    await app.compose.save();
    if (app.unsafe()) throw Error('Dieser Browser kann hier nichts sichern. Entwürfe und Post im Postausgang gingen bei der Anmeldung verloren. Verwirf sie zuerst oder kopiere den Text heraus.');
    app.leaving = true;
    try {
      await start(account, options);
    } catch (e) {
      app.leaving = false;
      throw e;
    }
  }
  // Without an account it asks for a new one, otherwise it signs the known one in again.
  // area: one that shall come along from now on, beside those that are on already.
  async function connect(account, area = '') {
    if (!canSignIn()) return elsewhere();
    if (account) {
      toast('Weiter zu Microsoft', null, 20);
      const { key, identity, address, name, clientId, tenant, sharedBy } = account;
      return go({ key, identity, address, name, clientId, tenant, sharedBy }, { area, areas: areasOn(account) });
    }
    const known = app.model.setting('client', {});
    const client = h('input', { type: 'text', value: known.clientId || '', placeholder: '00000000-0000-0000-0000-000000000000', autocomplete: 'off', spellcheck: 'false', required: true });
    const tenant = h('input', { type: 'text', value: known.tenant || 'common', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', required: true });
    await dialog({
      title: 'Microsoft-Konto verbinden',
      wide: true,
      body: h('div', { class: 'connect' },
        h('p', {}, 'Microsoft lässt nur Programme an ein Postfach, die dort eingetragen sind. Den Eintrag machst du oder deine IT einmal selbst, heraus kommt eine Client-ID. Dein Kennwort sieht Briefhafen nie, die Anmeldung läuft auf der Seite von Microsoft.'),
        location.hostname.endsWith('.github.io') && h('p', { class: 'warning' }, 'Diese öffentliche Vorschau teilt den Browserspeicher mit anderen Projekten auf derselben Domain. Für echte Post bitte die Datei unter einer eigenen Domain oder mit npm start auf localhost verwenden.'),
        h('div', { class: 'pair' },
          field('Client-ID', client, 'Bei Microsoft heißt sie „Application (client) ID“.'),
          field('Mandant', tenant, '„common“ passt, wenn der Eintrag alle Arten von Konten zulässt, „consumers“ bei nur privaten. Gilt er für eine Firma, gehört hier deren Domain oder Kennung hin.')),
        h('details', { open: !known.clientId }, h('summary', {}, 'So kommst du an die Client-ID'), steps())),
      buttons: [
        { label: 'Abbrechen', value: 0 },
        { label: 'Bei Microsoft anmelden', main: true, run: async () => {
          const next = { clientId: client.value.trim(), tenant: tenant.value.trim() || 'common' };
          if (!validClient(next.clientId)) throw Error('Eine Client-ID besteht aus 32 Ziffern und Buchstaben von a bis f, mit Strichen dazwischen.');
          if (!validTenant(next.tenant)) throw Error('Der Mandant ist „common“, „consumers“, eine Domain wie firma.example oder eine Kennung wie die Client-ID.');
          await app.model.set('client', next);
          await go(next);
        } },
      ],
      ready: () => client.focus(),
    });
  }
  async function shared(owner) {
    if (!canSignIn()) return elsewhere();
    const address = h('input', { type: 'text', inputmode: 'email', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false' });
    const label = h('input', { type: 'text', autocomplete: 'off', maxlength: 120 });
    return dialog({
      title: 'Freigegebenes Postfach öffnen',
      body: h('div', { class: 'connect' },
        h('p', {}, 'Melde dich bei Microsoft mit ', h('b', {}, owner.address), ' an. Dieses Konto braucht in Exchange Vollzugriff sowie zum Senden das Recht „Senden als“ oder „Senden im Auftrag von“.'),
        field('Adresse des freigegebenen Postfachs', address, 'Die Hauptadresse muss zugleich der Anmeldename des Postfachs sein.'),
        field('Anzeigename', label, 'Optional, zum Beispiel „Vereinsbüro“'),
        h('p', { class: 'soft' }, 'Briefhafen fragt dafür Mail.ReadWrite.Shared und Mail.Send.Shared an. Diese Rechte umfassen die für dich freigegebene Post. Die örtliche Kopie und die Anmeldung sind getrennt. Das Entfernen deines eigenen Kontos entfernt das gemeinsame Postfach nicht.')),
      buttons: [
        { label: 'Abbrechen', cancel: true },
        { label: 'Weiter zu Microsoft', main: true, run: async () => {
          const target = address.value.trim().toLowerCase();
          if (!validAddress(target) || target.length > 254) throw Error('Gib eine gültige Postfachadresse an.');
          if (app.own().includes(target)) throw Error('Diese Adresse ist bereits geöffnet.');
          if (!app.model.get('accounts', owner.key)) throw Error('Dein Konto ist nicht mehr verfügbar.');
          const { identity, clientId, tenant } = owner;
          await go({ identity, clientId, tenant, address: target, name: label.value.trim() || 'Gemeinsames Postfach', sharedBy: owner.address });
        } },
      ], ready: () => address.focus(),
    });
  }
  async function turn(account, area, on) {
    const { name } = app.AREAS[area];
    if (!on) {
      const n = app.waiting(account.key, area);
      if (n && !(await ask(`${name} ausschalten?`, `${n === 1 ? 'Eine Änderung wartet' : n + ' Änderungen warten'} noch und ${n === 1 ? 'geht' : 'gehen'} dabei verloren, denn Microsoft weiß noch nichts davon. Was schon bei Microsoft liegt, bleibt dort.`, 'Ausschalten', { danger: true }))) return false;
      await app.areaOff(account.key, area);
      return true;
    }
    if (!app.trial && !allowed(account).includes(area)) {
      if (!canSignIn()) return elsewhere(), false;
      const [what, why] = ASKS[area];
      const go = await dialog({
        title: name + ' einschalten',
        body: h('div', { class: 'connect' },
          h('p', {}, `Microsoft fragt dich gleich, ob Briefhafen ${what} darf (`, h('code', {}, RIGHTS[area]), `). ${why}`),
          h('p', { class: 'soft' }, `Es geht um ${account.address}. Sagst du oder deine IT Nein, bleibt alles, wie es ist, und die Post läuft weiter.`)),
        buttons: [{ label: 'Abbrechen', value: 0 }, { label: 'Weiter zu Microsoft', main: true }],
      });
      if (!go) return false;
    }
    await app.areaOn(account.key, area);
    return true;
  }
  function steps() {
    const address = h('output', { class: 'redirect' }, redirectAddress());
    const copy = button('Kopieren', 'copy', async () => {
      try {
        await navigator.clipboard.writeText(address.textContent);
        copy.querySelector('span').textContent = 'Kopiert';
      } catch {
        getSelection().selectAllChildren(address);
      }
    }, { 'aria-label': 'Umleitungsadresse kopieren' });
    return h('ol', { class: 'steps' },
      h('li', {}, h('a', { href: 'https://entra.microsoft.com', target: '_blank', rel: 'noopener noreferrer' }, 'entra.microsoft.com'), ' öffnen und unter „App registrations“ auf „New registration“ gehen. Der Name ist frei.'),
      h('li', {}, 'Unter „Supported account types“ festlegen, wessen Konten sich anmelden dürfen. Private Konten wie Outlook.com sind eine eigene Auswahl.'),
      h('li', {}, 'Nach „Register“ steht die Client-ID auf der Übersicht.'),
      h('li', {}, 'Unter „Authentication“ eine Umleitungsadresse der Art „Single-page application“ anlegen, genau so geschrieben:', h('div', { class: 'copy' }, address, copy)),
      h('li', {}, `Unter „API permissions“ die Rechte ${SCOPES.slice(0, -1).join(', ')} und ${SCOPES.at(-1)} für Microsoft Graph hinzufügen, Art „Delegated“. In Firmen muss meist die IT zustimmen.`));
  }
  function elsewhere() {
    const file = location.protocol === 'file:';
    return dialog({
      title: 'Hier geht die Anmeldung nicht',
      body: h('div', { class: 'connect' },
        h('p', {}, file
          ? 'Nach der Anmeldung schickt Microsoft dich zu einer Webadresse zurück. Diese Seite ist als Datei geöffnet und hat keine.'
          : 'Microsoft schickt dich nur zu Adressen zurück, die mit https beginnen oder http://localhost heißen. Diese hier gehört nicht dazu.'),
        h('p', {}, 'Zwei Wege führen weiter:'),
        h('ol', { class: 'steps' },
          h('li', {}, 'Im Ordner von Briefhafen ', h('code', {}, 'npm start'), ' aufrufen und ', h('code', {}, 'http://localhost:8317/'), ' öffnen.'),
          h('li', {}, 'Die Datei index.html auf eine eigene Webadresse mit https legen und dort öffnen.')),
        file && h('p', { class: 'soft' }, 'Unter der neuen Adresse fängt Briefhafen leer an. Was du hier geöffnet hast, bleibt hier.')),
      buttons: [{ label: 'Verstanden', main: true }],
    });
  }

  // Resolves with true once it is gone.
  async function remove(account) {
    const { model } = app;
    const mine = (t) => model.all(t).filter((x) => x.account === account.key);
    const drafts = mine('drafts');
    const writing = drafts.filter((d) => d.state === 'draft').length;
    const lost = [
      count(writing, 'ein Entwurf, der nur hier liegt', 'Entwürfe, die nur hier liegen'),
      count(drafts.length - writing, 'eine Nachricht im Postausgang', 'Nachrichten im Postausgang'),
      count(mine('ops').length + waiting(model, account.key), 'eine Änderung, von der Microsoft noch nichts weiß', 'Änderungen, von denen Microsoft noch nichts weiß'),
    ].filter(Boolean);
    const text = account.kind === 'file'
      ? 'Die geöffneten Mails verschwinden aus diesem Browser. Deine Dateien auf der Platte bleiben, wie sie sind.'
      : 'Gelöscht wird nur die Kopie in diesem Browser. Das Postfach bei Microsoft bleibt, wie es ist.';
    const shared = model.all('accounts').filter((a) => a.sharedBy && a.sharedBy === account.address);
    const others = shared.length ? ' Separat geöffnet bleiben ' + shared.map((a) => a.address).join(', ') + '. Entferne diese Postfächer bei Bedarf einzeln.' : '';
    if (!(await ask(`„${account.name}“ entfernen?`, text + others + (lost.length ? ' Verloren gehen dabei: ' + lost.join(', ') + '.' : ''), 'Entfernen', { danger: true }))) return false;
    // Without a token a running sync stops at its next request and hands over the lock, one in another tab after the page it is reading.
    if (!app.trial) forget(account), app.calls.postMessage(account.key);
    await app.alone(account.key, async () => {
      // The texts by the beginning of their key. One whose message is already gone would stay for good.
      const owned = () => Object.fromEntries(OWNED.map((t) => [t, t === 'bodies' ? { under: keyOf(account.key, '') } : { del: mine(t).map((x) => x.key) }]));
      // Only what is known here gets deleted, and another tab may store more until the mailbox is gone. The second time finds that, and after it nothing can come.
      for (let i = 0; i < 2; i++) {
        if (model.store.kind !== 'memory') await model.load();
        await model.commit({ accounts: { del: [account.key] }, ...owned(), settings: { del: ['signature.' + account.key] } });
      }
      await clearMarks(model, account.key);
      // Where nothing can be kept, nothing lies there either.
      try {
        if (!app.trial) localStorage.removeItem('briefhafen.onenote.' + account.key);
      } catch {}
    });
    app.engines.delete(account.key);
    return true;
  }
  async function wipe() {
    if (!(await ask('Alles Örtliche löschen?', 'Aus diesem Browser verschwinden alle Postfächer, Entwürfe, geöffneten Mails und Einstellungen. Was noch im Postausgang liegt, wird nicht mehr gesendet. Bei Microsoft bleibt alles, wie es ist.', 'Alles löschen', { danger: true }))) return;
    const { model } = app;
    const list = app.accounts();
    list.forEach((a) => forget(a));
    const locked = (rest) => (rest.length ? app.alone(rest[0].key, () => locked(rest.slice(1))) : model.clear());
    await locked(list);
    for (const store of [localStorage, sessionStorage]) for (const key of Object.keys(store)) if (key.startsWith('briefhafen.')) store.removeItem(key);
    app.leaving = true;
    location.reload();
  }

  app.register({
    connect: { label: 'Microsoft-Konto verbinden', area: '*', hint: 'Microsoft 365 oder Outlook.com, mit einer eigenen Client-ID. Wie du sie bekommst, steht dabei.', icon: 'log-in', when: () => !app.trial, run: () => connect() },
  });
  return { connect, shared, turn, remove, wipe };
}
