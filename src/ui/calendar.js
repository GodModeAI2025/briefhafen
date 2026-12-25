// The calendar: day, week, month and list, and beside them the event somebody opened. Where things stand and how times are said is worked out in days.js.
import { h, icon, button, iconButton } from './dom.js';
import { nameOfPerson } from './list.js';
import { foreign, plain } from './reader.js';
import { pendingBox } from './pending.js';
import { FULL, agenda, bars, clockText, dayColumn, dayText, daysText, halfHour, hoursText, isWeekend, longDay, monthRow, monthText, rowDay, shortWeekday, span, tints, trim, wallOf, whenText, zoneText } from './days.js';
import { keyOf } from '../core/model.js';
import { addDays, addMonths, dayOf, dayStart, ianaZone, instant, localZone, monthDays, monthOf, repeatText, wall, week, weekNumber } from '../core/times.js';
import { safeLink } from '../mail/check.js';
import { importButton, exportButton } from './transfer.js';

const MODES = { day: ['Tag', 't'], week: ['Woche', 'w'], month: ['Monat', 'm'], list: ['Liste', 'l'] };
const STRETCH = 28; // days the list shows at first, and as many more each time
const HITS = 300;
const NARROWEST = 2.75; // rem, the least an event beside others gets
const SHOWS = { free: 'frei', tentative: 'mit Vorbehalt', busy: 'beschäftigt', oof: 'abwesend', workingElsewhere: 'an einem anderen Ort tätig' };
const ANSWERS = { organizer: 'lädt ein', accepted: 'kommt', tentative: 'kommt vielleicht', declined: 'kommt nicht', '': 'keine Antwort' };
const MINE = { accepted: 'Du hast zugesagt.', tentative: 'Du hast mit Vorbehalt zugesagt.', declined: 'Du hast abgelehnt.', '': 'Du hast noch nicht geantwortet.' };
// The commands above an open event, as far as somebody has registered them.
const EVENT_BAR = ['answerEvent', 'editEvent', 'deleteEvent'];

const titled = (e) => e.title || 'Ohne Titel';
const before = (minutes) =>
  minutes === 0 ? 'zu Beginn' : minutes % 10080 === 0 ? (minutes === 10080 ? 'eine Woche' : minutes / 10080 + ' Wochen') + ' vorher' : minutes % 1440 === 0 ? (minutes === 1440 ? 'einen Tag' : minutes / 1440 + ' Tage') + ' vorher' : minutes % 60 === 0 ? (minutes === 60 ? 'eine Stunde' : minutes / 60 + ' Stunden') + ' vorher' : minutes + ' Minuten vorher';
const persons = (list) => list.map((p) => nameOfPerson(p)).join(', ');
// What two versions of an event are compared by, in words.
export const EVENT_LINES = [
  ['Titel', titled],
  ['Zeit', (e) => whenText(e)],
  ['Wiederholung', (e) => (e.repeat ? repeatText(e.repeat) : '')],
  ['Ort', (e) => e.place],
  ['Eingeladen', (e) => persons(e.people || [])],
  ['Text', (e) => e.text || ''],
  ['Erinnerung', (e) => (e.remind === null || e.remind === undefined ? '' : before(e.remind))],
  ['Anzeige', (e) => SHOWS[e.show] || ''],
  ['Privat', (e) => (e.private ? 'ja' : 'nein')],
  ['Kategorien', (e) => (e.categories || []).join(', ')],
];

