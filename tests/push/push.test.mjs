// tests/push/push.test.mjs: runs the real Edge Function file (supabase/functions/ll-push/index.ts) in
// Node with Deno.serve/Deno.env stubbed, against a fake Supabase REST API and a fake push service
// that DECRYPTS what it receives with an independent library (http_ece).
// Usage: node tests/push/push.test.mjs

import assert from 'node:assert/strict';
import http from 'node:http';
import { createECDH, randomBytes, createHash } from 'node:crypto';
import ece from 'http_ece';

const b64u = (b) => Buffer.from(b).toString('base64url');
const sha = (t) => createHash('sha256').update(t).digest('hex');
const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${srv.address().port}`)));

// ---- fake push service: one receiver per subscription ----
const receivers = new Map(); const received = [];
const pushSrv = http.createServer(async (req, res) => {
  let body = Buffer.alloc(0);
  for await (const c of req) body = Buffer.concat([body, c]);
  const id = req.url.split('/').pop();
  if (id === 'gone') { res.writeHead(410).end(); return; }
  const r = receivers.get(id);
  const plain = ece.decrypt(body, { version: 'aes128gcm', privateKey: r.ecdh, authSecret: r.auth }).toString('utf8');
  received.push({ id, plain: JSON.parse(plain), auth: req.headers.authorization, ttl: req.headers.ttl });
  res.writeHead(201).end();
});
const pushUrl = await listen(pushSrv);
function subscription(id) {
  const ecdh = createECDH('prime256v1'); ecdh.generateKeys();
  const auth = randomBytes(16);
  receivers.set(id, { ecdh, auth });
  return { endpoint: `${pushUrl}/push/${id}`, keys: { p256dh: b64u(ecdh.getPublicKey()), auth: b64u(auth) } };
}

// ---- fake Supabase REST (only the paths the function uses) ----
const TOKEN = 'admintoken', STAFF_TOKEN = 'stafftoken';
const db = {
  sessions: [{ token_hash: sha(TOKEN), username: 'owner' }, { token_hash: sha(STAFF_TOKEN), username: 'sam' }, { token_hash: sha('gonetoken'), username: 'gone' }],
  staff: { owner: { role: 'admin', active: true }, sam: { role: 'staff', active: true }, gone: { role: 'admin', active: false } },
  secrets: [],
  subs: [
    { endpoint: '', card_id: 'card-priya', sub: subscription('priya') },
    { endpoint: '', card_id: 'card-ravi', sub: subscription('ravi') },
    { endpoint: `${pushUrl}/push/gone`, card_id: 'card-old', sub: { endpoint: `${pushUrl}/push/gone`, keys: subscription('x').keys } },
  ],
  sync: [
    { kind: 'customers', payload: { name: 'Priya Sharma', ids: ['card-priya'] } },
    { kind: 'signups', payload: { i: 'card-ravi', n: 'Ravi Kumar' } },
  ],
};
for (const s of db.subs) s.endpoint ||= s.sub.endpoint;
let serviceKeySeen = null;
const restSrv = http.createServer(async (req, res) => {
  serviceKeySeen = req.headers.apikey;
  let body = ''; for await (const c of req) body += c;
  const u = new URL(req.url, 'http://x');
  const send = (s, d) => { res.writeHead(s, { 'Content-Type': 'application/json' }); res.end(d === undefined ? '' : JSON.stringify(d)); };
  const table = u.pathname.replace('/rest/v1/', '');
  if (table === 'll_sessions') return send(200, db.sessions.filter((s) => `eq.${s.token_hash}` === u.searchParams.get('token_hash')).map((s) => ({ username: s.username })));
  if (table === 'll_sync' && u.searchParams.get('kind') === 'eq.staff') { const p = db.staff[u.searchParams.get('ref').slice(3)]; return send(200, p ? [{ payload: p }] : []); }
  if (table === 'll_secrets' && req.method === 'GET') return send(200, db.secrets);
  // Like real PostgREST without "Prefer: return=representation": 201 with an EMPTY body.
  if (table === 'll_secrets' && req.method === 'POST') { for (const r of JSON.parse(body)) if (!db.secrets.some((s) => s.key === r.key)) db.secrets.push(r); res.writeHead(201); return res.end(); }
  if (table === 'll_push_subs' && req.method === 'GET') return send(200, db.subs);
  if (table === 'll_push_subs' && req.method === 'DELETE') { const ep = decodeURIComponent(u.search.split('endpoint=eq.')[1]); db.subs = db.subs.filter((s) => s.endpoint !== ep); return send(204); }
  if (table === 'll_sync') return send(200, db.sync);
  send(404, {});
});
const restUrl = await listen(restSrv);

// ---- load the real function with Deno stubbed ----
let handler;
globalThis.Deno = {
  env: { get: (k) => ({ SUPABASE_URL: restUrl, SUPABASE_SERVICE_ROLE_KEY: 'service-key', PUSH_CONTACT: 'mailto:cafe@example.com' }[k]) },
  serve: (h) => { handler = h; },
};
await import('../../supabase/functions/ll-push/index.ts');
const call = async (payload) => { const r = await handler(new Request('http://fn', { method: 'POST', body: JSON.stringify(payload) })); return { status: r.status, body: await r.json(), cors: r.headers.get('access-control-allow-origin') }; };

const tests = {
  async 'refuses without a valid admin sign-in'() {
    assert.equal((await call({ action: 'status', token: 'nope' })).status, 401);
    assert.equal((await call({ action: 'status', token: STAFF_TOKEN })).status, 403);
    assert.equal((await call({ action: 'status', token: 'gonetoken' })).status, 401, "a disabled admin's old sign-in no longer works");
  },
  async 'status creates VAPID keys once and reports subscribers'() {
    const a = await call({ action: 'status', token: TOKEN });
    const b = await call({ action: 'status', token: TOKEN });
    assert.equal(a.body.subscribers, 3);
    assert.equal(a.body.publicKey, b.body.publicKey, 'keys are generated once, then reused');
    assert.equal(db.secrets.length, 2);
    assert.equal(a.cors, '*');
    assert.equal(serviceKeySeen, 'service-key');
  },
  async 'send: every phone gets its OWN first name, decrypted correctly; expired subscription removed'() {
    const r = await call({ action: 'send', token: TOKEN, title: 'OR coffee', body: 'Hello {{customer_name}}! Enjoy 20% OFF ☕' });
    assert.deepEqual([r.body.sent, r.body.failed, r.body.removed], [2, 1, 1]);
    const byId = Object.fromEntries(received.map((x) => [x.id, x.plain]));
    assert.equal(byId.priya.body, 'Hello Priya! Enjoy 20% OFF ☕');
    assert.equal(byId.ravi.body, 'Hello Ravi! Enjoy 20% OFF ☕', 'sign-ups not yet visited get their name too');
    assert.equal(byId.priya.title, 'OR coffee');
    assert.equal(byId.priya.url, '#/card');
    assert.ok(received.every((x) => /^vapid t=.+, k=/.test(x.auth) && x.ttl === '86400'));
    assert.equal(db.subs.length, 2, 'the 410 subscription was deleted');
  },
  async 'CORS preflight answers'() {
    const r = await handler(new Request('http://fn', { method: 'OPTIONS' }));
    assert.equal(r.status, 200);
    assert.match(r.headers.get('access-control-allow-headers'), /apikey/);
  },
};

let passed = 0, failed = 0;
for (const [name, fn] of Object.entries(tests)) {
  try { await fn(); passed++; console.log(`✓ ${name}`); }
  catch (e) { failed++; console.log(`✗ ${name}\n    ${e.stack?.split('\n').slice(0, 4).join('\n    ')}`); }
}
pushSrv.close(); restSrv.close();
console.log(`\nPush sender: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
