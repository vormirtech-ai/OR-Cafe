// db/idb.js: the ONLY module that speaks IndexedDB.
// Invariants:
//  - A local change and its outbox entry are written in the same transaction, so a saved record
//    can never lose its reminder to be sent.
//  - Outbox entries are keyed "<store>::<id>": a record edited five times offline is queued once.
//  - Rows applied from the server never enter the outbox (unless a merge made them fuller),
//    or two devices would send the same record back and forth forever.
//  - Never await anything but IndexedDB inside a transaction: it closes on the first foreign await.

import { APP } from '../config/defaults.js';
import { migrateV1State } from './migrate.js';
import { uid } from '../core/crypto.js';

export const SYNCED = ['customers', 'visits', 'ledger', 'badges', 'unlocks', 'tables', 'settings', 'staff', 'signups', 'audit', 'offers'];
const OUTBOX = 'syncOutbox';
const DEVICE = 'device';      // device-only state (connection, cursor, tokens). Never synced.
const BY_MOBILE = ['visits', 'ledger', 'unlocks'];

const req = (r) => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
const finished = (tx) => new Promise((resolve, reject) => {
  tx.oncomplete = () => resolve();
  tx.onerror = () => reject(tx.error);
  tx.onabort = () => reject(tx.error || new Error('The save was cancelled.'));
});
const outboxEntry = (store, id, deleted = false) => ({ key: `${store}::${id}`, store, id, deleted, stamp: uid(6) });

let dbPromise = null;

export function open() {
  dbPromise ||= new Promise((resolve, reject) => {
    const r = indexedDB.open(APP.dbName, APP.dbVersion);
    r.onupgradeneeded = (e) => {
      const db = r.result, tx = r.transaction;
      for (const s of SYNCED) {
        if (!db.objectStoreNames.contains(s)) {
          const os = db.createObjectStore(s, { keyPath: 'id' });
          if (BY_MOBILE.includes(s)) os.createIndex('mobile', 'mobile');
        }
      }
      if (!db.objectStoreNames.contains(OUTBOX)) db.createObjectStore(OUTBOX, { keyPath: 'key' });
      if (!db.objectStoreNames.contains(DEVICE)) db.createObjectStore(DEVICE);
      // v1 kept everything in kv/'state'. Copy it into the new stores and queue it for sharing.
      // The old kv store is left in place as a safety copy; nothing is deleted.
      if (e.oldVersion === 1 && db.objectStoreNames.contains('kv')) {
        const g = tx.objectStore('kv').get('state');
        g.onsuccess = () => {
          const state = g.result;
          if (!state) return;
          const { records, device } = migrateV1State(state);
          for (const [store, list] of Object.entries(records)) {
            for (const rec of list) { tx.objectStore(store).put(rec); tx.objectStore(OUTBOX).put(outboxEntry(store, rec.id)); }
          }
          for (const [k, v] of Object.entries(device)) tx.objectStore(DEVICE).put(v, k);
          tx.objectStore(DEVICE).put(new Date().toISOString(), 'migratedFromV1At');
        };
      }
    };
    r.onsuccess = () => { const db = r.result; db.onversionchange = () => db.close(); resolve(db); };
    r.onerror = () => reject(r.error);
    r.onblocked = () => reject(new Error('The app is open in another tab with an older version. Close the other tabs and reload.'));
  });
  return dbPromise;
}

// ---------- reads ----------
export async function get(store, id) {
  const db = await open();
  return req(db.transaction(store).objectStore(store).get(id));
}
export async function getAll(store) {
  const db = await open();
  return req(db.transaction(store).objectStore(store).getAll());
}
export async function getByMobile(store, mobile) {
  const db = await open();
  return req(db.transaction(store).objectStore(store).index('mobile').getAll(mobile));
}
export async function counts() {
  const db = await open();
  const tx = db.transaction([...SYNCED, OUTBOX]);
  const out = {};
  for (const s of [...SYNCED, OUTBOX]) out[s] = await req(tx.objectStore(s).count());
  return out;
}

// ---------- local writes (always queued) ----------
// Runs fn inside ONE readwrite transaction. fn may read with api.get/getAll/byMobile and must
// stage writes with api.put/remove (synchronous). Resolves only after the transaction COMMITS.
export async function transact(stores, fn) {
  const db = await open();
  const tx = db.transaction([...new Set([...stores, OUTBOX])], 'readwrite');
  const committed = finished(tx);
  const api = {
    get: (s, id) => req(tx.objectStore(s).get(id)),
    getAll: (s) => req(tx.objectStore(s).getAll()),
    byMobile: (s, mobile) => req(tx.objectStore(s).index('mobile').getAll(mobile)),
    put(s, record) {
      const { _at, ...clean } = record;
      tx.objectStore(s).put({ ...clean, _local: true });
      tx.objectStore(OUTBOX).put(outboxEntry(s, record.id));
    },
    remove(s, id) {
      tx.objectStore(s).delete(id);
      tx.objectStore(OUTBOX).put(outboxEntry(s, id, true));
    },
  };
  let result;
  try { result = await fn(api); }
  catch (err) { try { tx.abort(); } catch {} await committed.catch(() => {}); throw err; }
  await committed;
  notifyLocalWrite();
  return result;
}

