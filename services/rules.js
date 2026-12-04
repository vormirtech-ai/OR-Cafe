// services/rules.js: the loyalty rules as pure functions. No storage, no DOM, so every rule is unit-tested.
// Each plan* function takes the current state of one customer and returns either
//   { error: { code, ... } }  or  { writes: [{ store, record }], result }
// and the repository commits all writes in ONE IndexedDB transaction. A visit, its points,
// any badges it unlocks and the audit line either all happen or none do.

import { uid } from '../core/crypto.js';
import { cooldown, expired } from '../core/dates.js';
import { progress, sumDeltas } from '../core/points.js';

const EARNING_KINDS = new Set(['visit', 'void', 'adjust']);

export const pointsOf = (ledger) => sumDeltas(ledger);
export const earnedOf = (ledger) => Math.max(0, sumDeltas(ledger.filter((l) => EARNING_KINDS.has(l.kind))));
export const visitCountOf = (visits) => visits.filter((v) => !v.voided).length;
const lastVisitOf = (visits) => visits.filter((v) => !v.voided).reduce((a, v) => (!a || v.at > a.at ? v : a), null);

export function summarize({ customer, visits, ledger, unlocks, badges, settings }) {
  const points = pointsOf(ledger);
  const unlockedAt = new Map(unlocks.map((u) => [u.badgeId, u.at]));
  return {
    ...customer,
    points,
    visits: visitCountOf(visits),
    progress: progress(points, settings),
    badges: badges.filter((b) => unlockedAt.has(b.id)).map((b) => ({ ...b, unlocked_at: unlockedAt.get(b.id) })),
  };
}

function badgesToUnlock({ mobile, visitCount, earned, unlocks, badges, at }) {
  const have = new Set(unlocks.map((u) => u.badgeId));
  return badges
    .filter((b) => b.active !== false && !have.has(b.id) && (b.type === 'points' ? earned : visitCount) >= b.value)
    .map((b) => ({ badge: b, record: { id: `${mobile}:${b.id}`, mobile, badgeId: b.id, at } }));
}

const auditRecord = (at, by, device, action, details) => ({ id: uid(8), at, by, device, action, details });

export function planVisit({ customer, visits, ledger, unlocks, badges, settings: s, now, by, device }) {
  if (!customer) return { error: { code: 'not_found' } };
  if (customer.status !== 'active') return { error: { code: 'blocked' } };
  const last = lastVisitOf(visits);
  const cd = cooldown(last?.at, s.visit_cooldown_hours, now);
  if (!cd.allowed) return { error: { code: 'cooldown', lastAt: last.at, nextAt: cd.nextAt } };

  const at = new Date(now).toISOString();
  const mobile = customer.id;
  const visit = { id: uid(8), mobile, at, points: s.points_per_visit, by, device, voided: false };
  const entry = { id: uid(8), mobile, at, delta: s.points_per_visit, kind: 'visit', reason: 'Visit', visit: visit.id, by };
  const fresh = badgesToUnlock({
    mobile, at, unlocks, badges,
    visitCount: visitCountOf(visits) + 1,
    earned: earnedOf([...ledger, entry]),
  });
  return {
    writes: [
      { store: 'customers', record: { ...customer, lastVisitAt: at } },
      { store: 'visits', record: visit },
      { store: 'ledger', record: entry },
      ...fresh.map((f) => ({ store: 'unlocks', record: f.record })),
      { store: 'audit', record: auditRecord(at, by, device, 'visit.record', { mobile, points: s.points_per_visit, badges: fresh.map((f) => f.badge.name) }) },
    ],
    result: { points: s.points_per_visit, newBadges: fresh.map((f) => f.badge) },
  };
}

export function planRedeem({ customer, ledger, settings: s, now, by, device }) {
  if (!customer) return { error: { code: 'not_found' } };
  if (customer.status !== 'active') return { error: { code: 'blocked' } };
  const points = pointsOf(ledger);
  if (!(s.reward_threshold > 0 && points >= s.reward_threshold)) return { error: { code: 'not_enough', points, needed: s.reward_threshold } };
  const at = new Date(now).toISOString();
  const entry = { id: uid(8), mobile: customer.id, at, delta: -s.reward_threshold, kind: 'redeem', reason: `Redeemed: ${s.reward_name}`, by };
  return {
    writes: [
      { store: 'ledger', record: entry },
      { store: 'audit', record: auditRecord(at, by, device, 'reward.redeem', { mobile: customer.id, reward: s.reward_name, points: -s.reward_threshold }) },
    ],
    result: { reward: s.reward_name, points: s.reward_threshold },
  };
}

