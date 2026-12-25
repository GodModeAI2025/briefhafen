import test from 'node:test';
import assert from 'node:assert/strict';
import { checkHeader, locked, plain, useStorage, tab, local, NOTE, MARK, temporary, purge } from '../src/core/protection.js';

test('Im geschützten Speicher bleiben EML, Anhänge und optionale Felder lesbar, auch nach dem Wechsel', () => {
  const box = locked(crypto.getRandomValues(new Uint8Array(32)));
  const value = { key: 'fach|brief', files: [{ blob: { bytes: new Uint8Array(66000).fill(200).buffer } }], raw: Uint8Array.of(0, 254, 202),
    fields: [undefined, '\0u', '\0bxxxxx', '\0aA', null, { '\0': 'ß' }], other: undefined };
  const entry = box.write('bodies', value, true);
  assert.deepEqual(Object.keys(entry), ['key', 'box']);
  assert.ok(entry.key.startsWith(box.id('bodies', 'fach|')));
  assert.ok(!entry.key.startsWith(box.id('bodies', 'fach2|')));
  assert.deepEqual(box.read('bodies', entry), value);
  assert.throws(() => box.write('bodies', { ...value, raw: new Blob() }), /verlustfrei/);
  box.forget();
  assert.throws(() => box.write('bodies', value), /gesperrt/);
  assert.throws(() => box.read('bodies', entry), /gesperrt/);
  assert.throws(() => checkHeader({ v: 1, kdf: { m: 17 } }), /beschädigt/);
});

test('Anmeldung, OneNote und Notkopie folgen dem Kennwortschutz, fremde Einträge bleiben unangetastet', () => {
  class Store {
    getItem(k) { return this[k] ?? null; }
    setItem(k, v) { this[k] = v; }
    removeItem(k) { delete this[k]; }
  }
  Object.defineProperty(globalThis, 'localStorage', { value: new Store(), configurable: true });
  Object.defineProperty(globalThis, 'sessionStorage', { value: new Store(), configurable: true });
  const a = locked(crypto.getRandomValues(new Uint8Array(32)));
  const b = locked(crypto.getRandomValues(new Uint8Array(32)));
  const tok = 'briefhafen.tokens.geheim', n = 'briefhafen.onenote.geheim';
  localStorage.fremd = 'unberührt';
  tab.setItem(tok, 'geheim');
  local.setItem(n, 'geheim');
  const on = temporary();
  localStorage.setItem(MARK, '1');
  assert.throws(() => local.setItem(NOTE + 'offen', 'geheim'), /gesperrt/);
  on(a);
  local.setItem(NOTE + 'geheim', 'geheim');
  assert.throws(() => temporary(), /Notkopie/);
  assert.doesNotMatch(JSON.stringify([localStorage, sessionStorage]), /geheim/);
  assert.equal(local.getItem(NOTE + 'geheim'), 'geheim');
  local.removeItem(NOTE + 'geheim');
  temporary()(b);
  assert.equal(tab.getItem(tok), 'geheim');
  assert.equal(local.getItem(n), 'geheim');
  const off = temporary();
  localStorage.removeItem(MARK);
  off(plain);
  assert.equal(sessionStorage[tok], 'geheim');
  assert.equal(localStorage[n], 'geheim');
  purge();
  assert.deepEqual(Object.entries(localStorage), [['fremd', 'unberührt']]);
  assert.deepEqual(Object.keys(sessionStorage), []);
});
