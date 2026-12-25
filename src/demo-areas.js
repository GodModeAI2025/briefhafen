// Calendar, contacts, tasks and notes of the trial mailbox. Invented like its mail, and always arranged around today.
import { WEEKDAYS, addDays, dayOf, dayToGraph, instant, localZone, repeatFor, toGraph, weekday } from './core/times.js';

const ADDRESS = { mira: ['Mira Falk', 'mira@hafen.example'], ole: ['Ole Brandt', 'ole.brandt@werkstatt.example'], ida: ['Ida Lorenz', 'ida@hafen.example'], selma: ['Selma Aydin', 'selma@hafen.example'], jonte: ['Jonte Petersen', 'jonte.petersen@hafen.example'], rike: ['Rike Thomsen', 'rike@lesekreis.example'], bodo: ['Bodo Kranz', 'bodo@lesekreis.example'] };
const mail = (k) => ({ name: ADDRESS[k][0], address: ADDRESS[k][1] });
const NEVER = '0001-01-01T00:00:00Z';
const guest = (k, response = 'none') => ({ type: 'required', status: { response, time: NEVER }, emailAddress: mail(k) });
const html = (...lines) => ({ contentType: 'html', content: '<html><body>' + lines.map((l) => `<p>${l}</p>`).join('') + '</body></html>' });
const text = (...lines) => ({ contentType: 'text', content: lines.join('\n') });

