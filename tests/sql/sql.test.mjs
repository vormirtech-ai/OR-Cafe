// tests/sql/sql.test.mjs: ll-setup.sql against a real PostgreSQL, as the anon role.
// Usage: node tests/sql/sql.test.mjs   (needs: npm install)

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { freshDb, runSetup, asAnon, SIGNATURES } from './pg.mjs';

const call = (pg, fn, args = {}) => asAnon(pg, fn, args, SIGNATURES[fn]);
const hash = (salt, pin) => createHash('sha256').update(`${salt}:${pin}`).digest('hex');
const admin = { kind: 'staff', ref: 'owner', payload: { id: 'owner', username: 'owner', name: 'Owner', role: 'admin', active: true, salt: 's1', pinHash: hash('s1', '4826') } };
const settings = { kind: 'settings', ref: 'main', payload: { id: 'main', cafe_name: 'OR coffee', points_per_visit: 10, reward_threshold: 30, reward_name: 'Free coffee', signup_token: 'tok1', wifi_password: 'secret' } };
const CARD = 'a'.repeat(32);

const tests = {
  async 'first run, then re-run with data present: nothing lost, nothing changed'(pg) {
    await call(pg, 'll_found', { p_rows: [admin, settings] });
    const before = (await pg.query('select kind, ref, payload from ll_sync order by kind, ref')).rows;
    await runSetup(pg);
    await runSetup(pg);
    const after = (await pg.query('select kind, ref, payload from ll_sync order by kind, ref')).rows;
    assert.deepEqual(after, before);
  },
  async 'anon cannot read or write the tables directly'(pg) {
    await pg.exec('set role anon');
    try {
      for (const t of ['ll_sync', 'll_sessions', 'll_push_subs', 'll_secrets']) {
        await assert.rejects(pg.query(`select * from ${t}`), /permission denied/, t);
      }
      await assert.rejects(pg.query(`insert into ll_sync (kind, ref) values ('x','y')`), /permission denied/);
      await assert.rejects(pg.query(`select ll_role('x')`), /permission denied/, 'internal helper is not callable');
    } finally { await pg.exec('reset role'); }
  },
  async 'the notification sender (service_role) can read exactly what it needs, and no more'(pg) {
    // Simulate a project created with "Grant API access to new tables" OFF: start with no grants.
    await pg.exec('revoke all on ll_sync, ll_sessions, ll_secrets, ll_push_subs from service_role');
    await runSetup(pg);
    await pg.exec('set role service_role');
    try {
      await pg.query('select * from ll_sync limit 1');
      await pg.query('select * from ll_sessions limit 1');
      await pg.query(`insert into ll_secrets values ('t', 'x') on conflict do nothing`);
      await pg.query(`delete from ll_push_subs where endpoint = 'none'`);
      await assert.rejects(pg.query(`update ll_sync set deleted = true`), /permission denied/, 'the sender cannot change records');
      await assert.rejects(pg.query(`delete from ll_sessions`), /permission denied/);
    } finally { await pg.exec('reset role'); }
  },
  async 'status reports empty vs founded'(pg) {
    assert.deepEqual(await call(pg, 'll_status'), { version: 1, rows: 0, staff: 0 });
    await call(pg, 'll_found', { p_rows: [admin, settings] });
    assert.equal((await call(pg, 'll_status')).staff, 1);
  },
  async 'found: needs an admin with a PIN, and only works once'(pg) {
    assert.equal((await call(pg, 'll_found', { p_rows: [settings] })).error, 'need_admin');
    assert.equal((await call(pg, 'll_found', { p_rows: [admin, settings] })).ok, true);
    assert.equal((await call(pg, 'll_found', { p_rows: [{ ...admin, ref: 'evil', payload: { ...admin.payload, id: 'evil' } }] })).error, 'already_founded');
  },
  async 'login: right PIN gives a token; wrong PIN refused and counted; 10 failures lock'(pg) {
    await call(pg, 'll_found', { p_rows: [admin, settings] });
    const ok = await call(pg, 'll_login', { p_username: ' OWNER ', p_pin: '4826' });
    assert.match(ok.token, /^[0-9a-f]{48}$/);
    assert.equal(ok.role, 'admin');
    assert.equal((await call(pg, 'll_login', { p_username: 'owner', p_pin: '0000' })).error, 'bad_login');
    assert.equal((await pg.query(`select count(*)::int n from ll_login_failures`)).rows[0].n, 1, 'failure row survives (not rolled back)');
    for (let i = 0; i < 9; i++) await call(pg, 'll_login', { p_username: 'owner', p_pin: '0000' });
    assert.equal((await call(pg, 'll_login', { p_username: 'owner', p_pin: '4826' })).error, 'locked');
  },
  async 'push/pull need a valid token; staff cannot push settings or staff'(pg) {
    await call(pg, 'll_found', { p_rows: [admin, settings, { kind: 'staff', ref: 'sam', payload: { id: 'sam', username: 'sam', name: 'Sam', role: 'staff', salt: 's2', pinHash: hash('s2', '1111') } }] });
    await assert.rejects(call(pg, 'll_pull', { p_token: 'nope', p_ts: null, p_kind: '', p_ref: '', p_limit: 10 }), /ll_auth/);
    const sam = await call(pg, 'll_login', { p_username: 'sam', p_pin: '1111' });
    await assert.rejects(call(pg, 'll_push', { p_token: sam.token, p_rows: [{ kind: 'settings', ref: 'main', payload: { cafe_name: 'Hacked' } }] }), /ll_forbidden/);
    await assert.rejects(call(pg, 'll_push', { p_token: sam.token, p_rows: [{ kind: 'nonsense', ref: 'x', payload: {} }] }), /ll_forbidden/);
    const ok = await call(pg, 'll_push', { p_token: sam.token, p_rows: [{ kind: 'visits', ref: 'v1', payload: { id: 'v1', mobile: '+911', points: 10 } }] });
    assert.equal(ok.count, 1);
  },
  async 'push is an upsert: retrying the same batch is safe'(pg) {
    await call(pg, 'll_found', { p_rows: [admin, settings] });
    const { token } = await call(pg, 'll_login', { p_username: 'owner', p_pin: '4826' });
    const rows = [{ kind: 'ledger', ref: 'l1', payload: { id: 'l1', mobile: '+911', delta: 10 } }];
    await call(pg, 'll_push', { p_token: token, p_rows: rows });
    await call(pg, 'll_push', { p_token: token, p_rows: rows });
    assert.equal((await pg.query(`select count(*)::int n from ll_sync where kind = 'ledger'`)).rows[0].n, 1);
  },
  async 'the server stamps updated_at; a device-claimed time is ignored'(pg) {
    await pg.query(`insert into ll_sync (kind, ref, payload, updated_at) values ('audit', 'a1', '{}', '2000-01-01')`);
    const { rows } = await pg.query(`select updated_at from ll_sync where ref = 'a1'`);
    assert.ok(rows[0].updated_at.getFullYear() > 2020);
  },
  async 'pull: keyset paging never splits rows that share a timestamp; hashes are stripped'(pg) {
    await call(pg, 'll_found', { p_rows: [admin, settings] });
    const { token } = await call(pg, 'll_login', { p_username: 'owner', p_pin: '4826' });
    // 25 rows in ONE statement: many share the same clock_timestamp resolution window
    const rows = Array.from({ length: 25 }, (_, i) => ({ kind: 'visits', ref: `v${String(i).padStart(2, '0')}`, payload: { id: `v${i}`, points: 10 } }));
    await call(pg, 'll_push', { p_token: token, p_rows: rows });
    // Force all 25 to share ONE timestamp (the trigger would otherwise restamp them).
    await pg.exec(`alter table ll_sync disable trigger ll_sync_touch;
      update ll_sync set updated_at = '2030-01-01T00:00:00Z' where kind = 'visits';
      alter table ll_sync enable trigger ll_sync_touch;`);
    assert.equal((await pg.query(`select count(distinct updated_at)::int n from ll_sync where kind = 'visits'`)).rows[0].n, 1);
    const seen = [];
    let cur = { ts: null, kind: '', ref: '' };
    for (let guard = 0; guard < 50; guard++) {
      const page = await call(pg, 'll_pull', { p_token: token, p_ts: cur.ts, p_kind: cur.kind, p_ref: cur.ref, p_limit: 4 });
      seen.push(...page);
      if (page.length < 4) break;
      const last = page[page.length - 1];
      cur = { ts: last.updated_at, kind: last.kind, ref: last.ref };
    }
    const visits = seen.filter((r) => r.kind === 'visits').map((r) => r.ref);
    assert.equal(visits.length, 25, 'every row arrives exactly once');
    assert.equal(new Set(visits).size, 25);
    const staff = seen.find((r) => r.kind === 'staff');
    assert.equal(staff.payload.pinHash, undefined);
    assert.equal(staff.payload.salt, undefined);
  },
  async 'staff edit without a hash keeps the stored PIN working'(pg) {
    await call(pg, 'll_found', { p_rows: [admin, settings] });
    const { token } = await call(pg, 'll_login', { p_username: 'owner', p_pin: '4826' });
    await call(pg, 'll_push', { p_token: token, p_rows: [{ kind: 'staff', ref: 'owner', payload: { id: 'owner', username: 'owner', name: 'Renamed', role: 'admin', active: true } }] });
    const again = await call(pg, 'll_login', { p_username: 'owner', p_pin: '4826' });
    assert.equal(again.name, 'Renamed');
  },
  async 'signup: valid request stored once; bad input, wrong QR token refused'(pg) {
    await call(pg, 'll_found', { p_rows: [admin, settings] });
    const card = { i: CARD, n: 'Priya', m: '+91 98765 43210', o: true };
    assert.equal((await call(pg, 'll_signup', { p_card: card, p_token: 'tok1' })).ok, true);
    assert.equal((await call(pg, 'll_signup', { p_card: { ...card, n: 'Changed' }, p_token: 'tok1' })).ok, true);
    const { rows } = await pg.query(`select payload from ll_sync where kind = 'signups'`);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].payload.n, 'Priya', 'a repeat request cannot overwrite');
    assert.equal(rows[0].payload.o, true);
    assert.equal((await call(pg, 'll_signup', { p_card: card, p_token: 'old' })).error, 'old_qr');
    assert.equal((await call(pg, 'll_signup', { p_card: { ...card, i: 'xyz' }, p_token: 'tok1' })).error, 'invalid');
    assert.equal((await call(pg, 'll_signup', { p_card: { ...card, m: '123' }, p_token: 'tok1' })).error, 'invalid');
  },
  async 'card: pending, then live totals for its own customer only'(pg) {
    await call(pg, 'll_found', { p_rows: [admin, settings] });
    await call(pg, 'll_signup', { p_card: { i: CARD, n: 'Priya', m: '9876543210' }, p_token: 'tok1' });
    assert.equal((await call(pg, 'll_card', { p_card_id: CARD })).status, 'pending');
    assert.equal((await call(pg, 'll_card', { p_card_id: 'b'.repeat(32) })).status, 'unknown');
    const { token } = await call(pg, 'll_login', { p_username: 'owner', p_pin: '4826' });
    const m = '+919876543210';
    await call(pg, 'll_push', { p_token: token, p_rows: [
      { kind: 'customers', ref: m, payload: { id: m, mobile: m, name: 'Priya', ids: [CARD], status: 'active' } },
      { kind: 'customers', ref: '+911111111111', payload: { id: '+911111111111', mobile: '+911111111111', name: 'Other', ids: ['c'.repeat(32)] } },
      { kind: 'visits', ref: 'v1', payload: { mobile: m, voided: false, points: 10 } },
      { kind: 'visits', ref: 'v2', payload: { mobile: m, voided: true, points: 10 } },
      { kind: 'ledger', ref: 'l1', payload: { mobile: m, delta: 10 } },
      { kind: 'ledger', ref: 'l2', payload: { mobile: m, delta: 10 } },
      { kind: 'ledger', ref: 'l3', payload: { mobile: '+911111111111', delta: 500 } },
      { kind: 'badges', ref: 'b1', payload: { id: 'b1', name: 'First Sip', icon: '☕' } },
      { kind: 'unlocks', ref: `${m}:b1`, payload: { mobile: m, badgeId: 'b1', at: '2026-01-01' } },
    ] });
    const card = await call(pg, 'll_card', { p_card_id: CARD });
    assert.deepEqual([card.status, card.n, card.p, card.v, card.b], ['active', 'Priya', 20, 1, [['☕', 'First Sip']]]);
    assert.equal(card.s.n, 'OR coffee');
    assert.equal(card.s.wifi_password, undefined, 'private settings never reach a customer');
    assert.equal(JSON.stringify(card).includes('secret'), false);
    assert.equal(JSON.stringify(card).includes('1111111111'), false, 'no other customer data');
  },
  async 'offers: only admins post them; cards list active, unexpired ones; image fetched separately'(pg) {
    await call(pg, 'll_found', { p_rows: [admin, settings, { kind: 'staff', ref: 'sam', payload: { id: 'sam', username: 'sam', name: 'Sam', role: 'staff', salt: 's2', pinHash: hash('s2', '1111') } }] });
    const sam = await call(pg, 'll_login', { p_username: 'sam', p_pin: '1111' });
    await assert.rejects(call(pg, 'll_push', { p_token: sam.token, p_rows: [{ kind: 'offers', ref: 'o0', payload: { title: 'x' } }] }), /ll_forbidden/);
    const { token } = await call(pg, 'll_login', { p_username: 'owner', p_pin: '4826' });
    const img = 'data:image/jpeg;base64,' + 'A'.repeat(200000);
    await call(pg, 'll_push', { p_token: token, p_rows: [
      { kind: 'offers', ref: 'o1', payload: { id: 'o1', title: 'Combo', text: 'Coffee + cookie', image: img, active: true } },
      { kind: 'offers', ref: 'o2', payload: { id: 'o2', title: 'Hidden', active: false } },
      { kind: 'offers', ref: 'o3', payload: { id: 'o3', title: 'Expired', active: true, until: '2020-01-01' } },
      { kind: 'offers', ref: 'o4', payload: { id: 'o4', title: 'Bad date', active: true, until: '2026-02-31x' } },
      { kind: 'offers', ref: 'o5', payload: { id: 'o5', title: 'Odd date', active: true, until: '2099-02-31' } },
    ] });
    const card = await call(pg, 'll_card', { p_card_id: CARD });
    assert.deepEqual(card.offers.map((o) => o.title).sort(), ['Bad date', 'Combo', 'Odd date'], 'inactive and expired are hidden; odd dates never break the card');
    const combo = card.offers.find((o) => o.id === 'o1');
    assert.equal(combo.img, true);
    assert.equal(JSON.stringify(card).includes('AAAA'), false, 'the card list never carries the image itself');
    assert.equal((await call(pg, 'll_offer_image', { p_id: 'o1' })).image, img);
    assert.equal((await call(pg, 'll_offer_image', { p_id: 'o2' })).error, 'invalid', 'inactive offer images are not served');
    await pg.exec('set role anon');
    try { await assert.rejects(pg.query('select ll_offers_now()'), /permission denied/); } finally { await pg.exec('reset role'); }
  },
  async 'disabling or demoting staff takes effect at once; a new PIN signs them out everywhere'(pg) {
    const sam = { kind: 'staff', ref: 'sam', payload: { id: 'sam', username: 'sam', name: 'Sam', role: 'admin', active: true, salt: 's2', pinHash: hash('s2', '1111') } };
    await call(pg, 'll_found', { p_rows: [admin, settings, sam] });
    const own = await call(pg, 'll_login', { p_username: 'owner', p_pin: '4826' });
    const s1 = await call(pg, 'll_login', { p_username: 'sam', p_pin: '1111' });
    const pull = (tok) => call(pg, 'll_pull', { p_token: tok, p_ts: null, p_kind: '', p_ref: '', p_limit: 5 });
    // demoted: his 30-day session now has staff rights only
    await call(pg, 'll_push', { p_token: own.token, p_rows: [{ ...sam, payload: { id: 'sam', username: 'sam', name: 'Sam', role: 'staff', active: true } }] });
    await assert.rejects(call(pg, 'll_push', { p_token: s1.token, p_rows: [{ kind: 'settings', ref: 'main', payload: {} }] }), /ll_forbidden/);
    // disabled: the same session stops working at once
    await call(pg, 'll_push', { p_token: own.token, p_rows: [{ ...sam, payload: { id: 'sam', username: 'sam', name: 'Sam', role: 'staff', active: false } }] });
    await assert.rejects(pull(s1.token), /ll_auth/);
    // a new PIN for the owner ends the owner's other sessions
    const own2 = await call(pg, 'll_login', { p_username: 'owner', p_pin: '4826' });
    await call(pg, 'll_push', { p_token: own.token, p_rows: [{ kind: 'staff', ref: 'owner', payload: { ...admin.payload, salt: 's9', pinHash: hash('s9', '9999') } }] });
    await assert.rejects(pull(own2.token), /ll_auth/);
    assert.ok((await call(pg, 'll_login', { p_username: 'owner', p_pin: '9999' })).token, 'new PIN works');
  },
  async 'staff cannot delete, rewrite history, or invent point adjustments; admins cannot store non-numbers'(pg) {
    await call(pg, 'll_found', { p_rows: [admin, settings, { kind: 'staff', ref: 'sam', payload: { id: 'sam', username: 'sam', name: 'Sam', role: 'staff', salt: 's2', pinHash: hash('s2', '1111') } }] });
    const own = await call(pg, 'll_login', { p_username: 'owner', p_pin: '4826' });
    const sam = await call(pg, 'll_login', { p_username: 'sam', p_pin: '1111' });
    const push = (tok, rows) => call(pg, 'll_push', { p_token: tok, p_rows: rows });
    const visit = { kind: 'ledger', ref: 'l1', payload: { id: 'l1', mobile: '+911', delta: 10, kind: 'visit' } };
    assert.equal((await push(sam.token, [visit])).ok, true);
    assert.equal((await push(sam.token, [visit])).ok, true, 'an identical retry is fine');
    await assert.rejects(push(sam.token, [{ ...visit, payload: { ...visit.payload, delta: 1000 } }]), /ll_forbidden/, 'rewriting a past entry');
    await assert.rejects(push(sam.token, [{ kind: 'ledger', ref: 'l2', payload: { mobile: '+911', delta: 500, kind: 'adjust' } }]), /ll_forbidden/, 'adjustments are admin-only');
    await assert.rejects(push(sam.token, [{ kind: 'ledger', ref: 'l3', payload: { mobile: '+911', delta: 50, kind: 'redeem' } }]), /ll_forbidden/, 'a redeem must take points away');
    await assert.rejects(push(sam.token, [{ kind: 'customers', ref: '+911', payload: {}, deleted: true }]), /ll_forbidden/, 'staff cannot delete');
    assert.equal((await push(sam.token, [{ kind: 'ledger', ref: 'l4', payload: { mobile: '+911', delta: -30, kind: 'redeem' } }])).ok, true);
    await assert.rejects(push(own.token, [{ kind: 'ledger', ref: 'l5', payload: { mobile: '+911', delta: '<img src=x onerror=alert(1)>', kind: 'adjust' } }]), /ll_forbidden/, 'not a number');
    await assert.rejects(push(own.token, [{ kind: 'visits', ref: 'v9', payload: { mobile: '+911', points: '10; drop' } }]), /ll_forbidden/);
    assert.equal((await push(own.token, [{ kind: 'ledger', ref: 'l6', payload: { mobile: '+911', delta: -5, kind: 'adjust' } }])).ok, true);
  },
  async 'first setup only within 24 hours of running the SQL; re-running reopens it while empty'(pg) {
    await pg.exec(`update ll_secrets set value = (now() - interval '25 hours')::text where key = 'opened_at'`);
    assert.equal((await call(pg, 'll_found', { p_rows: [admin, settings] })).error, 'setup_window_closed');
    await runSetup(pg);
    assert.equal((await call(pg, 'll_found', { p_rows: [admin, settings] })).ok, true);
    const before = (await pg.query(`select value from ll_secrets where key = 'opened_at'`)).rows[0].value;
    await runSetup(pg);
    assert.equal((await pg.query(`select value from ll_secrets where key = 'opened_at'`)).rows[0].value, before, 'a founded database is not reopened');
  },
  async 'spam limits: 5 phones per card; pending sign-ups capped'(pg) {
    for (let i = 0; i < 8; i++) await call(pg, 'll_subscribe', { p_card_id: CARD, p_sub: { endpoint: `https://push.example/${i}`, keys: { p256dh: 'BP', auth: 'au' } } });
    assert.equal((await pg.query('select count(*)::int n from ll_push_subs')).rows[0].n, 5);
    await call(pg, 'll_found', { p_rows: [admin, settings] });
    await pg.exec(`alter table ll_sync disable trigger ll_sync_touch;
      insert into ll_sync (kind, ref, payload, updated_at) select 'signups', 's' || g, '{"accepted": false}', now() - interval '1 hour' from generate_series(1, 5000) g;
      alter table ll_sync enable trigger ll_sync_touch;`);
    assert.equal((await call(pg, 'll_signup', { p_card: { i: 'b'.repeat(32), n: 'Late', m: '9876543210' }, p_token: 'tok1' })).error, 'busy');
  },
  async 'push subscriptions: stored, replaced, removed; junk refused'(pg) {
    const sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: 'BP', auth: 'au' } };
    assert.equal((await call(pg, 'll_subscribe', { p_card_id: CARD, p_sub: sub })).ok, true);
    assert.equal((await call(pg, 'll_subscribe', { p_card_id: CARD, p_sub: sub })).ok, true);
    assert.equal((await pg.query('select count(*)::int n from ll_push_subs')).rows[0].n, 1);
    assert.equal((await call(pg, 'll_subscribe', { p_card_id: CARD, p_sub: { endpoint: 'http://evil', keys: {} } })).error, 'invalid');
    await call(pg, 'll_unsubscribe', { p_endpoint: sub.endpoint });
    assert.equal((await pg.query('select count(*)::int n from ll_push_subs')).rows[0].n, 0);
  },
};

let passed = 0, failed = 0;
for (const [name, fn] of Object.entries(tests)) {
  const pg = await freshDb();
  try { await fn(pg); passed++; console.log(`✓ ${name}`); }
  catch (e) { failed++; console.log(`✗ ${name}\n    ${e.stack?.split('\n').slice(0, 4).join('\n    ')}`); }
  finally { await pg.close(); }
}
console.log(`\nSQL: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
