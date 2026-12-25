import test from 'node:test';
import assert from 'node:assert/strict';
import { parseExchange, calendarFile, contactFile, taskFile } from '../src/mail/transfer.js';

const parse = (area, source) => parseExchange(area, new Blob([source]));
const meeting = (...rows) => ['BEGIN:VEVENT', 'SUMMARY:Spaziergang', ...rows, 'END:VEVENT'].join('\r\n');
const calendar = (...rows) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...rows, 'END:VCALENDAR'].join('\r\n');
const contact = (...rows) => ['BEGIN:VCARD', 'VERSION:3.0', ...rows, 'END:VCARD'].join('\r\n');
const round = async (value) => (await parse('calendar', await calendarFile(value))).items[0];

test('Kalenderdatei ist eine Einzelkopie ohne Gäste, Konferenzlink, Text, Konto und Wiederholung', async () => {
  const title = 'Fähranleger, West; Nord ' + '⛵️'.repeat(31);
  const event = { key: 'GeheimesKonto', title, place: 'Kiosk; Insel, Pier 3', start: Date.parse('2026-10-25T01:15Z'), end: Date.parse('2026-10-25T02:30Z'), private: true, people: [{address:'adresse@example.org'}], text: 'Notiz', join: 'https://meeting.example', repeat: { pattern: {} } };
  const ics = await calendarFile(event);
  assert.match(ics, /DTSTART:20261025T011500Z\r\n/);
  assert.doesNotMatch(ics, /GeheimesKonto|Notiz|example|ATTENDEE|ORGANIZER|RRULE|METHOD/);
  assert.ok(ics.trimEnd().split('\r\n').every(l => Buffer.byteLength(l) <= 75));
  const [a] = (await parse('calendar', ics)).items;
  for (const k of ['title','place','start','end','private']) assert.equal(a[k], event[k], k);
  assert.equal(a.allDay, false);
  assert.equal(ics.match(/UID:.+/)[0], (await calendarFile(event)).match(/UID:.+/)[0]);
});

test('Ganztägig, mit und ohne Ende, bis einschließlich zum letzten Tag', async () => {
  const a = {key:'t1', title:'Jahreswechsel', allDay:true, first:'2026-12-30', last:'2027-01-02'};
  assert.match(await calendarFile(a), /DTEND;VALUE=DATE:20270103/);
  const b = await round(a);
  assert.equal(b.first,a.first);assert.equal(b.last,a.last);assert.ok(b.allDay);
  const m = (await parse('calendar', calendar(meeting('DTSTART;VALUE=DATE:20280229')))).items[0];
  assert.equal(m.first,'2028-02-29');assert.equal(m.last,m.first);
});

test('Windows- und IANA-Zeitzonen, lokale Zeit und Dauer, ohne Wirkung auf andere Personen', async () => {
  const raw = calendar(
    meeting('DTSTART;TZID=W. Europe Standard Time:20260611T160000','DTEND;TZID=Europe/Berlin:20260611T170000','ATTENDEE:mailto:name@post.example','DESCRIPTION:Zwei\\nZeilen','BEGIN:VALARM','ACTION:DISPLAY','TRIGGER:-PT15M','END:VALARM'),
    meeting('DTSTART;TZID=Europe/Berlin:20260328T150000','DURATION:P1D'),
    meeting('DTSTART:20261231T230000Z','DURATION:PT1H30M'),
    meeting('DTSTART:20261231T110000','DTEND:20261231T123000'),
  );
  const {items:[a,b,c,d]}=await parse('calendar',raw);
  assert.equal(a.start,Date.parse('2026-06-11T14:00Z'));assert.equal(a.end-a.start,36e5);
  assert.equal(a.text,'Zwei\nZeilen');
  assert.equal(a.people,undefined);assert.equal(a.remind,undefined);
  assert.equal(b.end-b.start,23*36e5);assert.equal(c.end-c.start,90*60000);
  assert.equal(d.start,new Date(2026,11,31,11).getTime());
});

test('Absagen, Wiederholungen und unklare Zeitwerte gehen nicht als Einzeltermin durch', async () => {
  const start='DTSTART;TZID=Europe/Berlin:20261001T120000';
  for(const rows of [[start,'STATUS:CANCELLED'],[start,'RRULE:FREQ=DAILY'],[start,'RECURRENCE-ID:20260901T103000Z'],['DTSTART:20260230T120000Z'],['DTSTART;TZID=Unbekannt/Ort:20260901T120000'],['DTSTART;TZID=Europe/Berlin:20260329T023000'],[start,'DTEND:20261001T060000Z'],[start,'DTEND;VALUE=DATE:20261002'],[start,start]]) {
    await assert.rejects(parse('calendar',calendar(meeting(...rows))));
  }
  await assert.rejects(parse('calendar',calendar('METHOD:CANCEL',meeting(start))));
  const res=await parse('calendar',calendar(meeting(start),meeting(start,'RRULE:FREQ=YEARLY')));
  assert.equal(res.items.length,1);assert.equal(res.skipped,1);
});

