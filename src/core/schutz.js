// Kennwortschutz für gespeicherte Daten mit Argon2id und AES-256-GCM.
// seal und open rechnen synchron. So bleiben Lesen, Verschlüsseln und Schreiben in
// einer IndexedDB-Transaktion, die nur ganz oder gar nicht gelingt.
import { gcm } from '@noble/ciphers/aes.js'
import { argon2idAsync } from '@noble/hashes/argon2.js'

const cost = { t: 3, m: 65536, p: 1 }
const utf = (text) => new TextEncoder().encode(text)
const random = (n) => crypto.getRandomValues(new Uint8Array(n))
const cipher = (key, iv, name) => gcm(key, iv, utf('schutz/1/' + name))
const derive = (password, { salt, t, m, p }) =>
  argon2idAsync(utf(password.normalize('NFKC')), salt, { t, m, p, dkLen: 32 })

function lock(key, name, bytes) {
  const iv = random(12),
    body = cipher(key, iv, name).encrypt(bytes)
  const box = new Uint8Array(12 + body.length)
  box.set(iv)
  box.set(body, 12)
  return box
}
const unlock = (key, name, box) => cipher(key, box.subarray(0, 12), name).decrypt(box.subarray(12))

// Der Name bindet einen Eintrag an seinen Platz. Vertauschte Einträge lassen sich nicht öffnen.
export const seal = (key, name, value) => lock(key, name, utf(JSON.stringify(value)))
export const open = (key, name, box) => JSON.parse(new TextDecoder().decode(unlock(key, name, box)))

export function passwordProblem(password, repeat) {
  if ([...password].length < 12) return 'Das Kennwort braucht mindestens 12 Zeichen.'
  if (new Set(password).size < 5) return 'Das Kennwort braucht mindestens fünf verschiedene Zeichen.'
  if (password !== repeat) return 'Die beiden Kennwörter stimmen nicht überein.'
  return ''
}
// Daten sind mit einem Zufallsschlüssel verschlüsselt. Kennwort und Ersatzschlüssel öffnen nur
// diesen. Ein neues Kennwort bekommt einen neuen Schlüssel, damit alte Kopien nichts mehr öffnen.
export async function create(password) {
  const key = random(32),
    spare = random(32),
    kdf = { ...cost, salt: random(16) },
    main = lock(await derive(password, kdf), 'kennwort', key)
  return {
    key,
    header: { v: 1, kdf, main, spare: lock(spare, 'ersatz', key) },
    spare: [...spare].map((b, i) => (i && i % 4 === 0 ? '-' : '') + b.toString(16).padStart(2, '0')).join(''),
  }
}
// Liefert den Datenschlüssel oder null, wenn weder Kennwort noch Ersatzschlüssel passt.
export async function enter(header, secret) {
  if (header?.v !== 1) throw new Error('Dieser Kennwortschutz stammt aus einer neueren Version der App.')
  const hex = secret.replace(/[\s-]/g, '')
  if (/^[0-9a-f]{64}$/i.test(hex))
    try {
      return unlock(
        Uint8Array.from(hex.match(/../g), (x) => parseInt(x, 16)),
        'ersatz',
        header.spare
      )
    } catch {}
  const main = await derive(secret, header.kdf)
  try {
    return unlock(main, 'kennwort', header.main)
  } catch {
    return null
  }
}
