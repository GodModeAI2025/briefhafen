import { shapes } from 'briefhafen:assets';

export function h(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  if (['input', 'textarea', 'select', 'form'].includes(tag)) e.setAttribute('autocomplete', 'off');
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(e.dataset, v);
    else if (k in e && typeof v !== 'string') e[k] = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  e.append(...kids.flat(9).filter((x) => x !== null && x !== undefined && x !== false));
  return e;
}
export function icon(name) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('aria-hidden', 'true');
  s.setAttribute('class', 'icon');
  // Trusted markup, put together from the icon package at build time.
  s.innerHTML = shapes[name];
  return s;
}
export const button = (label, name, run, props = {}) =>
  h('button', { type: 'button', title: props.title || label, 'aria-label': label, onclick: run, ...props }, name && icon(name), props.text !== false && h('span', {}, label));
export const iconButton = (label, name, run, props = {}) => button(label, name, run, { ...props, class: 'plain ' + (props.class || ''), text: false });

export const size = (n) => (n < 1024 ? n + ' B' : n < 1048576 ? Math.round(n / 1024) + ' KB' : (n / 1048576).toLocaleString('de-DE', { maximumFractionDigits: 1 }) + ' MB');
export function save(blob, name) {
  const url = URL.createObjectURL(blob);
  h('a', { href: url, download: name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_') || 'datei' }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

let toastTimer = 0;
export function toast(text, action = null, seconds = 6) {
  const box = document.querySelector('#toast');
  clearTimeout(toastTimer);
  const hide = () => box.replaceChildren();
  box.replaceChildren(
    h('div', { class: 'toast' }, h('span', {}, text), action && h('button', { type: 'button', class: 'link', onclick: () => (hide(), action.run()) }, action.label), iconButton('Meldung schließen', 'x', hide)),
  );
  toastTimer = setTimeout(hide, seconds * 1000);
}

let titles = 0;
// Resolves with the value of the pressed button, or null when dismissed.
export function dialog({ title, body, buttons = [], wide = false, ready = () => {}, guard = false, note, required = false }) {
  return new Promise((ok) => {
    let value = null;
    let dirty = false;
    let busy = false;
    const leave = async () => {
      if (required || (busy && !d.hasAttribute('data-interruptible'))) return;
      if (dirty && !(await ask('Änderungen verwerfen?', 'Deine Eingaben sind noch nicht gesichert.', 'Verwerfen', { danger: true }))) return;
      d.close();
    };
    const warn = (e) => { if (dirty && d.open) e.preventDefault(); };
    const id = 'dialog-title' + ++titles;
    const d = h(
      'dialog',
      { class: wide ? 'wide' : '', 'aria-labelledby': id },
      h('form', { method: 'dialog', novalidate: true, onsubmit: (e) => e.preventDefault() },
        h('header', {}, h('h2', { id }, title), !required && iconButton('Schließen', 'x', leave)),
        h('div', { class: 'dialog-body' }, body),
        note,
        h('p', { class: 'dialog-error', role: 'alert' }),
        buttons.length
          ? h('footer', {}, buttons.map((b) =>
              h('button', {
                type: b.main ? 'submit' : 'button',
                class: b.danger ? 'danger' : b.main ? 'main' : '', disabled: b.wait,
                onclick: async (e) => {
                  e.preventDefault();
                  if (busy) return;
                  if (b.cancel) return leave();
                  busy = true;
                  const trigger = e.currentTarget;
                  trigger.disabled = true;
                  const error = d.querySelector('.dialog-error');
                  error.textContent = '';
                  try {
                    const v = b.run ? await b.run(d) : b.value;
                    if (v === false || !d.open) return;
                    value = v ?? b.value ?? true;
                    d.close();
                  } catch (x) {
                    error.textContent = x.message;
                  } finally {
                    if (d.open && document.activeElement === document.body) trigger.focus();
                    trigger.disabled = busy = false;
                  }
                },
              }, b.label)))
          : null,
      ),
    );
    if (guard) {
      d.querySelector('.dialog-body').addEventListener('input', () => (dirty = true));
      addEventListener('beforeunload', warn);
    }
    d.addEventListener('cancel', (e) => {
      if (e.target !== d) return e.stopPropagation();
      e.preventDefault();
      leave();
    });
    // The browser itself has given the focus back by now. Doing it again here would take it from where the person went meanwhile.
    d.addEventListener('close', () => {
      removeEventListener('beforeunload', warn);
      if (d.contains(messages)) (Array.from(document.querySelectorAll('dialog[open]')).at(-1) || document.body).append(messages);
      d.remove();
      ok(value);
    });
    document.body.append(d);
    const messages = document.querySelector('#toast');
    d.append(messages);
    d.showModal();
    for (const b of d.querySelectorAll('footer button:disabled')) setTimeout(() => (b.disabled = false), 500);
    ready(d);
  });
}
export const ask = (title, text, label, { danger = false } = {}) =>
  dialog({ title, body: h('p', {}, text), buttons: [{ label: 'Abbrechen', value: 0 }, { label, main: !danger, danger, value: true }] });
export const field = (label, control, hint) => h('label', { class: 'field' }, h('span', {}, label), control, hint && h('small', {}, hint));

export function menu(entries, x, y) {
  document.querySelector('.menu')?.remove();
  const back = document.activeElement;
  const close = () => {
    box.remove();
    removeEventListener('pointerdown', outside, true);
    back?.isConnected && back.focus?.();
  };
  const outside = (e) => box.contains(e.target) || close();
  const items = entries.filter(Boolean).map((e) =>
    // "one" stands for one of several, "on" alone for a switch.
    e === '-' ? h('hr') : h('button', { type: 'button', role: e.on === undefined ? 'menuitem' : e.one ? 'menuitemradio' : 'menuitemcheckbox', 'aria-checked': e.on === undefined ? null : String(e.on), tabindex: '-1', disabled: !!e.disabled, onclick: () => (close(), e.run()) }, e.on || e.icon ? icon(e.on ? 'check' : e.icon) : h('i'), h('span', {}, e.label), e.key && h('kbd', {}, e.key)),
  );
  const box = h('div', { class: 'menu', role: 'menu', onkeydown: (e) => {
    const list = [...box.querySelectorAll('button:not(:disabled)')];
    const at = list.indexOf(document.activeElement);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: -1 }[e.key];
    if (to !== undefined) list.at(to % list.length)?.focus();
    else if (e.key === 'Escape' || e.key === 'Tab') close();
    else return;
    e.preventDefault();
    e.stopPropagation();
  } }, items);
  document.body.append(box);
  const r = box.getBoundingClientRect();
  box.style.left = Math.max(4, Math.min(x, innerWidth - r.width - 4)) + 'px';
  box.style.top = Math.max(4, Math.min(y, innerHeight - r.height - 4)) + 'px';
  box.querySelector('button:not(:disabled)')?.focus();
  addEventListener('pointerdown', outside, true);
}
export const below = (e) => {
  const r = e.currentTarget.getBoundingClientRect();
  return [r.left, r.bottom + 4];
};
