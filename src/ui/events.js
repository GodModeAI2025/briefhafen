// Termine, Einladungen im Posteingang und Antworten verwenden dieselbe Fassung des Termins.
import { h, icon, button, field, dialog, ask, toast } from './dom.js';
import { input, areaText, pick, pair, check, checked, categories, editDialog, saveRecord, readTime, removed } from './forms.js';
import { lettersText } from './pending.js';
import { whenText } from './days.js';
import { keyOf } from '../core/model.js';
import { addDays, wall, localZone, windowsZone, ianaZone, WEEKDAYS, repeatFor, repeatText, movedRepeat } from '../core/times.js';
import { parseAddresses } from '../mail/outbox.js';

const repeats = [['', 'Keine'], ['daily', 'Täglich'], ['weekly', 'Wöchentlich'], ['absoluteMonthly', 'Monatlich am selben Tag'], ['relativeMonthly', 'Monatlich am Wochentag'], ['absoluteYearly', 'Jährlich am selben Tag'], ['relativeYearly', 'Jährlich am Wochentag']];
const when = (ms, zone) => wall(ms, zone).slice(0, 16);
const home = (app, event) => app.model.get('calendars', keyOf(event.account, event.calendar));
const live = (app, e) => e && app.isOn(app.account(e), 'calendar') && home(app, e)?.write && !['running', 'lost', 'ask'].includes(e.pending?.state);
const mine = (e) => e.mine || e.local;
const inviting = (to) => to.people.length || !to.sure;

function recurrence(old, day) {
  const pattern = old?.pattern;
  const type = pick(repeats, pattern?.type || '');
  const every = input(pattern?.interval || 1, 'number', { min: 1, max: 999 });
  const ends = pick([['noEnd', 'Ohne Ende'], ['endDate', 'Am Datum'], ['numbered', 'Nach Anzahl']], old?.range.type);
  const end = input(old?.range.endDate || addDays(day, 90), 'date');
  const times = input(old?.range.numberOfOccurrences || 10, 'number', { min: 1 });
  const days = WEEKDAYS.map((d, i) => check(['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'][i], pattern?.daysOfWeek?.includes(d)));
  const week = h('fieldset', { class: 'inline-actions' }, h('legend', {}, 'Wochentage'), days);
  const last = field('Letzter Tag', end);
  const number = field('Anzahl der Termine', times);
  const caption = h('p', { class: 'soft' });
  const more = h('div', { class: 'editor-fields' }, week, pair(field('Abstand', every, 'In Tagen, Wochen, Monaten oder Jahren'), field('Ende der Serie', ends), last, number), caption);
  let custom = false;
  week.oninput = () => (custom = true);
  function read(first) {
    if (!type.value) return null;
    const r = pattern?.type === type.value
      ? old.range.startDate === first ? structuredClone(old) : movedRepeat(old, old.range.startDate, first)
      : repeatFor(type.value, first);
    r.pattern.interval = Number(every.value);
    if (type.value === 'weekly') {
      if (!custom) days.forEach((v, i) => (v.querySelector('input').checked = r.pattern.daysOfWeek.includes(WEEKDAYS[i])));
      r.pattern.daysOfWeek = WEEKDAYS.filter((_, i) => checked(days[i]));
    }
    r.range = { type: ends.value, startDate: first, ...(ends.value === 'endDate' && { endDate: end.value }), ...(ends.value === 'numbered' && { numberOfOccurrences: Number(times.value) }) };
    if (r.range.numberOfOccurrences !== undefined && !Number.isInteger(r.range.numberOfOccurrences)) throw Error('Die Anzahl muss eine ganze Zahl sein.');
    caption.textContent = repeatText(r);
    return r;
  }
  function update() {
    more.hidden = !type.value;
    week.hidden = type.value !== 'weekly';
    last.hidden = ends.value !== 'endDate';
    number.hidden = ends.value !== 'numbered';
  }
  type.oninput = ends.oninput = update;
  update();
  return { element: h('div', {}, field('Wiederholung', type), more), read };
}

