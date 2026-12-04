// repositories/device.js: state that belongs to THIS device and is never synced:
// the database connection, the sync cursor, the sign-in token, the last backup time.
// If these synced, switching sharing off on one laptop would switch it off at the counter,
// and a device with a bad key would push that key everywhere.

import * as db from '../db/idb.js';
import { SHARED_DB } from '../config/defaults.js';

// { url, key, enabled }. A device that never chose uses the built-in shared database:
//  - with no cafe data of its own, it is connected straight away (sign in and the data arrives);
//  - if it already holds its own separate cafe, it is NOT switched on silently, because that would
//    upload its records into the shared cafe. Sharing setup then asks, backs up, and replaces.
export async function getConnection() {
  const chosen = await db.deviceGet('connection');
  if (chosen || !SHARED_DB.url || !SHARED_DB.key) return chosen;
  const hasOwnCafe = (await db.counts()).staff > 0;
  const builtIn = { url: SHARED_DB.url, key: SHARED_DB.key, enabled: !hasOwnCafe, builtIn: true };
  if (!hasOwnCafe) await db.deviceSet('connection', builtIn);
  return builtIn;
}
export const setConnection = (c) => db.deviceSet('connection', c);
export const getCursor = () => db.deviceGet('cursor');                   // { ts, kind, ref }
export const setCursor = (c) => db.deviceSet('cursor', c);
export const getToken = () => db.deviceGet('token');                     // { token, username, role, expiresAt }
export const setToken = (t) => db.deviceSet('token', t);
export const getLastBackupAt = () => db.deviceGet('lastBackupAt');
export const setLastBackupAt = (iso) => db.deviceSet('lastBackupAt', iso);
export const getLastUsername = () => db.deviceGet('lastUsername');
export const setLastUsername = (u) => db.deviceSet('lastUsername', u);
export const getSyncState = () => db.deviceGet('syncState');
export const setSyncState = (s) => db.deviceSet('syncState', s);
export const getRejected = () => db.deviceGet('rejectedRows');
export const setRejected = (r) => db.deviceSet('rejectedRows', r);
export const getSafetyBackup = () => db.deviceGet('safetyBackup');
export const setSafetyBackup = (b) => db.deviceSet('safetyBackup', b);