export function planAdjust({ customer, visits, ledger, unlocks, badges, delta, reason, now, by, device }) {
  if (!customer) return { error: { code: 'not_found' } };
  if (!Number.isSafeInteger(delta) || delta === 0) return { error: { code: 'bad_delta' } };
  if (!String(reason || '').trim()) return { error: { code: 'no_reason' } };
  const at = new Date(now).toISOString();
  const entry = { id: uid(8), mobile: customer.id, at, delta, kind: 'adjust', reason: reason.trim().slice(0, 200), by };
  const fresh = delta > 0 ? badgesToUnlock({ mobile: customer.id, at, unlocks, badges, visitCount: visitCountOf(visits), earned: earnedOf([...ledger, entry]) }) : [];
  return {
    writes: [
      { store: 'ledger', record: entry },
      ...fresh.map((f) => ({ store: 'unlocks', record: f.record })),
      { store: 'audit', record: auditRecord(at, by, device, 'points.adjust', { mobile: customer.id, delta, reason: entry.reason }) },
    ],
    result: { delta },
  };
}

export function planVoid({ visit, reason, now, by, device }) {
  if (!visit) return { error: { code: 'not_found' } };
  if (visit.voided) return { error: { code: 'already_voided' } };
  if (!String(reason || '').trim()) return { error: { code: 'no_reason' } };
  const at = new Date(now).toISOString();
  const why = reason.trim().slice(0, 200);
  return {
    writes: [
      { store: 'visits', record: { ...visit, voided: true, voidReason: why, voidedAt: at, voidedBy: by } },
      { store: 'ledger', record: { id: uid(8), mobile: visit.mobile, at, delta: -visit.points, kind: 'void', reason: `Visit corrected: ${why}`, visit: visit.id, by } },
      { store: 'audit', record: auditRecord(at, by, device, 'visit.void', { mobile: visit.mobile, visit: visit.id, reason: why }) },
    ],
    result: {},
  };
}

// Points expire after N days without a visit. One "expire" entry per customer brings the balance to 0.
export function planExpire({ customers, ledgerByMobile, settings: s, now, by, device }) {
  const days = s.points_expiry_days;
  if (!(days > 0)) return { writes: [], result: { customers: 0 } };
  const at = new Date(now).toISOString();
  const writes = [];
  for (const c of customers) {
    const lastActive = c.lastVisitAt || c.addedAt || c.createdAt;
    if (!expired(lastActive, days, now)) continue;
    // Same id on every admin device for the same inactive period: two phones expiring the same
    // customer while offline produce ONE entry after syncing, not a double deduction.
    const id = `exp-${c.id}-${String(lastActive).slice(0, 19)}`;
    const ledger = ledgerByMobile.get(c.id) || [];
    if (ledger.some((l) => l.id === id)) continue;
    const balance = pointsOf(ledger);
    if (balance <= 0) continue;
    writes.push({ store: 'ledger', record: { id, mobile: c.id, at, delta: -balance, kind: 'expire', reason: `Points expired after ${days} days without a visit`, by } });
  }
  if (writes.length) writes.push({ store: 'audit', record: auditRecord(at, by, device, 'points.expire', { customers: writes.length }) });
  return { writes, result: { customers: writes.length - (writes.length ? 1 : 0) } };
}

// A customer card scanned at the counter → the customer record to create (first visit).
export function newCustomerFromCard(card, mobile, now) {
  const at = new Date(now).toISOString();
  return {
    id: mobile, mobile,
    name: String(card.n || '').trim().slice(0, 60) || 'Customer',
    ids: [card.i], table: card.t || null,
    createdAt: card.c || at, addedAt: at,
    status: 'active', marketing: !!card.o,
    lastVisitAt: null, lastContactAt: null,
  };
}

// Customers worth a "you're close" message: opted in, N or fewer visits away, not contacted recently,
// and not in the cafe today.
export function reminderCandidates(summaries, s, now) {
  return summaries.filter((c) =>
    c.marketing && c.status === 'active' &&
    c.progress.visits_to_reward > 0 && c.progress.visits_to_reward <= s.reminder_visits_away &&
    (!c.lastContactAt || now - Date.parse(c.lastContactAt) >= s.reminder_min_days * 86_400_000) &&
    c.lastVisitAt && now - Date.parse(c.lastVisitAt) > 86_400_000);
}
