// The tasks of one mailbox, as Microsoft To Do keeps them. They are read list by list, only what changed since the last time.
import { keyOf } from '../core/model.js';
import { dayOf, dayToGraph, fromGraph as moment, localZone, tidyRepeat, toGraph, wall } from '../core/times.js';
import { clean } from './check.js';
import { QUIET, alike, at, differing, gather, link, missing, sorted } from './read.js';
import { markup, plain } from './text.js';

const OFTEN = 5 * 60000;
const APP = 'Briefhafen';
// The two ways to read changes insist on this header, although nothing is sent. Lasting keys are not described for tasks.
const TODO = { ...QUIET, immutable: false };
const CHANGES = { ...TODO, headers: { 'Content-Type': 'application/json' } };

// Midnight of the zone somebody was in when he chose the day, told in UTC. Of another zone the nearest midnight counts.
const dueDay = (x) => {
  const t = moment(x);
  if (t === null) return '';
  return wall(t).slice(11, 16) === '00:00' ? dayOf(t) : dayOf(t + 12 * 36e5, 'UTC');
};
const sourceOf = (l) => l && { mail: l.applicationName === APP ? l.externalId || '' : '', link: link(l.webUrl), name: clean(l.displayName) || clean(l.applicationName) };
function taskOf(account, list, t, old) {
  const html = t.body?.contentType?.toLowerCase() === 'html';
  return {
    key: keyOf(account, t.id),
    account,
    id: t.id,
    list,
    version: t.lastModifiedDateTime || '',
    created: Date.parse(t.createdDateTime) || 0,
    title: clean(t.title),
    text: html ? plain(t.body.content) : (t.body?.content || '').trim(),
    done: t.status === 'completed',
    status: t.status || 'notStarted',
    important: t.importance === 'high',
    due: dueDay(t.dueDateTime),
    remind: t.isReminderOn ? moment(t.reminderDateTime) : null,
    doneAt: moment(t.completedDateTime),
    repeat: t.recurrence?.pattern ? tidyRepeat(t.recurrence) : null,
    files: !!t.hasAttachments,
    categories: t.categories || [],
    // Whether the list of changes brings it along, no page says.
    source: t.linkedResources ? sourceOf(t.linkedResources[0]) || null : old?.source || null,
  };
}
function toGraphTask(data) {
  const out = {};
  if ('title' in data) out.title = data.title;
  if ('text' in data) out.body = { contentType: 'html', content: markup(data.text) };
  if ('due' in data) out.dueDateTime = data.due ? dayToGraph(data.due, localZone()) : null;
  if ('remind' in data) Object.assign(out, data.remind === null ? { isReminderOn: false } : { isReminderOn: true, reminderDateTime: toGraph(data.remind, 'UTC') });
  if ('done' in data) out.status = data.done ? 'completed' : 'notStarted';
  if ('important' in data) out.importance = data.important ? 'high' : 'normal';
  if ('categories' in data) out.categories = data.categories;
  return out;
}
export const taskRules = (model) => ({
  together: [],
  sign: ['title', 'text'],
  // Without another choice it goes where To Do puts it.
  tidy: (data, record) => (record.key || data.list ? data : { ...data, list: model.all('lists').find((l) => l.account === record.account && l.kind === 'default')?.id || '' }),
  problems(x, record) {
    const out = [];
    if (!x.title?.trim()) out.push('Gib der Aufgabe einen Namen.');
    if (!record && !x.list) out.push('Die Listen sind noch nicht geladen. Versuche es gleich noch einmal.');
    if (!record && model.all('lists').some((l) => l.id === x.list && l.kind === 'flagged')) out.push('In dieser Liste stehen nur gekennzeichnete Mails.');
    if (x.due && !/^\d{4}-\d\d-\d\d$/.test(x.due)) out.push('Die Fälligkeit ist kein Datum.');
    // It would get another name over there by moving, and nothing here would find it again.
    if (record && x.list !== record.list) out.push('Eine Aufgabe bleibt in ihrer Liste.');
    return out;
  },
});
// A mail as the beginning of a task. The link to it is fetched when the task goes out.
export const taskFromMail = (m) => ({ title: m.subject || 'Mail von ' + (m.from.name || m.from.address), source: { mail: m.id, link: '', name: m.from.name || m.from.address } });

