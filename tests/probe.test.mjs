// The small Microsoft Graph for calendar, contacts, tasks and notes: it answers what is described, and refuses the rest.
process.env.TZ = 'Europe/Berlin';
import test from 'node:test';
import assert from 'node:assert/strict';
import { NOW } from './helpers.mjs';
import { createGraph } from '../src/mail/probe.js';
import { RIGHTS } from '../src/mail/login.js';

const LASTING = { prefer: 'IdType="ImmutableId", outlook.timezone="W. Europe Standard Time"' };
const berlin = (dateTime) => ({ dateTime, timeZone: 'W. Europe Standard Time' });
const DAY = { start: berlin('2027-01-04T09:00:00'), end: berlin('2027-01-04T10:00:00') };
function start(options) {
  const graph = createGraph({ now: () => NOW, rights: Object.values(RIGHTS), ...options });
  const ask = async (method, path, body, headers = LASTING) => {
    const a = await graph.handle({ method, url: path.startsWith('https:') ? path : 'https://graph.microsoft.com/v1.0' + path, headers: { authorization: 'Bearer x', ...(body && { 'content-type': 'application/json' }), ...headers }, body: body ? JSON.stringify(body) : null });
    return Object.assign([a.status, a.body], a);
  };
  return { graph, ask };
}