const listeners = new Set();
export const onLocalWrite = (fn) => listeners.add(fn);
function notifyLocalWrite() { for (const fn of listeners) { try { fn(); } catch {} } }

// ---------- outbox (used by sync) ----------
export async function outboxPeek(limit) {
  const db = await open();
  const tx = db.transaction([OUTBOX, ...SYNCED]);
  const entries = await req(tx.objectStore(OUTBOX).getAll(null, limit));
  const rows = [];
  for (const e of entries) {
    const rec = e.deleted ? null : await req(tx.objectStore(e.store).get(e.id));
    if (rec) { const { _at, _local, ...payload } = rec; rows.push({ entry: e, row: { kind: e.store, ref: String(e.id), payload, deleted: false } }); }
    else rows.push({ entry: e, row: { kind: e.store, ref: String(e.id), payload: {}, deleted: true } });
  }
  return rows;
}
// Removes entries only if they were not re-queued while the push was in flight (same stamp).
export async function outboxAck(entries) {
  const db = await open();
  const tx = db.transaction([OUTBOX], 'readwrite');
  const done = finished(tx);
  const os = tx.objectStore(OUTBOX);
  for (const e of entries) {
    const now = await req(os.get(e.key));
    if (now && now.stamp === e.stamp) os.delete(e.key);
  }
  await done;
}
export async function outboxCount() {
  const db = await open();
  return req(db.transaction(OUTBOX).objectStore(OUTBOX).count());
}

// ---------- applying a page from the server ----------
// One transaction per store, not per record: a day's catch-up must not freeze the screen.
// merge(kind, local, incoming) → { record, changed }. A row whose key is still in the outbox is
// skipped: that local edit is newer and will be pushed (and server-stamped) on the next cycle.
export async function applyRemote(rows, merge) {
  const byKind = new Map();
  for (const r of rows) if (SYNCED.includes(r.kind)) (byKind.get(r.kind) || byKind.set(r.kind, []).get(r.kind)).push(r);
  let applied = 0, requeued = 0;
  const db = await open();
  for (const [kind, list] of byKind) {
    const tx = db.transaction([kind, OUTBOX], 'readwrite');
    const done = finished(tx);
    const os = tx.objectStore(kind), ob = tx.objectStore(OUTBOX);
    for (const r of list) {
      if (await req(ob.get(`${kind}::${r.ref}`))) continue;
      if (r.deleted) { os.delete(r.ref); applied++; continue; }
      const local = await req(os.get(r.ref));
      if (local && local._at === r.updated_at && !local._local) continue; // already have exactly this
      const incoming = { ...r.payload, id: r.payload?.id ?? r.ref, _at: r.updated_at };
      const { record, changed } = merge(kind, local, incoming);
      os.put(record);
      applied++;
      if (changed) { ob.put(outboxEntry(kind, record.id)); requeued++; }
    }
    await done;
  }
  return { applied, requeued };
}

// ---------- device-only state ----------
export async function deviceGet(key) {
  const db = await open();
  return req(db.transaction(DEVICE).objectStore(DEVICE).get(key));
}
export async function deviceSet(key, value) {
  const db = await open();
  const tx = db.transaction(DEVICE, 'readwrite');
  const done = finished(tx);
  value === undefined ? tx.objectStore(DEVICE).delete(key) : tx.objectStore(DEVICE).put(value, key);
  await done;
}

// ---------- whole-database operations (backup, restore, join) ----------
export async function exportStores() {
  const db = await open();
  const tx = db.transaction(SYNCED);
  const stores = {};
  for (const s of SYNCED) stores[s] = (await req(tx.objectStore(s).getAll())).map(({ _at, _local, ...r }) => r);
  return stores;
}
// Replaces all synced data. queue=true: everything is queued to be shared (restore).
// queue=false: outbox cleared too (joining a shared database, which then fills this device).
export async function replaceAll(stores, { queue }) {
  const db = await open();
  const tx = db.transaction([...SYNCED, OUTBOX], 'readwrite');
  const done = finished(tx);
  tx.objectStore(OUTBOX).clear();
  for (const s of SYNCED) {
    const os = tx.objectStore(s);
    os.clear();
    for (const rec of stores[s] || []) {
      os.put(rec);
      if (queue) tx.objectStore(OUTBOX).put(outboxEntry(s, rec.id));
    }
  }
  await done;
  notifyLocalWrite();
}
