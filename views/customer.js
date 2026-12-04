// views/customer.js: screens on a CUSTOMER's phone: join (from the one sign-up QR), the stamp card,
// restore-from-link, and the "update" QR fallback. No sign-in; nothing here touches the cafe database.

import { esc, $, onSubmit, toast, fmtDateTime, fmtDate, safeImgSrc } from '../core/dom.js';
import { go, onLeave, customerUrl } from '../core/router.js';
import { decodeJson, encodeJson } from '../core/b64.js';
import { qrSvg, cardQrText } from '../core/qr.js';
import { getMyCard, saveMyCard } from '../repositories/myCard.js';
import * as cc from '../services/customerCard.js';
import { announceChanges, canNotify, showLocal } from '../services/notify.js';
import { shell, logoHtml } from './shell.js';

const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

export function home() {
  if (getMyCard()) return go('#/card');
  shell(`
    <section class="hero center">${logoHtml('logo-lg')}<h1>Loyalty card</h1><p class="muted">Scan the QR code in the cafe to get your free loyalty card.</p></section>
    <details class="card"><summary><b>Already have a card?</b></summary>
      <p class="small muted" style="margin-top:.75rem">Paste your saved card link to open it on this phone.</p>
      <form id="paste" class="row"><input name="link" placeholder="Paste your card link" style="flex:1"><button type="submit">Open</button></form>
    </details>
  `);
  onSubmit($('#paste'), async (d) => {
    const m = String(d.link).match(/#\/r\/([\w-]+)/);
    if (!m) throw Object.assign(new Error('That does not look like a card link.'), { field: 'link' });
    restoreCard(m[1]);
  });
}

// #/join/<payload>: the one sign-up QR printed in the cafe. payload = { cafe, conn:{u,k,st}|null }
export function join(payload) {
  let info = {};
  try { info = decodeJson(payload); } catch {}
  const existing = getMyCard();
  if (existing) {
    saveMyCard({ ...existing, cafe: { ...existing.cafe, ...(info.cafe || {}) }, conn: existing.conn || info.conn || null });
    return go('#/card');
  }
  const cafe = info.cafe || {};
  shell(`
    <section class="hero center">
      ${logoHtml('logo-lg')}
      <h1>Join ${esc(cafe.n || 'our')} rewards</h1>
      ${cafe.pv && cafe.rt ? `<p class="muted">Collect a stamp every visit. ${Math.ceil(cafe.rt / cafe.pv)} stamps = <b>${esc(cafe.rn)}</b>.</p>` : ''}
    </section>
    <form class="card" id="join" novalidate>
      <div class="field"><label for="name">Your name</label><input id="name" name="name" autocomplete="given-name" required maxlength="60"></div>
      <div class="field"><label for="mobile">Mobile number</label><input id="mobile" name="mobile" type="tel" inputmode="tel" autocomplete="tel" required maxlength="20"></div>
      <div class="field"><label class="check"><input type="checkbox" name="accept"> <span class="small">I agree that ${esc(cafe.n || 'the cafe')} keeps my name and mobile number to run my loyalty card. They are never shared or sold.</span></label></div>
      <div class="field"><button type="submit" class="big">Get my loyalty card</button></div>
      <p class="small muted center">We'll ask if you'd like notifications about your stamps and offers. It's optional.</p>
    </form>`, { title: cafe.n || 'OR coffee' });
  onSubmit($('#join'), async (d) => {
    if (!d.accept) throw Object.assign(new Error('Please tick the box to agree to how we use your details.'), { field: 'accept' });
    // Ask for notifications FIRST, while the tap still counts as a user gesture (Safari requires it).
    const permission = canNotify() && Notification.permission === 'default' ? Notification.requestPermission() : Promise.resolve(canNotify() ? Notification.permission : 'unsupported');
    cc.createCard({ name: d.name, mobile: d.mobile, offers: true }, info);
    sessionStorage.setItem('lc_new', '1');
    go('#/card');
    await cc.submitSignup();
    if ((await permission) === 'granted') {
      const r = await cc.subscribePush();
      if (r.ok) showLocal(cafe.n || 'OR coffee', `Welcome, ${String(d.name).split(' ')[0]}! Notifications are on.`, 'welcome');
    }
  });
}

const cardNumber = (id) => String(parseInt(String(id).slice(0, 6), 16) % 10000).padStart(4, '0');

export async function card() {
  const c = getMyCard();
  if (!c) return go('#/');
  const isNew = sessionStorage.getItem('lc_new');
  sessionStorage.removeItem('lc_new');
  paint(c, isNew);
  // Retry a sign-up that didn't reach the cafe yet, then show live numbers.
  if (c.pendingSignup) cc.submitSignup();
  const refresh = async () => {
    if (document.hidden || !getMyCard()?.conn) return;
    const { before, after, ok } = await cc.refreshCard();
    if (!ok) return;
    // The server's timestamp changes on every refresh; repaint only when something visible changed.
    const sig = (x) => JSON.stringify({ ...x, at: null, seenOffers: null });
    if (sig(before) !== sig(after)) { announceChanges(before, after); paint(after); }
  };
  refresh();
  const t = setInterval(refresh, cc.refreshEveryMs);
  const vis = () => refresh();
  document.addEventListener('visibilitychange', vis);
  onLeave(() => { clearInterval(t); document.removeEventListener('visibilitychange', vis); });
}

function paint(c, isNew = false) {
  const cafe = c.cafe || {};
  const rt = Number(cafe.rt) || 0, pv = Number(cafe.pv) || 0;
  const total = rt && pv ? Math.min(12, Math.ceil(rt / pv)) : 8;
  const filled = pv ? Math.min(total, Math.max(0, Math.floor((c.p || 0) / pv))) : 0;
  const ready = rt && c.p >= rt;
  const pending = c.status === 'pending' || (c.status === 'local' && !c.v);
  shell(`
    ${isNew ? `<div class="notice ok">Welcome, ${esc(c.n)}! Show this card at the counter. Your first visit gives you your first stamp.</div>` : ''}
    ${unseenOffers(c).length ? `<a class="new-offer-banner" href="#" id="to-offers">🎁 ${unseenOffers(c).length === 1 ? 'New offer' : `${unseenOffers(c).length} new offers`} for you! <span>See below ↓</span></a>` : ''}
    <section class="stampcard" aria-label="Loyalty card">
      <div class="sc-head">${logoHtml('logo-card')}<span class="sc-name">${esc(c.n)}</span><span class="sc-no">${cardNumber(c.i)}</span></div>
      <div class="sc-stamps" style="--cols:${total > 8 ? 4 : total > 4 ? 4 : total}">
        ${Array.from({ length: total }, (_, i) => `<span class="cup ${i < filled ? 'on' : ''}" aria-label="${i < filled ? 'stamp' : 'empty'}">${cupSvg}</span>`).join('')}
      </div>
      <div class="sc-counts"><span>Remaining: <b>${ready ? 0 : total - filled}</b></span><span>Stamps: <b>${String(filled).padStart(2, '0')}</b></span></div>
      ${ready ? `<div class="sc-ready">🎉 Your <b>${esc(cafe.rn)}</b> is ready! Ask at the counter.</div>` : ''}
      <div class="sc-qr"><div class="qr-box">${qrSvg(cardQrText(c))}</div><small>Show this at the counter</small></div>
    </section>
    <p class="center small muted">${c.status === 'blocked' ? '<b>This card is paused. Please speak to staff.</b>' : pending ? 'Show this card at the counter to activate it.' : c.at ? `Updated ${fmtDateTime(c.at)}` : ''}${c.signupError ? `<br>${esc(c.signupError)}` : ''}</p>
    ${offersHtml(c)}
    ${cafe.of ? `<section class="card offer"><h2>🎁 Today's offer</h2><p>${esc(cafe.of)}</p></section>` : ''}
    <section class="card" id="notify-box"></section>
    ${c.b?.length ? `<section class="card"><h2>Badges</h2><div class="badges">${c.b.map(([icon, name]) => `<div class="badge"><div class="icon">${/\.(png|svg|jpe?g|webp)$/i.test(icon) ? `<img src="${esc(icon)}" alt="">` : esc(icon)}</div><b class="small">${esc(name)}</b></div>`).join('')}</div></section>` : ''}
    <section class="card">
      <h2>Keep your card safe</h2>
      <p class="small muted">Your card lives in this phone's browser. Save your card link so you can open it again if you clear your browser or change phones.${isIOS ? ' On iPhone, also tap <b>Share → Add to Home Screen</b>.' : ''}</p>
      <div class="row"><button class="secondary" id="copy-link">Copy my card link</button>${navigator.share ? '<button class="secondary" id="share-link">Save / share…</button>' : ''}</div>
    </section>
    ${/^https:\/\//.test(cafe.ig || '') ? `<p class="center"><a class="btn secondary" href="${esc(cafe.ig)}" target="_blank" rel="noopener">Follow us on Instagram</a></p>` : ''}
  `, { title: cafe.n || 'OR coffee' });

  const link = customerUrl('#/r/' + encodeJson({ i: c.i, n: c.n, m: c.m, c: c.c, o: c.o, cafe, conn: c.conn || null }));
  $('#copy-link').onclick = async () => {
    try { await navigator.clipboard.writeText(link); toast('Card link copied. Keep it somewhere private.'); }
    catch { prompt('Copy your card link:', link); }
  };
  $('#share-link')?.addEventListener('click', () => navigator.share({ title: 'My loyalty card', url: link }).catch(() => {}));
  $('#to-offers')?.addEventListener('click', (e) => { e.preventDefault(); $('#offers')?.scrollIntoView({ behavior: 'smooth' }); });
  paintNotify(c);
  paintOfferImages(c);
}

// ---------- offers & posters ----------
const unseenOffers = (c) => (c.offers || []).filter((o) => !(c.seenOffers || []).includes(`${o.id}:${o.v}`));

function offersHtml(c) {
  if (!c.offers?.length) return '';
  const unseen = new Set(unseenOffers(c).map((o) => o.id));
  return `<section class="offers" id="offers"><h2>🎁 Offers</h2>${c.offers.map((o) => `
    <article class="offer-card">
      ${o.img ? `<div class="poster" data-poster="${esc(o.id)}"><span class="small muted">Loading poster…</span></div>` : ''}
      <div class="offer-body">
        <h3>${esc(o.title)} ${unseen.has(o.id) ? '<span class="new-tag">NEW</span>' : ''}</h3>
        ${o.text ? `<p>${esc(o.text)}</p>` : ''}
        ${o.until ? `<p class="small muted">Valid until ${fmtDate(o.until + 'T12:00:00')}</p>` : ''}
      </div>
    </article>`).join('')}</section>`;
}

async function paintOfferImages(c) {
  if (!c.offers?.some((o) => o.img)) { if (c.offers?.length) setTimeout(cc.markOffersSeen, 4000); return; }
  const images = await cc.offerImages(c);
  for (const [id, src] of Object.entries(images)) {
    const box = document.querySelector(`[data-poster="${CSS.escape(id)}"]`);
    if (box && safeImgSrc(src)) box.innerHTML = `<img src="${safeImgSrc(src)}" alt="Offer poster" loading="lazy">`;
  }
  for (const box of document.querySelectorAll('[data-poster] .muted')) box.closest('.poster').remove(); // no image available
  setTimeout(cc.markOffersSeen, 4000); // shown once as NEW, then it's just an offer
}

function paintNotify(c) {
  const box = $('#notify-box');
  const head = '<h2>🔔 Notifications</h2>';
  if (!c.conn) { box.remove(); return; }
  if (!canNotify() && isIOS && !isStandalone) {
    box.innerHTML = `${head}<p class="small muted">To get notifications on iPhone:</p><ol class="small muted steps">
      <li>Tap <b>Copy my card link</b> below.</li><li>Tap <b>Share → Add to Home Screen</b>.</li>
      <li>Open the app from your home screen, paste your card link, then allow notifications.</li></ol>`;
    return;
  }
  if (!canNotify()) { box.innerHTML = `${head}<p class="small muted">This browser can't show notifications. Your card works normally.</p>`; return; }
  const perm = Notification.permission;
  if (perm === 'granted' && !c.pushOn) cc.subscribePush().then((r) => { if (r.ok) paintNotify(getMyCard()); });
  box.innerHTML = head + (perm === 'granted' && c.pushOn
    ? '<p class="small muted">Notifications are <b>on</b>: your stamps, rewards and our offers.</p><button class="ghost sm" id="n-off">Turn off</button>'
    : perm === 'denied'
      ? '<p class="small muted">Notifications are blocked for this site. You can allow them in your browser\'s site settings any time.</p>'
      : '<p class="small muted">Get notified about your stamps, free rewards and offers.</p><button id="n-on">🔔 Allow notifications</button>');
  $('#n-on')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    const p = await Notification.requestPermission();
    if (p !== 'granted') { toast('No problem. Notifications stay off.'); return paintNotify(getMyCard()); }
    const r = await cc.subscribePush();
    toast(r.ok ? 'Notifications are on 🔔' : r.error.message, !r.ok);
    paintNotify(getMyCard());
  });
  $('#n-off')?.addEventListener('click', async () => { await cc.unsubscribePush(); toast('Notifications are off'); paintNotify(getMyCard()); });
}

export function restoreCard(payload) {
  try {
    const d = decodeJson(payload);
    if (!d.i || !d.n || !d.m) throw new Error();
    const cur = getMyCard();
    // A link must never silently swap out a different card already on this phone.
    if (cur && cur.i !== d.i && !confirm(`This phone already has ${cur.n}'s loyalty card. Replace it with ${d.n}'s card?`)) {
      location.replace('#/card');
      return;
    }
    saveMyCard({ p: 0, v: 0, b: [], at: null, status: d.conn ? 'pending' : 'local', ...(cur?.i === d.i ? cur : {}), ...d });
    toast('Your loyalty card is on this phone');
  } catch { toast('This card link is not valid.', true); }
  location.replace('#/card');
}

export function applyUpdate(payload) {
  try {
    const r = cc.applyUpdate(decodeJson(payload));
    if (r.stale) toast('Your card already has newer points');
    else { toast('Card updated ✓'); announceChanges(r.before, r.after); }
  } catch (e) { toast(e.message || 'This update code is not valid.', true); }
  location.replace(getMyCard() ? '#/card' : '#/');
}

const cupSvg = '<svg viewBox="0 0 48 48" aria-hidden="true"><path d="M9 17h26v11a11 11 0 0 1-11 11h-4A11 11 0 0 1 9 28z"/><path d="M35 20h3a5 5 0 0 1 0 10h-3.5" fill="none" stroke-width="3.5" stroke-linecap="round"/><path d="M17 6c-2 3 2 5 0 8M24 6c-2 3 2 5 0 8" fill="none" stroke-width="2.5" stroke-linecap="round" class="steam"/></svg>';
