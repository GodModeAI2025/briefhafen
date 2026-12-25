// Änderungen dieser Einstellungen wirken auf das ganze Postfach, auch bei geschlossenem Tab.
import { h, field, dialog, button, ask, toast } from './dom.js';
import { editDialog, pair, input, pick, check, checked, areaText, readTime } from './forms.js';
import { allowed } from '../mail/login.js';
import { plain, markup, styled } from '../mail/text.js';
import { validAddress } from '../mail/outbox.js';
import { wall, fromGraph, toGraph } from '../core/times.js';

const RULES = '/me/mailFolders/inbox/messageRules';
const SETTINGS = '/me/mailboxSettings';
function connection(app, a, extra = true) {
  const account = app.model.get('accounts', a.key);
  if (!account || !app.linked(account) || (extra && (!app.isOn(account, 'mailbox') || (!app.trial && !allowed(account).includes('mailbox'))))) {
    throw Error('Verbinde das Postfach erneut und prüfe die Freigabe in den Einstellungen.');
  }
  return app.engine(a.key).sync;
}
const folders = (app, a) => app.model.folders(a.key).filter((f) => !f.local && f.role !== 'outbox');
function tree(app, all, except) {
  return all.flatMap((f) => {
    const seen = new Set([except]);
    const path = [];
    for (let x = f; x; x = all.find((item) => item.id === x.parent)) {
      if (seen.has(x.id) || app.HIDDEN.includes(x.role)) return [];
      seen.add(x.id);
      path.unshift(app.nameOf(x));
    }
    return [[f.id, path.join(' / ')]];
  }).sort((a, b) => a[1].localeCompare(b[1]));
}
export async function manageFolders(app, a) {
  const all = folders(app, a);
  const own = tree(app, all).filter(([id]) => !all.find((f) => f.id === id).role);
  const mode = pick([['create', 'Neuer Ordner'], ...(own.length ? [['rename', 'Umbenennen'], ['move', 'Verschieben'], ['delete', 'Leeren Ordner löschen']] : [])]);
  const source = pick(own, app.folder()?.id);
  const name = input('', 'text', { maxlength: 255 });
  const parent = pick([]);
  const which = field('Ordner', source);
  const where = field('Übergeordneter Ordner', parent);
  const what = field('Ordnername', name);
  const current = () => all.find((f) => f.id === source.value);
  const update = () => {
    which.hidden = mode.value === 'create';
    what.hidden = !['create', 'rename'].includes(mode.value);
    where.hidden = !['create', 'move'].includes(mode.value);
    name.value = mode.value === 'rename' ? current()?.name || '' : '';
    const options = [['', 'Oberste Ebene'], ...tree(app, all, mode.value === 'move' ? source.value : null)];
    parent.replaceChildren(...options.map(([id, path]) => h('option', { value: id }, path)));
  };
  mode.onchange = source.onchange = update;
  update();
  const saved = await editDialog({
    title: 'Ordner verwalten', body: [a.address, field('Aktion', mode), which, what, where],
    run: async () => {
      const action = mode.value;
      const f = current();
      const path = '/me/mailFolders';
      const target = path + '/' + encodeURIComponent(f?.id);
      const displayName = name.value.trim();
      const to = parent.value;
      if (!what.hidden && !displayName) throw Error('Gib dem Ordner einen Namen.');
      if (action !== 'create' && (!f || f.role)) throw Error('Wähle einen eigenen Ordner.');
      if (action === 'delete' && !(await ask('Leeren Ordner löschen?', '„' + f.name + '“ wird auch im Postfach entfernt.', 'Löschen', { danger: true }))) return false;
      if (app.trial) await app.engine(a.key).running;
      await app.alone(a.key, async () => {
        const sync = connection(app, a, false);
        const { call } = sync.client;
        if (action === 'create') await call('POST', path + (to ? '/' + encodeURIComponent(to) + '/childFolders' : ''), { body: { displayName } });
        else if (action === 'rename') await call('PATCH', target, { body: { displayName } });
        else if (action === 'move') await call('POST', target + '/move', { body: { destinationId: to || 'msgfolderroot' } });
        else {
          const fresh = await call('GET', target);
          if (fresh.totalItemCount !== 0 || fresh.childFolderCount !== 0 || fresh.displayName !== f.name ||
            app.model.all('ops').some((o) => o.account === a.key && o.folder === f.id)) throw Error('Der Ordner hat sich geändert, ist belegt oder enthält Unterordner.');
          await call('DELETE', target, { repeat: false });
        }
        // Der Schreibzugriff war schon erfolgreich. Bei Lesefehlern kein zweites Mal schreiben.
        await sync.folders().catch(() => toast('Gespeichert. Die Ordner erscheinen nach dem nächsten Abgleich.'));
      });
      return true;
    },
  });
  if (saved) await app.syncOne(a.key, true);
}