async function choose(app, event) {
  if (!event.master) return event;
  const answer = await dialog({
    title: 'Wiederkehrender Termin',
    body: [h('p', {}, event.title), h('p', { class: 'soft' }, whenText(event))],
    buttons: [{ label: 'Abbrechen', value: 0 }, { label: 'Ganze Serie', value: 'all' }, { label: 'Nur dieser Termin', main: true, value: 'one' }],
  });
  if (answer !== 'all') return answer && event;
  const master = await app.engine(event.account).areas.calendar.series(event);
  if (!master?.repeat) throw Error('Die Serie ist noch nicht geladen. Verbinde das Postfach und versuche es erneut.');
  return master;
}

const warning = (to, app, account) => inviting(to) && [
  lettersText(to),
  !app.trial && h('small', {}, !navigator.onLine || !app.linked({ key: account }) ? 'Die Nachricht wartet, bis das Postfach verbunden ist.' : 'Nach dem Abgleich lässt sich das nicht zurückholen.'),
].filter(Boolean);
const name = (app, c) => c.name + ' · ' + app.account(c).address;

async function editor(app, { event, slot, mail, contact, imported } = {}) {
  const current = event && await choose(app, event);
  if (event && !current) return;
  const record = current || null;
  const existing = !!record;
  const owner = !existing || mine(record);
  const series = record?.type === 'master';
  const save = saveRecord(app, 'calendar', record);
  const candidates = app.model.all('calendars').filter((c) => c.write && app.isOn(app.account(c), 'calendar') && (!existing || c.key === home(app, record)?.key));
  if (!candidates.length) throw Error('Es ist noch kein beschreibbarer Kalender geladen.');
  const wanted = slot?.calendar || candidates.find((c) => c.account === (mail || contact)?.account && c.main)?.key;
  const calendar = pick(candidates.map((c) => [c.key, name(app, c)]), wanted);
  calendar.disabled = existing;
  const chosen = () => candidates.find((c) => c.key === calendar.value);
  const initial = record || imported || slot;
  const start = initial?.start ?? Math.ceil((Date.now() + 1) / 18e5) * 18e5;
  const sameDay = initial?.allDay ?? false;
  const z = ianaZone(record?.zone) || localZone();
  const zones = [...new Set([z, localZone(), 'UTC', ...(Intl.supportedValuesOf?.('timeZone') || [])])];
  const zone = pick(zones.map((v) => [v, v.replaceAll('_', ' ')]), z);
  const title = input(initial?.title || mail?.subject || '', 'text', { placeholder: 'Worum geht es?' });
  const place = input(initial?.place);
  const allDay = check('Ganztägig', sameDay);
  const from = input(sameDay ? initial.first : when(start, z), sameDay ? 'date' : 'datetime-local');
  const to = input(sameDay ? initial.last : when(initial?.end ?? start + 36e5, z), from.type);
  const recur = !record?.master && recurrence(record?.repeat, from.value.slice(0, 10));
  const show = pick([['busy', 'Beschäftigt'], ['free', 'Frei'], ['tentative', 'Mit Vorbehalt'], ['oof', 'Abwesend'], ['workingElsewhere', 'Anderer Arbeitsort'], ['unknown', 'Unbekannt']], record?.show || (sameDay ? 'free' : 'busy'));
  const r = existing ? record.remind : sameDay ? null : 15;
  const offsets = new Map([['', 'Keine'], ['0', 'Zum Beginn'], ['5', '5 Minuten vorher'], ['10', '10 Minuten vorher'], ['15', '15 Minuten vorher'], ['30', '30 Minuten vorher'], ['60', '1 Stunde vorher'], ['120', '2 Stunden vorher'], ['1440', '1 Tag vorher'], ['10080', '1 Woche vorher']]);
  if (r != null && !offsets.has(String(r))) offsets.set(String(r), r + ' Minuten vorher');
  const remind = pick([...offsets], String(r ?? ''));
  const online = check('Onlinebesprechung', record?.online);
  online.querySelector('input').disabled = !!record?.online;
  const secret = check('Privater Termin', initial?.private);
  const request = check('Um Antwort bitten', record?.ask ?? true);
  const important = pick([['normal', 'Normal'], ['high', 'Hoch'], ['low', 'Niedrig']], record?.importance);
  const savedPeople = record?.people || (contact ? [contact] : []);
  const names = ['required', 'optional', 'resource'];
  const list = h('datalist', { id: 'guest-options' });
  const invites = names.map((kind) => input(savedPeople.filter((p) => (p.kind || 'required') === kind).map((p) => p.address).join('; '), 'text', { list: list.id, inputmode: 'email', autocapitalize: 'none' }));
  const addresses = () => {
    if (existing && invites.every((c) => c.value === c.defaultValue)) return savedPeople;
    const used = new Set();
    return invites.flatMap((c, i) => parseAddresses(c.value).map((p) => {
      const match = savedPeople.find((v) => v.address.toLowerCase() === p.address.toLowerCase());
      if (used.has(p.address.toLowerCase())) throw Error('Eine Adresse steht mehrfach in der Einladung.');
      used.add(p.address.toLowerCase());
      return { ...p, name: p.name || match?.name || '', kind: names[i] };
    }));
  };
  const cats = categories(record || {});
  const body = areaText(initial?.text ?? mail?.preview ?? '', 5);
  let styled = false;
  const hint = h('small', {});
  if (existing && record.text === undefined && owner && !record.online) {
    body.disabled = true;
    hint.textContent = 'Der Text wird geladen.';
    app.engine(record.account).areas.calendar.text(record).then((t) => {
      if (t.version && t.version !== record.version) throw Error();
      body.defaultValue = body.value = t.text || '';
      styled = t.styled;
      hint.textContent = styled ? 'Änderst du den Text, geht seine Gestaltung verloren.' : '';
      body.disabled = false;
    }).catch(() => (hint.textContent = 'Der aktuelle Text ist nicht geladen. Er bleibt unverändert.'));
  }
  function time() {
    if (!from.value || !to.value) throw Error('Gib Anfang und Ende an.');
    const tz = zone.value === z && record?.zone ? record.zone : windowsZone(zone.value);
    if (checked(allDay)) {
      if (to.value < from.value) throw Error('Der letzte Tag liegt vor dem ersten.');
      return { allDay: true, first: from.value, last: to.value, zone: tz };
    }
    const a = readTime(from.value, zone.value, initial?.start);
    const b = readTime(to.value, zone.value, initial?.end);
    if (b < a) throw Error('Das Ende liegt vor dem Anfang.');
    return { allDay: false, start: a, end: b, zone: tz };
  }
  function data() {
    const quiet = { show: show.value, remind: remind.value ? Number(remind.value) : null, categories: cats.read(), private: checked(secret) };
    if (!owner) return quiet;
    const out = { ...quiet, title: title.value.trim(), place: place.value.trim(), people: addresses(), ask: checked(request), importance: important.value, ...time() };
    if (!existing) Object.assign(out, { calendar: chosen().id, mine: true, type: 'single' });
    if (chosen().meet) out.online = checked(online);
    if (recur) out.repeat = recur.read(from.value.slice(0, 10));
    if (!record?.online && !body.disabled && (!existing || body.value !== body.defaultValue)) out.text = body.value;
    return out;
  }
  const note = h('div', { class: 'send-note', 'aria-live': 'polite', tabindex: 0 });
  const times = h('div', { class: 'free-busy', 'aria-live': 'polite' });
  const checkTimes = button('Frei/Gebucht prüfen', 'clock', findTime);
  let enquiry = 0;
  function invalidate() {
    enquiry++;
    checkTimes.disabled = false;
    times.replaceChildren();
  }
  for (const control of [calendar, allDay, from, to, zone, ...invites]) control.addEventListener('input', invalidate);
  async function findTime() {
    const requestId = ++enquiry;
    checkTimes.disabled = true;
    times.textContent = 'Kalender werden abgefragt …';
    try {
      const box = app.account(chosen());
      if (!app.linked(box) || !app.isOn(box, 'calendar')) throw Error('Verbinde zuerst das Postfach mit Kalenderzugriff.');
      const interval = time();
      if (interval.allDay) throw Error('Wähle für diese Prüfung einen Termin mit Uhrzeit.');
      const { start, end } = interval;
      const { rows, slots } = await app.engine(box.key).areas.calendar.schedule({ start, end, zone: zone.value, people: addresses() });
      if (requestId !== enquiry || !times.isConnected) return;
      const move = (at) => {
        first = from.value = when(at, zone.value);
        to.value = when(at + end - start, zone.value);
        from.dispatchEvent(new Event('input', { bubbles: true }));
        from.focus();
      };
      times.replaceChildren(
        h('strong', {}, rows.every((r) => r.status === 'Frei') ? 'Alle sind frei' : 'Belegung im gewählten Zeitraum'),
        ...rows.map((r) => h('div', {}, h('span', {}, r.address), h('b', {}, r.status))),
        slots.length ? h('small', {}, 'Freie Zeiten am selben Tag übernehmen') : h('small', {}, 'Kein weiterer gemeinsamer Zeitraum in den nächsten acht Stunden gefunden.'),
        h('div', { class: 'inline-actions' }, slots.map((t) => button(when(t, zone.value).slice(11) + ' Uhr', null, () => move(t)))),
        h('small', {}, 'Es zählt der Hauptkalender einschließlich vorhandener Termine. Der erste Termin einer Serie wird geprüft. Ein anderer Arbeitsort gilt als frei.'));
    } catch (e) {
      if (requestId === enquiry) times.textContent = e.message;
    } finally {
      if (requestId === enquiry) {
        checkTimes.disabled = false;
        if (times.isConnected) times.scrollIntoView({ block: 'nearest' });
      }
    }
  }
  const readLetters = (x) => app.changes.letters('calendar', existing ? 'patch' : 'create', x, record || { account: chosen().account });
  function preview() {
    try {
      const x = data();
      note.replaceChildren(...(warning(readLetters(x), app, chosen().account) || []));
    } catch (e) {
      note.replaceChildren(e.message);
    }
  }
  const updateCalendar = () => {
    online.hidden = !chosen().meet;
    if (online.hidden) online.querySelector('input').checked = false;
    const people = app.isOn(app.account(chosen()), 'contacts') ? app.shown('contacts').filter((c) => c.account === chosen().account) : [];
    list.replaceChildren(...people.flatMap((c) => (c.emails || []).map((p) => h('option', { value: p.address }, c.name))));
  };
  calendar.oninput = updateCalendar;
  updateCalendar();
  let first = from.value;
  from.oninput = () => {
    if (!from.value) return;
    if (to.value && first && from.value.slice(0, 10) !== first.slice(0, 10) && to.value.slice(0, 10) === first.slice(0, 10)) to.value = from.value.slice(0, 10) + to.value.slice(10);
    first = from.value;
  };
  allDay.oninput = () => {
    const whole = checked(allDay);
    for (const [control, clock] of [[from, 'T09:00'], [to, 'T10:00']]) {
      const day = control.value.slice(0, 10);
      control.type = whole ? 'date' : 'datetime-local';
      control.value = day + (whole ? '' : clock);
    }
    first = from.value;
    if (!existing) show.value = whole ? 'free' : 'busy';
  };
  const contents = h('div', { class: 'editor-fields', oninput: preview },
    imported && h('p', {}, 'Prüfe Kalender, Uhrzeit und Beschreibung. Speichern legt eine Kopie an. Gäste, Anhänge und Erinnerungen aus der Datei bleiben draußen. Niemand erhält eine Antwort.'),
    owner ? field('Titel', title) : h('p', {}, h('strong', {}, record.title), h('br'), whenText(record), h('br'), 'Du kannst deine eigene Anzeige und Erinnerung ändern.'),
    owner && pair(field('Kalender', calendar), field('Zeitzone', zone)),
    owner && allDay,
    owner && pair(field('Beginn', from), field('Ende', to, 'Ganztägig einschließlich des letzten Tages')),
    owner && field('Ort', place),
    owner && field('Teilnehmende', invites[0], 'E-Mail-Adressen mit Semikolon trennen'),
    owner && list,
    owner && h('details', { open: invites.slice(1).some((c) => c.value) }, h('summary', {}, 'Optionale Gäste und Räume'), pair(field('Optional', invites[1]), field('Raum oder Gerät', invites[2]))),
    owner && h('div', { class: 'due-item' }, h('div', { class: 'inline-actions' }, checkTimes),
      h('small', {}, app.trial ? 'Beispieldaten. Gäste und Räume sind täglich von 10 bis 10:30 Uhr Berliner Zeit belegt.' : 'Bei Arbeits- und Schulkonten fragt der Knopf die Zeiten aller Adressen einschließlich Räumen bei Microsoft ab. Er verschickt keine Einladung.'),
      times),
    owner && h('div', { class: 'inline-actions' }, online, request),
    owner && !record?.online && field('Beschreibung', body, hint),
    owner && record?.online && h('p', { class: 'soft' }, 'Der Text bleibt unverändert, damit der Link zur Besprechung erhalten bleibt.'),
    owner && recur?.element,
    series && h('p', { class: 'soft' }, 'Eine Änderung an Uhrzeit oder Wiederholung kann Ausnahmen dieser Serie zurücksetzen.'),
    pair(field('Anzeigen als', show), field('Erinnerung', remind)),
    pair(cats.field, owner && field('Wichtigkeit', important)), secret);
  preview();
  const key = await editDialog({
    title: series ? 'Serie bearbeiten' : existing ? 'Termin bearbeiten' : imported ? 'Termin aus ICS' : 'Neuer Termin', body: contents, note, focus: owner ? title : remind,
    run: async () => {
      const c = chosen();
      if (!app.model.get('calendars', c.key)?.write) throw Error('Dieser Kalender ist nicht mehr beschreibbar.');
      const x = data();
      if (owner && !x.title) throw Error('Gib dem Termin einen Namen.');
      if (owner && 'text' in x && styled && !(await ask('Nur Text behalten?', 'Die Gestaltung geht verloren.', 'Text übernehmen'))) return false;
      const to = readLetters(x);
      if (inviting(to) && !(await dialog({
        title: existing ? 'Änderung bestätigen' : 'Einladung senden?',
        body: [h('p', {}, x.title || record.title), ...warning(to, app, c.account)],
        buttons: [{ label: 'Zurück', value: 0 }, { label: to.people.length ? 'Speichern und senden' : 'Speichern', value: true }],
      }))) return false;
      return save(c.account, x, { series });
    },
  });
  if (key) app.showItem('calendar', key);
}

