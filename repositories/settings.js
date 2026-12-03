// repositories/settings.js: the cafe's loyalty rules and info (one record, id "main").
// Invariant: numeric settings are stored as whole numbers; reads always fill in defaults,
// so a setting added in a later release never reads as undefined.

import * as db from '../db/idb.js';
import { LOYALTY_DEFAULTS } from '../config/defaults.js';
import { requireAdmin, who } from '../core/session.js';
import { wholeNumber } from '../core/points.js';
import { uid } from '../core/crypto.js';
import { deviceId } from '../core/device.js';

export const withDefaults = (rec) => ({ ...LOYALTY_DEFAULTS, ...(rec || {}), id: 'main' });

export async function getSettings() {
  return withDefaults(await db.get('settings', 'main'));
}

// The parts a customer's phone may see (card page, table QR). Never Wi-Fi or tokens.
export const publicInfo = (s) => ({ n: s.cafe_name, pv: s.points_per_visit, rt: s.reward_threshold, rn: s.reward_name, ig: s.instagram_url, of: s.current_offer });

export async function saveSettings(patch) {
  requireAdmin();
  return db.transact(['settings', 'audit'], async (api) => {
    const s = withDefaults(await api.get('settings', 'main'));
    for (const [k, v] of Object.entries(patch)) {
      if (!(k in LOYALTY_DEFAULTS) || k === 'signup_token') continue;
      if (typeof LOYALTY_DEFAULTS[k] === 'number') s[k] = wholeNumber(v, { min: 0, label: k.replace(/_/g, ' ') });
      else s[k] = String(v ?? '').slice(0, 500);
    }
    s.country_code = String(s.country_code).replace(/\D/g, '');
    api.put('settings', s);
    const shown = { ...patch };
    if ('wifi_password' in shown) shown.wifi_password = shown.wifi_password ? '(set)' : '';
    api.put('audit', { id: uid(8), at: new Date().toISOString(), by: who(), device: deviceId(), action: 'settings.update', details: shown });
    return s;
  });
}

// New token = every printed table QR stops accepting sign-ups (e.g. after a QR was misused).
export async function rotateSignupToken() {
  requireAdmin();
  return db.transact(['settings', 'audit'], async (api) => {
    const s = withDefaults(await api.get('settings', 'main'));
    s.signup_token = uid(6);
    api.put('settings', s);
    api.put('audit', { id: uid(8), at: new Date().toISOString(), by: who(), device: deviceId(), action: 'signup_token.rotate', details: null });
    return s;
  });
}