function ruleLabel(r, targets) {
  const c = r.conditions || {};
  const actions = r.actions || {};
  return [
    c.fromAddresses?.map((e) => e.emailAddress.address).join(', '),
    c.subjectContains?.map((s) => '„' + s + '“').join(', '),
    actions.moveToFolder && '→ ' + (targets.find(([id]) => id === actions.moveToFolder)?.[1] || 'anderer Ordner'),
    actions.markAsRead && 'als gelesen markieren',
    actions.stopProcessingRules && 'danach anhalten',
  ].filter(Boolean).join(' · ');
}
// Fremde Regeln können etwa weiterleiten. Nur vollständig verstandene Regeln lassen sich hier aktivieren.
const others = (obj, known) => Object.entries(obj || {}).some(([k, v]) => !k.startsWith('@') && !known.includes(k) && (Array.isArray(v) ? v.length : v));
const complex = (r) => r.isReadOnly || r.hasError || others(r.exceptions, []) || others(r.conditions, ['fromAddresses', 'subjectContains']) || others(r.actions, ['moveToFolder', 'markAsRead', 'stopProcessingRules']);
export async function manageRules(app, a) {
  const targets = tree(app, folders(app, a));
  const read = async () => {
    const all = [];
    for await (const page of connection(app, a).client.pages(RULES)) all.push(...page.value);
    return all.sort((a, b) => a.sequence - b.sequence);
  };
  const write = (method, r, body) => connection(app, a).client.call(method, RULES + (r ? '/' + encodeURIComponent(r.id) : ''), { body, repeat: false });
  const list = h('div', { class: 'editor-fields' });
  const info = h('div', { role: 'status' });
  let rules = await read();
  let active = false;
  const act = async (fn) => {
    if (active) return;
    active = true;
    info.textContent = '';
    try {
      if (await fn()) {
        list.replaceChildren();
        rules = await read();
        draw();
        info.textContent = 'Regeln gespeichert.';
      }
    } catch (e) {
      info.textContent = e.message + ' Öffne die Regeln erneut, um ihren Stand zu prüfen.';
    } finally { active = false; }
  };
  const change = async (r, remove) => {
    const action = remove ? 'Löschen' : r.isEnabled ? 'Ausschalten' : 'Einschalten';
    if (!await ask('Regel ändern?', r.displayName + ' · ' + ruleLabel(r, targets), action, { danger: remove })) return false;
    const fresh = (await read()).find((v) => v.id === r.id);
    if (!fresh || JSON.stringify(fresh) !== JSON.stringify(r)) throw Error('Die Regel hat sich inzwischen geändert.');
    await write(remove ? 'DELETE' : 'PATCH', r, remove ? undefined : { isEnabled: !r.isEnabled });
    return true;
  };
  const draw = () => list.replaceChildren(...(rules.length ? rules.map((r) =>
    h('div', { class: 'box' }, h('b', {}, r.sequence + '. ' + r.displayName, r.isEnabled ? ' · aktiv' : ' · aus'),
      h('p', {}, ruleLabel(r, targets)),
      complex(r) ? h('small', {}, 'Diese Regel bitte in Outlook prüfen und bearbeiten.') :
      h('div', { class: 'inline-actions' }, button(r.isEnabled ? 'Ausschalten' : 'Einschalten', null, () => act(() => change(r, false))),
        button('Löschen', null, () => act(() => change(r, true)))))) : ['Noch keine Regeln.']));
  const add = async () => {
    const name = input();
    const from = input('', 'email');
    const subject = input();
    const target = pick([['', 'Im Posteingang lassen'], ...targets]);
    const mark = check('Als gelesen markieren');
    const stop = check('Keine weiteren Regeln anwenden');
    return editDialog({
      title: 'Neue Posteingangsregel', action: 'Regel aktivieren', focus: name,
      body: [a.address, field('Name der Regel', name), pair(field('Absenderadresse', from), field('Betreff enthält', subject)),
        'Sind beide Felder ausgefüllt, müssen beide zutreffen.', field('Verschieben nach', target), mark, stop],
      run: async () => {
        const displayName = name.value.trim();
        const address = from.value.trim();
        const text = subject.value.trim();
        if (!displayName || !(address || text)) throw Error('Name und mindestens eine Bedingung fehlen.');
        if (address && !validAddress(address)) throw Error('Prüfe die Absenderadresse.');
        if (!target.value && !checked(mark)) throw Error('Wähle einen Zielordner oder markiere die Mail als gelesen.');
        const conditions = { ...(address && { fromAddresses: [{ emailAddress: { address } }] }), ...(text && { subjectContains: [text] }) };
        const actions = { ...(target.value && { moveToFolder: target.value }), markAsRead: checked(mark), stopProcessingRules: checked(stop) };
        await write('POST', null, { displayName, sequence: (rules.at(-1)?.sequence || 0) + 1, isEnabled: true, conditions, actions });
        return true;
      },
    });
  };
  draw();
  await dialog({ title: 'Posteingangsregeln', wide: true, body: [h('p', {}, a.address + ' · Für neu eintreffende Nachrichten. Microsoft wendet die Regeln der Reihe nach an.'), button('Neue Regel', 'plus', () => act(add)), info, list], buttons: [{ label: 'Schließen', main: true }] });
}

