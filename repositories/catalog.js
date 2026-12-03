// repositories/catalog.js: badges. Admin-only writes.
// (The first release had per-table QR codes; the cafe now uses one sign-up QR, so tables are gone.
//  Old table records are kept in storage untouched, never deleted.)

import * as db from '../db/idb.js';
import { requireAdmin, who } from '../core/session.js';
import { deviceId } from '../core/device.js';
import { uid } from '../core/crypto.js';
import { wholeNumber } from '../core/points.js';

const audit = (api, action, details) => api.put('audit', { id: uid(8), at: new Date().toISOString(), by: who(), device: deviceId(), action, details });

export const allBadges = () => db.getAll('badges');

export async function saveBadge(input) {
  requireAdmin();
  const name = String(input.name || '').trim().slice(0, 40);
  if (!name) throw Object.assign(new Error('Give the badge a name.'), { field: 'name' });
  const value = wholeNumber(input.value, { min: 1, label: 'Unlock value' });
  const badge = {
    id: input.id || uid(4), name, value,
    icon: String(input.icon || '').trim().slice(0, 300) || '☕',
    type: input.type === 'points' ? 'points' : 'visits',
    description: String(input.description || '').trim().slice(0, 120),
    active: !!input.active,
  };
  await db.transact(['badges', 'audit'], async (api) => { api.put('badges', badge); audit(api, 'badge.save', badge); });
  return badge;
}
