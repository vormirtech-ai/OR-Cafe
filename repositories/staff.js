// repositories/staff.js: staff accounts (username + PIN, role admin/staff).
// Invariant: PIN hashes downloaded from the shared database are stripped by the server, so another
// person's hash never reaches this device. A device can verify a PIN offline only for people who
// signed in here before (loginCache, device-only) or whose PIN was set on this device.

import * as db from '../db/idb.js';
import { requireAdmin, who } from '../core/session.js';
import { deviceId } from '../core/device.js';
import { uid, makePinRecord, verifyPin } from '../core/crypto.js';

const audit = (api, action, details) => api.put('audit', { id: uid(8), at: new Date().toISOString(), by: who(), device: deviceId(), action, details });
const cleanUsername = (u) => String(u || '').trim().toLowerCase();

export const allStaff = () => db.getAll('staff');
export const getStaff = (username) => db.get('staff', cleanUsername(username));

export function validUsername(u) {
  u = cleanUsername(u);
  if (!/^[a-z0-9._-]{3,30}$/.test(u)) throw Object.assign(new Error('Username: 3–30 letters, numbers, dot, dash or underscore.'), { field: 'username' });
  return u;
}

// Used by the first-run setup (nobody signed in yet) and by admins.
export async function createStaff({ username, name, role, pin }, { firstAdmin = false } = {}) {
  if (!firstAdmin) requireAdmin();
  const id = validUsername(username);
  const pinRec = await makePinRecord(pin);
  const rec = { id, username: id, name: String(name || id).trim().slice(0, 60), role: role === 'admin' ? 'admin' : 'staff', active: true, ...pinRec };
  await db.transact(['staff', 'audit'], async (api) => {
    if (await api.get('staff', id)) throw Object.assign(new Error('That username is taken.'), { field: 'username' });
    api.put('staff', rec);
    audit(api, 'staff.create', { username: id, role: rec.role });
  });
  await cacheLogin(rec, pin);
  return rec;
}

export async function updateStaff(username, patch) {
  const me = requireAdmin();
  const id = cleanUsername(username);
  const pinRec = patch.pin ? await makePinRecord(patch.pin) : null;
  return db.transact(['staff', 'audit'], async (api) => {
    const s = await api.get('staff', id);
    if (!s) throw new Error('Staff member not found.');
    const next = { ...s };
    if (patch.name != null) next.name = String(patch.name).trim().slice(0, 60) || s.name;
    if (patch.role) next.role = patch.role === 'admin' ? 'admin' : 'staff';
    if (patch.active != null) next.active = !!patch.active;
    if (id === me.username && (next.role !== 'admin' || !next.active)) throw new Error('You cannot remove your own admin access.');
    if (pinRec) { next.salt = pinRec.salt; next.pinHash = pinRec.pinHash; delete next.legacy; }
    api.put('staff', next);
    audit(api, 'staff.update', { username: id, role: next.role, active: next.active, pin_changed: !!pinRec });
    return next;
  });
}

// ---------- offline sign-in support (device-only) ----------
export async function cacheLogin(staff, pin) {
  const rec = await makePinRecord(pin);
  const cache = (await db.deviceGet('loginCache')) || {};
  cache[staff.username] = { ...rec, name: staff.name, role: staff.role };
  await db.deviceSet('loginCache', cache);
}

// Checks the PIN against this device's knowledge only. Returns the staff profile or null.
export async function verifyLocal(username, pin) {
  const id = cleanUsername(username);
  const s = await db.get('staff', id);
  if (s && s.active === false) return null;
  if (s && (await verifyPin(s, pin))) {
    // First sign-in after the upgrade from v1: replace the old hash with the shared format.
    if (s.legacy) {
      const pinRec = await makePinRecord(pin);
      await db.transact(['staff'], async (api) => { const { legacy, ...rest } = s; api.put('staff', { ...rest, ...pinRec }); });
    }
    return { username: id, name: s.name, role: s.role };
  }
  const cached = ((await db.deviceGet('loginCache')) || {})[id];
  if (cached && (await verifyPin(cached, pin)) && (!s || s.active !== false)) return { username: id, name: s?.name || cached.name, role: s?.role || cached.role };
  return null;
}

// Staff + settings rows needed to found a shared database (with this device's PIN hashes).
export async function foundingRows() {
  const staff = await db.getAll('staff');
  const settings = await db.get('settings', 'main');
  return [
    ...staff.map(({ _at, _local, ...p }) => ({ kind: 'staff', ref: p.id, payload: p })),
    ...(settings ? [{ kind: 'settings', ref: 'main', payload: (({ _at, _local, ...p }) => p)(settings) }] : []),
  ];
}