async function cancel(app, event) {
  const e = await choose(app, event);
  if (!e) return;
  const series = e.type === 'master';
  const to = e.local ? { people: [], sure: true } : app.changes.letters('calendar', 'delete', {}, e);
  const comment = areaText('', 3);
  const what = series ? 'Serie' : 'Termin';
  const callOff = to.people.length > 0;
  const action = callOff ? 'Absagen und senden' : 'Löschen';
  const answer = await editDialog({
    title: what + (callOff ? ' absagen?' : ' löschen?'), action, danger: true, wide: false,
    body: [h('p', {}, h('b', {}, e.title), h('br'), whenText(e)), callOff && field('Nachricht zur Absage', comment), warning(to, app, e.account)],
    run: async () => ({ key: await app.changes.remove('calendar', e, { series, comment: comment.value.trim() }) }),
  });
  if (answer) removed(app, answer.key, what);
}

async function answer(app, event) {
  const e = await choose(app, event);
  if (!e || !live(app, e) || e.cancelled || mine(e)) return;
  const response = pick([['accepted', 'Zusagen'], ['tentative', 'Mit Vorbehalt'], ['declined', 'Ablehnen']], e.answer);
  const send = check('Antwort senden', e.ask !== false && !!e.organizer?.address);
  const comment = areaText('', 3);
  const note = h('div', { class: 'send-note', 'aria-live': 'polite', tabindex: 0 });
  function update() {
    comment.disabled = !checked(send);
    const to = app.changes.letters('calendar', 'answer', { send: checked(send) }, e);
    note.replaceChildren(...(warning(to, app, e.account) || ['Es geht keine Nachricht hinaus.']));
  }
  update();
  send.oninput = update;
  if (!e.organizer?.address) send.querySelector('input').disabled = true;
  const series = e.type === 'master';
  const result = await editDialog({
    title: series ? 'Auf die ganze Serie antworten' : 'Auf die Einladung antworten', action: 'Antwort bestätigen', wide: false, note,
    body: [h('p', {}, h('b', {}, e.title), h('br'), whenText(e), h('br'), e.place), field('Deine Antwort', response), send, field('Kommentar', comment)],
    run: async () => {
      if (!live(app, e)) throw Error('Der Kalender ist nicht mehr verfügbar.');
      return app.changes.answer(e, response.value, { series, send: checked(send), comment: checked(send) ? comment.value.trim() : '' });
    },
  });
  if (result) toast('Antwort vorgemerkt.', { label: 'Zurücknehmen', run: () => app.attempt(async () => { if (!await app.changes.back(result)) toast('Schon übermittelt.'); }) });
}