// picture: a PNG in base64
export function fillAreas(graph, { now = Date.now(), picture = '' } = {}) {
  const zone = localZone();
  const today = dayOf(now);
  const day = (n) => addDays(today, n);
  const next = (name, from = 0) => day(from + ((WEEKDAYS.indexOf(name) - weekday(day(from)) + 7) % 7));
  const at = (date, clock) => instant(date + 'T' + clock, zone);

  // ---- calendar ----
  const club = graph.addCalendar({ name: 'Segelverein', hexColor: '#b5651d', color: 'lightOrange', canEdit: false, canShare: false, isSharedWithMe: true, owner: { name: 'Segelverein am Kai', address: 'vorstand@segelverein.example' } });
  const event = (date, from, to, subject, { days = 0, text: body = '', place, ...more } = {}, calendar) =>
    graph.addEvent({ subject, start: toGraph(at(date, from), zone), end: toGraph(at(addDays(date, days), to), zone), body: html(body), isReminderOn: false, ...(place && { location: { displayName: place, locationType: 'default', uniqueIdType: 'unknown' } }), ...more }, calendar);
  const whole = (from, to, subject, more, calendar) => graph.addEvent({ subject, isAllDay: true, start: dayToGraph(from, zone), end: dayToGraph(addDays(to, 1), zone), showAs: 'free', isReminderOn: false, ...more }, calendar);
  const from = (k, response = 'notResponded') => ({ isOrganizer: false, organizer: mail(k), responseStatus: { response, time: NEVER }, showAs: response === 'accepted' ? 'busy' : 'tentative' });
  const repeat = (type, first, more, range) => {
    const r = repeatFor(type, first);
    return { recurrence: { pattern: { ...r.pattern, ...more }, range: { ...r.range, ...range } } };
  };

  const monday = next('monday', -63);
  const round = event(monday, '09:30', '10:15', 'Wochenrunde Hafenbüro', { place: 'Hafenbüro, großer Tisch', text: 'Was liegt an, wer braucht Hilfe, was kann weg.', attendees: [guest('ida', 'accepted'), guest('selma', 'accepted'), guest('jonte', 'tentativelyAccepted')], reminderMinutesBeforeStart: 10, isReminderOn: true, ...repeat('weekly', monday) });
  const moved = next('monday', 1);
  round.exceptions[moved] = { start: toGraph(at(moved, '13:00'), zone), end: toGraph(at(moved, '13:45'), zone), location: { displayName: 'Bootshaus' }, body: html('Diesmal erst nach Mittag, weil der Tischler vormittags ausmisst.') };
  round.cancelled.push(addDays(moved, 7));
  const thursday = next('thursday', -28);
  event(thursday, '19:30', '21:30', 'Chorprobe', { place: 'Alte Netzhalle', ...repeat('weekly', thursday, { interval: 2 }) });
  whole(day(-300), day(-300), 'Hochzeitstag Ida und Per', repeat('absoluteYearly', day(-300)));

  // Three at once, this afternoon
  event(today, '14:00', '15:30', 'Anstrich der Seeschwalbe absprechen', { place: 'Werkstatt Brandt', attendees: [guest('ole', 'accepted')], text: 'Farbe steht im Bootshaus. Ole braucht die Schlüssel bis zum zweiten Januar.' });
  event(today, '14:30', '15:15', 'Rückruf der Hausverwaltung', { showAs: 'tentative' });
  event(today, '15:00', '16:00', 'Schlüsselübergabe Bootshaus', { ...from('selma', 'accepted'), attendees: [guest('mira', 'accepted'), guest('jonte')], place: 'Bootshaus, Steg 2' });
  event(day(1), '08:00', '08:45', 'Zahnarzt', { sensitivity: 'private', isReminderOn: true, reminderMinutesBeforeStart: 60 });
  event(day(1), '11:00', '11:30', 'Buchungsformular: Stand', { ...from('jonte', 'accepted'), attendees: [guest('mira', 'accepted'), guest('selma', 'accepted')], isOnlineMeeting: true, onlineMeetingProvider: 'teamsForBusiness', onlineMeeting: { joinUrl: 'https://besprechung.hafen.example/formular' }, text: 'Kurz durchsprechen, ob alle Umlaute angekommen sind.', isReminderOn: true });
  event(day(-2), '17:00', '18:00', 'Rundgang am Kai', { place: 'Treppe am Speicher' });
  whole(day(3), day(3), 'Geburtstag Ole Brandt', { isReminderOn: true, reminderMinutesBeforeStart: 900 });
  whole(day(5), day(9), 'Ida im Urlaub');
  event(day(10), '14:00', '12:00', 'Werfttage', { days: 2, place: 'Halle 2', text: 'Rumpf schleifen, Lager tauschen, erster Anstrich.', showAs: 'oof' });
  const winter = next('saturday', 7);
  event(winter, '10:00', '15:00', 'Arbeitseinsatz im Winterlager', { organizer: { name: 'Segelverein am Kai', address: 'vorstand@segelverein.example' }, isOrganizer: false, responseStatus: { response: 'none', time: NEVER }, place: 'Halle 2' }, club);
  const evening = next('wednesday', -21);
  event(evening, '18:00', '19:30', 'Knotenabend', { isOrganizer: false, organizer: { name: 'Segelverein am Kai', address: 'vorstand@segelverein.example' }, responseStatus: { response: 'none', time: NEVER }, place: 'Vereinsheim', ...repeat('weekly', evening) }, club);

  // Two of them lie among the mail as well: one to answer, one that was called off
  const letter = (when, clock, k, subject, lines, kind, meetingMessageType, e) =>
    graph.deliver({ receivedDateTime: new Date(at(day(when), clock)).toISOString().replace(/\.\d+Z$/, 'Z'), from: { emailAddress: mail(k) }, toRecipients: [{ emailAddress: mail('mira') }], subject, body: html(...lines), isRead: true, meeting: { kind, meetingMessageType, event: e.id } }, 'inbox');
  const steg = event(day(2), '10:00', '11:00', 'Abnahme Steg 4', { ...from('selma'), attendees: [guest('mira'), guest('jonte', 'accepted')], place: 'Steg 4', text: 'Bitte feste Schuhe. Wir gehen die neuen Planken einmal ganz ab.', isReminderOn: true });
  letter(-13, '15:10', 'selma', 'Abnahme Steg 4', ['Bitte feste Schuhe. Wir gehen die neuen Planken einmal ganz ab.'], 'eventMessageRequest', 'meetingRequest', steg);
  const off = event(day(4), '16:00', '17:00', 'Planungsrunde Frühjahr', { ...from('ida', 'accepted'), attendees: [guest('mira', 'accepted'), guest('selma')], place: 'Hafenbüro', isCancelled: true, showAs: 'free' });
  letter(-15, '10:30', 'ida', 'Abgesagt: Planungsrunde Frühjahr', ['Ich bin in der Woche unterwegs. Einen neuen Termin schicke ich im Januar.'], 'eventMessage', 'meetingCancelled', off);

  // ---- contacts ----
  // The numbers belong to the ranges that are kept free for film and television.
  const person = (k, more, group) => graph.addContact({ givenName: ADDRESS[k][0].split(' ')[0], surname: ADDRESS[k][0].split(' ')[1], emailAddresses: [mail(k)], ...more }, group);
  person('ole', { mobilePhone: '+49 171 3920011', companyName: 'Werkstatt Brandt', jobTitle: 'Bootsbauer', businessAddress: { street: 'Kaistraße 9', postalCode: '20999', city: 'Hafenstadt' }, birthday: '1974' + day(3).slice(4), personalNotes: 'Donnerstags nur bis Mittag.' });
  person('ida', { companyName: 'Hafenbüro', department: 'Leitung', businessPhones: ['+49 40 66969 101'], mobilePhone: '+49 171 3920012' });
  person('selma', { companyName: 'Hafenbüro', department: 'Buchungen', businessPhones: ['+49 40 66969 102'] });
  person('jonte', { companyName: 'Hafenbüro', department: 'Technik', businessPhones: ['+49 40 66969 103'], mobilePhone: '+49 171 3920013', nickName: 'Jo' });
  person('rike', { homePhones: ['+49 40 66969 210'], homeAddress: { street: 'Am Deich 3', postalCode: '20998', city: 'Hafenstadt' }, categories: ['Lesekreis'] });
  person('bodo', { homePhones: ['+49 40 66969 211'], categories: ['Lesekreis'], personalNotes: 'Hat einen Hund. Klingel links.' });
  for (const [companyName, address, phone] of [['Hausverwaltung', 'verwaltung@haus.example', '+49 40 66969 300'], ['Bücherei am Markt', 'ausleihe@buecherei.example', '+49 40 66969 301'], ['Fahrradladen um die Ecke', 'laden@fahrrad.example', '+49 40 66969 302']]) graph.addContact({ companyName, emailAddresses: [{ name: companyName, address }], businessPhones: [phone] });
  const members = graph.addGroup('Segelverein');
  for (const [givenName, surname, n] of [['Henrike', 'Voss', 1], ['Tjark', 'Hansen', 2], ['Aylin', 'Demir', 3]]) graph.addContact({ givenName, surname, emailAddresses: [{ name: givenName + ' ' + surname, address: givenName.toLowerCase() + '@segelverein.example' }], mobilePhone: '+49 171 392002' + n, companyName: 'Segelverein am Kai' }, members);

  // ---- tasks ----
  const tasks = graph.defaultList();
  const boat = graph.addList('Bootshaus');
  const due = (n) => ({ dueDateTime: { dateTime: new Date(at(day(n), '00:00')).toISOString().slice(0, 19), timeZone: 'UTC' } });
  const ring = (n, clock) => ({ isReminderOn: true, reminderDateTime: { dateTime: new Date(at(day(n), clock)).toISOString().slice(0, 19), timeZone: 'UTC' } });
  const offer = graph.all().find((m) => /Angebot 118/.test(m.subject));
  graph.addTask(tasks, { title: 'Bücher verlängern oder zurückbringen', ...due(-2), body: text('Knoten und Spleiße', 'Kleine Geschichte der Leuchtfeuer') });
  graph.addTask(tasks, { title: 'Genehmigung für das Sommerfest abholen', ...due(0), ...ring(0, '16:30'), importance: 'high', body: text('Zimmer 12, Ausweis mitnehmen.'), checklistItems: [{ displayName: 'Lageplan ausdrucken', isChecked: true }, { displayName: 'Gebühr bar mitnehmen' }] });
  if (offer) graph.addTask(tasks, { title: 'Angebot 118 prüfen', ...due(3), linkedResources: [{ webUrl: 'https://outlook.office365.com/owa/?ItemID=' + offer.key, applicationName: 'Briefhafen', displayName: 'Ole Brandt', externalId: offer.key }] });
  graph.addTask(tasks, { title: 'Blumen im Hafenbüro gießen', ...due(1), recurrence: repeat('weekly', day(1)).recurrence });
  graph.addTask(tasks, { title: 'Kuchen für den Lesekreis', ...due(9) });
  graph.addTask(tasks, { title: 'Neue Uhr für das Bad' });
  graph.addTask(tasks, { title: 'Zug für die Inselfahrt buchen', status: 'completed', completedDateTime: { dateTime: new Date(at(day(-7), '13:00')).toISOString().slice(0, 19), timeZone: 'UTC' } });
  graph.addTask(boat, { title: 'Schild an die Seeschwalbe', ...due(6), attachments: [{ name: 'Schild.txt', contentType: 'text/plain', contentBytes: 'U2Vlc2Nod2FsYmU=' }] });
  graph.addTask(boat, { title: 'Rest Bootsfarbe umfüllen' });
  graph.addTask(boat, { title: 'Halle 2 abschließen', status: 'completed', completedDateTime: { dateTime: new Date(at(day(-1), '18:00')).toISOString().slice(0, 19), timeZone: 'UTC' } });

  // ---- short notes ----
  graph.addNote({ subject: 'Maße Tor', body: text('Maße Tor', 'Breite 3,42 m', 'Höhe 2,60 m', 'links nur 11 cm bis zur Rinne') });
  graph.addNote({ subject: 'Packliste Insel', body: { contentType: 'html', content: '<html><body><h2>Packliste Insel</h2><ul><li>Regenjacke</li><li><b>Fahrkarte</b></li><li>Fernglas von Ida</li></ul><p>Fähre um <i>halb elf</i>, nicht später.</p></body></html>' } });
  graph.addNote({ subject: 'Liegeplan', body: { contentType: 'html', content: '<html><body><p>So liegen die Boote ab April.</p><img src="cid:liegeplan" alt="Liegeplan"></body></html>' }, attachments: [{ name: 'liegeplan.png', contentType: 'image/png', contentId: 'liegeplan', contentBytes: picture }] });
  graph.addNote({ subject: '', body: text('Selma nach dem dritten Pfosten fragen.') });

  // ---- OneNote ----
  const sections = graph.addBook({ name: 'Werkbuch', sections: ['Seeschwalbe', 'Bootshaus'], groups: [{ name: 'Ablage', sections: ['Sommerfeste'], groups: [{ name: 'Ganz alt', sections: ['Vor dem Umbau'] }] }] });
  const image = picture ? graph.addResource(Uint8Array.from(atob(picture), (c) => c.charCodeAt(0))) : '';
  // As this service writes its pages: fixed places, tags for ticked boxes, a file, a film, a picture that needs a key.
  graph.addPage(sections.Seeschwalbe, {
    title: 'Winterarbeit',
    lastModifiedDateTime: new Date(at(day(-1), '20:15')).toISOString(),
    html: `<html lang="de-DE"><head><title>Winterarbeit</title></head><body data-absolute-enabled="true" style="font-family:Calibri;font-size:11pt">
<div data-id="_default" style="position:absolute;left:48px;top:120px;width:624px"><h1 style="font-size:16pt;color:#1e4e79">Winterarbeit</h1>
<p data-tag="to-do:completed">Scheuerleiste abnehmen</p><p data-tag="to-do">Ruderlager bestellen</p><p data-tag="to-do">Zwei Anstriche, dazwischen schleifen</p>
<table border="1"><tr><td>Farbe</td><td>Weiß, Eimer im Bootshaus</td></tr><tr><td>Lager</td><td>Bronze, 32 mm</td></tr></table><br />
${image ? `<img alt="Die Seeschwalbe am Kai" width="600" src="${image}" data-src-type="image/png" data-fullres-src="${image}" data-fullres-src-type="image/png" />` : ''}
<object data-attachment="Angebot 118.pdf" type="application/pdf" data="https://graph.microsoft.com/v1.0/me/onenote/resources/0-datei!1-1/$value"></object></div>
<div style="position:absolute;left:720px;top:140px;width:300px"><p>Siehe auch <a href="https://www.rundbrief.example/kran">die Geschichte vom Kran</a>.</p><iframe data-original-src="https://filme.rundbrief.example/anstrich" width="340" height="280"></iframe></div></body></html>`,
  });
  const plainPage = (section, title, level, ...lines) => graph.addPage(section, { title, level, lastModifiedDateTime: new Date(at(day(-20), '09:00')).toISOString(), html: `<html><head><title>${title}</title></head><body><div style="position:absolute;left:48px;top:120px;width:624px">${lines.map((l) => `<p>${l}</p>`).join('')}</div></body></html>` });
  plainPage(sections.Seeschwalbe, 'Segel', 1, 'Großsegel beim Segelmacher, Fock liegt oben im Regal.');
  plainPage(sections.Bootshaus, 'Tor', 0, 'Schiebetor nach rechts. Zwei Betriebe sind angefragt.');
  plainPage(sections.Sommerfeste, 'Was gut war', 0, 'Doppelt so viel Kohle. Musik erst ab fünf.');
  plainPage(sections['Vor dem Umbau'], 'Alte Liegeplätze', 0, 'Zwölf Plätze, zwei davon bei Niedrigwasser trocken.');
  return graph;
}
