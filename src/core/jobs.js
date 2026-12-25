// What somebody changed in the calendar, the contacts, the tasks and the notes, and Microsoft does not know yet.
// The tables hold what the mailbox said last and nothing else. What is on screen is that plus the jobs, put together here while reading.
// So nothing has to be remembered and nothing restored: once a job is gone, the mailbox shows as it is.
import { keyOf, uid } from './model.js';
import { addDays, dayOf, daysBetween, instant, ianaZone, localZone, wall } from './times.js';

export const TABLE = { calendar: 'events', contacts: 'contacts', tasks: 'tasks', notes: 'notes' };
// Under this name something new stands until the mailbox gives it one of its own. Afterwards the record carries it as "former".
export const newKey = (account, job) => keyOf(account, 'neu-' + job);
// A job: { key, account, area, kind, target, id, data, was, seen, at, state, ... }
//   kind     create patch delete cancel answer dismiss snooze
//   target   key of the record it belongs to, for something new its key until then
//   data     the fields as they shall be, was: the same fields as they were on screen, seen: the version of the record at that time
//   letters  { people, sure }: whom Microsoft writes to because of it
//   state    waiting: nothing has happened yet, it can be taken back
//            running: under way
//            lost     the answer did not come, whether it happened is being looked up
//            ask      somebody changed the same elsewhere, a person decides
//            stopped  Microsoft refused something new. It stays here so that nothing typed is lost
const ORDER = ['ask', 'stopped', 'lost', 'running', 'waiting'];
export const jobsOf = (model, account, area) => model.all('jobs').filter((j) => j.account === account && (!area || j.area === area)).sort((a, b) => a.at - b.at || a.order - b.order);

// A change of a whole series, seen from one of its days: the clock moves, the day stays.
function shifted(r, { data, was }) {
  if (data.start === undefined || data.repeat || r.allDay || data.allDay) return {};
  const zone = ianaZone(r.zone) || localZone();
  const day = addDays(dayOf(r.start, zone), daysBetween(dayOf(was.start, zone), dayOf(data.start, zone)));
  const start = instant(day + wall(data.start, zone).slice(10), zone);
  return { start, end: start + (data.end - data.start) };
}
function dress(record, jobs) {
  if (!jobs.length) return record;
  let r = { ...record };
  for (const j of jobs) {
    if (j.kind === 'patch') r = j.series && r.type !== 'master' ? (r.type === 'exception' ? r : { ...r, ...j.data, ...shifted(r, j), repeat: undefined, type: r.type }) : { ...r, ...j.data };
    if (j.kind === 'answer') r.answer = j.data.answer;
    // Where a person has to decide, there has to be something left to decide on.
    if ((j.kind === 'delete' || j.kind === 'cancel') && !['ask', 'stopped'].includes(j.state)) r.gone = true;
  }
  const j = [...jobs].sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state))[0];
  return { ...r, pending: { key: j.key, kind: j.kind, state: j.state, error: j.error || '', letters: j.letters } };
}

const seen = new WeakMap();
// All records of a table as they stand on screen, by key.
function dressed(model, table) {
  let memo = seen.get(model);
  if (memo?.version !== model.version) seen.set(model, (memo = { version: model.version, tables: new Map() }));
  if (memo.tables.has(table)) return memo.tables.get(table);
  const map = new Map();
  const by = new Map();
  for (const j of model.all('jobs').sort((a, b) => a.at - b.at || a.order - b.order)) {
    if (TABLE[j.area] !== table || j.state === 'back' || ['dismiss', 'snooze'].includes(j.kind)) continue;
    by.has(j.target) ? by.get(j.target).push(j) : by.set(j.target, [j]);
  }
  for (const r of model.all(table)) {
    const own = by.get(r.key) || [];
    const series = r.master && by.get(keyOf(r.account, r.master));
    const x = dress(r, series ? [...series, ...own].sort((a, b) => a.at - b.at || a.order - b.order) : own);
    if (!x.gone) map.set(x.key, x);
  }
  for (const [target, jobs] of by) {
    const [first, ...more] = jobs;
    if (first.kind !== 'create') continue;
    const r = dress({ ...first.data, key: target, account: first.account, id: '', local: true }, [{ ...first, kind: 'new' }, ...more]);
    if (!r.gone) map.set(target, r);
  }
  memo.tables.set(table, map);
  return map;
}
export const shown = (model, area) => [...dressed(model, TABLE[area]).values()];
// Finds it under its first name too, after the mailbox gave it another one.
export function one(model, area, key) {
  const map = dressed(model, TABLE[area]);
  return map.get(key) || (/\|neu-/.test(key) ? [...map.values()].find((r) => r.former === key) : undefined);
}

