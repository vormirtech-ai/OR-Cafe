// services/sync.js: keeps this device and the shared database in step. PUSH, then PULL.
// Invariants:
//  - Push first: this device's own work is safe on the server before anything can overwrite it.
//    If the push fails, the pull is skipped this round.
//  - The cursor is the SERVER's clock (updated_at stamped by a trigger) plus (kind, ref) as a
//    tie-break. Paging is by keyset, so rows written in the same instant are never split or skipped.
//    Each cycle re-reads the last few seconds, because a row can commit slightly after a later one.
//  - Only kinds the signed-in role may write are pushed; the rest wait in the outbox for an admin,
//    so one refused row can't block the queue. The server enforces the same rule.
//  - Never throws into the UI. Status is published for the indicator.

import * as db from '../db/idb.js';
import * as cloud from './cloud.js';
import * as device from '../repositories/device.js';
import { mergeIncoming } from './merge.js';
import { SYNC } from '../config/defaults.js';

export const STAFF_KINDS = new Set(['customers', 'visits', 'ledger', 'unlocks', 'signups', 'audit']);

let running = false, again = false, timer = null, debounce = null;
const listeners = new Set();
let status = { mode: 'loading' };

export const onStatus = (fn) => { listeners.add(fn); fn(status); return () => listeners.delete(fn); };
export const getStatus = () => status;
async function publish(patch) {
  status = { ...status, ...patch, queued: await db.outboxCount().catch(() => status.queued) };
  for (const fn of listeners) { try { fn(status); } catch {} }
  device.setSyncState({ lastSyncAt: status.lastSyncAt || null }).catch(() => {});
}

// Callers that arrive while a sync is running wait for a full extra cycle, so "sync now" means
// "my changes, and everything up to now, are through" (joining relies on this before showing data).
let inFlight = null;
export function syncNow() {
  if (running) { again = true; return inFlight; }
  running = true;
  inFlight = (async () => {
    try { do { again = false; await cycle(); } while (again); }
    catch (err) { console.error('sync', err); await publish({ mode: 'error', message: 'Sharing hit an unexpected problem. Your work is saved on this device.' }); }
    finally { running = false; }
    return status;
  })();
  return inFlight;
}

async function cycle() {
  const conn = await device.getConnection();
  if (!conn?.enabled) return publish({ mode: 'local', message: null });
  const tok = await device.getToken();
  if (!tok?.token || (tok.expiresAt && Date.parse(tok.expiresAt) < Date.now())) return publish({ mode: 'needs_login', message: 'Sign in to keep sharing.' });

  // ---- PUSH ----
  for (;;) {
    const batch = bySize((await db.outboxPeek(SYNC.pushBatch)).filter((b) => tok.role === 'admin' || STAFF_KINDS.has(b.row.kind)));
    if (!batch.length) break;
    const r = await cloud.rpc(conn, 'll_push', { p_token: tok.token, p_rows: batch.map((b) => b.row) });
    if (!r.ok && r.error.type === 'forbidden') {
      // One refused row must not block the queue forever: send rows one by one, set aside the
      // refused ones (kept on this device for the record), and keep everything else flowing.
      for (const b of batch) {
        const one = await cloud.rpc(conn, 'll_push', { p_token: tok.token, p_rows: [b.row] });
        if (!one.ok && one.error.type !== 'forbidden') return failed(one.error);
        if (!one.ok) {
          const rejected = (await device.getRejected()) || [];
          rejected.push({ at: new Date().toISOString(), row: b.row });
          await device.setRejected(rejected.slice(-50));
          console.warn('sync: the shared database refused', b.row.kind, b.row.ref);
        }
        await db.outboxAck([b.entry]);
      }
      continue;
    }
    if (!r.ok) return failed(r.error);
    await db.outboxAck(batch.map((b) => b.entry));
    if (batch.length < SYNC.pushBatch) break;
  }

  // ---- PULL ----
  let cur = (await device.getCursor()) || { ts: null, kind: '', ref: '' };
  let first = true;
  for (;;) {
    const from = first && cur.ts
      ? { ts: new Date(Date.parse(cur.ts) - SYNC.overlapMs).toISOString(), kind: '', ref: '' }
      : cur;
    first = false;
    const r = await cloud.rpc(conn, 'll_pull', { p_token: tok.token, p_ts: from.ts, p_kind: from.kind, p_ref: from.ref, p_limit: SYNC.pageSize });
    if (!r.ok) return failed(r.error);
    const rows = Array.isArray(r.data) ? r.data : [];
    if (rows.length) {
      await db.applyRemote(rows, mergeIncoming);
      const last = rows[rows.length - 1];
      if (!cur.ts || last.updated_at > cur.ts || (last.updated_at === cur.ts && `${last.kind}\u0000${last.ref}` > `${cur.kind}\u0000${cur.ref}`))
        cur = { ts: last.updated_at, kind: last.kind, ref: last.ref };
      await device.setCursor(cur);
    }
    if (rows.length < SYNC.pageSize) break;
  }
  return publish({ mode: 'shared', lastSyncAt: new Date().toISOString(), message: null });
}

// Posters are large: keep each upload under ~900 KB (at least one row, however big), so a few
// images queued together never exceed the database's request size limit.
export function bySize(batch, maxBytes = SYNC.pushMaxBytes) {
  const out = [];
  let size = 0;
  for (const b of batch) {
    const n = JSON.stringify(b.row).length;
    if (out.length && size + n > maxBytes) break;
    out.push(b);
    size += n;
  }
  return out;
}

async function failed(error) {
  if (error.type === 'auth') { await device.setToken(null); return publish({ mode: 'needs_login', message: error.message }); }
  return publish({ mode: error.type === 'unreachable' ? 'offline' : 'error', message: error.message });
}

// Called after every local save (debounced) and on a timer while the app is open.
export function syncSoon() {
  clearTimeout(debounce);
  debounce = setTimeout(syncNow, SYNC.writeDebounceMs);
}

export function startSync() {
  db.onLocalWrite(syncSoon);
  window.addEventListener('online', syncSoon);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) syncSoon(); });
  clearInterval(timer);
  timer = setInterval(() => { if (!document.hidden) syncNow(); }, SYNC.pollSeconds * 1000);
  syncNow();
}
