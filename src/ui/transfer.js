import { button, dialog, field, h, save } from './dom.js';
import { check, checked, pick } from './forms.js';
import { calendarFile, contactFile, parseExchange, taskFile } from '../mail/transfer.js';
import { wall } from '../core/times.js';

export const exchangeArea = name => /\.ics$/i.test(name) ? 'calendar' : /\.vcf$/i.test(name) ? 'contacts' : '';

export async function openExchange(app, area, file) {
  const calendar = area === 'calendar', command = calendar ? 'newEvent' : 'newcontacts';
  const model = app.model;
  function verify() {
    if (app.model !== model || app.describe(command, {}).off) {
      throw Error('Öffne zuerst ein Postfach mit ' + (calendar ? 'beschreibbarem Kalender' : 'aktivierten Kontakten') + ' oder das Probierpostfach.');
    }
  }
  verify();
  const { items, skipped, reason } = await parseExchange(area, file);
  verify();
  let selected = '0';
  if (items.length > 1 || skipped) {
    const choices = pick(items.map((r, i) => [String(i), calendar
      ? [r.first || wall(r.start).slice(0, 16).replace('T', ' '), r.title || 'Ohne Titel'].join(' · ')
      : [r.name || [r.first, r.last].filter(Boolean).join(' ') || r.firm, r.emails[0]?.address].filter(Boolean).join(' · ')]));
    selected = await dialog({
      title: calendar ? 'Termin auswählen' : 'Kontakt auswählen',
      body: [field('Eintrag', choices), h('p', {}, 'Die Vorschau öffnet eine Kopie. Erst mit „Speichern“ legst du sie im gewählten Postfach an.'),
        skipped > 0 && h('p', { class: 'soft' }, skipped + ' ausgelassen. ' + reason)],
      buttons: [{ label: 'Abbrechen', cancel: true }, { label: 'Vorschau', main: true, run: () => choices.value }],
    });
    if (selected === null) return;
    verify();
  }
  app.run(command, { imported: items[Number(selected)] });
}

export function importButton(app, area) {
  const calendar = area === 'calendar';
  return button(calendar ? 'ICS-Datei öffnen' : 'vCard öffnen', 'folder-open', () => {
    const input = h('input', { type: 'file', accept: calendar ? '.ics,text/calendar' : '.vcf,text/vcard' });
    input.onchange = () => input.files[0] && app.attempt(() => openExchange(app, area, input.files[0]));
    input.click();
  }, { class: 'group-button' });
}

const exports = {
  calendar: ['Termin als ICS', 'termin.ics', 'text/calendar', calendarFile,
    'Nur Titel, Zeit, Ort und Kennzeichen „privat“ dieses einzelnen Termins. Die Datei enthält keine Gäste, Beschreibung, Erinnerung oder Wiederholung.'],
  contacts: ['vCard sichern', 'kontakt.vcf', 'text/vcard', contactFile,
    'Name, Firma, Position, alle E-Mail-Adressen, Mobilnummer, geschäftliche Nummern und Geschäftsanschrift.',
    'Auch Privatnummern, weitere Anschriften, Geburtstag, Spitzname und Notiz mitgeben'],
  tasks: ['Aufgabe als Datei', 'aufgabe.json', 'application/json', taskFile,
    'Eine Kopie mit Titel, Fälligkeit, Priorität und Status im Format arbeitsschritte/1. Ohne Mailverweis, Unteraufgaben und Anhänge.',
    'Beschreibung mitgeben'],
};
export function exportButton(area, record) {
  const [label, name, mime, write, info, option] = exports[area];
  return button(label, 'download', () => {
    const more = option && check(option, false);
    return dialog({
      title: label,
      body: [h('p', {}, h('strong', {}, record.title || record.name || record.firm || record.emails?.[0]?.address)),
        h('p', {}, info), more, h('p', { class: 'soft' }, 'Die Datei ist unverschlüsselt. Prüfe vor dem Teilen, welche Angaben sie enthält.')],
      buttons: [{ label: 'Abbrechen', cancel: true }, { label: 'Herunterladen', main: true, run: async () => {
        const content = await write(record, more && checked(more));
        save(new Blob([content], { type: mime + ';charset=utf-8' }), name);
      } }],
    });
  });
}
