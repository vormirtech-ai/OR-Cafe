import assert from 'node:assert/strict';
import { wholeNumber, ceilDiv, progress, fillTemplate, sumDeltas } from '../../core/points.js';
import { cooldown, expired, HOUR, DAY, earliest, latest } from '../../core/dates.js';
import { normalizeMobile } from '../../core/mobile.js';
import { b64u, unb64u, encodeJson, decodeJson } from '../../core/b64.js';
import { parseCardQr, cardQrText } from '../../core/qr.js';
import { pinHash, makePinRecord, verifyPin, validatePin, sha256Hex } from '../../core/crypto.js';
import { LOYALTY_DEFAULTS } from '../../config/defaults.js';

const S = { ...LOYALTY_DEFAULTS, points_per_visit: 10, reward_threshold: 30 };
const t = (iso) => Date.parse(iso);

export const tests = {
  // ---- points: whole numbers only ----
  'wholeNumber accepts integers with sign and spaces'() {
    assert.equal(wholeNumber(' 42 '), 42);
    assert.equal(wholeNumber('-5'), -5);
    assert.equal(wholeNumber('+7'), 7);
  },
  'wholeNumber refuses decimals instead of rounding'() {
    assert.throws(() => wholeNumber('2.5'), /whole number/);
    assert.throws(() => wholeNumber('1e3'), /whole number/);
    assert.throws(() => wholeNumber(''), /whole number/);
    assert.throws(() => wholeNumber('abc'), /whole number/);
  },
  'wholeNumber enforces min/max and safe range'() {
    assert.throws(() => wholeNumber('-1', { min: 0 }), /at least 0/);
    assert.throws(() => wholeNumber('101', { max: 100 }), /at most 100/);
    assert.throws(() => wholeNumber('99999999999999999999'), /too large/);
  },
  'ceilDiv is exact at boundaries'() {
    assert.equal(ceilDiv(0, 10), 0);
    assert.equal(ceilDiv(1, 10), 1);
    assert.equal(ceilDiv(10, 10), 1);
    assert.equal(ceilDiv(11, 10), 2);
    assert.equal(ceilDiv(-5, 10), 0);
    for (let a = 0; a < 500; a++) for (const b of [1, 3, 7, 10]) assert.equal(ceilDiv(a, b), Math.ceil(a / b));
  },
  'progress: visits away, reward ready, percent clamped'() {
    assert.deepEqual(
      { v: progress(0, S).visits_to_reward, r: progress(0, S).reward_available, p: progress(0, S).percent },
      { v: 3, r: false, p: 0 });
    assert.equal(progress(25, S).visits_to_reward, 1);
    assert.equal(progress(30, S).reward_available, true);
    assert.equal(progress(30, S).visits_to_reward, 0);
    assert.equal(progress(45, S).percent, 100);
    assert.equal(progress(-10, S).percent, 0, 'negative balance after a correction never shows a negative bar');
    assert.equal(progress(10, { ...S, points_per_visit: 0 }).visits_to_reward, null);
    assert.equal(progress(10, { ...S, reward_threshold: 0 }).reward_available, false);
  },
  'progress percent uses integer maths (1/3 → 33, never 33.333)'() {
    assert.equal(progress(10, S).percent, 33);
    assert.equal(progress(20, S).percent, 66);
  },
  'sumDeltas and fillTemplate'() {
    assert.equal(sumDeltas([{ delta: 10 }, { delta: -30 }, { delta: 25 }]), 5);
    assert.equal(fillTemplate('Hi {{customer_name}}, {{ visits_away }} to go {{unknown}}', { customer_name: 'Priya', visits_away: 2 }), 'Hi Priya, 2 to go {{unknown}}');
  },

  async 'only our own compressed pictures are accepted as poster images'() {
    const { safeImgSrc, esc } = await import('../../core/dom.js');
    assert.equal(safeImgSrc('data:image/jpeg;base64,AAAA'), 'data:image/jpeg;base64,AAAA');
    for (const bad of ['javascript:alert(1)', 'data:text/html;base64,PHNjcmlwdD4=', 'data:image/svg+xml;base64,PHN2Zz4=', 'data:image/jpeg;base64,AA"><script>', 'https://evil.example/x.png', null])
      assert.equal(safeImgSrc(bad), '', String(bad));
    assert.equal(esc('<b onclick="x">&\''), '&lt;b onclick=&quot;x&quot;&gt;&amp;&#39;');
  },

  // ---- dates ----
  'cooldown: blocked inside the window, allowed exactly at the boundary'() {
    const last = '2026-03-01T10:00:00.000Z';
    assert.equal(cooldown(last, 4, t('2026-03-01T13:59:59.999Z')).allowed, false);
    assert.equal(cooldown(last, 4, t('2026-03-01T13:59:59.999Z')).nextAt, '2026-03-01T14:00:00.000Z');
    assert.equal(cooldown(last, 4, t('2026-03-01T14:00:00.000Z')).allowed, true);
  },
  'cooldown: 0 hours or no previous visit always allows'() {
    assert.equal(cooldown(null, 4).allowed, true);
    assert.equal(cooldown('2026-03-01T10:00:00Z', 0, t('2026-03-01T10:00:00Z')).allowed, true);
  },
  'cooldown across midnight and year wrap-around'() {
    assert.equal(cooldown('2026-12-31T22:30:00Z', 4, t('2027-01-01T01:00:00Z')).allowed, false);
    assert.equal(cooldown('2026-12-31T22:30:00Z', 4, t('2027-01-01T02:30:00Z')).allowed, true);
  },
  'cooldown is not fooled by a DST change (instants, not wall clock)'() {
    // Europe springs forward 2026-03-29 01:00Z; 4 hours later is still 4 real hours.
    assert.equal(cooldown('2026-03-29T00:30:00Z', 4, t('2026-03-29T04:29:00Z')).allowed, false);
    assert.equal(cooldown('2026-03-29T00:30:00Z', 4, t('2026-03-29T04:30:00Z')).allowed, true);
  },
  'expiry: exact boundary, leap day, disabled'() {
    assert.equal(expired('2026-01-01T00:00:00Z', 30, t('2026-01-30T23:59:59Z')), false);
    assert.equal(expired('2026-01-01T00:00:00Z', 30, t('2026-01-31T00:00:00Z')), true);
    // 2028 is a leap year: Feb 28 + 2 days = Mar 1 (not Mar 2)
    assert.equal(expired('2028-02-28T12:00:00Z', 2, t('2028-03-01T11:59:59Z')), false);
    assert.equal(expired('2028-02-28T12:00:00Z', 2, t('2028-03-01T12:00:00Z')), true);
    assert.equal(expired('2020-01-01T00:00:00Z', 0, t('2026-01-01T00:00:00Z')), false, '0 = never');
    assert.equal(expired(null, 30), false);
  },
  'earliest/latest ignore missing values'() {
    assert.equal(earliest(null, '2026-01-02'), '2026-01-02');
    assert.equal(earliest('2026-01-01', '2026-01-02'), '2026-01-01');
    assert.equal(latest('2026-01-01', undefined), '2026-01-01');
    assert.equal(latest('2026-01-01', '2026-01-02'), '2026-01-02');
    assert.equal(HOUR * 24, DAY);
  },

  // ---- mobile numbers ----
  'mobile: one customer, many spellings'() {
    const want = '+919876543210';
    for (const raw of ['9876543210', '98765 43210', '098765-43210', '+91 98765 43210', '0091 9876543210', '+91-98765-43210'])
      assert.equal(normalizeMobile(raw, '91'), want, raw);
  },
  'mobile: no country code set keeps the digits; rejects too short/long'() {
    assert.equal(normalizeMobile('447700900123', ''), '+447700900123');
    assert.throws(() => normalizeMobile('12345', '91'), /valid mobile/);
    assert.throws(() => normalizeMobile('+1234567890123456', '91'), /valid mobile/);
    assert.throws(() => normalizeMobile('', '91'), /valid mobile/);
  },

  // ---- QR payloads ----
  'base64url round-trips Unicode (Hindi names, emoji offers)'() {
    for (const s of ['प्रिया शर्मा', '20% OFF ☕🎉', 'a+b/c=', '']) assert.equal(unb64u(b64u(s)), s);
    assert.ok(!/[+/=]/.test(b64u('????>>>')), 'URL-safe');
    assert.deepEqual(decodeJson(encodeJson({ n: 'Zoë' })), { n: 'Zoë' });
  },
  'card QR round-trips and rejects junk'() {
    const card = { i: 'a1b2c3d4e5f60718', n: 'प्रिया', m: '9876543210', t: 'Table 1', c: '2026-01-01T00:00:00Z', o: true };
    const back = parseCardQr(cardQrText(card));
    assert.equal(back.n, 'प्रिया');
    assert.equal(back.o, 1);
    assert.throws(() => parseCardQr('hello'), /Not a loyalty card/);
    assert.throws(() => parseCardQr('LC2:@@@'), /damaged/);
    assert.throws(() => parseCardQr('LC2:' + encodeJson({ n: 'x' })), /incomplete/);
  },

  // ---- PINs ----
  async 'PIN hash matches the SQL formula sha256(salt:pin)'() {
    const { createHash } = await import('node:crypto');
    // Same bytes Postgres hashes in ll_login: digest(salt || ':' || pin, 'sha256')
    assert.equal(await pinHash('abc', '1234'), createHash('sha256').update('abc:1234').digest('hex'));
    assert.equal(await sha256Hex('प्रिया'), createHash('sha256').update('प्रिया', 'utf8').digest('hex'));
  },
  async 'PIN records verify the right PIN only'() {
    const rec = await makePinRecord('4826');
    assert.equal(await verifyPin(rec, '4826'), true);
    assert.equal(await verifyPin(rec, '4827'), false);
    assert.equal(await verifyPin(null, '4826'), false);
    assert.throws(() => validatePin('12'), /4 to 8/);
    assert.throws(() => validatePin('12a4'), /4 to 8/);
    assert.throws(() => validatePin('123456789'), /4 to 8/);
  },
};
