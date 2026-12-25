import { h, button, field, ask } from './dom.js';
import { accountPicker, enabled, categories, input, areaText, pair, words, editDialog, saveRecord } from './forms.js';
import { fact, records, tags } from './records.js';
import { avatar } from './list.js';
import { matches } from '../mail/contacts.js';
import { plainDay } from './days.js';
import { plain } from './reader.js';
import { importButton, exportButton } from './transfer.js';

const title = (c) => c.name || c.firm || c.emails?.[0]?.address || 'Ohne Namen';
const join = (...values) => values.filter(Boolean).join(' · ');
const phones = (c) => [c.phones?.mobile, ...(c.phones?.business || []), ...(c.phones?.home || [])].filter(Boolean).join(', ');
const address = (c) => c && [c.street, [c.postalCode, c.city].filter(Boolean).join(' '), c.state, c.countryOrRegion].filter(Boolean).join(', ');
const places = [['work', 'Geschäftsanschrift'], ['home', 'Privatanschrift'], ['other', 'Weitere Anschrift']];
const lines = [
  ['Anzeigename', title], ['Vorname', (c) => c.first], ['Nachname', (c) => c.last], ['Spitzname', (c) => c.nick],
  ['E-Mail', (c) => c.emails?.map((e) => e.address).join(', ')], ['Telefon', phones], ['Firma', (c) => join(c.firm, c.job, c.department)],
  ...places.map(([k, label]) => [label, (c) => address(c[k])]), ['Geburtstag', (c) => c.birthday], ['Notiz', (c) => c.note], ['Kategorien', tags],
];