test('Beschriebene Aufrufe antworten', async () => {
  const { graph, ask } = start();
  const e = graph.addEvent({ subject: 'Reihe', ...DAY, recurrence: { pattern: { type: 'weekly', interval: 1, daysOfWeek: ['Monday'] }, range: { type: 'noEnd', startDate: '2027-01-04' } } });
  const cal = graph.mainCalendar();
  const foreign = graph.addEvent({ subject: 'Fremd', ...DAY, isOrganizer: false, organizer: { name: 'Ole', address: 'ole@werft.example' }, responseStatus: { response: 'notResponded', time: '' } });
  const c = graph.addContact({ displayName: 'Ole', emailAddresses: [{ name: 'Ole', address: 'ole@werft.example' }] });
  const box = graph.addGroup('Werft');
  const c2 = graph.addContact({ displayName: 'Ida' }, box);
  const list = graph.defaultList();
  const task = graph.addTask(list, { title: 'A', linkedResources: [{ webUrl: 'https://x.example', applicationName: 'B', displayName: 'C', externalId: 'D' }], checklistItems: [{ displayName: 'S' }], attachments: [{ name: 'a.txt', contentBytes: 'QQ==' }] });
  const note = graph.addNote({ subject: 'N', body: { contentType: 'html', content: '<img src="cid:image001">' }, attachments: [{ name: 'b.png', contentType: 'image/png', contentId: 'image001', contentBytes: 'QQ==' }] });
  const books = graph.addBook({ name: 'Buch', sections: ['S'], groups: [{ name: 'G', sections: ['T'] }] });
  const page = graph.addPage(books.S, { title: 'P', html: '<html></html>' });
  const image = graph.addResource(new Uint8Array([1]));
  const window = 'startDateTime=2027-01-01T00:00:00Z&endDateTime=2027-02-01T00:00:00Z';
  const plainly = {};
  const typed = { 'content-type': 'application/json' };
  const json = { accept: 'application/json' };
  const rows = [
    [200, 'GET', '/me/calendars'],
    [200, 'GET', '/me/calendars/delta'],
    [200, 'GET', `/me/calendars/${cal}/calendarView?${window}&$select=subject,start&$top=5`],
    [200, 'GET', `/me/calendar/calendarView?${window}`],
    [200, 'GET', `/me/calendarView/delta?${window}`],
    [200, 'GET', '/me/events/' + e.id],
    [200, 'GET', `/me/events/${e.id}?$select=subject,cancelledOccurrences,exceptionOccurrences&$expand=exceptionOccurrences`],
    [200, 'GET', `/me/events/${e.id}/instances?${window}`],
    [201, 'POST', '/me/events', { subject: 'Neu', ...DAY }],
    [201, 'POST', `/me/calendars/${cal}/events`, { subject: 'Neu', ...DAY, isOnlineMeeting: true, onlineMeetingProvider: 'teamsForBusiness' }],
    [200, 'PATCH', '/me/events/' + e.id, { subject: 'Andere Reihe' }],
    [202, 'POST', `/me/events/${foreign.id}/tentativelyAccept`, { comment: '', sendResponse: true, proposedNewTime: DAY }],
    [202, 'POST', `/me/events/${foreign.id}/accept`, { comment: '', sendResponse: false }],
    [202, 'POST', `/me/events/${foreign.id}/forward`, { Comment: '', ToRecipients: [{ EmailAddress: { Address: 'ida@turm.example', Name: 'Ida' } }] }],
    [200, 'POST', `/me/events/${e.id}.2027-01-11/snoozeReminder`, { newReminderTime: berlin('2027-01-11T08:59:00') }],
    [200, 'POST', `/me/events/${e.id}.2027-01-11/dismissReminder`],
    [200, 'GET', "/me/reminderView(startDateTime='2027-01-01T00:00:00',endDateTime='2027-02-01T00:00:00')"],
    [200, 'GET', '/me/outlook/supportedTimeZones'],
    [202, 'POST', `/me/events/${e.id}/cancel`, { Comment: 'aus' }],
    [204, 'DELETE', '/me/events/' + foreign.id],
    [200, 'GET', '/me/contacts?$top=5'],
    [200, 'GET', '/me/contacts?' + new URLSearchParams({ $filter: "emailAddresses/any(a:a/address eq 'ole@werft.example')" })],
    [201, 'POST', '/me/contacts', { givenName: 'Mara', emailAddresses: [{ name: 'M', address: 'm@x.example' }], birthday: '1974-07-22' }],
    [200, 'GET', '/me/contacts/' + c.id],
    [200, 'PATCH', '/me/contacts/' + c.id, { displayName: 'Ole T', homeAddress: { street: 'Kai 1' } }],
    [200, 'GET', '/me/contactFolders'],
    [200, 'GET', '/me/contactFolders/delta'],
    [200, 'GET', '/me/contactFolders/' + box],
    [200, 'GET', `/me/contactFolders/KON-HAUPT/childFolders`],
    [200, 'GET', `/me/contactFolders/${box}/contacts/delta`],
    [204, 'DELETE', `/me/contactFolders/${box}/contacts/${c2.id}`],
    [404, 'GET', `/me/contacts/${c.id}/photo/$value`],
    [200, 'GET', '/me/todo/lists', null, plainly],
    [200, 'GET', '/me/todo/lists/delta', null, typed],
    [201, 'POST', '/me/todo/lists', { displayName: 'L' }, plainly],
    [200, 'GET', `/me/todo/lists/${list}/tasks`, null, plainly],
    [200, 'GET', `/me/todo/lists/${list}/tasks/delta`, null, typed],
    [201, 'POST', `/me/todo/lists/${list}/tasks`, { title: 'B', linkedResources: [{ webUrl: 'https://x.example', applicationName: 'B', displayName: 'C', externalId: 'D' }] }, plainly],
    [200, 'GET', `/me/todo/lists/${list}/tasks/${task.id}`, null, plainly],
    [200, 'PATCH', `/me/todo/lists/${list}/tasks/${task.id}`, { status: 'completed' }, plainly],
    [200, 'GET', `/me/todo/lists/${list}/tasks/${task.id}/checklistItems`, null, plainly],
    [201, 'POST', `/me/todo/lists/${list}/tasks/${task.id}/checklistItems`, { displayName: 'Neu' }, plainly],
    [200, 'GET', `/me/todo/lists/${list}/tasks/${task.id}/linkedResources`, null, plainly],
    [200, 'GET', `/me/todo/lists/${list}/tasks/${task.id}/attachments`, null, plainly],
    [200, 'GET', `/me/todo/lists/${list}/tasks/${task.id}/attachments/${task.files[0].id}/$value`, null, plainly],
    [204, 'DELETE', `/me/todo/lists/${list}/tasks/${task.id}`, null, plainly],
    [200, 'GET', '/me/notes?$select=id,subject&$orderby=lastModifiedDateTime desc&$top=20', null, plainly],
    [200, 'GET', '/me/notes/delta', null, plainly],
    [201, 'POST', '/me/notes', { subject: 'X', body: { contentType: 'text', content: 'x' } }, plainly],
    [200, 'GET', `/me/notes/${note.id}?$expand=attachments`, null, plainly],
    [200, 'GET', `/me/notes/${note.id}/attachments`, null, plainly],
    [200, 'PATCH', '/me/notes/' + note.id, { subject: 'Y' }, { 'if-match': `"${note.changeKey}"` }],
    [412, 'PATCH', '/me/notes/' + note.id, { subject: 'Z' }, { 'if-match': '"alt"' }],
    [204, 'DELETE', '/me/notes/' + note.id, null, plainly],
    [200, 'GET', '/me/onenote/notebooks?$expand=sections,sectionGroups($expand=sections)', null, json],
    [200, 'GET', `/me/onenote/sections/${books.S}/pages?$top=100&pagelevel=true`, null, json],
    [200, 'GET', '/me/onenote/pages/' + page, null, json],
    [200, 'GET', `/me/onenote/pages/${page}/preview`, null, json],
    [200, 'GET', `/me/onenote/pages/${page}/content`, null, plainly],
    [200, 'GET', image, null, plainly],
  ];
  for (const [status, method, path, body, headers] of rows) assert.equal((await ask(method, path, body, headers))[0], status, method + ' ' + path);
});