const equal = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
// rules per area: { problems(data, record), letters(kind, data, record), tidy(data, record), together, sign }
// together: fields that only make sense as a whole, one of them changed takes the others along.
// sign: the fields somebody has seen before deciding to delete. If they are others by then, it is asked again.
export function createChanges(model, { rules, now = () => Date.now(), wake = () => {} }) {
  let order = 0;
  // Meant is the series, whichever of its days somebody pressed on. Of one that was never loaded only the name is known.
  const whole = (record, series) => (series && record.master ? model.get('events', keyOf(record.account, record.master)) || { ...record, key: keyOf(record.account, record.master), id: record.master, version: undefined, bare: true } : record);
  const placeOf = ({ calendar, start, end, list, folder, main }) => ({ calendar, start, end, list, folder, main });
  const put = async (job) => {
    const made = await model.change('jobs', job.key, (x) => (x ? undefined : { at: now(), order: order++, state: 'waiting', ...job }));
    if (made) wake();
    return made;
  };
  const check = (area, data, record) => {
    const text = rules[area]?.problems?.(data, record) || [];
    if (text.length) throw Error(text.join(' '));
  };
  // What is really different in a filled form.
  function differs(area, record, data) {
    data = rules[area]?.tidy?.(data, record) || data;
    const next = Object.fromEntries(Object.entries(data).filter(([k, v]) => !equal(v, record[k])));
    for (const group of rules[area]?.together || []) if (group.some((k) => k in next)) for (const k of group) if (k in data || record[k] !== undefined) next[k] = k in data ? data[k] : record[k];
    return next;
  }
  const letters = (area, kind, data, record) => rules[area]?.letters?.(kind, kind === 'patch' ? differs(area, record, data) : data, record) || { people: [], sure: true };
  // The last change of this record that has not begun yet. Two of them in a row would be two mails to everybody.
  const open = (target, ...kinds) => jobsOf(model, target.split('|')[0]).filter((j) => j.target === target && ['waiting', 'stopped'].includes(j.state) && kinds.includes(j.kind)).at(-1);

  // key: made once when the form opens. Pressing twice therefore makes one record, however often and in however many tabs.
  async function create(area, account, data, key = uid()) {
    const target = newKey(account, key);
    if (one(model, area, target) || !model.get('accounts', account)) return target;
    data = rules[area]?.tidy?.(data, { account }) || data;
    check(area, data);
    await put({ key, account, area, kind: 'create', target, data, letters: letters(area, 'create', data, { account }) });
    return target;
  }
  // record as it stands on screen, data: the fields of the form, whether they changed or not. Returns null when nothing changed.
  // For a whole series the record is the one series() of the calendar returned, its first day stands for all.
  async function patch(area, record, data, { series = false } = {}) {
    if (series && record.master) throw Error('Die Serie ist noch nicht geladen.');
    const next = differs(area, record, data);
    if (!Object.keys(next).length) return null;
    check(area, { ...record, ...next }, record);
    const was = Object.fromEntries(Object.keys(next).map((k) => [k, record[k]]));
    const earlier = open(record.key, 'create', 'patch');
    if (earlier) {
      const merged = await model.change('jobs', earlier.key, (x) => {
        if (!x || !['waiting', 'stopped'].includes(x.state)) return undefined;
        const all = { ...x.data, ...next };
        return { ...x, state: 'waiting', error: '', tries: 0, data: all, ...(x.kind === 'patch' && { was: { ...was, ...x.was } }), letters: letters(area, x.kind, all, { ...record, ...was, ...x.was }) };
      });
      if (merged) return wake(), merged.key;
    }
    const job = await put({ key: uid(), account: record.account, area, kind: 'patch', target: record.key, id: record.id, series, data: next, was, seen: record.version, place: placeOf(record), letters: letters(area, 'patch', next, record) });
    return job?.key ?? null;
  }
  // comment: goes with the cancellation to those who were invited.
  async function remove(area, record, { series = false, comment = '' } = {}) {
    record = whole(record, series);
    const mine = jobsOf(model, record.account).filter((j) => j.target === record.key);
    // Nothing of it has left this browser, so nothing has to be taken back over there.
    if (record.local) {
      for (const j of mine) if (!(await back(j.key))) throw Error('Das ist gerade unterwegs zu Microsoft. Warte einen Moment und lösche es dann.');
      return null;
    }
    for (const j of mine) if (['patch', 'delete', 'cancel'].includes(j.kind)) await back(j.key);
    const to = letters(area, 'delete', {}, record);
    // Only whoever invited others can cancel, and only then somebody reads the comment.
    const cancel = area === 'calendar' && record.mine && to.people.length > 0;
    const was = record.bare ? {} : Object.fromEntries((rules[area]?.sign || []).map((k) => [k, record[k]]));
    const job = await put({ key: uid(), account: record.account, area, kind: cancel ? 'cancel' : 'delete', target: record.key, id: record.id, series, data: { ...(comment && { comment }) }, was, seen: record.version, place: placeOf(record), letters: to });
    return job?.key ?? null;
  }
  // An event from the calendar, or { mail, account, organizer, start, end } for the invitation in a mail whose event is not known yet.
  async function answer(record, reply, { comment = '', send = true, series = false } = {}) {
    record = whole(record, series);
    const target = record.key && !record.mail ? record.key : keyOf(record.account, 'mail-' + record.mail);
    const data = { answer: reply, ...(comment && { comment }), send };
    const said = letters('calendar', 'answer', data, record);
    const earlier = open(target, 'answer');
    if (earlier) {
      const changed = await model.change('jobs', earlier.key, (x) => (x?.state === 'waiting' ? { ...x, data, letters: said } : undefined));
      if (changed) return wake(), changed.key;
    }
    const job = await put({ key: uid(), account: record.account, area: 'calendar', kind: 'answer', target, id: record.mail ? '' : record.id, ...(record.mail && { mail: record.mail }), series, data, was: record.bare || !record.start ? {} : { start: record.start, end: record.end }, seen: record.version, place: placeOf(record), letters: said });
    return job?.key ?? null;
  }
  const remind = (kind, record, data) => put({ key: uid(), account: record.account, area: 'calendar', kind, target: record.key, id: record.id, data });
  const dismiss = (record) => remind('dismiss', record, {});
  const snooze = (record, until) => remind('snooze', record, { until });

  // Only what has not begun can be taken back. false: too late, or not there any more.
  async function back(key) {
    let hit = false;
    const x = await model.change('jobs', key, (j) => (j && ['waiting', 'stopped', 'ask'].includes(j.state) ? ((hit = true), { ...j, state: 'back' }) : undefined));
    if (hit && x) await model.commit({ jobs: { del: [key] } });
    return hit;
  }
  // Somebody changed the same elsewhere. mine: write it all the same, over the version that is known now. theirs: leave it.
  async function decide(key, choice) {
    if (choice !== 'mine') return back(key);
    const j = await model.change('jobs', key, (x) => {
      const now = x?.theirs;
      return x?.state === 'ask' ? { ...x, state: 'waiting', seen: now.version, was: Object.fromEntries(Object.keys(x.was).map((k) => [k, now[k]])), theirs: undefined, error: '' } : undefined;
    });
    if (j) wake();
    return !!j;
  }
  async function again(key) {
    const j = await model.change('jobs', key, (x) => (x?.state === 'stopped' ? { ...x, state: 'waiting', error: '', tries: 0 } : undefined));
    if (j) wake();
    return !!j;
  }
  // letters: whom Microsoft would write to, for the text beside a button before anybody presses it.
  return { create, patch, remove, answer, letters, dismiss, snooze, back, decide, again };
}
