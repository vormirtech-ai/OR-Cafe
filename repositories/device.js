// repositories/device.js: state that belongs to THIS device and is never synced:
// the database connection, the sync cursor, the sign-in token, the last backup time.
// If these synced, switching sharing off on one laptop would switch it off at the counter,
// and a device with a bad key would push that key everywhere.

import * as db from '../db/idb.js';

export const getConnection = () => db.deviceGet('connection');           // { url, key, enabled }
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
export const getSafetyBackup = () => db.deviceGet('safetyBackup');
export const setSafetyBackup = (b) => db.deviceSet('safetyBackup', b);
