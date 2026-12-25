import { h, icon, button, field, size } from './dom.js';
import { input, areaText, pair, pick, check, checked, categories, editDialog, saveRecord, readTime } from './forms.js';
import { records, tags, fact, editable } from './records.js';
import { fullDate } from './view.js';
import { plainDay } from './days.js';
import { plain } from './reader.js';
import { keyOf } from '../core/model.js';
import { wall, repeatText } from '../core/times.js';
import { overdue, taskFromMail } from '../mail/tasks.js';
import { exportButton } from './transfer.js';

const lines = [
  ['Titel', (r) => r.title], ['Text', (r) => r.text], ['Fälligkeit', (r) => r.due && plainDay(r.due)],
  ['Erinnerung', (r) => r.remind && fullDate(r.remind)], ['Erledigt', (r) => r.done ? 'ja' : 'nein'],
  ['Wichtig', (r) => r.important ? 'ja' : 'nein'], ['Kategorien', tags],
];
const detail = (t, today) => [t.done ? 'Erledigt' : overdue(t, today) ? 'Überfällig' : t.due === today ? 'Heute' : t.important && 'Wichtig', t.due && plainDay(t.due), t.remind && 'Mit Erinnerung'].filter(Boolean).join(' · ');
export function createTasksView(app) {
  const available = () => app.model.all('lists').filter((l) => l.kind !== 'flagged' && app.isOn(app.account(l), 'tasks')).sort((a, b) => (b.kind === 'default') - (a.kind === 'default'));
  const listOf = (r) => app.model.get('lists', keyOf(r.account, r.list));
  async function edit(record, { mail, filter } = {}) {
    const lists = available().filter((l) => !mail || l.account === mail.account);
    if (!lists.length) throw Error('Die Aufgabenlisten sind noch nicht geladen.');
    const c = record || (mail ? taskFromMail(mail) : {});
    const save = saveRecord(app, 'tasks', record);
    const list = pick(lists.map((l) => [l.key, l.name + ' · ' + app.account(l).address]), record ? listOf(record)?.key : lists.find((l) => l.key === filter || l.account === filter?.slice(8))?.key);
    list.disabled = !!record;
    const title = input(c.title);
    const text = areaText(c.text);
    const due = input(c.due, 'date');
    const remind = input(c.remind ? wall(c.remind).slice(0, 16) : '', 'datetime-local');
    const done = check('Erledigt', c.done);
    const important = check('Wichtig', c.important);
    const cats = categories(c);
    const key = await editDialog({
      title: record ? 'Aufgabe bearbeiten' : 'Neue Aufgabe', focus: title,
      body: [
        field('Aufgabe', title), field('Liste', list), mail && h('p', { class: 'soft' }, 'Verknüpft mit der Nachricht von ' + c.source.name + '.'),
        pair(field('Fällig am', due), field('Erinnern am', remind, 'In deiner Ortszeit, solange ein Tab offen ist')),
        pair(important, done), c.repeat && h('p', {}, 'Wiederholung wie in To Do · ' + repeatText(c.repeat)),
        field('Beschreibung', text), cats.field,
      ],
      run: () => {
        const l = app.model.get('lists', list.value);
        if (!l || l.kind === 'flagged') throw Error('Wähle eine verfügbare Aufgabenliste.');
        return save(l.account, {
          title: title.value.trim(), text: text.value, list: l.id, done: checked(done), important: checked(important),
          due: due.value, remind: remind.value ? readTime(remind.value, undefined, c.remind) : null, categories: cats.read(),
          ...(mail && { source: c.source }),
        });
      },
    });
    if (key) app.showItem('tasks', key);
  }
  app.register({
    mailTask: { label: 'Aufgabe aus Nachricht', icon: 'bell', when: ({ message: m }) => !!m && !m.draft && app.isOn(app.account(m), 'tasks'), run: ({ message }) => edit(null, { mail: message }) },
    doneTask: {
      area: 'tasks', label: (t) => t.record?.done ? 'Wieder öffnen' : 'Erledigt', icon: 'check', key: 'e', when: (t) => editable(t.record),
      run: ({ record }) => app.changes.patch('tasks', record, { done: !record.done }),
    },
  });
  const source = (t, s) => {
    if (!s) return null;
    const mail = s.mail && app.message(keyOf(t.account, s.mail));
    if (mail) return button('Nachricht öffnen', 'mail', () => app.attempt(() => app.showMail(mail)));
    return s.link && h('a', { href: s.link, target: '_blank', rel: 'noopener noreferrer' }, s.name || 'Quelle öffnen', ' · ', new URL(s.link).hostname);
  };
  function draw(t, today) {
    const more = h('div', { class: 'task-details' }, source(t, t.source));
    const show = () => app.engine(t.account).areas.tasks.details(t).then(({ steps, files, source: link }) => {
      if (!more.isConnected) return;
      more.replaceChildren(...[
        source(t, link),
        steps.length > 0 && h('div', {}, h('b', {}, 'Schritte aus To Do'), steps.map((s) => h('p', {}, s.done ? 'Erledigt · ' : 'Offen · ', s.text))),
        files.length > 0 && h('div', {}, h('b', {}, 'Anhänge in To Do'), files.map((f) => h('p', {}, f.name + ' · ' + size(f.size)))),
      ].filter(Boolean));
    }, (e) => {
      more.replaceChildren(...[source(t, t.source), h('p', { class: 'soft' }, 'Unterpunkte und Anhänge sind nicht geladen. ' + e.message), button('Noch einmal', 'refresh-cw', show)].filter(Boolean));
    });
    if (!t.local) show();
    return [
      h('p', { class: overdue(t, today) ? 'urgent' : 'soft' }, detail(t, today) || 'Offen'),
      h('dl', { class: 'properties' }, fact('Liste', listOf(t)?.name), fact('Erinnerung', t.remind && fullDate(t.remind)), fact('Wiederholung', repeatText(t.repeat)), fact('Wichtigkeit', t.important && 'Wichtig'), fact('Abgeschlossen', t.doneAt && fullDate(t.doneAt)), fact('Kategorien', tags(t))),
      t.text && plain(t.text), more, exportButton('tasks', t),
    ];
  }
  return records(app, 'tasks', {
    one: 'Aufgabe', newLabel: 'Neue Aufgabe', all: 'Alle Aufgaben', symbol: 'list-checks', empty: 'Wähle eine Aufgabe aus.',
    title: (t) => t.title, draw, match: (r, q) => [r.title, r.text, tags(r), listOf(r)?.name].join(' ').toLowerCase().includes(q),
    lines, edit, order: (a, b) => !!a.done - !!b.done || (a.due || 'z').localeCompare(b.due || 'z') || !!b.important - !!a.important || a.title.localeCompare(b.title, 'de'),
    buttons: ['doneTask'],
    badge: (t, today) => h('span', { class: overdue(t, today) ? 'urgent' : 'soft' }, icon(t.done ? 'circle-check' : t.important ? 'flag' : 'circle')),
    sub: (r, today) => detail(r, today) || listOf(r)?.name,
    groups: (_, today) => [
      { key: 'open', label: 'Offen', icon: 'circle', test: (r) => !r.done },
      { key: 'today', label: 'Heute und überfällig', icon: 'clock', test: (r) => !r.done && r.due && r.due <= today },
      { key: 'important', label: 'Wichtig', icon: 'flag', test: (r) => r.important && !r.done },
      { key: 'done', label: 'Erledigt', icon: 'check', test: (r) => r.done },
      ...available().map((l) => ({ key: l.key, label: l.name, icon: 'list', test: (r) => r.account === l.account && r.list === l.id })),
    ],
  });
}
