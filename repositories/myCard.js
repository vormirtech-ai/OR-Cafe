// repositories/myCard.js: the customer's own card on THEIR phone (localStorage, not the cafe database).
// Shape: { i, n, m, t, c, o, cafe: {n,pv,rt,rn,ig,of}, conn: {u,k,st}|null, p, v, b: [[icon,name]], at, status, pendingSignup }

const KEY = 'lc_card';

export function getMyCard() {
  try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; }
}
export function saveMyCard(card) {
  try { localStorage.setItem(KEY, JSON.stringify(card)); } catch {}
  return card;
}
export function clearMyCard() {
  try { localStorage.removeItem(KEY); } catch {}
}
