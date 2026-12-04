// views/staff.js: first run, staff sign-in, and the counter screen (scan → record visit / redeem).
// The counter screen is where staff live all day: one scan, one tap, a clear ✓ or ✕.

import { esc, $, $$, onSubmit, toast, fmtDate } from '../core/dom.js';
import { go, onLeave, baseUrl } from '../core/router.js';
import { current } from '../core/session.js';
import { qrSvg, parseCardQr } from '../core/qr.js';
import { encodeJson } from '../core/b64.js';
import { normalizeMobile } from '../core/mobile.js';
import * as auth from '../services/auth.js';
import * as loyalty from '../services/loyalty.js';
import * as device from '../repositories/device.js';
import { getSettings } from '../repositories/settings.js';
import { pendingSignups } from '../repositories/loyalty.js';
import { syncNow, onStatus } from '../services/sync.js';
import { shell, logoHtml } from './shell.js';

export function welcome() {
  shell(`
    <section class="hero center">${logoHtml('logo-lg')}<h1>Set up the loyalty app</h1></section>
    <div class="grid2">
      <form class="card" id="create">
        <h2>Start a new cafe</h2>
        <p class="small muted">Your data is stored on this device only until you connect a shared database (Setup → Sharing).</p>
        <div class="field"><label>Cafe name</label><input name="cafe_name" value="OR coffee" required maxlength="60"></div>
        <div class="field"><label>Country code for mobile numbers</label><input name="country_code" inputmode="numeric" value="91" maxlength="4"><div class="small muted">91 India, 44 UK, 1 USA</div></div>
        <div class="field"><label>Your name</label><input name="name" required maxlength="60"></div>
        <div class="field"><label>Username</label><input name="username" autocapitalize="none" autocomplete="username" required></div>
        <div class="field"><label>Admin PIN (4–8 digits)</label><input name="pin" type="password" inputmode="numeric" autocomplete="new-password" required></div>
        <div class="field"><label>Repeat PIN</label><input name="pin2" type="password" inputmode="numeric" autocomplete="new-password" required></div>
        <div class="field"><button type="submit" class="big">Create cafe</button></div>
      </form>
      <section class="card">
        <h2>Join your cafe's shared database</h2>
        <p class="small muted">Already set up on another phone? On that phone, open <b>Setup → Sharing</b> and scan its pairing QR with this phone's camera, or enter the connection details here.</p>
        <a class="btn secondary" href="#/admin/setup">Connect to shared database</a>
      </section>
    </div>`, { title: 'OR coffee' });
  onSubmit($('#create'), async (d) => {
    if (d.pin !== d.pin2) throw Object.assign(new Error('The two PINs are different.'), { field: 'pin2' });
    await auth.createCafe(d);
    toast('Cafe created. Next: print your sign-up QR.');
    go('#/admin/signup-qr');
  });
}

export async function login(next = '#/admin') {
  const last = await device.getLastUsername();
  shell(`
    <form class="card narrow" id="login">
      <h1>Staff sign in</h1>
      <div class="field"><label for="u">Username</label><input id="u" name="username" autocapitalize="none" autocomplete="username" value="${esc(last || '')}" required></div>
      <div class="field"><label for="p">PIN</label><input id="p" name="pin" type="password" inputmode="numeric" autocomplete="current-password" required></div>
      <div class="field"><button type="submit" class="big">Sign in</button></div>
    </form>
    <p class="center small"><a href="#/">← Customer card</a> · <a href="#/admin/setup">Sharing setup</a></p>`, { staff: true });
  (last ? $('#p') : $('#u')).focus();
  let fails = 0;
  onSubmit($('#login'), async (d) => {
    if (fails >= 5) throw new Error('Too many wrong PINs. Reload the page and try again.');
    const r = await auth.signIn(d.username, d.pin);
    if (!r.ok) { fails++; throw Object.assign(new Error(r.message), { field: 'pin' }); }
    if (!r.online) toast('Signed in on this device. Sharing will resume when the database can be reached.');
    if (current()?.role === 'admin') loyalty.expirePoints().catch(() => {});
    go(next === '#/admin/login' ? '#/admin' : next);
  });
}

export const staffTabs = (active) => {
  const admin = current()?.role === 'admin';
  const tabs = [['scan', 'Counter'], ...(admin ? [['customers', 'Customers'], ['notify', 'Offers & notifications'], ['rules', 'Rules'], ['badges', 'Badges'], ['signup-qr', 'Sign-up QR'], ['staff', 'Staff'], ['backup', 'Backup & export'], ['setup', 'Sharing'], ['audit', 'Audit log']] : [['setup', 'Sharing']])];
  return `<nav class="tabs no-print">${tabs.map(([k, l]) => `<a href="#/admin/${k}" class="${k === active ? 'active' : ''}">${l}</a>`).join('')}</nav>`;
};
export const staffRight = () => `<span class="small muted">${esc(current()?.name || '')}</span><button class="ghost sm" id="signout">Sign out</button>`;
export function wireSignOut() { $('#signout')?.addEventListener('click', () => { auth.signOut(); go('#/admin'); }); }

