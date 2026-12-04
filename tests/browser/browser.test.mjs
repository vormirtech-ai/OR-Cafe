// tests/browser/browser.test.mjs: drives the REAL app in a real browser on several "devices"
// (separate browser contexts = separate IndexedDB), against the real SQL running in PGlite.
// Usage: node tests/browser/browser.test.mjs   (needs: npm install; uses the installed Microsoft Edge
// or Chrome, so no browser download)

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { pbkdf2Sync, randomBytes } from 'node:crypto';
import path from 'node:path';
import { chromium } from 'playwright';
import { startMock, TEST_KEY } from './mock-postgrest.mjs';

const root = path.join(import.meta.dirname, '..', '..');
const APP_PORT = 8181, DB_PORT = 8182;
const BASE = `http://localhost:${APP_PORT}/`;
const PIN = '482613';

const server = spawn(process.execPath, [path.join(root, 'serve.js'), String(APP_PORT)], { stdio: 'ignore' });
let browser;
for (const channel of ['msedge', 'chrome', undefined]) {
  try { browser = await chromium.launch({ channel, headless: true }); break; } catch {}
}
if (!browser) { console.log('No Edge/Chrome found. Run: npx playwright install chromium'); process.exit(1); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// builtInDb: serve the site with SHARED_DB set to this database, as a configured deployment would.
async function device(name, { builtInDb } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  if (builtInDb) {
    await ctx.route('**/config/defaults.js', async (route) => {
      const res = await route.fetch();
      const body = (await res.text()).replace("SHARED_DB = { url: '', key: '' }", `SHARED_DB = { url: '${builtInDb}', key: '${TEST_KEY}' }`);
      await route.fulfill({ response: res, body });
    });
  }
  const page = await ctx.newPage();
  page.on('dialog', (d) => d.accept());
  page.on('pageerror', (e) => console.log(`  [${name} page error] ${e.message}`));
  await page.goto(BASE + 'staff.html#/admin');
  await page.waitForFunction(() => window.__booted);
  return { name, ctx, page };
}
const text = (page) => page.locator('#app').innerText();
const sync = (page) => page.evaluate(async () => (await import('./services/sync.js')).syncNow());
const go = async (page, hash) => { await page.evaluate((h) => { location.hash = h; }, hash); await page.waitForTimeout(400); };

async function createCafe(page) {
  await page.fill('#create [name=name]', 'Owner');
  await page.fill('#create [name=username]', 'owner');
  await page.fill('#create [name=pin]', PIN);
  await page.fill('#create [name=pin2]', PIN);
  await page.click('#create button[type=submit]');
  await page.waitForURL(/signup-qr/);
}
async function connect(page, dbUrl, username = 'owner', pin = PIN) {
  await go(page, '#/admin/setup');
  await page.fill('#conn [name=url]', dbUrl);
  await page.fill('#conn [name=key]', TEST_KEY);
  await page.fill('#conn [name=username]', username);
  await page.fill('#conn [name=pin]', pin);
  await page.click('#conn button[type=submit]');
  await page.waitForFunction(() => location.hash === '#/admin' || location.hash === '#/admin/scan', null, { timeout: 15000 });
  await page.waitForTimeout(300);
}
async function scan(page, cardQr) {
  await go(page, '#/admin/scan');
  await page.evaluate((t) => window.__scan(t), cardQr);
  await page.waitForTimeout(300);
}
// Reads the card QR the customer's phone shows (what staff would scan).
const cardQrOf = (page) => page.evaluate(async () => (await import('./core/qr.js')).cardQrText(JSON.parse(localStorage.getItem('lc_card'))));
const makeCardQr = (page, i, n, m) => page.evaluate(async ([i, n, m]) => (await import('./core/qr.js')).cardQrText({ i, n, m, c: new Date().toISOString() }), [i, n, m]);
const customer = (page, mobile) => page.evaluate(async (m) => {
  const s = await (await import('./services/loyalty.js')).summary(m);
  return s && { points: s.points, visits: s.visits, ids: [...s.ids].sort(), name: s.name };
}, mobile);

const tests = {
  async 'record created on device A appears on device B; one login works on a device that never had it'(db) {
    const A = await device('A');
    await createCafe(A.page);
    await connect(A.page, db.url);
    assert.match(await A.page.locator('#sync-pill').innerText(), /Shared/);
    await go(A.page, '#/admin/badges');
    await A.page.fill('.badge-form [name=name]', 'Night Owl');
    await A.page.fill('.badge-form [name=value]', '3');
    await A.page.click('.badge-form button[type=submit]');
    await A.page.waitForTimeout(300);
    await sync(A.page);

    const B = await device('B');                                   // brand-new device: no local staff at all
    assert.match(await text(B.page), /Set up the loyalty app/);
    await connect(B.page, db.url);                                 // owner's login works here
    const onServer = (await db.pg.query(`select payload->>'name' n from ll_sync where kind = 'badges'`)).rows.map((r) => r.n);
    assert.ok(onServer.includes('Night Owl'), `badge on server? ${JSON.stringify(onServer)}; A local: ${JSON.stringify(await A.page.evaluate(async () => (await (await import('./repositories/catalog.js')).allBadges()).map((b) => b.name)))}`);
    await go(B.page, '#/admin/badges');
    const shown = await B.page.locator('.badge-form [name=name]').evaluateAll((els) => els.map((e) => e.value));
    assert.ok(shown.includes('Night Owl'), `B's badge screen shows: ${JSON.stringify(shown)}`);
    assert.match(await B.page.locator('#sync-pill').innerText(), /Shared/);
    await A.ctx.close(); await B.ctx.close();
  },

  async 'with the database built into the site, ANY new device (phone or PC) just signs in and is shared'(db) {
    const A = await device('counter phone');
    await createCafe(A.page);
    await connect(A.page, db.url);
    const card = await makeCardQr(A.page, 'd'.repeat(32), 'Kiran', '9811111111');
    await scan(A.page, card);
    await A.page.click('#add-visit');
    await A.page.waitForSelector('.result.ok');
    await sync(A.page);

    const PC = await device('PC', { builtInDb: db.url });           // never set up, nothing typed
    assert.match(await text(PC.page), /Staff sign in/, 'goes straight to sign-in, not "Start a new cafe"');
    await PC.page.fill('#login [name=username]', 'owner');
    await PC.page.fill('#login [name=pin]', PIN);
    await PC.page.click('#login button[type=submit]');
    await PC.page.waitForSelector('.tabs');
    await sync(PC.page);
    assert.match(await PC.page.locator('#sync-pill').innerText(), /Shared/);
    assert.equal((await customer(PC.page, '+919811111111')).visits, 1, 'the counter phone\'s customer is on the PC');
    await A.ctx.close(); await PC.ctx.close();
  },

  async 'a device that already has its own separate cafe is never merged silently'(db) {
    const A = await device('A');
    await createCafe(A.page);
    await connect(A.page, db.url);
    const C = await device('C');                                     // no built-in DB yet: creates its own cafe
    await createCafe(C.page);
    const own = await C.page.evaluate(async () => (await (await import('./repositories/staff.js')).allStaff()).length);
    assert.equal(own, 1);
    // Now the site gets the built-in database (next deploy) and C reloads:
    await C.ctx.route('**/config/defaults.js', async (route) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, body: (await res.text()).replace("SHARED_DB = { url: '', key: '' }", `SHARED_DB = { url: '${db.url}', key: '${TEST_KEY}' }`) });
    });
    await C.page.reload();                                           // still signed in to its own cafe
    await C.page.waitForFunction(() => window.__booted);
    await go(C.page, '#/admin/scan');
    await C.page.waitForSelector('#separate-cafe');
    assert.match(await C.page.locator('#sync-pill').innerText(), /This device only/);
    const pushed = (await db.pg.query(`select count(*)::int n from ll_sync where kind = 'staff'`)).rows[0].n;
    assert.equal(pushed, 1, "C's separate cafe was not uploaded into the shared one");
    await go(C.page, '#/admin/setup');
    assert.equal(await C.page.inputValue('#conn [name=url]'), db.url, 'Sharing is pre-filled so joining is one step');
    await A.ctx.close(); await C.ctx.close();
  },

  async 'the customer link never shows staff screens; the staff link is separate'(db) {
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    const page = await ctx.newPage();
    for (const hash of ['#/admin', '#/admin/setup', '#/admin/customers', '#/pair/xyz']) {
      await page.goto(BASE + hash);
      await page.waitForFunction(() => window.__booted);
      const t = await page.locator('#app').innerText();
      assert.match(t, /Scan the QR code in the cafe/, `${hash} on the customer page shows the customer home`);
      assert.doesNotMatch(t, /Staff sign in|Start a new cafe|Sharing|Cafe staff/, hash);
    }
    await page.goto(BASE + 'staff.html');
    await page.waitForFunction(() => window.__booted);
    assert.match(await page.locator('#app').innerText(), /Set up the loyalty app|Staff sign in/);
    await ctx.close();
  },

  async 'public sign-up reaches the staff side on its own; first scan makes a member; card shows live stamps'(db) {
    const A = await device('A');
    await createCafe(A.page);
    await connect(A.page, db.url);
    await go(A.page, '#/admin/signup-qr');
    const joinUrl = await A.page.evaluate(async () => {
      const s = await (await import('./repositories/settings.js')).getSettings();
      const conn = await (await import('./repositories/device.js')).getConnection();
      const { encodeJson } = await import('./core/b64.js');
      const { publicInfo } = await import('./repositories/settings.js');
      const { of, ...cafe } = publicInfo(s);
      return location.origin + location.pathname.replace(/[^/]*$/, '') + '#/join/' + encodeJson({ cafe, conn: { u: conn.url, k: conn.key, st: s.signup_token } });
    });

    const P = await device('phone');
    await P.page.goto(joinUrl);
    await P.page.fill('#join [name=name]', 'Priya Sharma');
    await P.page.fill('#join [name=mobile]', '98765 43210');
    await P.page.check('#join [name=accept]');
    await P.page.click('#join button[type=submit]');
    await P.page.waitForSelector('.stampcard');
    await P.page.waitForTimeout(800);
    assert.match(await text(P.page), /Show this card at the counter to activate it/);

    await sync(A.page);
    await go(A.page, '#/admin/scan');
    assert.match(await A.page.locator('#signups').innerText(), /Priya Sharma/, 'sign-up arrived without anyone touching A');

    await scan(A.page, await cardQrOf(P.page));
    await A.page.click('#add-visit');
    await A.page.waitForSelector('.result.ok');
    assert.doesNotMatch(await A.page.locator('#scan-result').innerText(), /scan this to update/, 'linked card needs no update QR');
    await sync(A.page);

    await P.page.reload();
    await P.page.waitForFunction(() => /Stamps:\s*01/.test(document.querySelector('.sc-counts')?.innerText || ''), null, { timeout: 15000 });
    assert.match(await P.page.locator('.sc-counts').innerText(), /Remaining:\s*9/);
    await A.ctx.close(); await P.ctx.close();
  },

  async 'admin uploads a poster; the customer card shows it marked NEW with a banner'(db) {
    const A = await device('A');
    await createCafe(A.page);
    await connect(A.page, db.url);
    // A customer card linked to the shared database
    const joinUrl = await A.page.evaluate(async () => {
      const s = await (await import('./repositories/settings.js')).getSettings();
      const conn = await (await import('./repositories/device.js')).getConnection();
      return location.origin + location.pathname.replace(/[^/]*$/, '') + '#/join/' + (await import('./core/b64.js')).encodeJson({ cafe: { n: s.cafe_name }, conn: { u: conn.url, k: conn.key, st: s.signup_token } });
    });
    const P = await device('phone');
    await P.page.goto(joinUrl);
    await P.page.fill('#join [name=name]', 'Asha');
    await P.page.fill('#join [name=mobile]', '9876501234');
    await P.page.check('#join [name=accept]');
    await P.page.click('#join button[type=submit]');
    await P.page.waitForSelector('.stampcard');

    // Admin: a big 1600×1200 picture, as a phone camera would give
    await go(A.page, '#/admin/notify');
    const png = await A.page.evaluate(() => { const c = document.createElement('canvas'); c.width = 1600; c.height = 1200; const x = c.getContext('2d'); for (let i = 0; i < 400; i++) { x.fillStyle = `hsl(${i},60%,50%)`; x.fillRect(Math.random() * 1600, Math.random() * 1200, 90, 90); } return c.toDataURL('image/png').split(',')[1]; });
    await A.page.setInputFiles('#poster', { name: 'combo.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
    await A.page.waitForSelector('#poster-preview:not(.hidden)');
    await A.page.fill('#offer [name=title]', 'Combo of the week');
    await A.page.fill('#offer [name=text]', 'Cold coffee + brownie ₹249');
    await A.page.click('#offer-save');
    await A.page.waitForSelector('.offer-row img');
    const stored = await A.page.evaluate(async () => (await (await import('./repositories/offers.js')).allOffers())[0].image);
    assert.ok(stored.startsWith('data:image/jpeg') && stored.length <= 350_000, `compressed to ${stored.length} bytes`);
    await sync(A.page);

    await P.page.reload();
    await P.page.waitForSelector('.offer-card .poster img', { timeout: 15000 });
    assert.match(await P.page.locator('.offers').innerText(), /Combo of the week\s*NEW[\s\S]*brownie/);
    assert.match(await P.page.locator('.new-offer-banner').innerText(), /New offer/);
    if (process.env.SCREENSHOT_DIR) await P.page.screenshot({ path: path.join(process.env.SCREENSHOT_DIR, 'card-with-offer.png'), fullPage: true });
    const natural = await P.page.locator('.offer-card .poster img').evaluate((img) => img.naturalWidth);
    assert.equal(natural, 1080, 'the poster arrived, resized for phones');

    // Hidden offers leave the card
    await go(A.page, '#/admin/notify');
    await A.page.click('[data-toggle]');
    await A.page.waitForTimeout(300);
    await sync(A.page);
    await P.page.reload();
    await P.page.waitForFunction(() => window.__booted);
    await P.page.waitForTimeout(1500);
    assert.equal(await P.page.locator('.offer-card').count(), 0);
    await A.ctx.close(); await P.ctx.close();
  },

  async 'a visit recorded with the network cut reaches the other device afterwards'(db) {
    const A = await device('A');
    await createCafe(A.page);
    await connect(A.page, db.url);
    const card = await makeCardQr(A.page, 'c'.repeat(32), 'Ravi', '9123456780');
    await scan(A.page, card);
    await A.page.click('#add-visit');
    await A.page.waitForSelector('.result.ok');
    await sync(A.page);
    const B = await device('B');
    await connect(B.page, db.url);

    await A.ctx.setOffline(true);
    await A.page.evaluate(async () => (await import('./services/loyalty.js')).redeem).catch(() => {});
    await A.page.evaluate(async () => {
      const s = await import('./repositories/settings.js');
      await s.saveSettings({ visit_cooldown_hours: 0 });
    });
    await scan(A.page, card);
    await A.page.click('#do-visit');
    await A.page.waitForSelector('.result.ok');
    const st = await sync(A.page);
    assert.equal(st.mode, 'offline');
    assert.match(await A.page.locator('#sync-pill').innerText(), /Offline · \d+ waiting/);

    await A.ctx.setOffline(false);
    await sync(A.page);
    await sync(B.page);
    assert.deepEqual((await customer(B.page, '+919123456780')).visits, 2);
    await A.ctx.close(); await B.ctx.close();
  },

  async 'two devices add different phones to one customer offline: both, and a third joining later, hold the union'(db) {
    const A = await device('A');
    await createCafe(A.page);
    await connect(A.page, db.url);
    const mobile = '+919000000001';
    await scan(A.page, await makeCardQr(A.page, '1'.repeat(32), 'Meera', '9000000001'));
    await A.page.click('#add-visit');
    await A.page.waitForSelector('.result.ok');
    await sync(A.page);
    const B = await device('B');
    await connect(B.page, db.url);

    await A.ctx.setOffline(true); await B.ctx.setOffline(true);
    await scan(A.page, await makeCardQr(A.page, '2'.repeat(32), 'Meera', '9000000001'));   // new phone #2 seen on A
    await scan(B.page, await makeCardQr(B.page, '3'.repeat(32), 'Meera', '9000000001'));   // new phone #3 seen on B
    await A.ctx.setOffline(false); await B.ctx.setOffline(false);
    for (let i = 0; i < 3; i++) { await sync(A.page); await sync(B.page); }

    const want = ['1'.repeat(32), '2'.repeat(32), '3'.repeat(32)];
    assert.deepEqual((await customer(A.page, mobile)).ids, want);
    assert.deepEqual((await customer(B.page, mobile)).ids, want);
    const C = await device('C');
    await connect(C.page, db.url);
    assert.deepEqual((await customer(C.page, mobile)).ids, want, 'a device joining later inherits the whole picture');
    await A.ctx.close(); await B.ctx.close(); await C.ctx.close();
  },

  async 'staff account can scan but cannot push settings (sync layer + server)'(db) {
    const A = await device('A');
    await createCafe(A.page);
    await go(A.page, '#/admin/staff');
    await A.page.fill('#add [name=name]', 'Sam');
    await A.page.fill('#add [name=username]', 'sam');
    await A.page.fill('#add [name=pin]', '1357');
    await A.page.click('#add button[type=submit]');
    await A.page.waitForTimeout(300);
    await connect(A.page, db.url);
    const S = await device('S');
    await connect(S.page, db.url, 'sam', '1357');
    const tabs = await S.page.locator('.tabs').innerText();
    assert.doesNotMatch(tabs, /Rules|Customers/);
    const refused = await S.page.evaluate(async () => { try { await (await import('./repositories/settings.js')).saveSettings({ cafe_name: 'X' }); return false; } catch (e) { return e.message; } });
    assert.match(refused, /Only an admin/);
    const { rows } = await db.pg.query(`select payload->>'cafe_name' n from ll_sync where kind = 'settings'`);
    assert.equal(rows[0].n, 'OR coffee');

    // A tampered row (staff granting 500 points) is refused by the server, set aside, and does
    // NOT block the genuine work queued with it.
    await S.page.evaluate(async () => {
      const db = await import('./db/idb.js');
      await db.transact(['ledger', 'audit'], async (api) => {
        api.put('ledger', { id: 'fake500', mobile: '+919999999999', delta: 500, kind: 'adjust', reason: 'free points', by: 'sam' });
        api.put('audit', { id: 'real-audit-1', at: new Date().toISOString(), by: 'sam', action: 'test.real', details: null });
      });
    });
    const st = await sync(S.page);
    assert.equal(st.mode, 'shared', 'sharing keeps working');
    assert.equal(st.queued, 0, 'queue drained');
    const server = (await db.pg.query(`select ref from ll_sync where ref in ('fake500', 'real-audit-1')`)).rows.map((r) => r.ref);
    assert.deepEqual(server, ['real-audit-1']);
    const rejected = await S.page.evaluate(async () => (await (await import('./repositories/device.js')).getRejected()).map((r) => r.row.ref));
    assert.deepEqual(rejected, ['fake500']);
    await A.ctx.close(); await S.ctx.close();
  },

  async 'joining asks first and downloads a backup before replacing local data'(db) {
    const A = await device('A');
    await createCafe(A.page);
    await connect(A.page, db.url);
    const B = await device('B');
    await createCafe(B.page);                                        // B has its own local cafe
    const dialogs = [];
    B.page.removeAllListeners('dialog');
    B.page.on('dialog', (d) => { dialogs.push(d.message()); d.accept(); });
    const download = B.page.waitForEvent('download');
    await connect(B.page, db.url);
    assert.match(dialogs.join('\n'), /has \d+ record\(s\) of its own[\s\S]*REPLACES/);
    assert.match((await download).suggestedFilename(), /before-joining/);
    await A.ctx.close(); await B.ctx.close();
  },

  async 'setup names the failure: wrong key, missing SQL, unreachable'(db) {
    const A = await device('A');
    await go(A.page, '#/admin/setup');
    const check = async (url, key) => {
      await A.page.fill('#conn [name=url]', url);
      await A.page.fill('#conn [name=key]', key);
      await A.page.click('#test');
      await A.page.waitForFunction(() => !/Testing/.test(document.querySelector('#conn-result').innerText));
      return A.page.locator('#conn-result').innerText();
    };
    assert.match(await check(db.url, 'wrong-key-wrong-key-wrong'), /Wrong key/);
    assert.match(await check('http://127.0.0.1:9', TEST_KEY), /Can't reach it/);
    await db.pg.exec('drop function ll_status()');
    assert.match(await check(db.url, TEST_KEY), /Setup SQL not run/);
    await A.ctx.close();
  },

  async 'upgrade from the first version keeps every record and the old PIN still works'() {
    const salt = randomBytes(16);
    const legacy = { salt: salt.toString('hex'), hash: pbkdf2Sync('2468', salt, 150000, 32, 'sha256').toString('hex') };
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    page.on('dialog', (d) => d.accept());
    await page.goto(BASE + 'manifest.webmanifest');               // same origin, app not loaded yet
    await page.evaluate((legacy) => new Promise((resolve, reject) => {
      const r = indexedDB.open('cafe-loyalty', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => {
        const tx = r.result.transaction('kv', 'readwrite');
        tx.objectStore('kv').put({
          version: 1, settings: { cafe_name: 'Old Cafe', points_per_visit: 10, reward_threshold: 30 }, auth: { admin: legacy, staff: null },
          customers: { '+919876543210': { mobile: '+919876543210', name: 'Asha', ids: ['ab'.repeat(16)], status: 'active', addedAt: '2026-01-01T00:00:00Z' } },
          visits: [{ id: 'v1', mobile: '+919876543210', at: '2026-01-02T00:00:00Z', points: 10, voided: false }],
          ledger: [{ id: 'l1', mobile: '+919876543210', at: '2026-01-02T00:00:00Z', delta: 10, kind: 'visit' }, { id: 'l2', mobile: '+919876543210', at: '2026-01-03T00:00:00Z', delta: 10, kind: 'visit' }],
          badges: [{ id: 'b1', name: 'First Sip', icon: '☕', type: 'visits', value: 1, active: true }], unlocked: { '+919876543210': { b1: '2026-01-02T00:00:00Z' } },
          tables: [{ id: 't1', label: 'Table 1' }], campaigns: [], audit: [],
        }, 'state');
        tx.oncomplete = () => { r.result.close(); resolve(); };
        tx.onerror = () => reject(tx.error);
      };
    }), legacy);
    await page.goto(BASE + 'staff.html#/admin');
    await page.waitForFunction(() => window.__booted);
    await page.fill('#login [name=username]', 'admin');
    await page.fill('#login [name=pin]', '2468');
    await page.click('#login button[type=submit]');
    await page.waitForSelector('.tabs');
    const c = await customer(page, '+919876543210');
    assert.deepEqual([c.name, c.points, c.visits], ['Asha', 20, 1]);
    await go(page, '#/admin/customers');
    assert.match(await text(page), /Asha/);
    const kvKept = await page.evaluate(() => new Promise((r) => { const o = indexedDB.open('cafe-loyalty'); o.onsuccess = () => r(o.result.objectStoreNames.contains('kv')); }));
    assert.equal(kvKept, true, 'the old data is left in place as a safety copy');
    await ctx.close();
  },
};

let passed = 0, failed = 0;
for (const [name, fn] of Object.entries(tests)) {
  const db = await startMock(DB_PORT);
  try { await fn(db); passed++; console.log(`✓ ${name}`); }
  catch (e) { failed++; console.log(`✗ ${name}\n    ${e.stack?.split('\n').slice(0, 5).join('\n    ')}`); }
  finally { await db.close(); await sleep(100); }
}
await browser.close();
server.kill();
console.log(`\nBrowser: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
