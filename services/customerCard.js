// services/customerCard.js: everything a CUSTOMER's phone does. It never signs in and can call only
// three public database functions: ll_signup (its own sign-up request), ll_card (its own card),
// and ll_subscribe/ll_unsubscribe (its own notification subscription).
// Invariant: anything sent from here is a REQUEST. Points are decided only on staff devices.

import * as cloud from './cloud.js';
import { getMyCard, saveMyCard } from '../repositories/myCard.js';
import { uid } from '../core/crypto.js';
import { CARD_REFRESH_SECONDS } from '../config/defaults.js';

export function createCard({ name, mobile, offers }, info) {
  name = String(name || '').trim();
  const digits = String(mobile || '').replace(/\D/g, '');
  if (name.length < 2) throw Object.assign(new Error('Please enter your name.'), { field: 'name' });
  if (digits.length < 8 || digits.length > 15) throw Object.assign(new Error('Please enter a valid mobile number.'), { field: 'mobile' });
  const card = {
    i: uid(16), n: name.slice(0, 60),
    m: String(mobile).trim().startsWith('+') ? '+' + digits : digits,
    t: null, c: new Date().toISOString(), o: !!offers,
    cafe: info?.cafe || {}, conn: info?.conn || null,
    p: 0, v: 0, b: [], at: null, status: info?.conn ? 'pending' : 'local', pendingSignup: !!info?.conn,
  };
  return saveMyCard(card);
}

// Sends the sign-up request; retried every time the card opens until the database has it.
export async function submitSignup(card = getMyCard()) {
  if (!card?.conn || !card.pendingSignup) return { ok: true };
  const r = await cloud.rpc({ url: card.conn.u, key: card.conn.k }, 'll_signup', {
    p_card: { i: card.i, n: card.n, m: card.m, c: card.c, o: card.o }, p_token: card.conn.st || '',
  });
  if (r.ok || r.error.type === 'invalid' || r.error.type === 'old_qr') saveMyCard({ ...getMyCard(), pendingSignup: false, signupError: r.ok ? null : r.error.message });
  return r;
}

// Live card from the shared database. Returns { before, after } so the view can announce changes.
export async function refreshCard() {
  const before = getMyCard();
  if (!before?.conn) return { before, after: before, ok: false };
  const r = await cloud.rpc({ url: before.conn.u, key: before.conn.k }, 'll_card', { p_card_id: before.i }, { timeoutMs: 12000 });
  if (!r.ok) return { before, after: before, ok: false, error: r.error };
  const d = r.data || {};
  const after = saveMyCard({
    ...getMyCard(),
    status: d.status || before.status,
    ...(d.status === 'active' || d.status === 'blocked' ? { n: d.n || before.n, p: d.p, v: d.v, b: d.b || [], at: d.at } : {}),
    cafe: { ...before.cafe, ...(d.s || {}) },
    offers: Array.isArray(d.offers) ? d.offers : before.offers || [],
    vapid: d.vapid || before.vapid || null,
  });
  return { before, after, ok: true };
}

// Poster images: fetched once per offer version and kept on the phone, so a card that refreshes
// every 30 seconds doesn't download the same picture again. Old pictures are cleared.
const IMG_PREFIX = 'lc_img:';
export async function offerImages(card) {
  const out = {};
  const keep = new Set();
  for (const o of (card?.offers || []).filter((x) => x.img)) {
    const key = `${IMG_PREFIX}${o.id}:${o.v}`;
    keep.add(key);
    let src = null;
    try { src = localStorage.getItem(key); } catch {}
    if (!src && card.conn) {
      const r = await cloud.rpc({ url: card.conn.u, key: card.conn.k }, 'll_offer_image', { p_id: o.id }, { timeoutMs: 20000 });
      if (r.ok && r.data?.image) { src = r.data.image; try { localStorage.setItem(key, src); } catch {} }
    }
    if (src) out[o.id] = src;
  }
  try {
    for (const k of Object.keys(localStorage)) if (k.startsWith(IMG_PREFIX) && !keep.has(k)) localStorage.removeItem(k);
  } catch {}
  return out;
}

export function markOffersSeen() {
  const c = getMyCard();
  if (c?.offers?.length) saveMyCard({ ...c, seenOffers: c.offers.map((o) => `${o.id}:${o.v}`) });
}
export const refreshEveryMs = CARD_REFRESH_SECONDS * 1000;

// Apply an "update" QR (cafe phone without a shared database).
export function applyUpdate(u) {
  const c = getMyCard();
  if (!c) throw new Error('Open this on the phone that has your loyalty card.');
  if (u.i !== c.i) throw new Error('This update is for a different card.');
  if (c.at && u.at < c.at) return { before: c, after: c, stale: true };
  return { before: c, after: saveMyCard({ ...c, p: u.p, v: u.v, b: u.b || [], at: u.at, cafe: { ...c.cafe, ...u.s } }) };
}

// ---------- browser notifications ----------
const b64ToBytes = (b64) => {
  const s = (b64 + '='.repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
};

// Call only after Notification.permission === 'granted'.
export async function subscribePush() {
  const card = getMyCard();
  if (!card?.conn) return { ok: false, error: { message: 'Notifications need the cafe\'s shared database.' } };
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return { ok: false, error: { message: 'This browser cannot receive notifications.' } };
  let key = card.vapid;
  if (!key) { await refreshCard(); key = getMyCard().vapid; }
  if (!key) return { ok: false, error: { message: 'The cafe hasn\'t switched on notifications yet. Your card still works.' } };
  try {
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (sub && card.vapidUsed && card.vapidUsed !== key) { await sub.unsubscribe(); sub = null; }
    sub ||= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) });
    const r = await cloud.rpc({ url: card.conn.u, key: card.conn.k }, 'll_subscribe', { p_card_id: card.i, p_sub: sub.toJSON() });
    if (r.ok) saveMyCard({ ...getMyCard(), pushOn: true, vapidUsed: key });
    return r;
  } catch (e) {
    return { ok: false, error: { message: 'Could not turn on notifications on this browser.' } };
  }
}

export async function unsubscribePush() {
  const card = getMyCard();
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) {
      if (card?.conn) await cloud.rpc({ url: card.conn.u, key: card.conn.k }, 'll_unsubscribe', { p_endpoint: sub.endpoint });
      await sub.unsubscribe();
    }
  } catch {}
  saveMyCard({ ...getMyCard(), pushOn: false });
}
