// repositories/offers.js: offers and posters shown on customers' cards. Admin-only writes.
// Record: { id, title, text, image (JPEG data URL or null), until ('YYYY-MM-DD' or ''), active, createdAt }
// Deleting sends a tombstone, so the offer also disappears from every other device.

import * as db from '../db/idb.js';
import { requireAdmin, who } from '../core/session.js';
import { deviceId } from '../core/device.js';
import { uid } from '../core/crypto.js';

const audit = (api, action, details) => api.put('audit', { id: uid(8), at: new Date().toISOString(), by: who(), device: deviceId(), action, details });

export async function allOffers() {
  return (await db.getAll('offers')).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

export async function saveOffer(input) {
  requireAdmin();
  const title = String(input.title || '').trim().slice(0, 60);
  if (!title) throw Object.assign(new Error('Give the offer a title, e.g. "Combo of the week".'), { field: 'title' });
  const until = String(input.until || '').trim();
  if (until && !/^\d{4}-\d{2}-\d{2}$/.test(until)) throw Object.assign(new Error('Pick the end date from the calendar.'), { field: 'until' });
  if (input.image && !/^data:image\/(jpeg|png|webp);base64,/.test(input.image)) throw new Error('That picture could not be used. Try a JPG or PNG.');
  return db.transact(['offers', 'audit'], async (api) => {
    const old = input.id ? await api.get('offers', input.id) : null;
    const offer = {
      id: old?.id || uid(6), title,
      text: String(input.text || '').trim().slice(0, 300),
      image: input.image === undefined ? (old?.image ?? null) : input.image,
      until, active: input.active !== false,
      createdAt: old?.createdAt || new Date().toISOString(),
    };
    api.put('offers', offer);
    audit(api, old ? 'offer.update' : 'offer.create', { id: offer.id, title, active: offer.active, until, image: !!offer.image });
    return offer;
  });
}

export async function deleteOffer(id) {
  requireAdmin();
  return db.transact(['offers', 'audit'], async (api) => {
    const o = await api.get('offers', id);
    if (!o) return;
    api.remove('offers', id);
    audit(api, 'offer.delete', { id, title: o.title });
  });
}
