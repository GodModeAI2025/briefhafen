// Gemeinsame Eingaben der Bereiche. Ein Dialog behält seine Fassung vom Öffnen bis zur Entscheidung.
import { h, field, dialog, toast } from './dom.js';
import { uid } from '../core/model.js';
import { instant, localZone, wall } from '../core/times.js';

export const input = (value = '', type = 'text', props = {}) => h('input', { type, value, autocomplete: 'off', ...props });
export const areaText = (value = '', rows = 4) => h('textarea', { rows }, value);
export const pick = (options, value) => h('select', {}, options.map(([key, text]) => h('option', { value: key, selected: key === value }, text)));
export const pair = (...fields) => h('div', { class: 'pair' }, fields);
export const check = (label, checked) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!checked }), h('span', {}, label));
export const checked = (label) => label.querySelector('input').checked;
export const words = (value) => [...new Set(value.split(/[;,\n]/).map((s) => s.trim()).filter(Boolean))];
export const categories = (record) => {
  const box = input((record.categories || []).join(', '));
  return { field: field('Kategorien', box, 'Mit Komma trennen'), read: () => box.value === box.defaultValue ? record.categories || [] : words(box.value) };
};
export const accountPicker = (accounts, key) => pick(accounts.map((a) => [a.key, a.address]), key);
export const enabled = (app, area) => app.online().filter((a) => app.isOn(a, area));
export function readTime(value, zone = localZone(), original) {
  if (!value || !/^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(value)) throw Error('Gib Datum und Uhrzeit vollständig an.');
  if (original != null && wall(original, zone).startsWith(value)) return original;
  const result = instant(value, zone);
  if (!Number.isFinite(result) || !wall(result, zone).startsWith(value)) throw Error('Diese Uhrzeit gibt es wegen der Zeitumstellung nicht. Wähle eine andere.');
  return result;
}
export function editDialog({ title, body, action = 'Speichern', run, focus, note, wide = true, danger = false, guard = true }) {
  return dialog({
    title, wide, guard, note,
    body: h('div', { class: 'editor-fields' }, body),
    buttons: [{ label: 'Abbrechen', cancel: true }, { label: action, main: !danger, danger, run }],
    ready: (d) => {
      d.classList.add('edit-dialog');
      focus?.focus();
    },
  });
}
// Bei langen Formularen darf ein zwischenzeitlich entfernter Bereich die Eingaben nicht verschlucken.
export function saveRecord(app, area, record) {
  const id = uid();
  const model = app.model;
  return async (account, data, options) => {
    if (model !== app.model || !app.isOn(model.get('accounts', account), area)) throw Error('Dieser Bereich ist nicht mehr eingeschaltet. Kopiere deine Eingaben vor dem Schließen.');
    if (!record) return app.changes.create(area, account, data, id);
    const latest = app.one(area, record.key);
    if (!latest || ['lost', 'ask', 'running'].includes(latest.pending?.state)) throw Error('Dieser Eintrag ist gerade nicht mehr bearbeitbar. Kopiere deine Eingaben vor dem Schließen.');
    // Ein örtlicher Entwurf kann inzwischen seine endgültige Kennung bekommen haben.
    const base = record.local && latest.id ? { ...record, local: false, key: latest.key, id: latest.id, version: undefined } : record;
    await app.changes.patch(area, base, data, options);
    return latest.key;
  };
}
export function removed(app, key, title) {
  if (!key) return toast(title + ' verworfen.');
  const undo = async () => {
    if (await app.changes.back(key)) toast('Zurückgenommen.');
    else toast('Die Änderung ist schon auf dem Weg zum Postfach.');
  };
  toast(title + ' zum Löschen vorgemerkt.', { label: 'Zurücknehmen', run: () => app.attempt(undo) });
}