export function inviteCard(app, message, invite) {
  const what = { request: 'Einladung', cancelled: 'Termin abgesagt', accepted: 'Zugesagt', tentative: 'Mit Vorbehalt', declined: 'Abgelehnt' }[invite.says] || 'Besprechung';
  const load = async (reply) => {
    const a = app.account(message);
    if (!app.isOn(a, 'calendar')) await app.turn(a, 'calendar', true);
    if (!app.isOn(app.account(message), 'calendar')) return;
    const e = await app.engine(a.key).areas.calendar.ofMail(message.id);
    if (!e || e.cancelled) throw Error('Der Termin ist abgesagt oder nicht mehr im Kalender.');
    if (reply && live(app, e) && !mine(e)) return answer(app, e);
    app.showItem('calendar', e.key);
  };
  return h('section', { class: 'invitation', 'aria-label': what },
    h('strong', {}, icon('calendar-days'), what),
    invite.start && invite.end && h('p', {}, whenText(invite)), invite.place && h('p', {}, invite.place),
    invite.repeat && h('p', {}, invite.repeat),
    invite.outdated && h('p', {}, 'Diese Einladung ist veraltet. Im Kalender steht der aktuelle Termin.'),
    invite.delegated && h('p', {}, 'Diese Einladung wurde weitergeleitet.'),
    invite.says !== 'cancelled' && h('div', { class: 'inline-actions' },
      !app.isOn(app.account(message), 'calendar') ? button('Kalender einschalten', 'calendar-days', () => app.attempt(() => load(false))) : [
        button('Im Kalender ansehen', 'calendar-days', () => app.attempt(() => load(false))),
        invite.says === 'request' && !invite.outdated && !invite.delegated && button('Einladung beantworten', 'reply', () => app.attempt(() => load(true)), { class: 'main' }),
      ]));
}

export function registerEvents(app) {
  const active = (e) => live(app, e) && !e.cancelled;
  const available = () => app.model.all('calendars').some((c) => c.write && app.isOn(app.account(c), 'calendar'));
  app.register({
    newEvent: { area: 'calendar', label: 'Neuer Termin', icon: 'plus', key: 'n', when: available, run: ({ slot, contact, imported }) => editor(app, { slot, contact, imported }) },
    editEvent: { area: 'calendar', label: 'Termin bearbeiten', icon: 'pen-line', key: 'b', when: ({ event }) => active(event), run: ({ event }) => editor(app, { event }) },
    deleteEvent: { area: 'calendar', label: 'Termin löschen', icon: 'trash-2', key: 'Delete', when: ({ event }) => live(app, event), run: ({ event }) => cancel(app, event) },
    answerEvent: { area: 'calendar', label: 'Einladung beantworten', icon: 'reply', key: 'r', when: ({ event }) => active(event) && !mine(event) && !!event.organizer?.address, run: ({ event }) => answer(app, event) },
    mailEvent: { label: 'Termin aus Nachricht', icon: 'calendar-days', when: ({ message }) => !!message && !message.draft && available(), run: ({ message }) => editor(app, { mail: message }) },
  });
}
