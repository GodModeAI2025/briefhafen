// Carries out the jobs of one area of one mailbox, one after another. The rules are those of the outbox:
// It is written down before anything leaves, nothing is sent twice, and when no answer came, somebody looks first.
import { GraphError } from './graph.js';
import { TABLE, jobsOf } from '../core/jobs.js';

// How long something may still turn up over there before it is sent a second time.
export const PATIENCE = 2 * 60000;
const GONE = 'Das gibt es im Postfach nicht mehr.';
const LATER = ['offline', 'login', 'busy'];
const later = (e) => LATER.includes(e.kind);

// area: what calendar.js, contacts.js, tasks.js and notes.js have in common
//   name                 calendar, contacts, tasks, notes
//   send[kind](job, record)  carries it out and returns the record as it is now, null when nothing of it is left
//   fresh(job)           the record as the mailbox has it now, null: not there
//   find(job)            something new whose answer got lost: the record, or null
//   twins(job)           what already looked like it here before it was sent, none of these is the lost one
//   there(job)           whether something that was to be deleted is still there
//   same(field, a, b)    whether two values mean the same
//   calm(job)            true: a second attempt harms nobody and writes to nobody
//   guarded              Microsoft itself refuses to write over a newer version
//   refuse(job, record)  a reason not to send it at all, seen from the fresh record
//   rescue(job, error)   true: it took care of what was refused
//   settle(job, record)  changes for the store that go with it
//   keep(record)         the record as it is stored, when more was fetched than that
export function createQueue({ model, account, area, now = () => Date.now(), notify = () => {} }) {
  const { name, keep = (r) => r, twins = () => [] } = area;
  const table = TABLE[name];
  const mine = () => jobsOf(model, account.key, name);
  const set = (j, data) => model.change('jobs', j.key, (x) => x && { ...x, ...data });
  const tell = (kind, j, text = '') => notify({ kind, area: name, account: account.key, key: j.target, job: j.key, text, letters: j.letters });
  // Waiting for the clock of a reminder or put off: nobody is asked about it and nobody hears of it.
  const small = (j) => j.kind === 'dismiss' || j.kind === 'snooze';

  // The job is through. In one step it disappears and what the mailbox holds now takes its place.
  const done = (j, record) =>
    model.commit(() => {
      if (!model.get('accounts', account.key)) return {};
      const more = area.settle?.(j, record) || {};
      const former = j.kind === 'create' ? j.target : model.get(table, j.target)?.former;
      const put = record ? [{ ...keep(record), ...(former && { former }) }] : [];
      const del = record || j.kind === 'create' ? [] : [j.target, ...model.all(table).filter((r) => r.account === account.key && j.id && r.master === j.id).map((r) => r.key)];
      // What waits behind it belongs to the record that came out of it, and builds on the version it made.
      const behind = mine().filter((x) => x.key !== j.key && x.target === j.target);
      const jobs = record ? { put: behind.map((x) => ({ ...x, target: record.key, id: record.id, seen: record.version })), del: [j.key] } : { del: [j.key, ...behind.map((x) => x.key)] };
      return { ...more, jobs, [table]: { put: [...put, ...(more[table]?.put || [])], del: [...del, ...(more[table]?.del || [])] } };
    });
  // Microsoft said no. Something new stays with its text, a change goes and the mailbox shows as it is.
  async function reject(j, e, record) {
    if (small(j)) return model.commit({ jobs: { del: [j.key] } });
    const text = e.kind === 'gone' ? GONE : e.message;
    if (j.kind === 'create') {
      await set(j, { state: 'stopped', error: text });
      return tell('held', j, text + ' Es liegt noch hier. Du kannst es ändern und noch einmal sichern.');
    }
    if (await area.rescue?.(j, e)) return;
    if (record === undefined && e.kind === 'gone') record = null;
    // Not even readable any more: that is not about this one change, the whole area is meant.
    if (record === undefined) record = await area.fresh(j);
    await model.commit(() => ({ jobs: { del: [j.key] }, ...(model.get('accounts', account.key) && { [table]: record ? { put: [{ ...keep(record), former: model.get(table, j.target)?.former }] } : { del: [j.target] } }) }));
    tell('rejected', j, text + (record ? ' Der alte Stand ist wieder da.' : ''));
  }
  // The changed fields that somebody else has changed too since they were last on screen here.
  const clash = (j, r) => (r.version === j.seen ? [] : Object.keys(j.was || {}).filter((k) => !area.same(k, r[k], j.was[k]) && !(k in j.data && area.same(k, r[k], j.data[k]))));
  const through = (j, r) => (j.kind === 'answer' ? r.answer === j.data.answer : j.kind === 'patch' && Object.keys(j.data).every((k) => area.same(k, r[k], j.data[k])));

  // What became of a job whose answer never came. true: settled, or free to be sent again. false: it has to wait.
  async function look(j) {
    if (j.kind === 'create') {
      const r = await area.find(j);
      if (r) return await done(j, r), true;
    } else if (['delete', 'cancel'].includes(j.kind) || j.data.answer === 'declined') {
      // What is declined may leave the calendar and still be found by its name, without a word about the answer.
      if (!(await area.there(j))) return await done(j, null), true;
    }
    if (j.kind === 'patch' || j.kind === 'answer') {
      const r = await area.fresh(j);
      if (!r || through(j, r)) return await done(j, r), true;
    }
    if (!area.calm(j) && Math.abs(now() - j.tried) < PATIENCE) {
      await set(j, { state: 'lost', error: 'Microsoft hat nicht geantwortet. Ob es angekommen ist, sieht Briefhafen jede Minute nach.' });
      return false;
    }
    await set(j, { state: 'waiting', error: '' });
    return true;
  }
  async function send(j) {
    let record;
    if (!small(j) && j.kind !== 'create' && !area.guarded) {
      record = await area.fresh(j);
      if (!record) return ['patch', 'answer'].includes(j.kind) ? reject(j, new GraphError('gone')) : done(j, null);
      // The mail with an invitation leads to its event only now.
      if (!j.id) j = await set(j, { id: record.id, target: record.key, place: { ...j.place, calendar: record.calendar, start: record.start, end: record.end } });
      if (!j) return;
      if (through(j, record)) return done(j, record);
      const both = clash(j, record);
      if (both.length) {
        const text = 'Das wurde inzwischen woanders geändert.';
        if (await model.change('jobs', j.key, (x) => (x?.state === 'waiting' ? { ...x, state: 'ask', theirs: record, fields: both, error: text } : undefined))) tell('ask', j, text + ' Entscheide, welche Fassung bleibt.');
        return;
      }
      const no = area.refuse?.(j, record);
      if (no) return reject(j, Error(no), record);
    }
    // From here on a lost answer may hide something that did happen. Written down first, in case this tab dies.
    // Taken back a moment ago, or changed while the look was under way: the next round sees it as it is then.
    j = await model.change('jobs', j.key, (x) => (x?.state === 'waiting' ? { ...x, state: 'running', tried: now(), tries: (x.tries || 0) + 1, before: x.before || twins(x).map((r) => r.id), error: '' } : undefined));
    if (!j) return;
    const made = await area.send[j.kind](j, record);
    if (small(j)) return model.commit({ jobs: { del: [j.key] } });
    await done(j, made);
    if (j.letters?.people.length) tell('mailed', j);
  }
  async function trouble(j, e) {
    if (e.kind === 'unsure') {
      // At once: mostly it has arrived. Only the first time it goes out again right away.
      await set(j, { state: 'lost' });
      return (await look(j)) && j.tries < 2;
    }
    // Nothing has happened yet, or nothing came of it.
    if (later(e)) {
      if (j.state === 'running') await set(j, { state: 'waiting', error: e.message });
      throw e;
    }
    // A second attempt may be refused because the first one went through.
    if (j.state === 'running' && j.tries > 1 && !small(j)) {
      await set(j, { state: 'lost' });
      await look({ ...j, tried: 0 });
      if (!model.get('jobs', j.key)) return true;
    }
    await reject(j, e);
  }

  // false: somebody waits for something else, the rest has its turn after that.
  async function run(rest = () => true) {
    const dead = mine().filter((j) => j.state === 'back');
    if (dead.length) await model.commit({ jobs: { del: dead.map((j) => j.key) } });
    // Each one gets its turn once per run, whatever comes of it.
    const had = new Set();
    for (let first = true; ; first = false) {
      // Whatever is stuck holds up only what builds on it.
      const stuck = new Set();
      const next = mine().find((j) => {
        const free = !stuck.has(j.target) && !had.has(j.key) && ['waiting', 'running', 'lost'].includes(j.state);
        if (!free) stuck.add(j.target);
        return free;
      });
      if (!next) return true;
      if (!first && !rest()) return false;
      had.add(next.key);
      try {
        // Under way since before this run means: a tab died in the middle of it.
        if (next.state === 'waiting') await send(next);
        else if (await look(next)) had.delete(next.key);
      } catch (e) {
        const j = model.get('jobs', next.key);
        if (!e.kind) throw e;
        if (j && (await trouble(j, e))) had.delete(j.key);
      }
    }
  }
  return { run };
}
