// The same password module as the PMO Suite. Nothing here needs a key on a normal start.
import { hkdf } from '@noble/hashes/hkdf.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { seal, open, enter } from './schutz.js';

export const BAD_HEADER = 'Die Angaben zum Kennwortschutz fehlen oder sind beschädigt. Briefhafen schreibt nichts in den Speicher.';
export const CLOSED = 'Der Speicher wurde gesperrt oder in einem anderen Tab geändert. Lade die Seite neu.';
export function checkHeader(header) {
  const size = (x, n) => x instanceof Uint8Array && x.length === n;
  const k = header?.kdf;
  if (header?.v !== 1 || k?.t !== 3 || k.m !== 65536 || k.p !== 1 || !size(k.salt, 16) || !size(header.main, 60) || !size(header.spare, 60)) throw Error(BAD_HEADER);
  return header;
}
export async function verify(header, password) {
  const key = await enter(checkHeader(header), password);
  if (!key) throw Error('Kennwort oder Ersatzschlüssel stimmt nicht.');
  return key;
}

const base64 = (bytes) => {
  if (bytes.toBase64) return bytes.toBase64();
  let s = '';
  for (let i = 0; i < bytes.length; i += 24576) s += btoa(String.fromCharCode(...bytes.subarray(i, i + 24576)));
  return s;
};
const binary = (s) => Uint8Array.fromBase64 ? Uint8Array.fromBase64(s) : Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

// Mail files, attachments and optional fields must survive a round trip through JSON.
// Escape the marker even in arbitrary text received from a sender.
function convert(value, back = false) {
  if (back && typeof value === 'string' && value.startsWith('\0')) {
    if (value === '\0u') return undefined;
    if (value[1] === 'b') return binary(value.slice(2));
    if (value[1] === 'a') return binary(value.slice(2)).buffer;
    if (value[1] === '\0') return value.slice(1);
    throw Error('Unbekannter Datentyp.');
  }
  if (!back) {
    if (value === undefined) return '\0u';
    if (typeof value === 'string' && value.startsWith('\0')) return '\0' + value;
    if (value instanceof Uint8Array) return '\0b' + base64(value);
    if (value instanceof ArrayBuffer) return '\0a' + base64(new Uint8Array(value));
  }
  if (Array.isArray(value)) return value.map((v) => convert(v, back));
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)) return value;
  if (value && Object.getPrototypeOf(value) === Object.prototype)
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, convert(v, back)]));
  throw Error('Dieser Inhalt lässt sich nicht verlustfrei schützen. Der alte Stand bleibt erhalten.');
}

export const plain = { id: (t, key) => key, read: (t, x) => x, write: (t, x) => x, forget() {} };
export function locked(key) {
  let active = true;
  const names = hkdf(sha256, key, undefined, utf8ToBytes('briefhafen/index/1'), 32);
  const mac = (t, k) => bytesToHex(hmac(sha256, names, utf8ToBytes(JSON.stringify([t, k]))));
  // Only bodies are deleted by prefix. Group those by mailbox without storing the mailbox name.
  const id = (t, k) => {
    if (!active) throw Error(CLOSED);
    if (t !== 'bodies') return mac(t, k);
    const prefix = mac('accounts', k.split('|')[0]) + '|';
    return prefix + (k.endsWith('|') && k.indexOf('|') === k.length - 1 ? '' : mac(t, k));
  };
  const read = (t, item) => {
    if (!active) throw Error(CLOSED);
    if (item === undefined) return;
    const value = convert(open(key, 'briefhafen/' + t + '/' + item.key, item.box), true);
    if (typeof value.key !== 'string' || id(t, value.key) !== item.key) throw Error('Der Eintrag gehört an eine andere Stelle.');
    return value;
  };
  const write = (t, value, check = false) => {
    const k = id(t, value.key);
    const raw = convert(value);
    const item = { key: k, box: seal(key, 'briefhafen/' + t + '/' + k, raw) };
    if (check && JSON.stringify(convert(read(t, item))) !== JSON.stringify(raw)) throw Error('Die Probe nach dem Verschlüsseln ist fehlgeschlagen.');
    return item;
  };
  return { id, read, write, forget() { active = false; key.fill(0); names.fill(0); } };
}

// The browser can close a page before an IndexedDB transaction finishes. Its last draft
// must therefore still be writable synchronously, including while protection is on.
export const NOTE = 'briefhafen.notiz.';
export const MARK = 'briefhafen.protected';
const SAFE = 'briefhafen.gesichert.';
const TEMP = /^briefhafen\.(?:login$|offen$|tokens\.|onenote\.)/;
export function marked() {
  try { return localStorage.getItem(MARK) === '1'; } catch { return false; }
}
let current = plain;
export function useStorage(codec) { current = codec; }
function storage(kind, source) {
  const box = () => {
    if (!current || (current === plain && marked())) throw Error(CLOSED);
    return current;
  };
  const path = (k) => box() === plain ? k : SAFE + box().id(kind, k);
  const read = (key, raw) => key.startsWith(SAFE) ? box().read(kind, { key: key.slice(SAFE.length), box: binary(raw) }) : { key, value: raw };
  const entries = () => Object.keys(source()).filter(k => k.startsWith(SAFE) || k.startsWith(NOTE) || TEMP.test(k)).map(k => {
    const raw = source().getItem(k);
    let item;
    try { item = read(k, raw); } catch {}
    return { k, raw, item };
  });
  const put = (key, value) => source().setItem(path(key), box() === plain ? value : base64(box().write(kind, { key, value }).box));
  return {
    getItem(key) {
      const k = path(key);
      const raw = source().getItem(k);
      if (raw === null) return null;
      try { return read(k, raw).value; } catch { return null; }
    },
    setItem: put,
    removeItem: (key) => source().removeItem(path(key)),
    entries,
    remove({ k, raw }) { if (source().getItem(k) === raw) source().removeItem(k); },
  };
}
export const tab = storage('tab', () => sessionStorage);
export const local = storage('browser', () => localStorage);

// A crash can separate a committed database upgrade from cleanup of the browser session.
export function retireOldSession() {
  for (const s of [sessionStorage, localStorage]) for (const k of Object.keys(s)) if (TEMP.test(k)) s.removeItem(k);
}

// The only persistent user content outside IndexedDB is the emergency note. Gather it first.
// A lost session can be reopened through Microsoft. Never keep a readable login as a fallback.
export function temporary() {
  const items = [local, tab].flatMap(s => s.entries().map(row => ({ s, row })));
  if (items.some(({ s, row }) => (s === local && !row.item) || row.item?.key.startsWith(NOTE)))
    throw Error('Eine Notkopie eines Entwurfs ist noch offen oder beschädigt. Schließe andere Tabs und lade neu. Die Kopie bleibt erhalten.');
  return (codec) => {
    useStorage(codec);
    for (const { s, row } of items) s.remove(row);
    for (const { s, row: { item } } of items) if (item && TEMP.test(item.key)) {
      try { s.setItem(item.key, item.value); } catch {}
    }
  };
}
export function purge() {
  for (const s of [localStorage, sessionStorage]) for (const k of Object.keys(s))
    if (k.startsWith('briefhafen.')) s.removeItem(k);
}
