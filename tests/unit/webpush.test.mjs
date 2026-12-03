import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { encryptPayload, generateVapidKeys, vapidAuthorization, sendWebPush, b64url, fromB64url } from '../../services/webpush.js';

let ece = null;
try { ece = (await import('http_ece')).default; } catch {}

function receiver() {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = randomBytes(16);
  return { ecdh, auth, sub: { endpoint: 'https://fcm.googleapis.com/fcm/send/xyz', keys: { p256dh: b64url(ecdh.getPublicKey()), auth: b64url(auth) } } };
}

export const tests = {
  async 'RFC 8291 §5 test vector: byte-for-byte identical output'() {
    const imp = (d, x, y) => crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', d, x, y, ext: true }, { name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    const asPub = fromB64url('BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8');
    const privateKey = await imp('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', b64url(asPub.slice(1, 33)), b64url(asPub.slice(33)));
    const publicKey = await crypto.subtle.importKey('raw', asPub, { name: 'ECDH', namedCurve: 'P-256' }, true, []);
    const out = await encryptPayload(
      { keys: { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' } },
      'When I grow up, I want to be a watermelon',
      { asKeys: { privateKey, publicKey }, salt: fromB64url('DGv6ra1nlYgDCS1FRnbzlw') },
    );
    assert.equal(b64url(out), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
  },
  async 'an independent implementation (http_ece) decrypts our payloads, incl. Hindi text'() {
    assert.ok(ece, 'install dev dependencies: npm install');
    for (const text of ['{"title":"OR coffee","body":"20% OFF ☕"}', 'नमस्ते प्रिया', 'x'.repeat(3000)]) {
      const r = receiver();
      const body = await encryptPayload(r.sub, text);
      const plain = ece.decrypt(Buffer.from(body), { version: 'aes128gcm', privateKey: r.ecdh, authSecret: r.auth });
      assert.equal(plain.toString('utf8'), text);
    }
  },
  async 'two sends of the same message never look alike (fresh salt and key)'() {
    const r = receiver();
    const a = await encryptPayload(r.sub, 'same');
    const b = await encryptPayload(r.sub, 'same');
    assert.notEqual(b64url(a), b64url(b));
  },
  async 'VAPID header: ES256 signature verifies, audience is the push service origin'() {
    const keys = await generateVapidKeys();
    assert.equal(fromB64url(keys.publicKey).length, 65, 'uncompressed P-256 point for applicationServerKey');
    const now = Date.parse('2026-12-03T10:00:00Z');
    const h = await vapidAuthorization('https://web.push.apple.com/abc/def', keys, 'mailto:cafe@example.com', now);
    const [, jwt, k] = h.match(/^vapid t=([^,]+), k=(.+)$/);
    assert.equal(k, keys.publicKey);
    const [head, claims, sig] = jwt.split('.');
    const c = JSON.parse(atob(claims.replace(/-/g, '+').replace(/_/g, '/')));
    assert.deepEqual([c.aud, c.sub, c.exp], ['https://web.push.apple.com', 'mailto:cafe@example.com', now / 1000 + 12 * 3600]);
    const pub = await crypto.subtle.importKey('raw', fromB64url(keys.publicKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    assert.ok(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, fromB64url(sig), new TextEncoder().encode(`${head}.${claims}`)));
  },
  async 'send: correct headers; 410 from the push service means "delete this subscription"'() {
    const r = receiver();
    const keys = await generateVapidKeys();
    let seen;
    const fetchFn = async (url, init) => { seen = { url, init }; return { status: 410 }; };
    const res = await sendWebPush(r.sub, 'hi', keys, 'mailto:x@y.z', { fetchFn });
    assert.deepEqual(res, { ok: false, status: 410, gone: true });
    assert.equal(seen.init.headers['Content-Encoding'], 'aes128gcm');
    assert.match(seen.init.headers.Authorization, /^vapid t=.+, k=/);
    assert.equal(seen.init.headers.TTL, '86400');
  },
  async 'the Edge Function contains webpush.js verbatim'() {
    const root = path.join(import.meta.dirname, '..', '..');
    const lib = await readFile(path.join(root, 'services', 'webpush.js'), 'utf8');
    const fn = await readFile(path.join(root, 'supabase', 'functions', 'll-push', 'index.ts'), 'utf8');
    assert.ok(fn.includes(lib), 'run: node tools/build-function.mjs');
  },
};
