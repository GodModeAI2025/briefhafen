// What Microsoft does not know yet, said beside the record it belongs to, the same for all areas. Every button that sends mail stands under the names it goes to.
import { h, icon, button, ask } from './dom.js';
import { nameOfPerson } from './list.js';

const MANY = 8;
// Whom Microsoft writes to, for the text above a button. Nothing when it writes to nobody.
export function lettersText({ people, sure } = { people: [], sure: true }, start = 'Microsoft schreibt dann an') {
  if (!people.length) return sure ? null : h('p', {}, 'Ob Microsoft die Eingeladenen benachrichtigt, ist nicht bekannt.');
  const names = people.map((p) => (p.name && p.name !== p.address ? `${nameOfPerson(p)} (${p.address})` : p.address));
  if (names.length <= MANY) return h('p', { class: 'letters' }, start + ' ' + (names.length > 1 ? names.slice(0, -1).join(', ') + ' und ' + names.at(-1) : names[0]) + '.');
  return h('details', { class: 'letters' }, h('summary', {}, `${start} ${names.length} Personen`), h('p', {}, names.join(', ')));
}

const WHAT = { create: 'Das ist neu und', patch: 'Deine Änderung', delete: 'Dein Löschen', cancel: 'Deine Absage', answer: 'Deine Antwort' };
const FORCE = { patch: 'Meine Fassung nehmen', delete: 'Trotzdem löschen', cancel: 'Trotzdem absagen', answer: 'Trotzdem antworten' };
const LEAVE = { patch: 'Andere Fassung behalten', delete: 'Nicht löschen', cancel: 'Nicht absagen', answer: 'Nicht antworten' };

// record: as app.one() returns it. lines: [label, (record) => text], the fields in words, for the two versions beside each other.
// done: what to do after a button worked.
export function pendingBox(app, record, lines, done = () => {}) {
  const p = record.pending;
  const job = p && app.model.get('jobs', p.key);
  if (!job) return null;
  const account = app.account(record);
  const { kind } = job;
  const what = WHAT[kind];
  // One press is one decision. The second one finds the buttons locked, and after it another state.
  const act = (label, run, props = {}) => {
    const b = button(label, null, () => app.attempt(async () => {
      const all = [...b.closest('.pending').querySelectorAll('button')];
      all.forEach((x) => (x.disabled = true));
      try {
        if ((await run()) === false) throw Error('Das hat sich gerade geändert. Sieh noch einmal nach.');
      } finally {
        all.forEach((x) => (x.disabled = false));
        done();
      }
    }), props);
    return b;
  };
  const back = async () => {
    const fresh = kind === 'create';
    if (fresh && !(await ask('Verwerfen?', `„${record.title || record.name || 'Ohne Namen'}“ liegt nur hier. Verwirfst du es, ist es weg.`, 'Verwerfen', { danger: true }))) return;
    return app.changes.back(p.key);
  };
  const box = (name, text, ...rest) => h('div', { class: 'pending ' + (name === 'triangle-alert' ? 'warning' : 'hint'), role: 'note', 'aria-label': 'Noch nicht bei Microsoft' }, icon(name), h('div', {}, h('p', {}, text), rest));
  const buttons = (...list) => h('div', { class: 'pending-buttons' }, list);

  if (p.state === 'waiting') {
    const { areas, error } = app.engine(account.key);
    const trouble = areas.errors.get(job.area) || error;
    const apart = !app.linked(account) || trouble?.kind === 'login';
    // Without net nobody got as far as this change, so the reason stands only at the mailbox.
    const why = p.error || trouble?.message;
    const when = apart ? `${what} geht hinaus, sobald das Postfach verbunden ist.` : why ? `${what} wartet noch. ${why} Briefhafen versucht es von selbst wieder, solange diese Seite offen ist.` : `${what} geht mit dem nächsten Abgleich hinaus.`;
    return box('clock-arrow-up', when, lettersText(p.letters), buttons(act(kind === 'create' ? 'Verwerfen' : 'Zurücknehmen', back), apart && button('Verbinden', null, () => app.attempt(() => app.reconnect(account)))));
  }
  if (p.state === 'running') return box('clock-arrow-up', `${what} ist gerade auf dem Weg zu Microsoft und lässt sich nicht mehr zurücknehmen.`);
  if (p.state === 'lost') return box('clock-arrow-up', p.error || 'Microsoft hat nicht geantwortet. Ob es angekommen ist, sieht Briefhafen nach.');
  if (p.state === 'stopped')
    return box('triangle-alert', `${what} ${kind === 'create' ? 'liegt nur hier' : 'ist nicht angekommen'}. ${p.error}`, lettersText(p.letters), buttons(act('Noch einmal versuchen', () => app.changes.again(p.key), { class: 'main' }), act('Verwerfen', back)));
  // ask: somebody else was faster
  const { theirs } = job;
  const mine = { ...theirs, ...(kind === 'patch' ? job.data : job.was) };
  const rows = lines.map(([label, text]) => [label, text(mine), text(theirs)]).filter(([, a, b]) => a !== b);
  return box('triangle-alert', 'Das wurde inzwischen woanders geändert. Entscheide, was gelten soll.',
    rows.length > 0 && h('table', { class: 'versions' },
      h('thead', {}, h('tr', {}, h('td'), h('th', { scope: 'col' }, kind === 'patch' ? 'Deine Fassung' : 'Wie du es gesehen hast'), h('th', { scope: 'col' }, kind === 'patch' ? 'Die andere Fassung' : 'Wie es jetzt ist'))),
      h('tbody', {}, rows.map(([label, a, b]) => h('tr', {}, h('th', { scope: 'row' }, label), h('td', {}, a || 'leer'), h('td', {}, b || 'leer'))))),
    lettersText(p.letters, (kind === 'patch' ? 'Nimmst du deine Fassung' : 'Bleibst du dabei') + ', schreibt Microsoft an'),
    buttons(act(FORCE[kind], () => app.changes.decide(p.key, 'mine'), { class: 'main' }), act(LEAVE[kind], () => app.changes.decide(p.key, 'theirs'))));
}