export function createTasks({ model, account, client, now = () => Date.now() }) {
  const id = account.key;
  const mine = () => model.all('tasks').filter((t) => t.account === id);
  const lists = () => model.all('lists').filter((l) => l.account === id);
  const listOf = (ref) => model.get('lists', keyOf(id, ref));
  const home = (ref) => '/me/todo/lists/' + at(ref) + '/tasks';
  const path = (j) => home(j.place.list) + '/' + at(j.id);
  const KINDS = { defaultList: 'default', flaggedEmails: 'flagged' };

  let listed = 0;
  async function names(rest) {
    const found = await gather(client, '/me/todo/lists', TODO, rest);
    if (!found) return false;
    const records = found.map((l) => ({ link: '', at: 0, dirty: false, ...listOf(l.id), key: keyOf(id, l.id), account: id, id: l.id, name: clean(l.displayName) || 'Liste', kind: KINDS[l.wellknownListName] || '', own: l.isOwner !== false, shared: !!l.isShared }));
    const here = new Set(records.map((l) => l.id));
    await model.commit(() => {
      const gone = lists().filter((l) => !here.has(l.id));
      const put = differing(model, 'lists', records);
      if (!model.get('accounts', id) || !(put.length || gone.length)) return {};
      return { lists: { put, del: gone.map((l) => l.key) }, tasks: { del: mine().filter((t) => !here.has(t.list)).map((t) => t.key) } };
    });
    listed = now();
    return true;
  }
  // The changes of one list since the last time, all of them or none.
  async function changes(key, rest, again = true) {
    const l = model.get('lists', key);
    if (!l) return true;
    let found;
    try {
      found = await gather(client, l.link || home(l.id) + '/delta', { ...CHANGES, prefer: ['odata.maxpagesize=100'] }, rest);
    } catch (e) {
      if (e.kind === 'gone') return (listed = 0), true;
      if (e.kind !== 'stale' || !again) throw e;
      await model.commit(() => (model.get('lists', key) ? { lists: { put: [{ ...model.get('lists', key), link: '' }] } } : {}));
      return changes(key, rest, false);
    }
    if (!found) return false;
    await model.commit(() => {
      const current = model.get('lists', key);
      if (!current) return {};
      const last = new Map(found.map((t) => [t.id, t]));
      const put = differing(model, 'tasks', [...last.values()].filter((t) => !t['@removed']).map((t) => taskOf(id, l.id, t, model.get('tasks', keyOf(id, t.id)))));
      // The first round names everything there is, so what it does not name is gone.
      const del = mine().filter((t) => t.list === l.id && (l.link ? last.get(t.id)?.['@removed'] : !last.has(t.id) || last.get(t.id)['@removed'])).map((t) => t.key);
      return { lists: { put: [{ ...current, link: found.delta, at: now(), dirty: false }] }, ...((put.length || del.length) && { tasks: { put, del } }) };
    });
    return true;
  }
  async function read({ view = null, quick = false, rest = () => true } = {}) {
    const old = (t) => Math.abs(now() - t) >= OFTEN;
    if (!lists().length || (old(listed) && !quick)) if (!(await names(rest))) return false;
    let n = 0;
    for (const { key } of lists().filter((l) => l.kind !== 'flagged')) {
      const l = model.get('lists', key);
      // Whoever looks at the tasks sees what somebody else ticks off within the minute.
      if (!l || !(l.dirty || !l.link || (old(l.at) && !quick) || (view && now() - l.at >= 50000))) continue;
      if (n++ && !rest()) return false;
      if (!(await changes(key, rest))) return false;
    }
    return true;
  }
  // Steps, files and the way back to a mail. Shown only, changed in To Do.
  async function details(task) {
    if (task.local) return { steps: [], files: [], source: task.source || null };
    const p = home(task.list) + '/' + at(task.id);
    const get = async (part) => (await client.call('GET', p + '/' + part, { ...TODO, background: false }))?.value || [];
    const [steps, files, links] = await Promise.all([get('checklistItems'), task.files ? get('attachments') : [], task.source ? [] : get('linkedResources')]);
    return { steps: steps.map((s) => ({ text: clean(s.displayName), done: !!s.isChecked })), files: files.map((f) => ({ name: clean(f.name) || 'Anhang', size: f.size || 0 })), source: task.source || sourceOf(links[0]) || null };
  }

  const like = (r, j) => r.list === j.data.list && alike(r.title, j.data.title) && (r.source?.mail || '') === (j.data.source?.mail || '');
  const area = {
    name: 'tasks',
    calm: (j) => j.kind !== 'create',
    twins: (j) => mine().filter((r) => like(r, j)),
    fresh: async (j) => {
      const t = await client.call('GET', path(j), TODO).catch(missing);
      return t && taskOf(id, j.place.list, t, model.get('tasks', keyOf(id, j.id)));
    },
    there: async (j) => !!(await area.fresh(j)),
    async find(j) {
      await changes(keyOf(id, j.data.list));
      return area.twins(j).find((r) => !j.before?.includes(r.id) && !r.former) || null;
    },
    same: (field, a, b) => (field === 'categories' ? alike(sorted(a), sorted(b)) : alike(a, b)),
    send: {
      async create(j) {
        const { source } = j.data;
        const mail = source?.mail && !source.link && (await client.call('GET', '/me/messages/' + at(source.mail) + '?$select=webLink', QUIET).catch(missing));
        const linkedResources = source && [{ ...((source.link || mail?.webLink) && { webUrl: source.link || mail.webLink }), applicationName: APP, displayName: source.name || j.data.title, externalId: source.mail }];
        return taskOf(id, j.data.list, await client.call('POST', home(j.data.list), { ...TODO, body: { ...toGraphTask(j.data), ...(linkedResources && { linkedResources }) } }), { source });
      },
      patch: async (j, record) => taskOf(id, record.list, await client.call('PATCH', path(j), { ...TODO, repeat: false, body: toGraphTask(j.data) }), record),
      delete: async (j) => (await client.call('DELETE', path(j), { ...TODO, repeat: false }), null),
    },
    // What comes next in a row of tasks only Microsoft knows.
    settle(j, record) {
      const l = record?.repeat && j.data.done && listOf(record.list);
      return l ? { lists: { put: [{ ...l, dirty: true }] } } : {};
    },
  };
  return { ...area, read, details };
}
export const overdue = (task, day) => !task.done && !!task.due && task.due < day;
