// core/qr.js: QR codes as inline SVG (vendor/qrcode.js), and the customer card QR format.
// Card QR: "LC2:" + base64(JSON {i: card id, n: name, m: mobile, t: table, c: created, o: offers opt-in}).
// It carries name and mobile so a cafe phone with no shared database can still add the customer.

import { encodeJson, decodeJson } from './b64.js';

export function qrSvg(text) {
  const qr = window.qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  return qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
}

export const cardQrText = (card) => 'LC2:' + encodeJson({ i: card.i, n: card.n, m: card.m, t: card.t || null, c: card.c, o: card.o ? 1 : 0 });

export function parseCardQr(text) {
  if (!String(text).startsWith('LC2:')) throw new Error('Not a loyalty card QR code.');
  let card;
  try { card = decodeJson(text.slice(4)); } catch { throw new Error('This loyalty card QR code is damaged.'); }
  if (!card?.i || !card?.m || !card?.n) throw new Error('This loyalty card QR code is incomplete.');
  return card;
}
