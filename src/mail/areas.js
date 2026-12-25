// Calendar, contacts, tasks and notes beside the mail: which of them a mailbox has, and their turn in its sync.
// They run after the mail, one after another. What goes wrong in one of them stays with it.
import { GraphError } from './graph.js';
import { areasIn } from './login.js';
import { createQueue } from './queue.js';
import { calendarRules, createCalendar } from './calendar.js';
import { contactRules, createContacts } from './contacts.js';
import { createTasks, taskRules } from './tasks.js';
import { createNotes, noteRules } from './notes.js';
import { createOnenote } from './onenote.js';

export const AREAS = {
  calendar: { name: 'Kalender', tables: ['calendars', 'events'] },
  contacts: { name: 'Kontakte', tables: ['contacts'] },
  tasks: { name: 'Erinnerungen', tables: ['lists', 'tasks'] },
  notes: { name: 'Notizen', tables: ['notes'] },
  onenote: { name: 'OneNote', tables: ['onenote'], under: 'notes' },
  mailbox: { name: 'Regeln und Abwesenheit', tables: [] },
};
export const isOn = (account, area) => !!account?.areas?.[area]?.on;
export const areasOn = (account) => Object.keys(AREAS).filter((a) => isOn(account, a));
export const rulesOf = (model) => ({ calendar: calendarRules(model), contacts: contactRules(model), tasks: taskRules(model), notes: noteRules(model) });

// ---- on and off ----
// Everything about it is written with change(), because a sync in another tab writes to the same record.
const mark = (model, key, f) => model.change('accounts', key, (a) => a && { ...a, areas: { ...a.areas, ...f(a) } });
const NOT_GIVEN = 'Microsoft hat das Recht dafür nicht gegeben.';
// a: the mailbox as finish() returns it, with the rights it really has, the area somebody just switched on, and all that were asked for.
// One nobody asked for stays as it is. Its right may lie in the keys of another tab.
export async function signedIn(model, a) {
  const { area, asked = Object.keys(AREAS), ...data } = a;
  const given = areasIn(a.scope);
  await model.change('accounts', a.key, (old) => {
    const areas = { ...old?.areas };
    for (const k of Object.keys(AREAS)) {
      if (k === area) areas[k] = given.includes(k) ? { on: true } : { on: false, why: NOT_GIVEN };
      else if (areas[k]?.on && asked.includes(k) && !given.includes(k)) areas[k] = { on: false, why: NOT_GIVEN };
    }
    return { ...old, ...data, areas };
  });
}
// The way back from Microsoft brought a refusal. The area stays off and says why, everything else is as it was.
export const turnedDown = (model, { account, area, message }) => (area && model.get('accounts', account) ? mark(model, account, () => ({ [area]: { on: false, why: message } })) : undefined);
// Without a visit to Microsoft, where the right is there already.
export const switchOn = (model, key, area) => mark(model, key, () => ({ [area]: { on: true } }));
// Somebody does not want it any more. What was loaded goes from this browser, and what still waited goes with it.
export async function switchOff(model, key, area) {
  const all = [area, ...Object.keys(AREAS).filter((k) => AREAS[k].under === area)];
  await mark(model, key, () => Object.fromEntries(all.map((k) => [k, { on: false }])));
  await model.commit(() => {
    const out = {};
    const texts = [];
    for (const t of all.flatMap((k) => AREAS[k].tables)) {
      const del = model.all(t).filter((x) => x.account === key).map((x) => x.key);
      if (del.length) out[t] = { del }, texts.push(...del);
    }
    const jobs = model.all('jobs').filter((j) => j.account === key && all.includes(j.area)).map((j) => j.key);
    return { ...out, ...(jobs.length && { jobs: { del: jobs } }), ...(texts.length && { bodies: { del: texts } }) };
  });
}
// Changes Microsoft does not know yet, for the question before they get lost.
export const waiting = (model, key, area) => model.all('jobs').filter((j) => j.account === key && (!area || j.area === area) && !['dismiss', 'snooze'].includes(j.kind) && j.state !== 'back').length;

const STOP = ['login', 'offline', 'busy'];
// client: the one of the mail, so that both share its places and its pauses. noteClient: one of its own for OneNote.
// allowed: () => the areas for which the keys of this tab are good
export function createAreas({ model, account, client, noteClient = client, allowed = () => Object.keys(AREAS), calls, now = () => Date.now(), notify = () => {} }) {
  const id = account.key;
  const parts = { model, account, client, now, notify };
  const area = { calendar: createCalendar(parts), contacts: createContacts(parts), tasks: createTasks(parts), notes: createNotes(parts) };
  const queue = Object.fromEntries(Object.entries(area).map(([k, x]) => [k, createQueue({ ...parts, area: x })]));
  const errors = new Map(); // by area, gone after the next run that went well

  // Microsoft does not let us in there. Only this area goes, and nothing that was written is thrown away.
  async function shut(name, e) {
    await mark(model, id, () => ({ [name]: { on: false, why: e.message } }));
    await model.commit(() => {
      const put = model.all('jobs').filter((j) => j.account === id && j.area === name && j.state !== 'back').map((j) => ({ ...j, state: 'stopped', error: e.message }));
      return put.length ? { jobs: { put } } : {};
    });
    notify({ kind: 'area', area: name, account: id, text: `${AREAS[name].name} ist wieder ausgeschaltet. ${e.message}` });
  }
  // view: { calendar: { from, to }, tasks: true, ... } names what is on screen. false: it gave way, something is left to do.
  async function run({ view = {}, quick = false, rest = () => true } = {}) {
    const order = Object.keys(area).sort((a, b) => !!view[b] - !!view[a]);
    for (const name of order) {
      const a = model.get('accounts', id);
      if (!a) return true;
      if (!isOn(a, name)) continue;
      // The keys of this tab are older than the switch. That is no refusal, a new sign-in gets them.
      if (!allowed().includes(name)) {
        errors.set(name, new GraphError('login'));
        continue;
      }
      if (!rest()) return false;
      try {
        if (!(await queue[name].run(rest)) || !(await area[name].read({ view: view[name] || null, quick, rest }))) return false;
        errors.delete(name);
      } catch (e) {
        if (!e.kind) throw e;
        errors.set(name, e);
        if (e.kind === 'right') await shut(name, e);
        // The next one would fare the same.
        if (STOP.includes(e.kind)) return true;
      }
    }
    return true;
  }
  const onenote = createOnenote({ model, account, client: noteClient, now, calls });
  // Only the way in counts here. A single section that is closed must not take the books away.
  const tree = onenote.tree;
  onenote.tree = async () => {
    try {
      await tree();
      errors.delete('onenote');
    } catch (e) {
      if (e.kind === 'right') await shut('onenote', e);
      throw e;
    }
  };
  return { run, errors, ...area, onenote };
}
