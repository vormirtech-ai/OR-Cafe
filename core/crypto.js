// core/crypto.js: random ids and PIN hashing.
// Invariant: pinHash must equal the SQL side exactly: encode(digest(salt || ':' || pin, 'sha256'), 'hex').
// A 4-8 digit PIN can't be made strong by hashing; the protection is that hashes never
// leave signed-in devices and the server rate-limits logins.

export function uid(bytes = 8) {
  return [...crypto.getRandomValues(new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

export async function sha256Hex(text) {
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

export const pinHash = (salt, pin) => sha256Hex(`${salt}:${pin}`);

export function validatePin(pin) {
  if (!/^\d{4,8}$/.test(String(pin ?? ''))) throw new Error('PIN must be 4 to 8 digits.');
}

export async function makePinRecord(pin) {
  validatePin(pin);
  const salt = uid(16);
  return { salt, pinHash: await pinHash(salt, String(pin)) };
}

// rec: { salt, pinHash } or a migrated first-release record { legacy: { salt, hash } } (PBKDF2).
export async function verifyPin(rec, pin) {
  if (!rec) return false;
  if (rec.salt && rec.pinHash) return (await pinHash(rec.salt, String(pin))) === rec.pinHash;
  if (rec.legacy?.salt && rec.legacy?.hash) return (await legacyHash(String(pin), rec.legacy.salt)) === rec.legacy.hash;
  return false;
}

async function legacyHash(pin, saltHex) {
  const salt = Uint8Array.from(saltHex.match(/../g), (h) => parseInt(h, 16));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 150000, hash: 'SHA-256' }, key, 256));
}