export async function manageReplies(app, a) {
  const get = () => connection(app, a).client.call('GET', SETTINGS + '/automaticRepliesSetting');
  const before = await get();
  const status = pick([['disabled', 'Aus'], ['alwaysEnabled', 'Bis zum Ausschalten'], ['scheduled', 'Zeitraum']], before.status);
  const time = (old, days) => input(wall(before.status === 'scheduled' && old ? fromGraph(old) : Date.now() + days * 864e5).slice(0, 16), 'datetime-local');
  const start = time(before.scheduledStartDateTime, 0);
  const end = time(before.scheduledEndDateTime, 1);
  const range = pair(field('Beginn', start), field('Ende', end));
  const inside = areaText(plain(before.internalReplyMessage));
  const outside = areaText(plain(before.externalReplyMessage));
  const audience = pick([['none', 'Niemand'], ['contactsOnly', 'Nur meine Kontakte'], ['all', 'Alle externen Absender']], before.externalAudience);
  const external = field('Antwort nach außen', outside);
  const texts = h('div', { class: 'editor-fields' }, field('Antwort innerhalb der Organisation', inside), field('Externe Empfänger', audience), external);
  const show = () => {
    range.hidden = status.value !== 'scheduled';
    texts.hidden = status.value === 'disabled';
    external.hidden = audience.value === 'none';
  };
  status.onchange = audience.onchange = show;
  show();
  const saved = await editDialog({
    title: 'Automatische Antworten', body: [a.address, field('Abwesenheit', status), range, texts, 'Der Versand erfolgt über Microsoft, auch wenn Briefhafen geschlossen ist.'],
    run: async () => {
      const next = { status: status.value };
      if (next.status === 'scheduled') {
        const from = readTime(start.value);
        const to = readTime(end.value);
        if (to <= from || to <= Date.now()) throw Error('Das Ende muss nach Beginn und in der Zukunft liegen.');
        next.scheduledStartDateTime = toGraph(from, 'UTC');
        next.scheduledEndDateTime = toGraph(to, 'UTC');
      }
      if (next.status !== 'disabled') {
        next.externalAudience = audience.value;
        const changes = [[inside, 'internalReplyMessage']];
        if (!external.hidden) changes.push([outside, 'externalReplyMessage']);
        if (changes.some(([field]) => !field.value.trim())) throw Error('Fülle die gewählten Antworttexte aus.');
        if (changes.some(([field, key]) => field.value !== field.defaultValue && styled(before[key])) &&
            !await ask('Nur Text speichern?', 'Formatierungen in geänderten Antworten gehen verloren.', 'Nur Text speichern')) return false;
        for (const [field, key] of changes) next[key] = field.value === field.defaultValue ? before[key] : markup(field.value);
        if (next.externalAudience !== 'none' && !await ask('Externe Antwort aktivieren?', audience.selectedOptions[0].textContent + ' erhalten die Antwort nach außen.', 'Aktivieren')) return false;
      }
      if (JSON.stringify(await get()) !== JSON.stringify(before)) throw Error('Die Antworten wurden inzwischen geändert. Öffne sie erneut.');
      await connection(app, a).client.call('PATCH', SETTINGS, { body: { automaticRepliesSetting: next } });
      return true;
    },
  });
  if (saved) toast('Automatische Antworten gespeichert.');
}