test('Was nicht beschrieben ist, wird abgelehnt', async () => {
  const { graph, ask } = start();
  const e = graph.addEvent({ subject: 'Meins', ...DAY });
  const list = graph.defaultList();
  const window = 'startDateTime=2027-01-01T00:00:00Z&endDateTime=2027-02-01T00:00:00Z';
  const recurrence = (pattern, range) => ({ subject: 'R', ...DAY, recurrence: { pattern, range: { type: 'noEnd', startDate: '2027-01-04', ...range } } });
  const rows = [
    [400, 'GET', `/me/calendar/calendarView?${window}&$filter=subject eq 'x'`],
    [400, 'GET', `/me/calendar/calendarView?${window}&$select=lastModifiedDateTime`],
    [400, 'GET', '/me/calendar/calendarView'],
    [501, 'GET', `/me/calendars/${graph.mainCalendar()}/calendarView/delta?${window}`],
    [400, 'POST', '/me/events', { subject: 'X', ...DAY, farbe: 'rot' }],
    [400, 'POST', '/me/events', { subject: 'X', start: DAY.start }],
    [400, 'POST', '/me/events', { subject: 'X', start: { dateTime: '2027-01-04T09:00:00Z', timeZone: 'UTC' }, end: DAY.end }],
    [400, 'POST', '/me/events', { subject: 'X', start: { dateTime: '2027-01-04T09:00:00', timeZone: 'Europe/Vienna' }, end: DAY.end }],
    [400, 'POST', '/me/events', { subject: 'X', ...DAY, isAllDay: true }],
    [400, 'POST', '/me/events', recurrence({ type: 'weekly', interval: 1 })],
    [400, 'POST', '/me/events', recurrence({ type: 'weekly', interval: 1, daysOfWeek: ['monday'], dayOfMonth: 0 })],
    [400, 'POST', '/me/events', recurrence({ type: 'daily', interval: 1 }, { startDate: '2027-01-05' })],
    [400, 'POST', `/me/events/${e.id}/accept`, { comment: '' }],
    [400, 'PATCH', '/me/events/' + e.id, { transactionId: 'x' }],
    [400, 'GET', "/me/contacts?$filter=startswith(displayName,'O')"],
    [400, 'POST', '/me/contacts', { webseite: 'x' }],
    [400, 'GET', '/me/todo/lists/delta', null, {}],
    [400, 'GET', '/me/todo/lists', null, LASTING],
    [400, 'PATCH', `/me/todo/lists/${list}/tasks/${graph.addTask(list, { title: 'x' }).id}`, { body: { contentType: 'text', content: 'x' } }, {}],
    [400, 'POST', '/me/notes', { subject: 'ohne Text' }, {}],
    [400, 'GET', '/me/notes', null, LASTING],
    [406, 'GET', '/me/onenote/notebooks', null, {}],
    [501, 'POST', '/me/onenote/notebooks', { displayName: 'X' }, {}],
    [501, 'GET', '/me/onenote/resources', null, { accept: 'application/json' }],
  ];
  for (const [status, method, path, body, headers] of rows) assert.equal((await ask(method, path, body, headers))[0], status, method + ' ' + path);
  const none = start({ rights: [] });
  for (const path of ['/me/calendars', '/me/contacts', '/me/todo/lists', '/me/notes', '/me/onenote/notebooks']) assert.equal((await none.ask('GET', path, null, {}))[0], 403, path);
  assert.equal((await none.ask('GET', '/me/messages'))[0], 200);
});

