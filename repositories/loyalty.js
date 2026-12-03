// repositories/loyalty.js: customers and everything that changes a balance (visits, points
// history, badge unlocks), plus public sign-ups waiting to be accepted.
// Invariant: each operation reads the customer's state and commits the plan's writes inside ONE
// IndexedDB transaction. The plan comes from services/rules.js (pure), so the rule can't be
// bypassed and a refresh mid-save can't leave half a visit.

import * as db from '../db/idb.js';
import { requireSignedIn, requireAdmin, who } from '../core/session.js';
import { deviceId } from '../core/device.js';
import { uid } from '../core/crypto.js';
import { withDefaults } from './settings.js';

const STATE_STORES = ['customers', 'visits', 'ledger', 'unlocks', 'badges', 'settings', 'audit'];

async function readState(api, mobile) {
  return {
    customer: await api.get('customers', mobile),
    visits: await api.byMobile('visits', mobile),
    ledger: await api.byMobile('ledger', mobile),
    unlocks: await api.byMobile('unlocks', mobile),
    badges: await api.getAll('badges'),
    settings: withDefaults(await api.get('settings', 'main')),
    now: Date.now(), by: who(), device: deviceId(),
  };
}

function commit(api, plan) {
  if (plan.error) return plan;
  for (const w of plan.writes) api.put(w.store, w.record);
  return plan;
}

// planFn(state) → plan. Used for visit, redeem and adjust.
export async function changeCustomer(mobile, planFn) {
  requireSignedIn();
  return db.transact(STATE_STORES, async (api) => commit(api, planFn(await readState(api, mobile))));
}

// First scan of a new customer: create them and record the visit atomically.
export async function addCustomerAndVisit(customer, planFn, signupId) {
  requireSignedIn();
  return db.transact([...STATE_STORES, 'signups'], async (api) => {
    if (await api.get('customers', customer.id)) return { error: { code: 'exists' } };
    api.put('customers', customer);
    api.put('audit', { id: uid(8), at: new Date().toISOString(), by: who(), device: deviceId(), action: 'customer.add', details: { mobile: customer.id, name: customer.name, table: customer.table } });
    if (signupId) {
      const su = await api.get('signups', signupId);
      if (su) api.put('signups', { ...su, accepted: true, acceptedAt: new Date().toISOString(), mobile: customer.id });
    }
    const state = await readState(api, customer.id);
    return commit(api, planFn({ ...state, customer }));
  });
}

export async function voidVisit(visitId, planFn) {
  requireAdmin();
  return db.transact(['visits', 'ledger', 'audit'], async (api) => commit(api, planFn({ visit: await api.get('visits', visitId), now: Date.now(), by: who(), device: deviceId() })));
}

export async function expirePoints(planFn) {
  requireAdmin();
  return db.transact(['customers', 'ledger', 'settings', 'audit'], async (api) => {
    const ledger = await api.getAll('ledger');
    const ledgerByMobile = new Map();
    for (const l of ledger) (ledgerByMobile.get(l.mobile) || ledgerByMobile.set(l.mobile, []).get(l.mobile)).push(l);
    return commit(api, planFn({ customers: await api.getAll('customers'), ledgerByMobile, settings: withDefaults(await api.get('settings', 'main')), now: Date.now(), by: 'system', device: deviceId() }));
  });
}

// Links another phone's card id to an existing customer (same mobile, new phone).
export async function linkCard(mobile, cardId) {
  requireSignedIn();
  return db.transact(['customers'], async (api) => {
    const c = await api.get('customers', mobile);
    if (c && cardId && !(c.ids || []).includes(cardId)) api.put('customers', { ...c, ids: [...(c.ids || []), cardId] });
  });
}

export async function updateCustomer(mobile, patch) {
  requireAdmin();
  return db.transact(['customers', 'audit'], async (api) => {
    const c = await api.get('customers', mobile);
    if (!c) throw new Error('Customer not found.');
    const next = { ...c, ...patch };
    api.put('customers', next);
    api.put('audit', { id: uid(8), at: new Date().toISOString(), by: who(), device: deviceId(), action: 'customer.update', details: { mobile, ...patch } });
    return next;
  });
}

export async function markContacted(mobile, tag) {
  requireSignedIn();
  return db.transact(['customers', 'audit'], async (api) => {
    const c = await api.get('customers', mobile);
    if (!c) return;
    const at = new Date().toISOString();
    api.put('customers', { ...c, lastContactAt: at });
    api.put('audit', { id: uid(8), at, by: who(), device: deviceId(), action: `${tag}.sent`, details: { mobile } });
  });
}

// ---------- reads ----------
export const getCustomer = (mobile) => db.get('customers', mobile);
export const allCustomers = () => db.getAll('customers');
export const allVisits = () => db.getAll('visits');
export const allLedger = () => db.getAll('ledger');
export const allUnlocks = () => db.getAll('unlocks');
export const visitsFor = (mobile) => db.getByMobile('visits', mobile);
export const ledgerFor = (mobile) => db.getByMobile('ledger', mobile);
export const unlocksFor = (mobile) => db.getByMobile('unlocks', mobile);

export async function findByCardId(cardId) {
  return (await db.getAll('customers')).find((c) => (c.ids || []).includes(cardId)) || null;
}

export const getSignup = (id) => db.get('signups', id);
export async function pendingSignups() {
  return (await db.getAll('signups')).filter((s) => !s.accepted).sort((a, b) => String(b.c).localeCompare(String(a.c)));
}