// ---------- counter ----------
export async function counter() {
  const s = await getSettings();
  shell(`${staffTabs('scan')}
    <div class="grid2">
      <section class="card">
        <h2>Scan a customer card</h2>
        <div class="scanner hidden" id="scanner"><video id="video" playsinline muted></video><div class="frame"></div></div>
        <button class="big" id="start-cam">📷 Start camera</button>
        <details class="small" style="margin-top:8px"><summary class="muted">No camera? Paste the code</summary>
          <form id="manual" class="row" style="margin-top:8px"><input name="qr" placeholder="LC2:…" style="flex:1"><button type="submit">Check</button></form></details>
        <div id="scan-result" aria-live="polite"></div>
      </section>
      <section class="card">
        <h2>New sign-ups <span class="pill" id="su-count">0</span></h2>
        <p class="small muted">Customers who joined from the sign-up QR. They become members when you scan their card for their first visit.</p>
        <ul class="list" id="signups"></ul>
        <h2 style="margin-top:18px">Find a customer</h2>
        <form id="find" class="row"><input name="mobile" type="tel" placeholder="Mobile number" style="flex:1" required><button type="submit">Find</button></form>
        <div id="find-result"></div>
        ${s.wifi_ssid ? `<h2 style="margin-top:18px">Wi-Fi</h2><button class="ghost sm" id="wifi-show">Show Wi-Fi password</button><div id="wifi" class="hidden">Network: <b>${esc(s.wifi_ssid)}</b><br>Password: <b class="code">${esc(s.wifi_password)}</b></div>` : ''}
      </section>
    </div>`, { title: s.cafe_name, staff: true, wide: true, right: staffRight() });
  wireSignOut();
  $('#wifi-show')?.addEventListener('click', (e) => { $('#wifi').classList.remove('hidden'); e.target.remove(); });

  // Public sign-ups arrive on their own through sync.
  const paintSignups = async () => {
    const list = await pendingSignups();
    $('#su-count').textContent = list.length;
    $('#signups').innerHTML = list.slice(0, 20).map((x) => `<li><span><b>${esc(x.n)}</b><br><span class="small muted">${esc(x.m)}</span></span><span class="small muted">${fmtDate(x.c)}</span></li>`).join('') || '<li class="small muted">None waiting.</li>';
  };
  paintSignups();
  onLeave(onStatus(() => paintSignups()));

  const result = (html) => { $('#scan-result').innerHTML = html; };
  const again = '<button class="big secondary" id="again">Scan next customer</button>';
  const wireAgain = () => $('#again')?.addEventListener('click', () => { result(''); startCam(); });

  let stream = null, raf = null;
  const stopCam = () => { if (raf) cancelAnimationFrame(raf); raf = null; stream?.getTracks().forEach((t) => t.stop()); stream = null; $('#scanner')?.classList.add('hidden'); $('#start-cam')?.classList.remove('hidden'); };
  onLeave(stopCam);

  const done = async (mobile, cardId, banner, isLocalCard) => {
    const c = await loyalty.summary(mobile);
    const p = c.progress;
    // Customers whose phone isn't linked to the shared database update their card by scanning this.
    const updateQr = isLocalCard ? `<p class="small muted center">Ask the customer to scan this to update their card:</p><div class="qr-box center-box">${qrSvg(baseUrl() + '#/u/' + encodeJson(await loyalty.cardUpdate(mobile, cardId)))}</div>` : '';
    result(`${banner}
      <div class="notice"><div class="row spread"><b>${esc(c.name)}</b><span class="small muted">${esc(mobile)}</span></div>
        <div class="small">${c.points} points · ${c.visits} visits${p.reward_threshold ? ` · ${p.reward_available ? `<b class="okc">${esc(p.reward_name)} ready</b>` : `${p.visits_to_reward} to ${esc(p.reward_name)}`}` : ''}</div></div>
      ${updateQr}
      <div class="stack">${p.reward_available ? `<button class="big secondary" id="do-redeem">🎁 Redeem ${esc(p.reward_name)}</button>` : ''}${again}</div>`);
    wireAgain();
    $('#do-redeem')?.addEventListener('click', (e) => act(e.target, () => loyalty.redeem(mobile), mobile, cardId, isLocalCard, `Redeem ${p.reward_name} for ${c.name}? This uses ${p.reward_threshold} points.`));
  };

  const act = async (btn, fn, mobile, cardId, isLocalCard, confirmText) => {
    if (confirmText && !confirm(confirmText)) return;
    btn.disabled = true;
    try {
      const r = await fn();
      const msg = r.newBadges ? `Visit recorded: +${r.points} points` : r.reward ? `Redeemed ${r.reward}` : 'Done';
      const badges = r.newBadges?.length ? `<div class="small">New badge: ${r.newBadges.map((b) => `${esc(b.icon)} ${esc(b.name)}`).join(', ')}</div>` : '';
      await done(mobile, cardId, `<div class="result ok">✓ ${esc(msg)}${badges}</div>`, isLocalCard);
    } catch (err) {
      $('#scan-result').insertAdjacentHTML('afterbegin', `<div class="result err">✕ ${esc(err.message)}</div>`);
      btn.remove();
    }
  };

  const handleCode = async (text) => {
    stopCam();
    let card, info;
    try { card = parseCardQr(text); info = await loyalty.lookupCard(card); }
    catch (err) { result(`<div class="result err">✕ ${esc(err.message)}</div>${again}`); return wireAgain(); }
    // A card that never reached the shared database (no sign-up record) can't refresh itself:
    // show it an "update" QR after each action.
    const isLocalCard = !info.signup;
    if (!info.existing) {
      const su = info.signup;
      result(`<div class="notice"><b>New customer</b><div>${esc(su?.n || card.n)} · ${esc(info.mobile)}</div></div>
        <div class="stack"><button class="big" id="add-visit">✓ Add customer &amp; record first visit</button>${again}</div>`);
      wireAgain();
      $('#add-visit').onclick = (e) => act(e.target, () => loyalty.addCustomerAndVisit({ ...card, n: su?.n || card.n, o: su ? su.o : card.o }, info.mobile), info.mobile, card.i, isLocalCard);
      return;
    }
    const c = info.existing, p = c.progress;
    result(`<div class="notice"><div class="row spread"><b>${esc(c.name)}</b><span class="small muted">${esc(info.mobile)}</span></div>
        <div class="small">${c.points} points · ${c.visits} visits${p.reward_threshold ? ` · ${p.reward_available ? `<b class="okc">${esc(p.reward_name)} ready</b>` : `${p.visits_to_reward} to ${esc(p.reward_name)}`}` : ''}</div>
        ${c.status !== 'active' ? '<div class="small errc"><b>Blocked customer</b></div>' : ''}</div>
      <div class="stack">
        <button class="big" id="do-visit">✓ Record visit</button>
        ${p.reward_available ? `<button class="big secondary" id="do-redeem">🎁 Redeem ${esc(p.reward_name)}</button>` : ''}
        ${again}
      </div>`);
    wireAgain();
    $('#do-visit').onclick = (e) => act(e.target, () => loyalty.recordVisit(info.mobile), info.mobile, card.i, isLocalCard);
    $('#do-redeem')?.addEventListener('click', (e) => act(e.target, () => loyalty.redeem(info.mobile), info.mobile, card.i, isLocalCard, `Redeem ${p.reward_name} for ${c.name}? This uses ${p.reward_threshold} points.`));
  };
  window.__scan = handleCode; // lets browser tests scan without a camera

  const startCam = async () => {
    result('');
    if (!navigator.mediaDevices?.getUserMedia) return toast('No camera here. Open the app over https in Chrome or Safari, or paste the code.', true);
    try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false }); }
    catch { return toast('Could not open the camera. Allow camera access for this site, then try again.', true); }
    const video = $('#video');
    video.srcObject = stream;
    await video.play();
    $('#scanner').classList.remove('hidden');
    $('#start-cam').classList.add('hidden');
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    let last = 0;
    const loop = (t) => {
      if (!stream) return;
      raf = requestAnimationFrame(loop);
      if (t - last < 150 || video.readyState < 2 || !window.jsQR) return;
      last = t;
      const w = 480, h = Math.round((video.videoHeight / video.videoWidth) * w) || 480;
      canvas.width = w; canvas.height = h;
      ctx.drawImage(video, 0, 0, w, h);
      const found = window.jsQR(ctx.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: 'dontInvert' });
      if (found?.data?.startsWith('LC2:')) { navigator.vibrate?.(80); handleCode(found.data); }
    };
    raf = requestAnimationFrame(loop);
  };
  $('#start-cam').onclick = startCam;
  onSubmit($('#manual'), async (d) => handleCode(String(d.qr).trim()));

  onSubmit($('#find'), async (d) => {
    let mobile;
    try { mobile = normalizeMobile(d.mobile, s.country_code); } catch (e) { throw Object.assign(e, { field: 'mobile' }); }
    const c = await loyalty.summary(mobile);
    $('#find-result').innerHTML = c
      ? `<div class="notice"><b>${esc(c.name)}</b> <span class="small muted">${esc(mobile)}</span><div class="small">${c.points} points · ${c.visits} visits</div>${current()?.role === 'admin' ? `<a class="small" href="#/admin/customers/${encodeURIComponent(mobile)}">Open customer →</a>` : ''}</div><p class="small muted">Lost their card? They scan the sign-up QR again with the same mobile number; their points come back on the next scan.</p>`
      : '<p class="small muted">No customer with that number.</p>';
  });
  syncNow();
}