// Typed in by hand, so that the program does not check itself: Berlin is one hour ahead in winter, two in summer.
test('Serien samt Ausnahmen, Absagen und Grenzen', async () => {
  const { graph, ask } = start();
  const make = async (pattern, range, first = '2027-03-26') => (await ask('POST', '/me/events', { subject: 'R', start: berlin(first + 'T09:00:00'), end: berlin(first + 'T10:00:00'), recurrence: { pattern, range: { startDate: first, ...range } } }))[1];
  const row = async (id, from, to) => (await ask('GET', `/me/calendar/calendarView?startDateTime=${from}T00:00:00Z&endDateTime=${to}T00:00:00Z&$top=100`, null, { prefer: 'IdType="ImmutableId"' }))[1].value.filter((e) => e.seriesMasterId === id);
  const starts = async (...x) => (await row(...x)).map((e) => e.start.dateTime.slice(0, 16));
  const daily = await make({ type: 'daily', interval: 1 }, { type: 'endDate', endDate: '2027-03-30' });
  assert.equal(daily.type, 'seriesMaster');
  assert.deepEqual(await starts(daily.id, '2027-03-01', '2027-05-01'), ['2027-03-26T08:00', '2027-03-27T08:00', '2027-03-28T07:00', '2027-03-29T07:00', '2027-03-30T07:00']);
  const last = await make({ type: 'relativeMonthly', interval: 1, daysOfWeek: ['friday'], index: 'last' }, { type: 'numbered', numberOfOccurrences: 3 });
  assert.deepEqual(await starts(last.id, '2027-03-01', '2027-12-01'), ['2027-03-26T08:00', '2027-04-30T07:00', '2027-05-28T07:00']);
  // Every second week, once counted from Monday and once from Sunday.
  const monday = await make({ type: 'weekly', interval: 2, daysOfWeek: ['friday', 'sunday'], firstDayOfWeek: 'monday' }, { type: 'numbered', numberOfOccurrences: 4 });
  const sunday = await make({ type: 'weekly', interval: 2, daysOfWeek: ['friday', 'sunday'] }, { type: 'numbered', numberOfOccurrences: 4 });
  assert.deepEqual((await starts(monday.id, '2027-03-01', '2027-06-01')).map((d) => d.slice(5, 10)), ['03-26', '03-28', '04-09', '04-11']);
  assert.deepEqual((await starts(sunday.id, '2027-03-01', '2027-06-01')).map((d) => d.slice(5, 10)), ['03-26', '04-04', '04-09', '04-18']);
  const day = daily.id + '.2027-03-28';
  assert.equal((await ask('PATCH', '/me/events/' + day, { start: berlin('2027-03-28T18:00:00'), end: berlin('2027-03-28T19:00:00') }))[1].type, 'exception');
  assert.equal((await ask('PATCH', '/me/events/' + day, { start: berlin('2027-03-29T18:00:00'), end: berlin('2027-03-29T19:00:00') }))[1].error.code, 'ErrorOccurrenceCrossingBoundary');
  assert.equal((await ask('DELETE', `/me/events/${daily.id}.2027-03-27`))[0], 204);
  assert.deepEqual((await row(daily.id, '2027-03-01', '2027-05-01')).map((e) => e.type), ['occurrence', 'exception', 'occurrence', 'occurrence']);
  const [, more] = await ask('GET', `/me/events/${daily.id}?$select=subject,cancelledOccurrences,exceptionOccurrences`);
  assert.deepEqual([more.cancelledOccurrences, more.exceptionOccurrences.length], [[`OID.${daily.id}.2027-03-27`], 1]);
  assert.equal(graph.mailed.length, 0);
});