export function createCalendarView(app) {
  const today = () => dayOf(Date.now());
  // minute, key: where the cursor stands within the day. whole: above the hours.
  const start = () => ({ mode: app.narrow.matches ? 'list' : 'week', day: today(), from: today(), length: STRETCH, at: { whole: false, minute: halfHour((Date.now() - dayStart(today())) / 60000), key: '' }, open: '', query: '' });
  let s = start();

  // ---- the frame ----
  const field = h('input', { type: 'search', placeholder: 'Termine suchen', 'aria-label': 'Termine suchen', autocomplete: 'off', spellcheck: 'false' });
  const title = h('h2');
  const info = h('p', { class: 'info' });
  const modes = h('div', { class: 'modes', role: 'group', 'aria-label': 'Ansicht' }, Object.entries(MODES).map(([k, [label, key]]) => h('button', { type: 'button', dataset: { mode: k }, title: `${label} (${key.toUpperCase()})`, onclick: (e) => (show(k), e.detail && aim()) }, label)));
  const head = h('header', { class: 'cal-head' },
    iconButton('Kalender auswählen', 'menu', () => app.go('folders'), { class: 'open-side' }),
    h('div', { class: 'cal-title', 'aria-live': 'polite' }, title, info),
    h('div', { class: 'cal-turn' },
      iconButton('Zurück', 'chevron-left', () => turn(-1), { title: 'Zurück (Bild auf)' }),
      button('Heute', null, () => jump(today()), { title: 'Heute (H)' }),
      iconButton('Vor', 'chevron-right', () => turn(1), { title: 'Vor (Bild ab)' })),
    modes, iconButton('Neuer Termin', 'plus', () => app.run('newEvent'), { class: 'write-here' }),
    h('div', { class: 'search' }, icon('search'), field, h('kbd', { 'aria-hidden': 'true' }, '/')));
  const lacking = h('div', { class: 'cal-lacking', role: 'status' });
  const body = h('div', { class: 'scroller cal-body' });
  const main = h('div', { class: 'cal-main' }, head, lacking, body);
  const tools = h('div', { class: 'bar-main' });
  const sheet = h('div', { class: 'sheet', tabindex: '0', role: 'region', 'aria-label': 'Termin' });
  const event = h('div', { class: 'cal-event', hidden: true },
    h('div', { class: 'bar', role: 'toolbar', 'aria-label': 'Termin' }, iconButton('Zurück zum Kalender', 'arrow-left', () => app.back(), { class: 'back' }), tools, iconButton('Termin schließen', 'x', () => close(), { class: 'shut' })),
    sheet);
  const element = h('section', { id: 'calendar', 'aria-label': 'Kalender', hidden: true }, main, event);
  const side = h('div', { class: 'tree calendars', hidden: true });
  const slot = h('div', { class: 'slot', role: 'gridcell' });
  new ResizeObserver(() => app.here === 'calendar' && app.paint()).observe(body);

  // ---- what there is to show ----
  let known = { version: -1, events: [] };
  const worked = new Map(); // what was worked out from these events
  const memo = (key, f) => (worked.has(key) || worked.set(key, f()), worked.get(key));
  function read() {
    const { model } = app;
    if (known.version === model.version && known.model === model) return known;
    const homes = app.online().filter((a) => app.isOn(a, 'calendar'));
    const calendars = homes.flatMap((a) => model.all('calendars').filter((c) => c.account === a.key).sort((x, y) => y.main - x.main || x.name.localeCompare(y.name, 'de')));
    const tint = tints(calendars);
    const by = new Map(calendars.map((c) => [keyOf(c.account, c.id), { ...c, tint: tint.get(c.key) }]));
    let events = app.shown('calendar').filter((e) => e.type !== 'master' && by.get(keyOf(e.account, e.calendar))?.hidden === false);
    // Most of what is stored has nothing to do with the calendar. Then everything stays that was worked out and drawn.
    const old = known.events;
    const same = events.length === old.length && events.every((e, i) => e === old[i] || (e.pending && JSON.stringify(e) === JSON.stringify(old[i])));
    if (same) events = old;
    else worked.clear();
    known = { version: model.version, model, homes, calendars, by, events };
    return known;
  }
  const calendarOf = (e) => read().by.get(keyOf(e.account, e.calendar));
  const one = (key) => {
    const e = key && app.one('calendar', key);
    return e && app.isOn(app.account(e), 'calendar') ? e : null;
  };
  const days = () => (s.mode === 'day' ? [s.day] : s.mode === 'week' ? week(s.day) : s.mode === 'month' ? monthDays(monthOf(s.day)) : Array.from({ length: s.length }, (_, i) => addDays(s.from, i)));
  const engine = (a) => app.engine(a.key);
  const covered = (a, from, to) => engine(a).areas.calendar.covered(from, to);
  // Why days are missing. Nobody says that nothing is on before they were read.
  function reason(a) {
    const { areas, error } = engine(a);
    const e = areas.errors.get('calendar') || (['offline', 'login', 'busy'].includes(error?.kind) ? error : null);
    if (!app.linked(a) || e?.kind === 'login') return ['Nicht geladen, weil das Postfach nicht verbunden ist.', true];
    if (e?.kind === 'offline') return ['Ohne Netz nicht geladen.'];
    return [e ? 'Noch nicht geladen. ' + e.message : 'Wird geladen.'];
  }
  // The sync is told what is on screen, but not every week somebody only leafs through.
  let wanted = '';
  let timer = 0;
  function look() {
    const list = days();
    const view = { from: list[0], to: addDays(list.at(-1), 1) };
    if (wanted === view.from + view.to) return;
    wanted = view.from + view.to;
    clearTimeout(timer);
    timer = setTimeout(() => {
      app.view = { calendar: view };
      app.sync(true);
    }, 250);
  }
  function leave() {
    clearTimeout(timer);
    wanted = '';
    app.view = {};
  }

  // ---- one event in words and signs ----
  // Nothing is told by a colour alone: every state has a sign to see and a word to hear.
  function signs(e) {
    const p = e.pending;
    const own = app.account(e)?.address.toLowerCase();
    const asked = !e.mine && !e.answer && (e.people || []).some((x) => x.address.toLowerCase() === own);
    return [
      p && (['ask', 'stopped'].includes(p.state) ? ['triangle-alert', p.state === 'ask' ? 'du musst entscheiden' : 'von Microsoft abgelehnt'] : ['clock-arrow-up', 'wartet noch']),
      e.cancelled && ['ban', 'abgesagt'],
      !e.cancelled && e.answer === 'declined' && ['circle-x', 'von dir abgelehnt'],
      !e.cancelled && asked && ['circle-help', 'noch nicht beantwortet'],
      !e.cancelled && !asked && (e.answer === 'tentative' || e.show === 'tentative') && ['circle-help', 'mit Vorbehalt'],
      e.private && ['lock', 'privat'],
    ].filter(Boolean);
  }
  const kindOf = (e) => (e.cancelled || e.answer === 'declined' ? ' void' : e.show === 'tentative' || e.answer === 'tentative' ? ' maybe' : '') + (e.pending ? ' waits' : '');
  // said: day, time and title, in the order they stand on screen. Whoever controls the page by voice says what they see.
  const say = (e, said = [whenText(e, localZone(), dayText), titled(e), e.place]) => [...said, ...signs(e).map(([, word]) => word), read().calendars.length > 1 && 'Kalender ' + calendarOf(e).name].filter(Boolean).join(', ');
  const small = (e) => h('span', { class: 'event-signs' }, signs(e).map(([name]) => icon(name)));
  const face = (e, more, said) => ({ dataset: { key: e.key }, tabindex: '-1', title: `${titled(e)}\n${hoursText(e)}`, 'aria-label': say(e, said), ...more });
  const brief = (e) => hoursText(e).replace(/ Uhr$/, '');

  // ---- day and week ----
  const columns = (day) => memo('day' + day + most, () => dayColumn(known.events, day, { most }));
  // The rows above the hours of these days, and how many of them there are to see.
  const above = (list) => memo('above' + list[0] + list.length, () => {
    const all = bars(known.events, list);
    const limit = list.length > 1 ? 4 : 8;
    return { ...trim(all, list, limit), lanes: Math.min(limit, Math.max(1, ...all.map((x) => x.lane + 1))) };
  });
  let most = 3;
  function hours(list, unknown) {
    const { shown, more, lanes } = above(list);
    const at = (x) => `top:calc(var(--hour)*${x.top / 60});height:calc(var(--hour)*${(x.bottom - x.top) / 60} - 2px);left:calc(100%*${x.column / x.columns});width:calc(100%*${(x.wide || 1) / x.columns} - 3px);`;
    body.style.setProperty('--lanes', lanes);
    return h('div', { class: 'hours', role: 'grid', 'aria-label': list.length > 1 ? `Woche ${weekNumber(list[0])}, ${daysText(list[0], list.at(-1))}` : longDay(list[0]), style: '--days:' + list.length },
      h('div', { class: 'clock', 'aria-hidden': 'true' }, h('div', { class: 'day-top' }), h('div', { class: 'day-hours' }, Array.from({ length: 23 }, (_, i) => h('span', { style: `top:calc(var(--hour)*${i + 1})` }, String(i + 1).padStart(2, '0') + ':00')))),
      list.map((day, i) => {
        const { items, more: beside, gap, twice } = columns(day);
        const strip = (range, name, text) => range && h('div', { class: name, style: `top:calc(var(--hour)*${range[0] / 60});height:calc(var(--hour)*${(range[1] - range[0]) / 60})` }, h('span', {}, text));
        return h('div', { class: 'day' + (day === today() ? ' today' : '') + (isWeekend(day) ? ' weekend' : '') + (unknown[i] ? ' unknown' : ''), role: 'row', dataset: { day } },
          h('div', { class: 'day-top', style: '--i:' + i },
            h('div', { class: 'day-name', role: 'rowheader', 'aria-label': longDay(day) + (day === today() ? ', heute' : '') + (unknown[i] ? ', nicht geladen' : '') },
              h('button', { type: 'button', tabindex: '-1', dataset: { go: day }, title: longDay(day) + ' öffnen' }, h('span', {}, shortWeekday(day)), h('b', {}, Number(day.slice(8))))),
            h('div', { class: 'whole' },
              shown.filter((x) => x.from === i).map((x) => h('div', face(x.event, { class: 'event' + kindOf(x.event) + (x.before ? ' from-before' : '') + (x.after ? ' goes-on' : ''), role: 'gridcell', style: `--tint:${calendarOf(x.event).tint};--lane:${x.lane};--span:${x.to - x.from + 1}` }), small(x.event), h('b', {}, titled(x.event)))),
              more[i] > 0 && h('div', { class: 'more-events', role: 'gridcell', tabindex: '-1', style: `--lane:${lanes - 1}`, dataset: { key: '+', go: day }, 'aria-label': `${dayText(day)}, ${more[i]} weitere ganztägige Termine` }, `+${more[i]}`))),
          h('div', { class: 'day-hours' },
            strip(gap, 'gap', 'Uhr springt vor'),
            strip(twice, 'twice', 'Stunde kommt zweimal'),
            items.map((x) => h('div', face(x.event, { class: 'event' + kindOf(x.event) + (x.bottom - x.top < 45 ? ' low' : (x.bottom - x.top < 60 ? ' tight' : '') + (list.length > 1 && x.columns > 1 ? ' thin' : '')) + (x.before ? ' from-before' : '') + (x.after ? ' goes-on' : ''), role: 'gridcell', style: at(x) + `--tint:${calendarOf(x.event).tint}` }, [dayText(day), titled(x.event), brief(x.event), x.event.place]), h('div', { class: 'event-text' }, small(x.event), h('b', {}, titled(x.event)), ' ', h('small', {}, brief(x.event) + (x.event.place && x.bottom - x.top >= 60 ? ', ' + x.event.place : ''))))),
            beside.map((x) => h('div', { class: 'more-events', role: 'gridcell', tabindex: '-1', style: at(x), dataset: { key: '+' + x.top, go: day }, 'aria-label': `${dayText(day)}, ${x.events.length} weitere Termine zur selben Zeit: ${x.events.map(titled).join(', ')}` }, '+' + x.events.length)),
            day === today() && h('div', { class: 'now' })));
      }));
  }
  // Everything the arrow keys stop at within a day: what is on, and every half hour that is free.
  function stops(day) {
    const list = s.mode === 'day' ? [day] : week(day);
    const i = list.indexOf(day);
    const { shown, more } = above(list);
    const { items, more: beside, gap } = columns(day);
    const all = [...items.map((x) => ({ minute: x.top, end: x.bottom, key: x.event.key })), ...beside.map((x) => ({ minute: x.top, end: x.bottom, key: '+' + x.top }))];
    const out = [...shown.filter((x) => x.from <= i && x.to >= i).map((x) => ({ whole: true, key: x.event.key })), ...(more[i] ? [{ whole: true, key: '+' }] : []), { whole: true, key: '' }];
    for (let m = 0; m < FULL; m += 30) {
      out.push(...all.filter((x) => x.minute >= m && x.minute < m + 30).sort((a, b) => a.minute - b.minute));
      if (!all.some((x) => x.minute < m + 30 && x.end > m) && !(gap && m >= gap[0] && m < gap[1])) out.push({ minute: m, end: m + 30, key: '' });
    }
    return out;
  }
  // The stop on another day that is closest to where the cursor is.
  const nearest = (day, at) => {
    const list = stops(day);
    if (at.whole) return list[0];
    const far = (x) => (x.whole ? 1e6 : at.minute < x.minute ? x.minute - at.minute : Math.max(0, at.minute - x.end + 1)) - (x.key ? 0.5 : 0);
    return list.reduce((a, b) => (far(b) < far(a) ? b : a));
  };

  // ---- month ----
  const weekOf = (list) => memo('month' + list[0], () => monthRow(known.events, list));
  const linesOf = (list) => memo('lines' + list[0] + fit, () => trim(weekOf(list), list, fit));
  let fit = 3;
  // What the cursor walks through within a day of the month.
  const inside = (day) => weekOf(week(day)).filter((x) => x.first <= day && x.last >= day && !(x.to === x.from && x.first !== day && !x.whole)).map((x) => x.event);
  function month(list, unknown) {
    const slim = app.narrow.matches;
    const current = monthOf(s.day);
    return h('div', { class: 'month', role: 'grid', 'aria-label': monthText(current + '-01') },
      h('div', { class: 'month-names', role: 'row' }, h('span', { role: 'columnheader', 'aria-label': 'Kalenderwoche' }, 'KW'), list.slice(0, 7).map((day) => h('span', { role: 'columnheader' }, shortWeekday(day)))),
      Array.from({ length: 6 }, (_, w) => {
        const row = list.slice(w * 7, w * 7 + 7);
        const { shown, more } = linesOf(row);
        return h('div', { class: 'month-week', role: 'row' },
          h('span', { class: 'week-number', role: 'rowheader', 'aria-label': 'Kalenderwoche ' + weekNumber(row[0]) }, weekNumber(row[0])),
          row.map((day, i) => {
            const all = inside(day);
            const first = all.slice(0, 5).map((e) => (e.allDay ? '' : clockText(e.start) + ' ') + titled(e)).join(', ') + (all.length > 5 ? ' und weitere' : '');
            const missing = unknown[w * 7 + i];
            const label = [longDay(day), day === today() && 'heute', missing ? 'nicht geladen' : !all.length ? 'nichts eingetragen' : all.length === 1 ? 'ein Termin: ' + first : `${all.length} Termine: ${first}`].filter(Boolean).join(', ');
            const number = Number(day.slice(8));
            // The cursor stands on the date where there are events to press beside it, otherwise on the whole cell.
            return h('div', { class: 'month-day' + (day === today() ? ' today' : '') + (isWeekend(day) ? ' weekend' : '') + (monthOf(day) === current ? '' : ' other') + (missing ? ' unknown' : ''), role: 'gridcell', dataset: { day }, style: '--i:' + i, ...(slim && { tabindex: '-1', 'aria-label': label }) },
              slim ? h('span', { class: 'date' }, number) : h('button', { type: 'button', class: 'date', tabindex: '-1', dataset: { go: day }, 'aria-label': label }, number === 1 ? '1. ' + monthText(day).split(' ')[0] : number),
              slim
                ? h('span', { class: 'dots' }, [...new Set(all.map((e) => calendarOf(e).tint))].slice(0, 4).map((tint) => h('i', { style: '--tint:' + tint })))
                : [
                    shown.filter((x) => x.from === i).map((x) => h('button', face(x.event, { type: 'button', class: 'event' + kindOf(x.event) + (x.whole ? '' : ' slight') + (x.before ? ' from-before' : '') + (x.after ? ' goes-on' : ''), style: `--tint:${calendarOf(x.event).tint};--lane:${x.lane};--span:${x.to - x.from + 1}` }, x.whole ? undefined : [dayText(day), clockText(x.event.start), titled(x.event), hoursText(x.event).replace(/^.*?(?= bis |$)/, '').trim(), x.event.place]), small(x.event), !x.whole && [h('small', {}, clockText(x.event.start)), ' '], h('b', {}, titled(x.event)))),
                    more[i] > 0 && h('button', { type: 'button', class: 'more-events', tabindex: '-1', style: `--lane:${fit - 1}`, dataset: { go: day }, 'aria-label': `${dayText(day)}, ${more[i]} weitere Termine` }, `+${more[i]} mehr`),
                  ]);
          }));
      }),
      slim && h('div', { class: 'month-below', role: 'row' }, h('div', { role: 'gridcell' }, dayRows({ day: s.day, items: agenda(known.events, s.day, addDays(s.day, 1))[0]?.items || [] }, unknown[list.indexOf(s.day)]))));
  }

  // ---- list ----
  function row(e, when, note, day, told = dayText(day)) {
    const words = [e.place, note, ...signs(e).map(([, word]) => word), read().calendars.length > 1 && calendarOf(e).name].filter(Boolean);
    return h('li', {}, h('button', face(e, { type: 'button', class: 'event-row' + kindOf(e), title: null, 'aria-label': [told, ...when, titled(e), ...words].filter(Boolean).join(', '), dataset: { key: e.key, day }, style: '--tint:' + calendarOf(e).tint }),
      h('span', { class: 'row-when' }, when.map((x, i) => [h(i ? 'small' : 'b', {}, x), ' '])), h('i'),
      h('span', { class: 'row-what' }, h('b', {}, titled(e)), ' ', words.length > 0 && h('small', {}, words.join(', '))), small(e)));
  }
  function times({ event: e, whole, nth, days: n }) {
    if (e.allDay) return ['Ganztägig'];
    if (nth === 1) return whole ? ['ab ' + clockText(e.start)] : [clockText(e.start), e.end > e.start && 'bis ' + clockText(e.end)].filter(Boolean);
    return [nth === n ? 'bis ' + clockText(e.end) : 'Ganztägig'];
  }
  function dayRows({ day, items }, missing) {
    const now = Date.now();
    const coming = day === today() ? items.findIndex(({ event: e, whole }) => !whole && e.start > now) : -1;
    const lines = items.map((x) => row(x.event, times(x), x.whole && x.days > 1 && `Tag ${x.nth} von ${x.days}`, day));
    // Between what has begun and what is still to come.
    if (day === today() && items.some((x) => !x.whole)) lines.splice(coming < 0 ? lines.length : coming, 0, h('li', { class: 'now' }, 'Jetzt'));
    return h('section', { class: 'day-rows' + (day === today() ? ' today' : '') },
      h('h3', {}, day === today() ? h('b', {}, 'Heute') : null, day === today() ? ' ' : '', longDay(day)),
      items.length ? h('ul', {}, lines) : h('p', { class: 'soft' }, missing ? 'Noch nicht geladen.' : 'Nichts eingetragen.'));
  }
  function list(all, unknown) {
    const found = agenda(known.events, all[0], addDays(all.at(-1), 1));
    // Today stands there even when nothing is on, to know where one is.
    if (all.includes(today()) && !found.some((d) => d.day === today())) found.push({ day: today(), items: [] });
    found.sort((a, b) => (a.day < b.day ? -1 : 1));
    let last = 0;
    const some = found.some((d) => d.items.length);
    return h('div', { class: 'agenda' },
      found.map((d) => {
        const n = weekNumber(d.day);
        const mark = n !== last && h('p', { class: 'week-mark' }, 'KW ' + n);
        last = n;
        return [mark, dayRows(d, unknown[all.indexOf(d.day)])];
      }),
      h('div', { class: 'list-end' },
        h('p', { class: 'soft' }, unknown.includes(true) ? 'Ein Teil dieser Tage ist noch nicht geladen.' : some ? `Bis ${longDay(all.at(-1))}` : `Vom ${daysText(all[0], all.at(-1))} ist nichts eingetragen.`),
        button('Weitere vier Wochen zeigen', 'chevron-down', () => ((s.length += STRETCH), app.paint()))));
  }

  // ---- search ----
  const hay = new WeakMap();
  const words = (e) => {
    if (!hay.has(e)) hay.set(e, [e.title, e.place, e.preview, ...[e.organizer, ...(e.people || [])].filter(Boolean).flatMap((p) => [p.name, p.address])].join('\n').toLowerCase());
    return hay.get(e);
  };
  function found() {
    const parts = s.query.toLowerCase().split(/\s+/).filter(Boolean);
    const hits = known.events.filter((e) => parts.every((w) => words(e).includes(w)));
    const now = Date.now();
    const coming = hits.filter((e) => Math.max(e.end, e.start + 1) > now).sort((a, b) => a.start - b.start);
    const past = hits.filter((e) => !coming.includes(e)).sort((a, b) => b.start - a.start);
    const loaded = known.calendars.filter((c) => !c.hidden && c.loaded).map((c) => c.loaded);
    const hidden = known.calendars.filter((c) => c.hidden).length;
    const part = (name, all, room) => all.length > 0 && room > 0 && h('section', { class: 'day-rows' }, h('h3', {}, name), h('ul', {}, all.slice(0, room).map((e) => {
      const { first } = span(e);
      return row(e, [rowDay(first), brief(e).replace(/ bis .*,.*/, '')], '', first, '');
    })));
    info.textContent = hits.length === 1 ? 'Ein Termin' : hits.length + ' Termine';
    return h('div', { class: 'agenda' },
      part('Kommende', coming, HITS), part('Frühere', past, HITS - coming.length),
      h('div', { class: 'list-end' + (hits.length ? '' : ' alone') },
        !hits.length && h('div', { class: 'nothing' }, icon('search'), h('p', {}, 'Kein Termin passt dazu.')),
        hits.length > HITS && h('p', { class: 'soft' }, `Hier stehen die ersten ${HITS}.`),
        h('p', { class: 'soft' }, `Gesucht wird nur in dem, was geladen ist${loaded.length ? `: ${daysText(loaded.map((l) => l.from).sort().at(-1), addDays(loaded.map((l) => l.to).sort()[0], -1))}` : ''}.${hidden ? ` ${hidden === 1 ? 'Ein ausgeblendeter Kalender zählt' : hidden + ' ausgeblendete Kalender zählen'} nicht mit.` : ''}`)));
  }

  // ---- switched off everywhere ----
  const switched = (a) => button('Einschalten', null, () => app.attempt(() => app.turn(a, 'calendar', true)), { 'aria-label': `Kalender von ${a.name} einschalten` });
  const off = () => {
    const list = app.online();
    return h('div', { class: 'blank' }, icon('calendar-days'), h('p', {}, 'Der Kalender ist ausgeschaltet'),
      list.map((a) => h('div', { class: 'off' }, h('small', {}, (list.length > 1 ? a.name + ': ' : '') + (a.areas?.calendar?.why || 'Er wurde nicht eingeschaltet oder wieder ausgeschaltet.')), button(a.areas?.calendar?.why ? 'Noch einmal' : 'Einschalten', null, () => app.attempt(() => app.turn(a, 'calendar', true)), { 'aria-label': `Kalender von ${a.name} ${a.areas?.calendar?.why ? 'noch einmal ' : ''}einschalten` }))));
  };

  // ---- drawing ----
  let drawn = {};
  function render() {
    const { homes, events, calendars } = read();
    if (homes.length) look();
    const all = days();
    // Which days are missing somewhere, day by day.
    const unknown = all.map((d) => homes.some((a) => !covered(a, d, addDays(d, 1))));
    const gone = homes.filter((a) => !covered(a, all[0], addDays(all.at(-1), 1)));
    drawHead(all, homes);
    drawLacking(s.query ? [] : gone, homes);
    drawSide(homes);
    drawEvent();
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    if (body.clientWidth && ['day', 'week'].includes(s.mode)) most = Math.max(2, Math.floor((s.mode === 'week' && app.narrow.matches ? 6 : (body.clientWidth / rem - 3.5) / all.length) / NARROWEST));
    if (body.clientHeight) fit = Math.max(1, Math.floor((Math.max(5.25, (body.clientHeight / rem - 1.75) / 6) - 2) / 1.5));
    const begun = events.filter((e) => e.start <= Date.now()).length;
    const params = JSON.stringify([homes.length > 0, s.query || [s.mode, all[0], all.length], s.mode === 'month' && !s.query && [monthOf(s.day), app.narrow.matches && s.day, fit], most, today(), unknown, calendars.map((c) => [c.key, c.name, c.color, c.tone, c.hidden]), (s.query || s.mode === 'list' || s.mode === 'month') && begun, !homes.length && app.online().map((a) => a.areas?.calendar)]);
    if (params !== drawn.params || events !== drawn.events) {
      const held = body.contains(document.activeElement);
      const kind = s.query ? 'search' + s.query : ['day', 'week'].includes(s.mode) ? 'hours' : s.mode + (s.mode === 'list' ? s.from : '');
      body.className = 'scroller cal-body is-' + (!homes.length ? 'off' : s.query ? 'list' : s.mode);
      const { scrollTop, scrollLeft } = body;
      body.replaceChildren(!homes.length ? off() : s.query ? found() : { day: hours, week: hours, month, list }[s.mode](all, unknown));
      if (kind === drawn.kind) body.scrollTo(scrollLeft, scrollTop);
      else body.scrollTo(0, kind === 'hours' ? (Math.max(0, (all.includes(today()) ? now() : 540) - 90) / 60) * hour() : 0);
      drawn = { params, events, kind };
      mark();
      if (held) spot()?.focus({ preventScroll: true });
    } else mark();
    const line = body.querySelector('.day-hours > .now');
    if (line) line.style.top = `calc(var(--hour)*${now() / 60})`;
  }
  const now = () => (([a, b]) => a * 60 + b)(wall(Date.now()).slice(11, 16).split(':').map(Number));
  const hour = () => (body.querySelector('.day-hours')?.clientHeight || 0) / 24;
  function drawHead(all, homes) {
    const said = s.query ? 'Suche' : s.mode === 'day' ? longDay(s.day) : s.mode === 'month' ? monthText(s.day) : daysText(all[0], all.at(-1));
    if (title.textContent !== said) title.textContent = said;
    if (!s.query) info.textContent = s.mode === 'day' || s.mode === 'week' ? 'Kalenderwoche ' + weekNumber(s.day) : s.mode === 'list' && s.from === today() ? 'Ab heute' : '';
    for (const b of modes.children) b.setAttribute('aria-pressed', String(!s.query && b.dataset.mode === s.mode));
    for (const b of head.querySelectorAll('.cal-turn button, .modes button')) b.disabled = !homes.length;
    field.disabled = !homes.length;
    head.querySelector('.write-here').disabled = app.describe('newEvent', app.target()).off;
  }
  let lacked = '';
  function drawLacking(gone, homes) {
    const list = gone.map((a) => [a, ...reason(a)]);
    const none = known.calendars.length > 0 && known.calendars.every((c) => c.hidden);
    const sign = JSON.stringify([none, list.map(([a, ...x]) => [a.key, a.name, ...x])]);
    if (sign === lacked) return;
    lacked = sign;
    lacking.replaceChildren(...(none ? [h('p', {}, icon('eye-off'), h('span', {}, 'Alle Kalender sind ausgeblendet.'))] : []), ...list.map(([a, text, apart]) => h('p', {}, icon(text === 'Wird geladen.' ? 'refresh-cw' : 'cloud-off'), h('span', {}, (homes.length > 1 ? a.name + ': ' : '') + text), apart && button('Verbinden', null, () => app.attempt(() => app.reconnect(a)), { 'aria-label': a.name + ' verbinden' }))));
  }

  // ---- the left column ----
  const date = h('input', { type: 'date', onchange: () => date.value && (jump(date.value), document.body.dataset.pane === 'folders' && app.back()) });
  const groups = h('div');
  const leap = h('label', { class: 'jump' }, h('span', {}, 'Gehe zum'), date);
  side.append(leap, importButton(app, 'calendar'), groups);
  let sided = '';
  function drawSide(homes) {
    leap.hidden = !homes.length;
    if (document.activeElement !== date) date.value = s.day;
    const accounts = app.online();
    const { calendars, by } = known;
    const trouble = (c) => engine({ key: c.account }).areas.calendar.trouble.get(c.key) || '';
    const sign = JSON.stringify([accounts.map((a) => [a.key, a.name, a.address, a.areas?.calendar, app.linked(a)]), calendars.map((c) => [c.key, c.name, c.color, c.tone, c.hidden, c.shared && c.owner, trouble(c)])]);
    if (sign === sided) return;
    sided = sign;
    const held = groups.contains(document.activeElement) && document.activeElement.id;
    groups.replaceChildren(...accounts.map((a) => {
      const mine = calendars.filter((c) => c.account === a.key);
      const on = homes.includes(a);
      return h('section', { 'aria-label': 'Kalender von ' + a.name },
        h('h2', { title: a.address }, h('span', {}, a.name), a.address && h('small', {}, a.address)),
        !on && h('div', { class: 'apart' }, h('span', {}, (homes.length && a.areas?.calendar?.why) || 'Kalender ist aus'), homes.length > 0 && switched(a)),
        on && !mine.length && h('p', { class: 'waiting' }, app.linked(a) ? 'Kalender werden geholt' : 'Nicht verbunden'),
        mine.map((c, i) => h('div', { class: 'calendar-line' },
          h('label', { class: 'cal-choice', style: '--tint:' + by.get(keyOf(c.account, c.id)).tint },
            h('input', { type: 'checkbox', id: `kalender-${a.key}-${i}`, checked: !c.hidden, onchange: (e) => hide(c, !e.target.checked) }),
            h('span', {}, c.name)),
          trouble(c) && h('p', { class: 'waiting' }, trouble(c)))));
    }));
    if (held) document.getElementById(held)?.focus();
  }
  const hide = (c, hidden) => app.attempt(async () => {
    await app.model.change('calendars', c.key, (x) => x && { ...x, hidden });
    app.sync(true);
  });

  // ---- one event ----
  const series = new Map(); // of the open event, in words
  let shown = {};
  let text = null; // { key, version, remote, nodes }
  const fact = (name, label, ...value) => h('div', { class: 'fact' }, h('dt', {}, icon(name), h('span', { class: 'spoken' }, label)), h('dd', {}, value));
  function drawEvent() {
    const e = one(s.open);
    event.hidden = !e;
    element.classList.toggle('opened', !!e);
    if (!e) {
      if (!s.open) return;
      s.open = '';
      shown = {};
      if (document.body.dataset.pane === 'reader') app.back();
      return;
    }
    app.bar(tools, EVENT_BAR, app.target());
    if (!text || text.key !== e.key || text.version !== e.version || text.own !== e.text || text.dark !== app.dark()) load(e, text?.key === e.key && text.remote);
    const master = e.type === 'single' ? '' : e.master || e.id;
    if (master && !series.has(keyOf(e.account, master))) repeats(e, keyOf(e.account, master));
    const job = e.pending && app.model.get('jobs', e.pending.key);
    const sign = JSON.stringify([e, job, job && reason(app.account(e)), calendarOf(e), app.linked(app.account(e)), series.get(keyOf(e.account, master))]);
    if (shown.sign === sign && shown.nodes === text.nodes) return;
    const held = sheet !== document.activeElement && sheet.contains(document.activeElement);
    shown = { sign, nodes: text.nodes };
    const { scrollTop } = sheet;
    const zone = ianaZone(e.zone);
    const elsewhere = !e.allDay && zone && [e.start, e.end].some((t) => wall(t, zone) !== wall(t));
    const calendar = calendarOf(e);
    const join = safeLink(e.join);
    const place = safeLink(e.place);
    const own = app.account(e).address.toLowerCase();
    const invited = e.people?.some((p) => p.address.toLowerCase() === own) && !e.mine;
    const words = signs(e).filter(([name]) => !['clock-arrow-up', 'triangle-alert', 'circle-help', 'circle-x', 'lock'].includes(name)).map(([, word]) => word);
    const shows = [SHOWS[e.show] && 'Anzeige: ' + SHOWS[e.show], e.private && 'privat', ...(e.categories || [])].filter(Boolean);
    sheet.replaceChildren(h('article', { class: 'card' + kindOf(e), style: '--tint:' + calendar?.tint },
      h('header', {}, h('h2', {}, titled(e)), h('p', { class: 'about' }, h('i', { class: 'swatch' }), [calendar?.name, app.online().length > 1 && app.account(e).name].filter(Boolean).join(', '), words.length > 0 && h('strong', {}, words.join(', ')))),
      pendingBox(app, e, EVENT_LINES, () => sheet.focus({ preventScroll: true })),
      h('dl', { class: 'facts' },
        fact('clock', 'Zeit', h('p', {}, whenText(e)), elsewhere && h('p', { class: 'soft' }, `In der Zeitzone des Termins ${whenText(e, zone, dayText)} (${zoneText(zone, e.start)})`)),
        master && fact('repeat', 'Serie', h('p', {}, series.get(keyOf(e.account, master)) || 'Wiederholt sich'), e.type === 'exception' && h('p', { class: 'soft' }, 'Dieser Termin weicht von der Serie ab.')),
        e.place && fact('map-pin', 'Ort', h('p', {}, place ? h('a', { href: place.href, target: '_blank', rel: 'noopener noreferrer' }, e.place) : e.place)),
        join && fact('video', 'Onlinebesprechung', h('a', { class: 'join', href: join.href, target: '_blank', rel: 'noopener noreferrer' }, 'An der Besprechung teilnehmen'), h('p', { class: 'soft' }, 'Öffnet ' + join.hostname)),
        !join && e.online && fact('video', 'Onlinebesprechung', h('p', {}, 'Onlinebesprechung, der Weg hinein kommt noch von Microsoft.')),
        (e.people?.length > 0 || (!e.mine && e.organizer?.address)) && fact('users', 'Eingeladen',
          invited && h('p', {}, h('b', {}, MINE[e.answer] || MINE[''])),
          h('ul', { class: 'guests' }, [...(e.organizer?.address ? [{ ...e.organizer, answer: 'organizer' }] : []), ...(e.people || []).filter((p) => p.address.toLowerCase() !== e.organizer?.address.toLowerCase())].map((p) =>
            h('li', { title: p.address }, icon({ organizer: 'user', accepted: 'check', declined: 'x', tentative: 'circle-help' }[p.answer] || 'ellipsis'), h('span', {}, nameOfPerson(p), h('small', {}, (p.kind === 'resource' ? 'Raum oder Gerät, ' : p.kind === 'optional' ? 'muss nicht, ' : '') + ANSWERS[p.answer || ''])))))),
        e.remind !== null && e.remind !== undefined && fact('bell', 'Erinnerung', h('p', {}, 'Erinnerung ' + before(e.remind))),
        shows.length > 0 && fact('eye', 'Anzeige', h('p', {}, shows.join(', '))),
        e.files && fact('paperclip', 'Anhänge', h('p', {}, 'Hat Anhänge. Öffnen lassen sie sich nur in Outlook.'))),
      !e.cancelled && exportButton('calendar', e),
      h('div', { class: 'card-text' }, text.nodes),
      e.link && h('p', { class: 'elsewhere' }, h('a', { href: e.link, target: '_blank', rel: 'noopener noreferrer' }, 'In Outlook öffnen', icon('external-link')))));
    sheet.scrollTop = scrollTop;
    if (held) sheet.focus({ preventScroll: true });
  }
  const repeats = (e, key) => {
    series.set(key, '');
    engine({ key: e.account }).areas.calendar.series(e).then((r) => r?.repeat && series.set(key, repeatText(r.repeat).replace(/^./, (c) => c.toUpperCase())), () => series.set(key, 'Wiederholt sich. Wie oft, ist noch nicht geladen.')).then(app.paint);
  };
  // What is written in an event comes from anybody who may invite. It goes the way of a mail.
  function load(e, remote = false) {
    const mine = (text = { key: e.key, version: e.version, own: e.text, dark: app.dark(), remote, nodes: [] });
    const put = (...nodes) => {
      if (text !== mine) return;
      mine.nodes = nodes.filter(Boolean);
      app.paint();
    };
    const slow = setTimeout(() => put(h('div', { class: 'skeleton', role: 'status', 'aria-label': 'Text wird geholt' }, h('i'), h('i'), h('i'))), 150);
    // What was written here and waits stands before what the mailbox has.
    const work = e.text !== undefined && (e.pending || e.local) ? Promise.resolve({ text: e.text }) : engine({ key: e.account }).areas.calendar.text(e);
    work.then((t) => {
      clearTimeout(slow);
      if (!t?.text?.trim() && !t?.html) return put();
      if (!t.styled) return put(plain(t.text));
      const { warning, pictures, text } = foreign(app, { html: t.html }, { remote, load: () => (load(e, true), app.paint()), title: 'Text des Termins', about: 'diesem Termin' });
      put(warning, pictures, text);
    }, (error) => {
      clearTimeout(slow);
      put(h('div', { class: 'hint', role: 'note' }, icon('cloud-off'), h('p', {}, 'Der Text ist noch nicht hier. ' + error.message), button('Noch einmal', null, () => (load(e, remote), app.paint()))));
    });
  }
  function reveal(key) {
    s.open = key;
    series.delete(keyOf(one(key)?.account || '', one(key)?.master || one(key)?.id || ''));
    sheet.scrollTop = 0;
    render();
    if (app.narrow.matches) app.go('reader');
    sheet.focus({ preventScroll: true });
  }
  function close() {
    if (document.body.dataset.pane === 'reader') return app.back();
    s.open = '';
    shown = {};
    render();
    aim();
  }

  // ---- moving about ----
  function show(mode) {
    if (s.mode === mode && !s.query) return;
    s.query = field.value = '';
    s.mode = mode;
    s.from = s.day;
    s.length = STRETCH;
    settle();
    render();
  }
  function jump(day) {
    s.query = field.value = '';
    s.day = s.from = day;
    s.length = STRETCH;
    settle();
    render();
  }
  function turn(by) {
    if (s.mode === 'month') {
      const to = addMonths(monthOf(s.day), by);
      const last = Number(addDays(addMonths(to, 1) + '-01', -1).slice(8));
      return jump(`${to}-${String(Math.min(last, Number(s.day.slice(8)))).padStart(2, '0')}`);
    }
    jump(addDays(s.mode === 'list' ? s.from : s.day, by * { day: 1, week: 7, list: STRETCH }[s.mode]));
  }
  // The cursor stays at its hour. What it stood on may not be there on the new day.
  const settle = () => (s.at = { ...s.at, key: '', picked: false });
  const quoted = (key) => `[data-key="${CSS.escape(key)}"]`;
  // What the cursor stands on. An event may stand on two days, and a long one only on its first.
  function spot() {
    const { at, day } = s;
    const cell = body.querySelector(`[data-day="${day}"]`);
    if (s.query || s.mode === 'list') return body.querySelector(`${quoted(at.key)}[data-day="${day}"]`) || body.querySelector('.event-row, button');
    if (at.key) {
      const hit = cell?.querySelector(quoted(at.key)) || (at.key[0] !== '+' && body.querySelector(quoted(at.key)));
      if (hit) return hit;
      at.key = '';
    }
    if (s.mode === 'month') return cell?.querySelector('button.date') || cell;
    // Leafing may have brought it onto something. Only a pointer can mean the room beside that.
    if (cell && !at.whole && !at.picked) {
      const next = nearest(day, at);
      s.at = next.key ? { ...next, minute: at.minute } : next;
      return (next.key && cell.querySelector(quoted(next.key))) || slot;
    }
    return slot;
  }
  // Exactly one place takes the focus when somebody comes in with the tab key.
  function mark() {
    const held = document.activeElement === slot;
    if (!known.homes.length) return slot.remove();
    const here = spot();
    if (here !== slot) slot.remove();
    else {
      const { whole, minute } = s.at;
      const line = body.querySelector(`.day[data-day="${s.day}"]`);
      const all = line ? stops(s.day) : [];
      const free = whole ? all.filter((x) => x.whole).length === 1 : all.some((x) => !x.whole && !x.key && x.minute === minute);
      slot.setAttribute('aria-label', `${dayText(s.day)}, ${whole ? 'ganztägig' : clockText(instant(wallOf(s.day, minute))) + ' Uhr'}, ${free ? 'frei' : 'neben anderem'}`);
      slot.setAttribute('style', whole ? '' : `top:calc(var(--hour)*${minute / 60});height:calc(var(--hour)/2)`);
      const room = line?.querySelector(whole ? '.whole' : '.day-hours');
      // Moving it would cost it the focus.
      if (room && slot.parentElement !== room) room.append(slot);
    }
    if (held) here?.focus({ preventScroll: true });
    for (const e of body.querySelectorAll('[tabindex="0"]')) e.tabIndex = -1;
    if (here) here.tabIndex = 0;
    for (const e of body.querySelectorAll('.on')) e.classList.remove('on');
    if (s.open) for (const e of body.querySelectorAll(quoted(s.open))) e.classList.add('on');
  }
  function aim() {
    mark();
    const here = spot();
    here?.focus({ preventScroll: true });
    (here?.closest('.month-day') || here)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  function to(day, at) {
    s.day = day;
    s.at = at;
    render();
    aim();
  }
  // Something new at this place. The form belongs to the command, without it only the cursor moves.
  const create = () => app.commands.newEvent && app.run('newEvent');
  function press(target) {
    const go = target.closest('[data-go]');
    if (go) {
      const { go: day } = go.dataset;
      // More than a day can show beside each other stands below each other in the list.
      const next = s.mode === 'day' ? 'list' : 'day';
      s.day = day;
      show(next);
      return aim();
    }
    const hit = target.closest('[data-key]');
    if (!hit) return false;
    s.day = hit.closest('[data-day]').dataset.day;
    const e = one(hit.dataset.key);
    const { whole } = span(e);
    s.at = { whole, minute: whole || span(e).first !== s.day ? 0 : halfHour(minuteOf(e)), key: e.key };
    mark();
    reveal(e.key);
  }
  const minuteOf = (e) => Number(wall(e.start).slice(11, 13)) * 60 + Number(wall(e.start).slice(14, 16));
  body.addEventListener('click', (e) => {
    // A screen reader presses on it without a pointer, so there is no place to read off.
    if (e.target === slot) return create();
    if (press(e.target) !== false) return;
    const cell = e.target.closest('[data-day]');
    if (!cell || e.target.closest('.day-rows')) return;
    const column = e.target.closest('.day-hours');
    const box = column?.getBoundingClientRect();
    to(cell.dataset.day, { whole: s.mode !== 'month' && !column, minute: column ? halfHour(((e.clientY - box.top) / box.height) * FULL) : s.at.minute, key: '', picked: true });
    if (!(s.mode === 'month' && app.narrow.matches)) create();
  });
  body.addEventListener('focusin', (e) => {
    const hit = e.target.closest('.event-row');
    if (hit) s.at.key = hit.dataset.key, s.day = hit.dataset.day, mark();
  });

  function key(e, at) {
    if (at !== document.body && !main.contains(at)) return false;
    const { key: k } = e;
    if (!known.homes?.length) return false;
    if (k === 'PageUp' || k === 'PageDown') {
      turn(k === 'PageUp' ? -1 : 1);
      aim();
      return true;
    }
    const by = { ArrowDown: [0, 1], ArrowUp: [0, -1], ArrowRight: [1, 0], ArrowLeft: [-1, 0] }[k];
    const edge = { Home: 0, End: 6 }[k];
    if (s.query || s.mode === 'list') {
      if ((by && !by[1]) || (!by && edge === undefined)) return false;
      const rows = [...body.querySelectorAll('.event-row')];
      const i = rows.indexOf(document.activeElement);
      const next = by ? rows[i < 0 ? 0 : Math.max(0, Math.min(rows.length - 1, i + by[1]))] : rows.at(edge ? -1 : 0);
      next?.focus();
      return true;
    }
    if (k === 'Enter' || k === ' ') {
      const cell = at.closest?.('[role=gridcell]');
      if (!cell || (at.closest('button') && !at.matches('.date'))) return false;
      if (s.mode === 'month') {
        const first = inside(s.day)[0];
        if (first && !app.narrow.matches && body.querySelector(quoted(first.key))) to(s.day, { ...s.at, key: first.key });
        else if (first) openDay();
        else create();
      } else if (press(at) === false) create();
      return true;
    }
    if (!by && edge === undefined) return false;
    // The first key only brings the cursor into view.
    if (!body.contains(document.activeElement)) return aim(), true;
    if (edge !== undefined) {
      const day = week(s.day)[edge];
      if (s.mode === 'day') to(s.day, stops(s.day).at(edge ? -1 : 0));
      else to(day, s.mode === 'month' ? { ...s.at, key: '' } : nearest(day, s.at));
    } else if (s.mode === 'month') {
      const all = s.at.key ? inside(s.day).filter((x) => body.querySelector(quoted(x.key))) : [];
      if (all.length && by[1]) to(s.day, { ...s.at, key: all[Math.max(0, Math.min(all.length - 1, all.findIndex((x) => x.key === s.at.key) + by[1]))].key });
      else to(addDays(s.day, by[0] + by[1] * 7), { ...s.at, key: '' });
    } else if (by[1]) {
      const list = stops(s.day);
      const i = list.findIndex((x) => !!x.whole === !!s.at.whole && x.key === s.at.key && (x.key || x.whole || x.minute === s.at.minute));
      to(s.day, i < 0 ? nearest(s.day, s.at) : list[Math.max(0, Math.min(list.length - 1, i + by[1]))]);
    } else to(addDays(s.day, by[0]), nearest(addDays(s.day, by[0]), s.at));
    return true;
  }
  const openDay = () => (show('day'), aim());
  // Out of the event, out of the day of the month. false: nothing to leave.
  function escape() {
    if (document.body.dataset.pane !== 'list') return false;
    if (s.open) return close(), true;
    if (s.mode === 'month' && s.at.key) to(s.day, { ...s.at, key: '' });
    return true;
  }

  let typed = 0;
  field.addEventListener('input', () => {
    clearTimeout(typed);
    typed = setTimeout(() => {
      s.query = field.value.trim();
      render();
    }, 120);
  });
  field.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      clearTimeout(typed);
      s.query = field.value = '';
      render();
      aim();
    } else if (e.key === 'ArrowDown' || e.key === 'Enter') body.querySelector('.event-row')?.focus();
    else return;
    e.preventDefault();
  });

  const command = (id, label, name, key, run) => app.register({ [id]: { label, icon: name, key, area: 'calendar', when: () => known.homes?.length > 0, run } });
  command('today', 'Heute', 'calendar-days', 'h', () => (jump(today()), aim()));
  for (const [mode, [label, key]] of Object.entries(MODES)) command('show-' + mode, label, 'calendar-days', key, () => (show(mode), aim()));
  command('findEvent', 'Termine suchen', 'search', '/', () => (field.focus(), field.select()));

  return {
    icon: 'calendar-days',
    element,
    side,
    create: 'newEvent',
    keys: [
      [['↑', '↓'], 'Durch Termine und freie Zeiten gehen, im Monat um eine Woche'],
      [['←', '→'], 'Ein Tag zurück oder vor'],
      [['Pos1', 'Ende'], 'Montag und Sonntag der Woche'],
      [['Bild auf', 'Bild ab'], 'Zurück und vor blättern'],
      ['Eingabe', 'Termin öffnen, im Monat erst in den Tag hinein'],
      ['Escape', 'Aus dem Termin zurück'],
    ],
    render,
    showItem(key) {
      const e = one(key);
      if (!e) return;
      jump(e.allDay ? e.first : dayOf(e.start));
      reveal(e.key);
    },
    focus: aim,
    leave,
    key,
    escape,
    reset() {
      s = start();
      field.value = '';
      drawn = {};
      shown = {};
      text = null;
      series.clear();
      leave();
    },
    // event: the open one, otherwise the one under the cursor. slot: where something new would begin.
    target() {
      const { at, day } = s;
      const whole = at.whole || s.mode === 'month';
      const start = whole ? dayStart(day) : instant(wallOf(day, at.minute));
      const { calendars = [] } = known;
      const home = calendars.find((c) => c.write && c.main && !c.hidden) || calendars.find((c) => c.write && !c.hidden) || calendars.find((c) => c.write);
      const open = s.open && (!app.narrow.matches || document.body.dataset.pane === 'reader');
      return { event: open ? one(s.open) : one(at.key), slot: { calendar: home?.key || '', day, allDay: whole, first: whole ? day : '', last: whole ? day : '', start, end: whole ? dayStart(addDays(day, 1)) : start + 18e5 } };
    },
  };
}