export function createContactsView(app) {
  async function edit(record, { mail, filter, imported } = {}) {
    const homes = enabled(app, 'contacts');
    const mailbox = accountPicker(homes, record?.account || mail?.account || filter?.slice(8));
    const c = record || imported || (mail ? { name: mail.from.name, emails: [mail.from] } : {});
    const save = saveRecord(app, 'contacts', record);
    const name = input(c.name);
    const first = input(c.first);
    const last = input(c.last);
    const nick = input(c.nick);
    const firm = input(c.firm);
    const job = input(c.job);
    const dept = input(c.department);
    const emails = input((c.emails || []).map((p) => p.address).join('; '), 'text', { inputmode: 'email', autocapitalize: 'none' });
    const mobile = input(c.phones?.mobile, 'tel');
    const business = input(c.phones?.business?.join('; '), 'tel');
    const home = input(c.phones?.home?.join('; '), 'tel');
    const addressFields = Object.fromEntries(places.map(([k]) => [k, Object.fromEntries(['street', 'postalCode', 'city', 'state', 'countryOrRegion'].map((p) => [p, input(c[k]?.[p])]))]));
    const birthday = input(c.birthday, 'date');
    const note = areaText(c.note, 3);
    const cats = categories(c);
    const key = await editDialog({
      title: record ? 'Kontakt bearbeiten' : imported ? 'Kontakt aus vCard' : 'Neuer Kontakt', focus: mail ? name : first,
      body: [
        imported && h('p', {}, 'Prüfe die Angaben und das Postfach. Speichern legt einen neuen Kontakt an. Bilder und Internetlinks werden ausgelassen.'),
        !record && field('Postfach', mailbox),
        pair(field('Vorname', first), field('Nachname', last)),
        pair(field('Anzeigename', name, 'Leer lassen für Vor- und Nachname'), field('Spitzname', nick)),
        field('E-Mail-Adressen', emails, 'Mehrere mit Semikolon trennen'),
        pair(field('Mobil', mobile), field('Telefon geschäftlich', business), field('Telefon privat', home), field('Geburtstag', birthday)),
        pair(field('Firma', firm), field('Position', job), field('Abteilung', dept), cats.field),
        places.map(([k, label]) => {
          const a = addressFields[k];
          return h('details', { open: !!address(c[k]) }, h('summary', {}, label), pair(field('Straße', a.street), field('Postleitzahl', a.postalCode), field('Ort', a.city), field('Bundesland', a.state), field('Land', a.countryOrRegion)));
        }),
        field('Persönliche Notiz', note),
      ],
      run: async () => {
        const people = words(emails.value).map((address) => c.emails?.find((p) => p.address === address) || { name: '', address });
        if (people.length > 3 && emails.value !== emails.defaultValue) throw Error('Ein Kontakt kann bis zu drei E-Mail-Adressen haben.');
        const clash = app.shown('contacts').find((x) => x.account === mailbox.value && x.key !== record?.key && x.emails?.some((p) => people.some((q) => p.address.toLowerCase() === q.address.toLowerCase())));
        if (clash && (!record || emails.value !== emails.defaultValue) && !(await ask('Adresse bereits vorhanden', 'Diese Adresse gehört auch zu „' + title(clash) + '“. Beide Kontakte behalten?', 'Beide behalten'))) return false;
        return save(mailbox.value, {
          name: name.value.trim(), first: first.value.trim(), last: last.value.trim(), nick: nick.value.trim(),
          firm: firm.value.trim(), job: job.value.trim(), department: dept.value.trim(), emails: people,
          phones: { mobile: mobile.value, business: words(business.value), home: words(home.value) },
          ...Object.fromEntries(places.map(([k]) => [k, Object.fromEntries(Object.entries(addressFields[k]).map(([p, v]) => [p, v.value.trim()]))])),
          birthday: birthday.value, note: note.value, categories: cats.read(),
        });
      },
    });
    if (key) app.showItem('contacts', key);
  }
  app.register({
    mailContact: {
      label: 'Absender als Kontakt speichern', icon: 'user',
      when: ({ message: m }) => !!m?.from?.address && !m.draft && enabled(app, 'contacts').length,
      run: ({ message }) => edit(null, { mail: message }),
    },
  });
  const telephone = (list) => !!list?.length && list.map((n) => /^[+\d ()\/.-]+$/.test(n) ? h('a', { href: 'tel:' + n.replace(/[^\d+]/g, '') }, n) : n);
  function draw(c) {
    return [
      h('div', { class: 'person' }, avatar({ name: title(c), address: c.emails?.[0]?.address }), h('div', {}, h('b', {}, join(c.job, c.firm) || 'Kontakt'), h('p', { class: 'soft' }, join(c.department, c.nick)))),
      (c.emails || []).map((p) => h('div', { class: 'inline-actions' },
        button(p.address, 'mail', () => app.attempt(() => app.compose.to(c.account, { name: title(c), address: p.address })), { title: 'Nachricht schreiben' }),
        app.describe('newEvent', {}).off ? null : button('Einladen', 'calendar-days', () => app.run('newEvent', { contact: { account: c.account, name: title(c), address: p.address } })))),
      h('dl', { class: 'properties' }, fact('Mobil', c.phones?.mobile && telephone([c.phones.mobile])),
        fact('Geschäftlich', telephone(c.phones?.business)), fact('Privat', telephone(c.phones?.home)),
        places.map(([k, label]) => fact(label, address(c[k]))), fact('Geburtstag', c.birthday && plainDay(c.birthday)), fact('Kategorien', tags(c))),
      c.note && plain(c.note), exportButton('contacts', c),
    ];
  }
  return records(app, 'contacts', {
    one: 'Kontakt', newLabel: 'Neuer Kontakt', all: 'Alle Kontakte', symbol: 'users', empty: 'Wähle einen Kontakt aus.',
    title, draw, match: matches, lines, edit, order: (a, b) => title(a).localeCompare(title(b), 'de'),
    side: (homes) => homes.length ? [importButton(app, 'contacts')] : [],
    badge: (c) => avatar({ name: title(c), address: c.emails?.[0]?.address }),
    sub: (c) => join(c.firm !== c.name && c.firm, c.emails?.[0]?.address || phones(c)),
    groups: (all) => [...new Set(all.flatMap((c) => c.categories || []))].sort().map((tag) => ({ key: 'tag:' + tag, label: tag, icon: 'flag', test: (c) => c.categories?.includes(tag) })),
  });
}
