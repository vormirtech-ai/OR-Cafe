// services/loyalty.js: what staff do at the counter, as plain sentences when refused.
// Rules live in rules.js (pure); repositories commit each plan atomically. This module wires them
// together and turns refusal codes into messages that say what to do next.

import * as repo from '../repositories/loyalty.js';
import * as rules from './rules.js';
import { getSettings, publicInfo } from '../repositories/settings.js';
import { allBadges } from '../repositories/catalog.js';
import { normalizeMobile } from '../core/mobile.js';
import { wholeNumber } from '../core/points.js';
import { fmtTime } from '../core/dom.js';

const MESSAGES = {
  not_found: 'Customer not found.',
  blocked: 'This customer is blocked. An admin can unblock them under Customers.',
  cooldown: (e) => `Visit already counted at ${fmtTime(e.lastAt)}. The next visit can be counted after ${fmtTime(e.nextAt)}.`,
  not_enough: (e) => `Not enough points yet (${e.points} of ${e.needed}).`,
  bad_delta: 'Enter a whole number that is not 0, e.g. 10 or -10.',
  no_reason: 'Write a reason so the history explains the change.',
  already_voided: 'This visit was already voided.',
  exists: 'This customer was just added on another screen. Scan the card again.',
};
function unwrap(plan) {
  if (!plan.error) return plan.result;
  const m = MESSAGES[plan.error.code];
  throw new Error(typeof m === 'function' ? m(plan.error) : m || 'Could not save that.');
}

export async function summary(mobile) {
  const [customer, visits, ledger, unlocks, badges, settings] = await Promise.all([
    repo.getCustomer(mobile), repo.visitsFor(mobile), repo.ledgerFor(mobile), repo.unlocksFor(mobile), allBadges(), getSettings(),
  ]);
  return customer ? rules.summarize({ customer, visits, ledger, unlocks, badges, settings }) : null;
}

export async function allSummaries() {
  const [customers, visits, ledger, unlocks, badges, settings] = await Promise.all([
    repo.allCustomers(), repo.allVisits(), repo.allLedger(), repo.allUnlocks(), allBadges(), getSettings(),
  ]);
  const group = (list) => { const m = new Map(); for (const x of list) (m.get(x.mobile) || m.set(x.mobile, []).get(x.mobile)).push(x); return m; };
  const V = group(visits), L = group(ledger), U = group(unlocks);
  return customers.map((customer) => rules.summarize({ customer, visits: V.get(customer.id) || [], ledger: L.get(customer.id) || [], unlocks: U.get(customer.id) || [], badges, settings }));
}

// A scanned card → existing customer (by card id, then by mobile) or a new one to add.
export async function lookupCard(card) {
  const s = await getSettings();
  let customer = await repo.findByCardId(card.i);
  const mobile = customer?.id || normalizeMobile(card.m, s.country_code);
  customer ||= await repo.getCustomer(mobile);
  if (customer && !(customer.ids || []).includes(card.i)) await repo.linkCard(customer.id, card.i);
  return { mobile, existing: customer ? await summary(customer.id) : null, signup: await repo.getSignup(card.i) };
}

export const recordVisit = async (mobile) => unwrap(await repo.changeCustomer(mobile, rules.planVisit));
export const redeem = async (mobile) => unwrap(await repo.changeCustomer(mobile, rules.planRedeem));

export async function addCustomerAndVisit(card, mobile) {
  const customer = rules.newCustomerFromCard(card, mobile, Date.now());
  return unwrap(await repo.addCustomerAndVisit(customer, rules.planVisit, card.i));
}

export async function adjust(mobile, deltaText, reason) {
  let delta;
  try { delta = wholeNumber(deltaText, { label: 'Points' }); }
  catch (e) { throw Object.assign(e, { field: 'delta' }); }
  return unwrap(await repo.changeCustomer(mobile, (st) => rules.planAdjust({ ...st, delta, reason })));
}

export const voidVisit = async (visitId, reason) => unwrap(await repo.voidVisit(visitId, (st) => rules.planVoid({ ...st, reason })));
export const expirePoints = async () => (await repo.expirePoints(rules.planExpire)).result;

// The "update your card" payload, for customers whose phone has no shared-database link.
export async function cardUpdate(mobile, cardId) {
  const [s, settings] = [await summary(mobile), await getSettings()];
  return { i: cardId, p: s.points, v: s.visits, at: new Date().toISOString(), b: s.badges.map((b) => [b.icon, b.name]), s: publicInfo(settings) };
}
