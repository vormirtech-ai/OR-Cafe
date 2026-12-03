// services/auth.js: signing staff in, on this device and on the shared database.
// Order matters: when sharing is on and the server answers, the server decides (a PIN changed on
// another device must work here, and an old PIN must stop working). When the server can't be
// reached, this device's own knowledge lets known staff keep working offline.

import * as cloud from './cloud.js';
import * as device from '../repositories/device.js';
import * as staffRepo from '../repositories/staff.js';
import * as session from '../core/session.js';
import { createStaff } from '../repositories/staff.js';
import { saveSettings } from '../repositories/settings.js';
import { saveBadge } from '../repositories/catalog.js';
import { DEFAULT_BADGES } from '../config/defaults.js';
import { syncNow } from './sync.js';

export async function signIn(username, pin) {
  const u = String(username || '').trim().toLowerCase();
  const conn = await device.getConnection();
  if (conn?.enabled) {
    const r = await cloud.rpc(conn, 'll_login', { p_username: u, p_pin: String(pin) });
    if (r.ok) {
      const p = r.data;
      await device.setToken({ token: p.token, username: p.username, role: p.role, expiresAt: p.expires_at });
      await staffRepo.cacheLogin({ username: p.username, name: p.name, role: p.role }, pin);
      session.signIn({ username: p.username, name: p.name, role: p.role });
      await device.setLastUsername(p.username);
      syncNow();
      return { ok: true, online: true };
    }
    if (r.error.type !== 'unreachable') return { ok: false, message: r.error.message };
    // Offline: fall through to this device's knowledge.
  }
  const local = await staffRepo.verifyLocal(u, pin);
  if (!local) return { ok: false, message: 'Wrong username or PIN.' };
  session.signIn(local);
  await device.setLastUsername(local.username);
  return { ok: true, online: false };
}

export function signOut() {
  session.signOut();
}

// First run on a device with no data: this device starts a new cafe (stored here only until shared).
export async function createCafe({ cafe_name, country_code, username, name, pin }) {
  const admin = await createStaff({ username, name, role: 'admin', pin }, { firstAdmin: true });
  session.signIn({ username: admin.username, name: admin.name, role: 'admin' });
  await device.setLastUsername(admin.username);
  await saveSettings({ cafe_name, country_code });
  for (const b of DEFAULT_BADGES) await saveBadge({ ...b, active: true });
  return admin;
}
