// services/notify.js: notifications.
//  - On the customer's phone: show a notification when their card changes (points, reward, badge, offer).
//  - On an admin device: send one message to every customer who allowed notifications, through the
//    ll-push Edge Function in the cafe's own Supabase project (browser push needs a sender server;
//    this one is free and lives in the same project as the database).

import * as cloud from './cloud.js';
import * as device from '../repositories/device.js';
import { requireAdmin } from '../core/session.js';

export const canNotify = () => typeof Notification !== 'undefined';

export async function showLocal(title, body, tag = 'loyalty') {
  if (!canNotify() || Notification.permission !== 'granted') return false;
  const opts = { body, tag, icon: 'assets/icon-192.png', badge: 'assets/icon-192.png', data: { url: '#/card' } };
  try {
    const reg = await Promise.race([navigator.serviceWorker?.ready, new Promise((r) => setTimeout(() => r(null), 3000))]);
    if (reg) { await reg.showNotification(title, opts); return true; }
    new Notification(title, opts);
    return true;
  } catch { return false; }
}

// Pure: what changed on the card, as notification lines. Exported for tests.
export function changeLines(before, after) {
  const cafe = after.cafe || {};
  const rt = Number(cafe.rt) || 0, pv = Number(cafe.pv) || 0;
  const lines = [];
  const gained = (after.p ?? 0) - (before?.p ?? 0);
  const newVisit = (after.v ?? 0) > (before?.v ?? 0);
  if (newVisit && gained > 0) lines.push(`+${gained} points! You now have ${after.p} points.`);
  if (rt && after.p >= rt && !((before?.p ?? 0) >= rt)) lines.push(`🎉 Your ${cafe.rn} is ready! Ask at the counter.`);
  else if (newVisit && rt && pv && after.p < rt) {
    const away = Math.floor((rt - after.p + pv - 1) / pv);
    lines.push(`Only ${away} more ${away === 1 ? 'visit' : 'visits'} to your ${cafe.rn}.`);
  }
  const had = new Set((before?.b || []).map((b) => b[1]));
  for (const [icon, name] of after.b || []) if (!had.has(name)) lines.push(`${/^[\w./:-]+\.(png|svg|jpe?g|webp)$/i.test(icon) ? '🏅' : icon} New badge: ${name}`);
  return lines;
}

// Pure: offers that appeared since the last refresh. Exported for tests.
export function newOffers(before, after) {
  const had = new Set((before?.offers || []).map((o) => o.id));
  return (after?.offers || []).filter((o) => !had.has(o.id));
}

export function announceChanges(before, after) {
  if (!before || !after) return;
  const lines = changeLines(before, after);
  if (lines.length) showLocal(after.cafe?.n || 'Loyalty card', lines.join('\n'), 'card-update');
  const fresh = newOffers(before, after);
  if (fresh.length) setTimeout(() => showLocal(`🎁 New at ${after.cafe?.n || 'the cafe'}`, fresh.map((o) => o.title + (o.text ? `: ${o.text}` : '')).join('\n'), 'new-offer'), 600);
  if (after.cafe?.of && after.cafe.of !== before.cafe?.of) setTimeout(() => showLocal(`${after.cafe.n || 'Cafe'} offer`, after.cafe.of, 'offer'), 1200);
}

// ---------- admin: send to everyone ----------
async function callSender(action, extra = {}) {
  requireAdmin();
  const conn = await device.getConnection();
  const tok = await device.getToken();
  if (!conn?.enabled) return { ok: false, error: { message: 'Connect the shared database first (Setup).' } };
  if (!tok?.token) return { ok: false, error: { message: 'Sign out and sign in again while online, then try again.' } };
  return cloud.callFunction(conn, 'll-push', { action, token: tok.token, ...extra });
}
export const senderStatus = () => callSender('status');
export const sendToAll = ({ title, body }) => {
  title = String(title || '').trim().slice(0, 60);
  body = String(body || '').trim().slice(0, 300);
  if (!body) return Promise.resolve({ ok: false, error: { message: 'Write the message first.' } });
  return callSender('send', { title, body });
};
