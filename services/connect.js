// services/connect.js: connecting this device to a shared database.
// FOUNDED: the database is empty, so this device's cafe becomes the shared one (everything queued uploads).
// JOINED:  the database already has a cafe, so this device's local data is REPLACED by it. The view must
//          ask first, say how many records would be lost, and download a backup before calling join().
// The decision comes from asking the database (ll_status). It is never guessed.

import * as cloud from './cloud.js';
import * as db from '../db/idb.js';
import * as device from '../repositories/device.js';
import { foundingRows } from '../repositories/staff.js';
import { signIn } from './auth.js';
import { syncNow } from './sync.js';
import { encodeJson } from '../core/b64.js';
import { baseUrl } from '../core/router.js';

export function cleanConnection({ url, key }) {
  url = String(url || '').trim().replace(/\/+$/, '').replace(/\/rest\/v1$/, '');
  key = String(key || '').trim();
  if (!/^https:\/\/\S+$/.test(url) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(url))
    throw Object.assign(new Error('The Project URL should look like https://xxxx.supabase.co'), { field: 'url' });
  if (key.length < 20) throw Object.assign(new Error('Paste the "anon public" key from Supabase → Project Settings → API.'), { field: 'key' });
  return { url, key };
}

// → { ok, founded?: boolean, remoteRows, localRows } or { ok:false, error:{type,message} }
export async function inspect(conn) {
  const r = await cloud.rpc(conn, 'll_status', {});
  if (!r.ok) return r;
  const c = await db.counts();
  const localRows = Object.entries(c).filter(([k]) => !['syncOutbox', 'audit'].includes(k)).reduce((s, [, n]) => s + n, 0);
  return { ok: true, empty: !(r.data?.staff > 0), remoteRows: r.data?.rows || 0, localRows };
}

// Start a shared database from this device. Signs in on the server as `username`.
export async function found(conn, username, pin) {
  const rows = await foundingRows();
  if (!rows.some((r) => r.kind === 'staff' && r.payload.role === 'admin' && r.payload.pinHash))
    return { ok: false, error: { type: 'need_admin', message: 'Sign in once with your admin PIN on this device first, so your account can be shared.' } };
  const f = await cloud.rpc(conn, 'll_found', { p_rows: rows });
  if (!f.ok) return f;
  await device.setConnection({ ...conn, enabled: true });
  await device.setCursor(null);
  const s = await signIn(username, pin);
  if (!s.ok) return { ok: false, error: { type: 'bad_login', message: s.message } };
  await syncNow();
  return { ok: true };
}

// Join an existing shared database. Caller has already confirmed and saved a backup.
export async function join(conn, username, pin) {
  await device.setConnection({ ...conn, enabled: true });
  const s = await signIn(username, pin);
  if (!s.ok || !s.online) {
    await device.setConnection({ ...conn, enabled: false });
    return { ok: false, error: { type: 'bad_login', message: s.message || 'Could not reach the shared database to sign in.' } };
  }
  await db.replaceAll({}, { queue: false });
  await device.setCursor(null);
  await syncNow();
  return { ok: true };
}

export async function disconnect() {
  const c = await device.getConnection();
  if (c) await device.setConnection({ ...c, enabled: false });
  await device.setToken(null);
  await syncNow();
}

// A link/QR that lets the next staff device join by scanning (connection only, no PINs).
export const pairingLink = (conn) => baseUrl() + '#/pair/' + encodeJson({ u: conn.url, k: conn.key });