test('Gezählt wird, was Microsoft an andere verschickt hätte', async () => {
  const { graph, ask } = start();
  const people = (...list) => list.map((address) => ({ type: 'required', emailAddress: { name: address, address } }));
  const [, e] = await ask('POST', '/me/events', { subject: 'Runde', ...DAY, attendees: people('ole@werft.example', 'mira@hafen.example') });
  await ask('PATCH', '/me/events/' + e.id, { reminderMinutesBeforeStart: 5 });
  await ask('PATCH', '/me/events/' + e.id, { attendees: people('ole@werft.example', 'ida@turm.example') });
  await ask('PATCH', '/me/events/' + e.id, { subject: 'Große Runde' });
  await ask('POST', `/me/events/${e.id}/dismissReminder`);
  await ask('DELETE', '/me/events/' + e.id);
  assert.deepEqual(graph.mailed.map((m) => [m.kind, m.to.join()]), [['invite', 'ole@werft.example'], ['invite', 'ida@turm.example'], ['update', 'ole@werft.example,ida@turm.example'], ['cancel', 'ole@werft.example,ida@turm.example']]);
});

test('Einladungen in der Post zeigen ihre Felder nur ohne Auswahl, und der Termin hängt daran', async () => {
  const { graph, ask } = start();
  const e = graph.addEvent({ subject: 'Werkstatt', ...DAY, isOrganizer: false, organizer: { name: 'Ole', address: 'ole@werft.example' }, location: { displayName: 'Halle' } });
  const m = graph.deliver({ subject: 'Werkstatt', meeting: { kind: 'eventMessageRequest', meetingMessageType: 'meetingRequest', event: e.id } });
  graph.deliver({ subject: 'Post' });
  const [, list] = await ask('GET', '/me/mailFolders/inbox/messages?$select=subject');
  assert.deepEqual(list.value.map((x) => x['@odata.type']).sort(), ['#microsoft.graph.eventMessageRequest', undefined]);
  assert.equal(list.value.some((x) => x.meetingMessageType), false);
  const [, whole] = await ask('GET', '/me/messages/' + m.key);
  assert.deepEqual([whole.meetingMessageType, whole.startDateTime.dateTime, whole.location.displayName], ['meetingRequest', '2027-01-04T09:00:00.0000000', 'Halle']);
  const [, more] = await ask('GET', `/me/messages/${m.key}?$expand=microsoft.graph.eventMessage/event`);
  assert.equal(more.event.id, e.id);
  assert.equal((await ask('GET', `/me/messages/${m.key}?$select=meetingMessageType`))[0], 400);
});
