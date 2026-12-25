// When something wants to be remembered. Worked out from what is loaded, nobody at Microsoft rings here.
import { shown } from './jobs.js';
import { keyOf } from './model.js';

const MARKS = 'erinnert';
const MAIL = 'wiedervorlagen';
const DAY = 864e5;
const KEPT = 60 * DAY;
// Task reminders have no end of their own. Older than this they only stand in the list.
const TASK_FRESH = 2 * DAY;

// Keep only the immutable message key and time here. A move changes the folder, not the key.
function mailItems(model) {
  const items = [];
  for (const [key, { at, told }] of Object.entries(model.setting(MAIL, {}))) {
    const record = model.get('messages', key);
    if (record && Number.isFinite(at)) items.push({ id: 'mail|' + key, kind: 'mail', record, at, title: record.subject, told: !!told });
  }
  return items;
}

// on: (account, area) => whether the area is switched on. Returns { due, next }: what is up now, oldest first, and when the next one comes.
// An item: { id, kind: 'event' | 'task' | 'mail', at, start, title, place, record, told }
export function reminders(model, { now = Date.now(), on = () => true } = {}) {
  const marks = model.setting(MARKS, {});
  const list = mailItems(model);
  const add = (id, from, until, item) => {
    const m = marks[id];
    // Somebody moved the reminder itself: what was dismissed was the old one.
    const same = m && m.from === from;
    if (same && m.gone) return;
    const at = same && m.until ? m.until : from;
    if (until > now) list.push({ id, at, from, told: same && m.told === at, ...item });
  };
  for (const e of shown(model, 'calendar')) {
    if (e.type === 'master' || e.remind === null || e.remind === undefined || e.cancelled || e.answer === 'declined' || !on(e.account, 'calendar')) continue;
    const c = model.get('calendars', keyOf(e.account, e.calendar));
    if (c?.hidden || c?.shared) continue;
    add([e.account, e.master || e.id || e.key, e.start].join('|'), e.start - e.remind * 60000, Math.max(e.end, e.start + 60000), { kind: 'event', start: e.start, title: e.title, place: e.place, record: e });
  }
  for (const t of shown(model, 'tasks')) {
    if (t.done || !t.remind || !on(t.account, 'tasks')) continue;
    add(t.key, t.remind, Math.max(t.remind, marks[t.key]?.until || 0) + TASK_FRESH, { kind: 'task', start: null, title: t.title, place: '', record: t });
  }
  list.sort((a, b) => a.at - b.at);
  return { due: list.filter((x) => x.at <= now), next: list.find((x) => x.at > now)?.at ?? null };
}

// Goes with the mailbox it belongs to.
export const clearMarks = (model, account) => Promise.all([MARKS, MAIL].map((key) =>
  model.change('settings', key, (x) => x && { ...x, value: Object.fromEntries(Object.entries(x.value).filter(([id]) => !id.startsWith(account + '|'))) })));

// changes: what createChanges() returned
export function createReminders(model, { changes, now = () => Date.now() }) {
  async function mail(record, at, before, claim = false) {
    if (at !== null && !claim && (!Number.isFinite(at) || at <= now())) throw Error('Wähle einen Zeitpunkt in der Zukunft.');
    return !!(await model.change('settings', MAIL, (row) => {
      const value = { ...row?.value };
      const old = value[record.key];
      if ((old?.at ?? null) !== before || (claim && old?.told)) return;
      if (at === null) delete value[record.key];
      else value[record.key] = { at, told: claim };
      return { key: MAIL, value };
    }));
  }
  const mark = (item, f) =>
    model.change('settings', MARKS, (x) => {
      const marks = x?.value || {};
      const old = marks[item.id]?.from === item.from ? marks[item.id] : { from: item.from };
      const next = f(old);
      if (!next) return undefined;
      const kept = Object.entries(marks).filter(([, m]) => m.at > now() - KEPT);
      return { key: MARKS, value: { ...Object.fromEntries(kept), [item.id]: { ...next, at: now() } } };
    });
  return {
    mail,
    mailDate: (record) => model.setting(MAIL, {})[record.key]?.at ?? null,
    planned: () => mailItems(model).sort((a, b) => a.at - b.at),
    // true for exactly one tab. Only that one rings.
    claim: async (item) => item.kind === 'mail' ? mail(item.record, item.at, item.at, true)
      : !!(await mark(item, (m) => (m.told === item.at || m.gone ? undefined : { ...m, told: item.at }))),
    // Taken away here at once, and over there as soon as Microsoft hears of it.
    async dismiss(item) {
      if (item.kind === 'mail') return mail(item.record, null, item.at);
      await mark(item, (m) => ({ ...m, gone: true }));
      if (item.kind === 'event' && item.record.id) await changes.dismiss(item.record);
    },
    async snooze(item, minutes) {
      const until = now() + minutes * 60000;
      if (item.kind === 'mail') return mail(item.record, until, item.at);
      if (item.kind === 'task') return changes.patch('tasks', item.record, { remind: until });
      await mark(item, (m) => ({ ...m, until, gone: false }));
      if (item.record.id) await changes.snooze(item.record, until);
    },
  };
}