test('Kontaktdaten und private Angaben sind bei der Ausgabe getrennt', async () => {
  const c={name:'Nora Groß',first:'Nora',last:'Groß',firm:'Hafen; Nord',department:'Bau',job:'Leitung',nick:'Nori',emails:[{address:'nora@example.org'},{address:'zwei@example.org'}],phones:{mobile:'+491234',home:['0555111'],business:['+4900','+4934']},work:{city:'Kiel',street:'Hafen, 1'},home:{city:'Bonn'},note:'Privat\nZweite Zeile',birthday:'1992-11-30',categories:['Nicht für alle']};
  const text=contactFile(c,false);
  assert.doesNotMatch(text,/Privat|0555111|Bonn|1992|Nicht für alle/);
  const [a,b]=(await parse('contacts',text+contactFile(c,true))).items;
  assert.equal(a.work.street,c.work.street);
  assert.equal(a.firm,c.firm);assert.equal(a.department,c.department);
  assert.deepEqual(a.emails.map(x=>x.address),c.emails.map(x=>x.address));
  assert.deepEqual(a.phones.business,c.phones.business);
  assert.equal(b.home.city,'Bonn');assert.equal(b.birthday,c.birthday);
  assert.equal(b.note,c.note);assert.deepEqual(b.phones,c.phones);
  // Apple Contacts repeats type for each value. The final type alone cannot distinguish work from home.
  const apple = contact('FN:Jörg Groß', 'TEL;type=CELL;type=VOICE;type=pref:+491234', 'TEL;type=HOME;type=VOICE:0555111',
    'ADR;type=WORK;type=pref:;;An der Brücke 3;Kiel;;24103;Deutschland', 'ADR;type=HOME:;;An der Welle 27;Bonn;;;');
  const [person] = (await parse('contacts', apple)).items;
  assert.equal(person.phones.mobile, '+491234');
  assert.equal(person.work.city, 'Kiel');
  assert.equal(person.home.city, 'Bonn');
  assert.doesNotMatch(contactFile(person, false), /0555111|Welle|Bonn/);
});

test('Visitenkarte mit Gruppen, gefalteter Zeile, URI-Telefon und mehreren Adressen', async () => {
  const source=contact('item1.EMAIL;TYPE=internet,home:a@beispiel.de','TEL;TYPE=cell:tel:+491234','FN:Jörg Gr',' oß','N:Groß;Jörg;;;','BDAY:19950311','NOTE:Text\\nEND:VCARD\\nFN:Kein zweiter Kontakt','URL:https://test.example/').replace('3.0','4.0');
  const {items}=await parse('contacts',source);
  assert.equal(items.length,1);const [a]=items;
  assert.equal(a.emails[0].address,'a@beispiel.de');assert.equal(a.name,'Jörg Groß');
  assert.equal(a.phones.mobile,'+491234');assert.equal(a.birthday,'1995-03-11');
  assert.equal((await parse('contacts',contactFile(a,true))).items.length,1);
  assert.equal(a.url,undefined);
});

test('Dateityp, Größe, Kodierung und Feldgrenzen vor dem Übernehmen prüfen', async () => {
  await assert.rejects(parse('calendar',contact('FN:Lisa')));
  await assert.rejects(parse('contacts',calendar(meeting('DTSTART:20261231T230000Z'))));
  await assert.rejects(parse('contacts',new Uint8Array([0xff,0xff])),/UTF/);
  await assert.rejects(parse('contacts',new Uint8Array(2097153)),/MB/);
  for(const text of ['<i>keine Karte</i>',contact('FN:Lee','EMAIL:a@post.example,b@post.example'),contact('FN:Test','BDAY:2001-02-29'),contact('FN:Test','EMAIL:a@post.example','EMAIL:b@post.example','EMAIL:c@post.example','EMAIL:d@post.example')])
    await assert.rejects(parse('contacts',text));
});

test('Stabile Aufgabenkennung, keine Kontodaten oder Mailverweise, keine stillen Kürzungen', async () => {
  const t={key:'privat@example.org|geheim', title:'Rückruf', due:'2027-02-14', text:'Intern', done:false, important:true, source:{link:'https://example.org/privat'}};
  const raw=await taskFile(t,false);
  assert.doesNotMatch(raw,/example|geheim|Intern/);
  const a=JSON.parse(raw),b=JSON.parse(await taskFile({...t,done:true,title:'Rückruf fertig'},true));
  assert.equal(a.format,'arbeitsschritte/1');
  assert.equal(a.tasks[0].id,b.tasks[0].id);assert.equal(b.tasks[0].notes,'Intern');
  assert.equal(b.tasks[0].priority,1);assert.equal(b.tasks[0].done,true);
  await assert.rejects(taskFile({...t,local:true},true),/Abgleich/);
  await assert.rejects(taskFile({...t,title:'x'.repeat(181)},true),/180/);
  await assert.rejects(taskFile({...t,text:'x'.repeat(8001)},true),/8.000/);
  await assert.rejects(taskFile({...t,due:'1999-12-31'},true),/2000/);
  const limit = JSON.parse(await taskFile({...t,title:'ü'.repeat(180),text:'ö'.repeat(8000),due:'2000-01-01'},true)).tasks[0];
  assert.equal(limit.notes.length,8000);assert.equal(limit.title.length,180);
});
