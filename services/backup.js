// services/backup.js: one JSON file holds everything; restoring takes a safety copy first.
// Invariant: a restore never happens without a copy of what it replaces (kept on this device and
// handed to the view to download). Older files restore with missing sections left empty.

import * as db from '../db/idb.js';
import * as device from '../repositories/device.js';
import { readBackup } from '../db/migrate.js';
import { requireAdmin } from '../core/session.js';
import { APP } from '../config/defaults.js';

export async function makeBackup() {
  requireAdmin();
  const stores = await db.exportStores();
  const json = JSON.stringify({ format: APP.backupFormat, version: APP.backupVersion, exportedAt: new Date().toISOString(), stores });
  await device.setLastBackupAt(new Date().toISOString());
  return { json, name: `or-coffee-loyalty-backup-${new Date().toISOString().slice(0, 10)}.json` };
}

export async function restore(text) {
  requireAdmin();
  const { stores } = readBackup(text);          // throws a plain sentence for a wrong file
  const safety = await makeBackup();
  await device.setSafetyBackup({ at: new Date().toISOString(), json: safety.json });
  await db.replaceAll(stores, { queue: true });  // shared devices re-upload the restored records
  return { safety: { ...safety, name: safety.name.replace('backup', 'before-restore') } };
}
