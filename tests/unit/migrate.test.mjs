import assert from 'node:assert/strict';
import { migrateV1State, readBackup } from '../../db/migrate.js';

// The exact shape the first release stored (one object under kv/'state').
const v1 = {
  version: 1,
  createdAt: '2026-01-01T00:00:00Z',
  settings: { cafe_name: 'Bean There', points_per_visit: 10, reward_threshold: 30 },
  auth: { admin: { salt: 'aa', hash: 'bb' }, staff: { salt: 'cc', hash: 'dd' } },
  customers: {
    '+919876543210': { mobile: '+919876543210', name: 'Priya', ids: ['c1', 'c2'], status: 'active', marketing: true, addedAt: '2026-02-01T00:00:00Z' },
  },
  visits: [{ id: 'v1', mobile: '+919876543210', at: '2026-02-01T00:00:00Z', points: 10, by: 'admin', voided: false }],
  ledger: [{ id: 'l1', mobile: '+919876543210', at: '2026-02-01T00:00:00Z', delta: 10, kind: 'visit', reason: 'Visit' }],
  badges: [{ id: 'b1', name: 'First Sip', icon: '☕', type: 'visits', value: 1, active: true }],
  unlocked: { '+919876543210': { b1: '2026-02-01T00:00:00Z' } },
  tables: [{ id: 't1', label: 'Table 1' }],
  campaigns: [{ id: 'k1', title: 'Old', createdAt: '2026-01-05T00:00:00Z' }],
  audit: [{ at: '2026-02-01T00:00:00Z', by: 'admin', action: 'visit.record', details: null }],
  lastBackupAt: '2026-02-02T00:00:00Z',
};

export const tests = {
  'v1 → v2: every record survives with a key'() {
    const { records, device } = migrateV1State(v1);
    assert.equal(records.customers[0].id, '+919876543210');
    assert.deepEqual(records.customers[0].ids, ['c1', 'c2']);
    assert.equal(records.visits[0].id, 'v1');
    assert.equal(records.ledger[0].delta, 10);
    assert.equal(records.badges[0].name, 'First Sip');
    assert.deepEqual(records.unlocks[0], { id: '+919876543210:b1', mobile: '+919876543210', badgeId: 'b1', at: '2026-02-01T00:00:00Z' });
    assert.equal(records.tables[0].label, 'Table 1');
    assert.equal(records.settings[0].id, 'main');
    assert.equal(records.settings[0].cafe_name, 'Bean There');
    assert.equal(device.lastBackupAt, '2026-02-02T00:00:00Z');
  },
  'v1 PINs become admin/staff accounts keeping the old hash as legacy'() {
    const { records } = migrateV1State(v1);
    assert.deepEqual(records.staff.map((s) => [s.username, s.role, s.legacy.salt]), [['admin', 'admin', 'aa'], ['staff', 'staff', 'cc']]);
  },
  'v1 audit and campaigns are kept as audit lines'() {
    const { records } = migrateV1State(v1);
    assert.equal(records.audit.length, 2);
    assert.ok(records.audit.every((a) => a.id));
  },
  'empty or missing v1 state migrates to empty stores without throwing'() {
    const { records } = migrateV1State(null);
    assert.equal(records.customers.length, 0);
    assert.equal(migrateV1State({ version: 1 }).records.settings.length, 1);
  },
  'backup reader: v2 file, v2 file with missing sections, v1 file, junk'() {
    const v2 = readBackup(JSON.stringify({ format: 'cafe-loyalty-backup', version: 2, stores: { customers: [{ id: 'x' }] } }));
    assert.equal(v2.stores.customers.length, 1);
    assert.deepEqual(v2.stores.visits, [], 'missing sections are left empty');
    assert.equal(readBackup(v1).stores.customers.length, 1, 'first-release backup files still restore');
    assert.throws(() => readBackup('{"hello":1}'), /not a cafe loyalty backup/);
  },
};
