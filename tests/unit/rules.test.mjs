import assert from 'node:assert/strict';
import { planVisit, planRedeem, planAdjust, planVoid, planExpire, summarize, newCustomerFromCard, reminderCandidates, pointsOf } from '../../services/rules.js';
import { mergeIncoming, isMergeKind } from '../../services/merge.js';
import { LOYALTY_DEFAULTS } from '../../config/defaults.js';

const S = { ...LOYALTY_DEFAULTS, points_per_visit: 10, reward_threshold: 30, visit_cooldown_hours: 4 };
const NOW = Date.parse('2026-06-01T12:00:00Z');
const badges = [
  { id: 'b1', name: 'First Sip', icon: '☕', type: 'visits', value: 1, active: true },
  { id: 'b3', name: 'Regular', icon: '⭐', type: 'visits', value: 3, active: true },
  { id: 'p50', name: 'Big Earner', icon: '💰', type: 'points', value: 50, active: true },
  { id: 'off', name: 'Retired', icon: 'x', type: 'visits', value: 1, active: false },
];
const customer = { id: '+919876543210', mobile: '+919876543210', name: 'Priya', ids: ['c1'], status: 'active', marketing: true };
const base = { customer, visits: [], ledger: [], unlocks: [], badges, settings: S, now: NOW, by: 'admin', device: 'd1' };
const storesOf = (plan) => plan.writes.map((w) => w.store);

function applyPlan(state, plan) {
  const s = { ...state, visits: [...state.visits], ledger: [...state.ledger], unlocks: [...state.unlocks] };
  for (const { store, record } of plan.writes) {
    if (store === 'customers') s.customer = record;
    else if (store === 'visits') s.visits = [...s.visits.filter((v) => v.id !== record.id), record];
    else if (store === 'ledger') s.ledger.push(record);
    else if (store === 'unlocks') s.unlocks.push(record);
  }
  return s;
}

