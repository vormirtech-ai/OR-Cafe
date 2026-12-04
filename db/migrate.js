// db/migrate.js: turns data from older versions into today's records. Pure, so it runs in tests.
// Used by the IndexedDB upgrade (v1 → v2) and by restoring an old backup file.
// Invariant: nothing from the old data is dropped. Old PIN hashes (PBKDF2) are kept as `legacy`
// and upgraded the first time that person signs in.

// v1 = the first release: one object { settings, auth, customers{mobile:…}, visits[], ledger[],
//      badges[], unlocked{mobile:{badgeId:at}}, tables[], campaigns[], audit[], lastBackupAt }
export function migrateV1State(state) {
  const records = { customers: [], visits: [], ledger: [], badges: [], unlocks: [], tables: [], settings: [], staff: [], signups: [], audit: [], offers: [] };
  if (!state || typeof state !== 'object') return { records, device: {} };

  records.settings.push({ id: 'main', ...(state.settings || {}) });

  for (const c of Object.values(state.customers || {})) {
    records.customers.push({ ...c, id: c.mobile, ids: c.ids || [] });
  }
  for (const v of state.visits || []) records.visits.push({ ...v, id: v.id });
  for (const l of state.ledger || []) records.ledger.push({ ...l, id: l.id });
  for (const b of state.badges || []) {
    records.badges.push({ ...b, id: b.id, type: b.type === 'points' ? 'points' : 'visits' });
  }
  for (const [mobile, map] of Object.entries(state.unlocked || {})) {
    for (const [badgeId, at] of Object.entries(map || {})) records.unlocks.push({ id: `${mobile}:${badgeId}`, mobile, badgeId, at });
  }
  for (const t of state.tables || []) records.tables.push({ id: t.id, label: t.label });

  const name = state.settings?.cafe_name || 'Admin';
  if (state.auth?.admin) records.staff.push({ id: 'admin', username: 'admin', name: 'Admin', role: 'admin', active: true, legacy: state.auth.admin });
  if (state.auth?.staff) records.staff.push({ id: 'staff', username: 'staff', name: 'Staff', role: 'staff', active: true, legacy: state.auth.staff });

  (state.audit || []).forEach((a, i) => records.audit.push({ id: `v1-${String(i).padStart(5, '0')}`, ...a }));
  for (const camp of state.campaigns || []) records.audit.push({ id: `v1-camp-${camp.id}`, at: camp.createdAt || null, by: 'admin', action: 'campaign.v1', details: camp });

  return { records, device: state.lastBackupAt ? { lastBackupAt: state.lastBackupAt } : {}, cafeName: name };
}

// Normalises any backup file we have ever written into { stores }.
export function readBackup(json) {
  const data = typeof json === 'string' ? JSON.parse(json) : json;
  if (data?.format === 'cafe-loyalty-backup' && data.stores) {
    const stores = {};
    for (const k of ['customers', 'visits', 'ledger', 'badges', 'unlocks', 'tables', 'settings', 'staff', 'signups', 'audit', 'offers']) stores[k] = Array.isArray(data.stores[k]) ? data.stores[k] : [];
    return { stores, version: data.version };
  }
  if (data?.version === 1 && data.customers && data.auth) return { stores: migrateV1State(data).records, version: 1 };
  throw new Error('This is not a cafe loyalty backup file.');
}