export const tests = {
  'first visit: points, customer lastVisitAt, First Sip badge, audit, all in one plan'() {
    const p = planVisit(base);
    assert.equal(p.error, undefined);
    assert.deepEqual(storesOf(p), ['customers', 'visits', 'ledger', 'unlocks', 'audit']);
    assert.deepEqual(p.result.newBadges.map((b) => b.name), ['First Sip'], 'inactive badges never unlock');
    const after = applyPlan(base, p);
    assert.equal(pointsOf(after.ledger), 10);
    assert.equal(after.customer.lastVisitAt, new Date(NOW).toISOString());
  },
  'second visit inside the cooldown is refused with the time it opens'() {
    const s1 = applyPlan(base, planVisit(base));
    const p = planVisit({ ...s1, now: NOW + 3 * 3600e3 });
    assert.equal(p.error.code, 'cooldown');
    assert.equal(p.error.nextAt, new Date(NOW + 4 * 3600e3).toISOString());
  },
  'visit at exactly the cooldown boundary counts; third visit unlocks Regular'() {
    let s = applyPlan(base, planVisit(base));
    s = applyPlan(s, planVisit({ ...s, now: NOW + 4 * 3600e3 }));
    const p = planVisit({ ...s, now: NOW + 8 * 3600e3 });
    assert.deepEqual(p.result.newBadges.map((b) => b.name), ['Regular']);
  },
  'a voided visit does not count for the cooldown or for visit badges'() {
    let s = applyPlan(base, planVisit(base));
    s = applyPlan(s, planVoid({ visit: s.visits[0], reason: 'Wrong person', now: NOW + 60e3, by: 'admin' }));
    const again = planVisit({ ...s, now: NOW + 120e3 });
    assert.equal(again.error, undefined, 'voided visit no longer blocks');
    assert.equal(pointsOf(s.ledger), 0, 'void removes the points with a correcting entry');
    assert.equal(s.ledger.length, 2, 'history kept: original + correction');
  },
  'blocked or missing customers cannot earn'() {
    assert.equal(planVisit({ ...base, customer: { ...customer, status: 'blocked' } }).error.code, 'blocked');
    assert.equal(planVisit({ ...base, customer: null }).error.code, 'not_found');
  },
  'redeem only with enough points, deducts exactly the threshold'() {
    assert.equal(planRedeem(base).error.code, 'not_enough');
    const rich = { ...base, ledger: [{ delta: 35, kind: 'visit' }] };
    const p = planRedeem(rich);
    assert.equal(p.writes[0].record.delta, -30);
    assert.equal(pointsOf([...rich.ledger, p.writes[0].record]), 5);
    assert.equal(planRedeem({ ...base, settings: { ...S, reward_threshold: 0 }, ledger: [{ delta: 99 }] }).error.code, 'not_enough');
  },
  'adjust: needs a whole non-zero number and a reason; positive can unlock a points badge'() {
    assert.equal(planAdjust({ ...base, delta: 0, reason: 'x' }).error.code, 'bad_delta');
    assert.equal(planAdjust({ ...base, delta: 2.5, reason: 'x' }).error.code, 'bad_delta');
    assert.equal(planAdjust({ ...base, delta: 5, reason: '  ' }).error.code, 'no_reason');
    const p = planAdjust({ ...base, ledger: [{ delta: 45, kind: 'visit' }], delta: 5, reason: 'Birthday' });
    assert.deepEqual(p.result && p.writes.filter((w) => w.store === 'unlocks').map((w) => w.record.badgeId), ['p50']);
    const neg = planAdjust({ ...base, ledger: [{ delta: 45, kind: 'visit' }], delta: -5, reason: 'Mistake' });
    assert.equal(neg.writes.filter((w) => w.store === 'unlocks').length, 0);
  },
  'redeemed points do not count as "earned" for points badges'() {
    const ledger = [{ delta: 45, kind: 'visit' }, { delta: -30, kind: 'redeem' }];
    const p = planAdjust({ ...base, ledger, delta: 5, reason: 'x' });
    assert.equal(p.writes.filter((w) => w.store === 'unlocks').length, 1, 'earned = 50 even though balance is 20');
  },
  'void twice is refused'() {
    assert.equal(planVoid({ visit: { id: 'v', voided: true }, reason: 'x' }).error.code, 'already_voided');
    assert.equal(planVoid({ visit: { id: 'v', points: 10 }, reason: '' }).error.code, 'no_reason');
  },
  'expiry: only inactive customers with a positive balance, one entry each, balance → 0'() {
    const s = { ...S, points_expiry_days: 30 };
    const customers = [
      { id: 'a', lastVisitAt: '2026-04-01T00:00:00Z' },   // inactive, 40 pts
      { id: 'b', lastVisitAt: '2026-05-25T00:00:00Z' },   // active
      { id: 'c', lastVisitAt: '2026-01-01T00:00:00Z' },   // inactive, 0 pts
      { id: 'd', addedAt: '2026-01-01T00:00:00Z' },       // never visited, uses addedAt
    ];
    const ledgerByMobile = new Map([['a', [{ delta: 40 }]], ['b', [{ delta: 10 }]], ['c', [{ delta: 10 }, { delta: -10 }]], ['d', [{ delta: 5 }]]]);
    const p = planExpire({ customers, ledgerByMobile, settings: s, now: NOW, by: 'system' });
    const entries = p.writes.filter((w) => w.store === 'ledger').map((w) => [w.record.mobile, w.record.delta]);
    assert.deepEqual(entries, [['a', -40], ['d', -5]]);
    assert.equal(p.result.customers, 2);
    assert.equal(planExpire({ customers, ledgerByMobile, settings: S, now: NOW }).writes.length, 0, 'disabled when 0');
  },
  'expiry on two admin phones produces ONE entry (same id), and never repeats'() {
    const s = { ...S, points_expiry_days: 30 };
    const customers = [{ id: 'a', lastVisitAt: '2026-04-01T00:00:00Z' }];
    const ledger = new Map([['a', [{ id: 'x', delta: 40 }]]]);
    const p1 = planExpire({ customers, ledgerByMobile: ledger, settings: s, now: NOW, by: 'system' });
    const p2 = planExpire({ customers, ledgerByMobile: ledger, settings: s, now: NOW + 3600e3, by: 'system' });
    assert.equal(p1.writes[0].record.id, p2.writes[0].record.id, 'both devices write the same record → one after sync');
    const after = new Map([['a', [...ledger.get('a'), p1.writes[0].record]]]);
    assert.equal(planExpire({ customers, ledgerByMobile: after, settings: s, now: NOW + 7200e3 }).writes.length, 0);
  },
  'tampered synced rows count as 0 points and never become text'() {
    const sum = summarize({ customer, settings: S, badges, visits: [], unlocks: [], ledger: [{ delta: 10 }, { delta: '<img onerror=alert(1)>' }, { delta: '5' }, { delta: 1.5 }] });
    assert.equal(sum.points, 15);
    assert.equal(typeof sum.points, 'number');
  },
  'summarize: points, non-voided visits, badges with dates'() {
    const sum = summarize({
      customer, settings: S, badges,
      visits: [{ voided: false }, { voided: true }],
      ledger: [{ delta: 10 }, { delta: 10 }, { delta: -10 }],
      unlocks: [{ badgeId: 'b1', at: '2026-01-01' }],
    });
    assert.equal(sum.points, 10);
    assert.equal(sum.visits, 1);
    assert.deepEqual(sum.badges.map((b) => [b.name, b.unlocked_at]), [['First Sip', '2026-01-01']]);
    assert.equal(sum.progress.visits_to_reward, 2);
  },
  'new customer from a scanned card keeps the card id and opt-in'() {
    const c = newCustomerFromCard({ i: 'card1', n: '  Priya  ', m: '9876543210', t: 'Table 2', c: '2026-05-01T00:00:00Z', o: 1 }, '+919876543210', NOW);
    assert.deepEqual([c.id, c.name, c.ids, c.table, c.marketing, c.createdAt], ['+919876543210', 'Priya', ['card1'], 'Table 2', true, '2026-05-01T00:00:00Z']);
  },
  'reminder candidates: opted in, close, not contacted recently, not here today'() {
    const mk = (o) => ({ marketing: true, status: 'active', lastVisitAt: '2026-05-20T00:00:00Z', lastContactAt: null, progress: { visits_to_reward: 2 }, ...o });
    const list = [
      mk({ id: 'ok' }),
      mk({ id: 'optout', marketing: false }),
      mk({ id: 'far', progress: { visits_to_reward: 3 } }),
      mk({ id: 'ready', progress: { visits_to_reward: 0 } }),
      mk({ id: 'recent', lastContactAt: '2026-05-30T00:00:00Z' }),
      mk({ id: 'today', lastVisitAt: '2026-06-01T09:00:00Z' }),
    ];
    assert.deepEqual(reminderCandidates(list, S, NOW).map((c) => c.id), ['ok']);
  },

  // ---- merge rules (sync) ----
  'customers merge: union of card ids, earliest created, latest visit; queue back only when fuller'() {
    const local = { id: 'm', name: 'Old name', ids: ['A'], createdAt: '2026-01-01', lastVisitAt: '2026-05-01', lastContactAt: null };
    const incoming = { id: 'm', name: 'New name', ids: ['B'], createdAt: '2026-02-01', lastVisitAt: '2026-04-01', lastContactAt: '2026-04-02', _at: 'x' };
    const { record, changed } = mergeIncoming('customers', local, incoming);
    assert.equal(record.name, 'New name', 'plain fields: last write wins');
    assert.deepEqual(record.ids, ['B', 'A']);
    assert.equal(record.createdAt, '2026-01-01');
    assert.equal(record.lastVisitAt, '2026-05-01');
    assert.equal(record.lastContactAt, '2026-04-02');
    assert.equal(changed, true);
  },
  'customers merge: nothing new locally → changed=false (no ping-pong)'() {
    const incoming = { id: 'm', ids: ['A', 'B'], createdAt: '2026-01-01', lastVisitAt: '2026-05-01', _at: 't2' };
    const local = { id: 'm', ids: ['A'], createdAt: '2026-01-01', lastVisitAt: '2026-04-01', _at: 't1' };
    assert.equal(mergeIncoming('customers', local, incoming).changed, false);
  },
  'merging twice is stable (idempotent)'() {
    const local = { id: 'm', ids: ['A'], createdAt: '2026-01-01' };
    const incoming = { id: 'm', ids: ['B'], createdAt: '2026-02-01' };
    const once = mergeIncoming('customers', local, incoming).record;
    const twice = mergeIncoming('customers', once, once);
    assert.deepEqual(twice.record, once);
    assert.equal(twice.changed, false);
  },
  'unlock merge keeps the first date; signup acceptance never reverts'() {
    assert.equal(mergeIncoming('unlocks', { at: '2026-01-01' }, { at: '2026-03-01' }).record.at, '2026-01-01');
    assert.equal(mergeIncoming('signups', { accepted: true, acceptedAt: 'x' }, { accepted: false }).record.accepted, true);
  },
  'last-write-wins kinds just take the incoming record'() {
    assert.equal(isMergeKind('settings'), false);
    const r = mergeIncoming('settings', { id: 'main', cafe_name: 'A' }, { id: 'main', cafe_name: 'B' });
    assert.deepEqual([r.record.cafe_name, r.changed], ['B', false]);
  },
};
