// views/admin.js: admin screens: customers, notifications, rules, badges, the sign-up QR, staff,
// backup & export, audit log. Views only paint and handle clicks; every change goes through a
// repository or service, which re-checks the admin role.

import { esc, $, $$, onSubmit, toast, fmtDate, fmtDateTime, download, safeImgSrc } from '../core/dom.js';
import { go, customerUrl } from '../core/router.js';
import { current } from '../core/session.js';
import { qrSvg } from '../core/qr.js';
import { encodeJson } from '../core/b64.js';
import * as loyalty from '../services/loyalty.js';
import * as repo from '../repositories/loyalty.js';
import * as settingsRepo from '../repositories/settings.js';
import * as catalog from '../repositories/catalog.js';
import * as staffRepo from '../repositories/staff.js';
import * as device from '../repositories/device.js';
import * as backup from '../services/backup.js';
import * as exporter from '../services/export.js';
import { senderStatus, sendToAll } from '../services/notify.js';
import { getStatus } from '../services/sync.js';
import { recentAudit } from '../repositories/audit.js';
import * as offersRepo from '../repositories/offers.js';
import { compressPoster } from '../core/image.js';
import { POSTER } from '../config/defaults.js';
import { shell } from './shell.js';
import { staffTabs, staffRight, wireSignOut } from './staff.js';
import { BACKUP_REMINDER_DAYS } from '../config/defaults.js';

async function frame(tab, inner) {
  const s = await settingsRepo.getSettings();
  const last = await device.getLastBackupAt();
  const stale = !last || Date.now() - Date.parse(last) > BACKUP_REMINDER_DAYS * 86_400_000;
  const local = getStatus().mode === 'local';
  shell(`${staffTabs(tab)}
    ${local && stale && tab !== 'backup' ? `<div class="notice warn no-print">Customer data is stored on <b>this device only</b>. <a href="#/admin/setup">Connect a shared database</a> or <a href="#/admin/backup">save a backup</a> (last: ${last ? fmtDate(last) : 'never'}).</div>` : ''}
    <div id="panel">${inner}</div>`, { title: s.cafe_name, staff: true, wide: true, right: staffRight() });
  wireSignOut();
  return s;
}

// ---------- customers ----------
export async function customers() {
  await frame('customers', `
    <form id="search" class="row" style="margin-bottom:12px"><input name="q" placeholder="Search name or mobile" style="flex:1;max-width:360px"><button type="submit">Search</button></form>
    <div class="card table-wrap"><table><thead><tr><th>Name</th><th>Mobile</th><th>Points</th><th>Visits</th><th>Joined</th><th>Last visit</th></tr></thead><tbody id="rows"></tbody></table></div>`);
  const all = await loyalty.allSummaries();
  const render = (q = '') => {
    q = q.toLowerCase().trim();
    const list = all.filter((c) => !q || c.name.toLowerCase().includes(q) || c.id.includes(q))
      .sort((a, b) => String(b.lastVisitAt || b.addedAt).localeCompare(String(a.lastVisitAt || a.addedAt))).slice(0, 300);
    $('#rows').innerHTML = list.map((c) => `<tr class="click" data-m="${esc(c.id)}"><td><b>${esc(c.name)}</b>${c.status !== 'active' ? ' <span class="pill err">blocked</span>' : ''}</td><td>${esc(c.id)}</td><td>${c.points}</td><td>${c.visits}</td><td>${fmtDate(c.createdAt)}</td><td>${fmtDate(c.lastVisitAt)}</td></tr>`).join('')
      || '<tr><td colspan="6" class="muted">No customers yet. They are added when you scan their card for the first time.</td></tr>';
    $$('#rows tr[data-m]').forEach((tr) => { tr.onclick = () => go('#/admin/customers/' + encodeURIComponent(tr.dataset.m)); });
  };
  onSubmit($('#search'), async (d) => render(d.q));
  render();
}

export async function customerDetail(mobile) {
  const c = await loyalty.summary(mobile);
  if (!c) { await frame('customers', '<p class="muted">Customer not found. <a href="#/admin/customers">Back</a></p>'); return; }
  const visits = (await repo.visitsFor(mobile)).sort((a, b) => b.at.localeCompare(a.at));
  const ledger = (await repo.ledgerFor(mobile)).sort((a, b) => b.at.localeCompare(a.at));
  await frame('customers', `
    <p><a href="#/admin/customers">← All customers</a></p>
    <div class="grid2">
      <form class="card" id="edit">
        <h2>${esc(c.name)}</h2>
        <p class="small muted">${esc(mobile)} · joined ${fmtDate(c.createdAt)} · <b>${c.points} points</b> · ${c.visits} visits · cards: ${(c.ids || []).length}</p>
        <div class="field"><label>Name</label><input name="name" value="${esc(c.name)}" maxlength="60"></div>
        <div class="field"><label class="check"><input type="checkbox" name="blocked" ${c.status !== 'active' ? 'checked' : ''}> Blocked (can't earn or redeem)</label></div>
        <div class="field"><button type="submit">Save</button></div>
      </form>
      <form class="card" id="adjust">
        <h2>Correct points</h2>
        <p class="small muted">Adds a correction to the history. Nothing is deleted.</p>
        <div class="field"><label>Points (+ to add, − to remove)</label><input name="delta" inputmode="numeric" required></div>
        <div class="field"><label>Reason</label><input name="reason" required maxlength="200" placeholder="e.g. Missed scan on 3 May"></div>
        <div class="field"><button type="submit">Apply correction</button></div>
      </form>
    </div>
    <section class="card"><h2>Badges</h2>${c.badges.map((b) => `<span class="pill">${esc(b.icon)} ${esc(b.name)} · ${fmtDate(b.unlocked_at)}</span> `).join('') || '<p class="muted small">None yet</p>'}</section>
    <section class="card table-wrap"><h2>Visits</h2><table><thead><tr><th>When</th><th>Points</th><th>By</th><th></th></tr></thead><tbody>
      ${visits.map((v) => `<tr><td>${fmtDateTime(v.at)}</td><td>${esc(v.points)}</td><td>${esc(v.by)}</td><td>${v.voided ? `<span class="pill err">voided</span> <span class="small muted">${esc(v.voidReason)}</span>` : `<button class="ghost sm" data-void="${esc(v.id)}">Void</button>`}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">No visits</td></tr>'}
    </tbody></table></section>
    <section class="card table-wrap"><h2>Points history</h2><table><thead><tr><th>When</th><th>Change</th><th>Type</th><th>Reason</th><th>By</th></tr></thead><tbody>
      ${ledger.map((l) => `<tr><td>${fmtDateTime(l.at)}</td><td class="${l.delta >= 0 ? 'plus' : 'minus'}">${l.delta > 0 ? '+' : ''}${esc(l.delta)}</td><td>${esc(l.kind)}</td><td>${esc(l.reason)}</td><td>${esc(l.by)}</td></tr>`).join('')}
    </tbody></table></section>`);
  const reload = () => customerDetail(mobile);
  onSubmit($('#edit'), async (d) => { await repo.updateCustomer(mobile, { name: String(d.name).trim().slice(0, 60) || c.name, status: d.blocked ? 'blocked' : 'active' }); toast('Saved'); reload(); });
  onSubmit($('#adjust'), async (d) => { await loyalty.adjust(mobile, d.delta, d.reason); toast('Correction applied'); reload(); });
  $$('[data-void]').forEach((b) => {
    b.onclick = async () => {
      const reason = prompt('Why is this visit being voided? (required)');
      if (!reason) return;
      try { await loyalty.voidVisit(b.dataset.void, reason); toast('Visit voided and its points removed'); reload(); }
      catch (err) { toast(err.message, true); }
    };
  });
}

// ---------- notifications ----------
export async function notifyTab() {
  const s = await frame('notify', `
    <div class="grid2">
      <form class="card" id="send">
        <h2>🔔 Send a notification to everyone</h2>
        <p class="small muted" id="subs">Checking subscribers…</p>
        <div class="field"><label>Title</label><input name="title" maxlength="60" value=""></div>
        <div class="field"><label>Message</label><textarea name="body" maxlength="300" required placeholder="Hello {{customer_name}}! Enjoy 20% OFF on your next visit."></textarea>
          <div class="small muted">{{customer_name}} becomes each customer's first name.</div></div>
        <div class="field"><button type="submit">Send to all</button></div>
        <div id="sent"></div>
      </form>
      <form class="card" id="offer">
        <h2 id="offer-h">📸 Add an offer or poster</h2>
        <p class="small muted">Shown at the top of every customer's card, marked <b>NEW</b>. Phones that allowed notifications are told about it when their card refreshes.</p>
        <input type="hidden" name="offer_id">
        <div class="field"><label for="poster">Poster or photo (optional)</label>
          <input id="poster" type="file" accept="image/*">
          <img id="poster-preview" class="poster-preview hidden" alt="Poster preview"></div>
        <div class="field"><label>Title</label><input name="title" maxlength="60" required placeholder="e.g. Combo of the week"></div>
        <div class="field"><label>Details (optional)</label><textarea name="text" maxlength="300" placeholder="e.g. Cold coffee + brownie for ₹249"></textarea></div>
        <div class="field"><label>Show until (optional)</label><input name="until" type="date"><div class="small muted">Leave empty to show it until you hide it.</div></div>
        <div class="field"><label class="check"><input type="checkbox" name="notify"> Also send a notification to everyone now</label></div>
        <div class="row"><button type="submit" id="offer-save">Publish offer</button><button type="button" class="ghost sm hidden" id="offer-cancel">Cancel editing</button></div>
      </form>
    </div>
    <section class="card"><h2>Offers on customers' cards</h2><div id="offers" class="offer-admin-list"></div></section>`);
  $('#send [name=title]').value = s.cafe_name;
  wireOffers(s);
  senderStatus().then((r) => {
    $('#subs').innerHTML = r.ok ? `<b>${r.data.subscribers}</b> customer phone(s) have notifications on.` : esc(r.error.message);
  });
  onSubmit($('#send'), async (d) => {
    if (!confirm('Send this notification to every subscribed customer now? It cannot be undone.')) return;
    const r = await sendToAll(d);
    if (!r.ok) throw new Error(r.error.message);
    $('#sent').innerHTML = `<div class="notice ok">Sent to ${r.data.sent} phone(s).${r.data.failed ? ` ${r.data.failed} could not be reached${r.data.removed ? ` (${r.data.removed} expired and removed)` : ''}.` : ''}</div>`;
  });
}

async function wireOffers(s) {
  const form = $('#offer');
  let image;                                       // undefined = keep the current poster when editing
  const preview = $('#poster-preview');
  const resetForm = () => {
    form.reset(); image = undefined;
    preview.classList.add('hidden'); preview.removeAttribute('src');
    $('#offer-h').textContent = '📸 Add an offer or poster';
    $('#offer-save').textContent = 'Publish offer';
    $('#offer-cancel').classList.add('hidden');
  };
  $('#poster').onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      image = await compressPoster(file);
      preview.src = image; preview.classList.remove('hidden');
      toast(`Poster ready (${Math.round(image.length / 1024)} KB)`);
    } catch (err) { image = undefined; e.target.value = ''; toast(err.message, true); }
  };
  $('#offer-cancel').onclick = resetForm;

  const today = new Date().toLocaleDateString('en-CA');
  const paint = async () => {
    const list = await offersRepo.allOffers();
    $('#offers').innerHTML = (s.current_offer ? `<div class="notice small">Old text offer still on cards: "${esc(s.current_offer)}" <button class="ghost sm" id="old-off">Remove</button></div>` : '')
      + (list.map((o) => {
        const state = !o.active ? ['Hidden', ''] : o.until && o.until < today ? ['Ended', ''] : ['Showing', 'ok'];
        return `<div class="offer-row">
          ${safeImgSrc(o.image) ? `<img src="${safeImgSrc(o.image)}" alt="">` : '<div class="no-img">🎁</div>'}
          <div><b>${esc(o.title)}</b> <span class="pill ${state[1]}">${state[0]}</span>
            <div class="small muted">${esc(o.text)}</div>
            <div class="small muted">${o.until ? `Until ${fmtDate(o.until + 'T12:00:00')}` : 'No end date'} · added ${fmtDate(o.createdAt)}</div>
            <div class="row"><button class="ghost sm" data-edit="${esc(o.id)}">Edit</button>
              <button class="ghost sm" data-toggle="${esc(o.id)}">${o.active ? 'Hide' : 'Show again'}</button>
              <button class="ghost sm" data-del="${esc(o.id)}">Delete</button></div></div>
        </div>`;
      }).join('') || '<p class="small muted">No offers yet. Add your first poster above.</p>');
    $('#old-off')?.addEventListener('click', async () => { await settingsRepo.saveSettings({ current_offer: '' }); s.current_offer = ''; paint(); });
    $$('[data-edit]').forEach((b) => b.onclick = () => {
      const o = list.find((x) => x.id === b.dataset.edit);
      form.offer_id.value = o.id; form.title.value = o.title; form.text.value = o.text || ''; form.until.value = o.until || '';
      image = undefined;
      if (o.image) { preview.src = o.image; preview.classList.remove('hidden'); } else preview.classList.add('hidden');
      $('#offer-h').textContent = '✏️ Edit offer';
      $('#offer-save').textContent = 'Save changes';
      $('#offer-cancel').classList.remove('hidden');
      form.scrollIntoView({ behavior: 'smooth' });
    });
    $$('[data-toggle]').forEach((b) => b.onclick = async () => {
      const o = list.find((x) => x.id === b.dataset.toggle);
      await offersRepo.saveOffer({ ...o, image: undefined, active: !o.active });
      toast(o.active ? 'Hidden from cards' : 'Showing on cards again'); paint();
    });
    $$('[data-del]').forEach((b) => b.onclick = async () => {
      if (!confirm('Delete this offer from every customer\'s card?')) return;
      await offersRepo.deleteOffer(b.dataset.del); toast('Offer deleted'); paint();
    });
  };
  paint();

  onSubmit(form, async (d) => {
    const active = await offersRepo.allOffers().then((l) => l.filter((o) => o.active && o.id !== d.offer_id && !(o.until && o.until < today)).length);
    if (!d.offer_id && active >= POSTER.maxActive) throw new Error(`Cards show up to ${POSTER.maxActive} offers. Hide or delete an old one first.`);
    const saved = await offersRepo.saveOffer({ id: d.offer_id || undefined, title: d.title, text: d.text, until: d.until, image, active: true });
    const shared = getStatus().mode !== 'local';
    toast(shared ? 'Published. Customers will see it on their cards.' : 'Saved on this device. Connect the shared database (Sharing) so customers can see it.', !shared);
    if (d.notify) {
      const r = await sendToAll({ title: `${s.cafe_name}: ${saved.title}`, body: saved.text || 'New offer on your card. Tap to see it!' });
      toast(r.ok ? `Notification sent to ${r.data.sent} phone(s)` : r.error.message, !r.ok);
    }
    resetForm(); paint();
  });
}

// ---------- rules ----------
export async function rules() {
  const s = await frame('rules', '<form id="rules"></form>');
  const f = (key, label, type = 'number', hint = '') => `<div class="field"><label for="s-${key}">${label}</label><input id="s-${key}" name="${key}" type="${type === 'number' ? 'text' : type}" ${type === 'number' ? 'inputmode="numeric"' : ''} value="${esc(s[key])}">${hint ? `<div class="small muted">${hint}</div>` : ''}</div>`;
  $('#rules').innerHTML = `
    <div class="grid2">
      <section class="card"><h2>Stamps &amp; rewards</h2>
        ${f('points_per_visit', 'Points per visit (one stamp)')}
        ${f('reward_threshold', 'Points needed for a reward', 'number', `= ${s.points_per_visit ? Math.ceil(s.reward_threshold / s.points_per_visit) : '?'} stamps on the card (max 12 shown)`)}
        ${f('reward_name', 'Reward name', 'text', 'e.g. Free coffee')}
        ${f('visit_cooldown_hours', 'Hours between counted visits', 'number', 'Stops the same customer earning twice in a short time.')}
        ${f('points_expiry_days', 'Points expire after this many days without a visit', 'number', '0 = never expire')}
      </section>
      <section class="card"><h2>Cafe information</h2>
        ${f('cafe_name', 'Cafe name', 'text')}
        ${f('country_code', 'Country code for mobile numbers', 'text', 'e.g. 91 for India')}
        ${f('instagram_url', 'Instagram link', 'url')}
        ${f('wifi_ssid', 'Wi-Fi network name (staff only)', 'text')}
        ${f('wifi_password', 'Wi-Fi password (staff only)', 'text')}
      </section>
    </div>
    <div class="row" style="margin-top:14px"><button type="submit">Save changes</button></div>`;
  onSubmit($('#rules'), async (d) => {
    try { await settingsRepo.saveSettings(d); }
    catch (e) { const k = Object.keys(d).find((k) => e.message.startsWith(k.replace(/_/g, ' '))); throw Object.assign(e, { field: k }); }
    toast('Saved. Reprint the sign-up QR if you changed the cafe name or reward.');
  });
}

// ---------- badges ----------
export async function badges() {
  await frame('badges', '<div id="b"></div>');
  const all = await catalog.allBadges();
  const unlocks = await repo.allUnlocks();
  const form = (b = {}) => `
    <form class="card badge-form" data-id="${esc(b.id || '')}">
      <div class="grid2">
        <div class="field"><label>Name</label><input name="name" value="${esc(b.name)}" required maxlength="40"></div>
        <div class="field"><label>Icon (emoji or image URL)</label><input name="icon" value="${esc(b.icon || '☕')}"></div>
        <div class="field"><label>Unlocks at</label><div class="row"><input name="value" inputmode="numeric" value="${esc(b.value || 5)}" style="width:90px"><select name="type" style="flex:1"><option value="visits" ${b.type !== 'points' ? 'selected' : ''}>visits</option><option value="points" ${b.type === 'points' ? 'selected' : ''}>points earned</option></select></div></div>
        <div class="field"><label>Description</label><input name="description" value="${esc(b.description)}" maxlength="120"></div>
      </div>
      <div class="row spread"><label class="check"><input type="checkbox" name="active" ${b.id && b.active === false ? '' : 'checked'}> Active</label>
        <span class="row">${b.id ? `<span class="small muted">${unlocks.filter((u) => u.badgeId === b.id).length} unlocked</span>` : ''}<button type="submit">${b.id ? 'Save' : 'Add badge'}</button></span></div>
    </form>`;
  $('#b').innerHTML = `<h2>Add a badge</h2>${form()}<h2>Badges</h2>${all.map(form).join('')}`;
  $$('.badge-form').forEach((el) => onSubmit(el, async (d) => { await catalog.saveBadge({ ...d, id: el.dataset.id || undefined }); toast('Saved'); badges(); }));
}

// ---------- the ONE sign-up QR ----------
export async function signupQr() {
  const s = await frame('signup-qr', '<div id="q"></div>');
  const conn = await device.getConnection();
  const shared = !!conn?.enabled;
  const { of, ...cafe } = settingsRepo.publicInfo(s); // the offer changes; printed QRs don't carry it
  const url = customerUrl('#/join/' + encodeJson({ cafe, conn: shared ? { u: conn.url, k: conn.key, st: s.signup_token } : null }));
  $('#q').innerHTML = `
    <div class="grid2">
      <section class="card print-card center">
        <div class="print-only"><h1>${esc(s.cafe_name)}</h1></div>
        <h2>Scan to get your loyalty card</h2>
        <div class="qr-box qr-print">${qrSvg(url)}</div>
        <p class="small muted">Collect a stamp every visit · ${s.points_per_visit ? Math.ceil(s.reward_threshold / s.points_per_visit) : ''} stamps = ${esc(s.reward_name)}</p>
      </section>
      <section class="card no-print">
        <h2>One QR for the whole cafe</h2>
        <p class="small muted">Print this once and put it on every table and at the counter. Customers scan it, enter their name and mobile, allow notifications, and get their stamp card.</p>
        ${shared ? '' : '<div class="notice warn small">Sharing is off, so cards made from this QR can\'t show live stamps or get notifications. After each visit, customers scan an update code on your screen instead. <a href="#/admin/setup">Connect a shared database</a>, then reprint.</div>'}
        <div class="row"><button id="print">🖨 Print</button><button class="secondary" id="copy">Copy link</button></div>
        ${shared ? '<p class="small muted" style="margin-top:14px">If a printed QR is misused, make a new one. Old printed codes will stop accepting sign-ups.</p><button class="ghost sm" id="rotate">Make a new QR (retire old prints)</button>' : ''}
      </section>
    </div>`;
  $('#print').onclick = () => window.print();
  $('#copy').onclick = async () => { try { await navigator.clipboard.writeText(url); toast('Link copied'); } catch { prompt('Sign-up link:', url); } };
  $('#rotate')?.addEventListener('click', async () => {
    if (!confirm('Retire all printed sign-up QRs and make a new one?')) return;
    await settingsRepo.rotateSignupToken();
    toast('New QR made. Print it and replace the old ones.');
    signupQr();
  });
}

// ---------- staff ----------
export async function staff() {
  await frame('staff', '<div id="s"></div>');
  const list = await staffRepo.allStaff();
  const me = current();
  $('#s').innerHTML = `
    <div class="grid2">
      <form class="card" id="add">
        <h2>Add staff member</h2>
        <div class="field"><label>Name</label><input name="name" required maxlength="60"></div>
        <div class="field"><label>Username</label><input name="username" autocapitalize="none" required></div>
        <div class="field"><label>PIN (4–8 digits)</label><input name="pin" type="password" inputmode="numeric" autocomplete="new-password" required></div>
        <div class="field"><label>Role</label><select name="role"><option value="staff">Staff: counter only</option><option value="admin">Admin: everything</option></select></div>
        <div class="field"><button type="submit">Add</button></div>
      </form>
      <section class="card table-wrap"><h2>Team</h2><table><thead><tr><th>Name</th><th>Username</th><th>Role</th><th></th></tr></thead><tbody>
        ${list.map((u) => `<tr><td>${esc(u.name)}${u.active === false ? ' <span class="pill err">disabled</span>' : ''}</td><td>${esc(u.username)}</td><td>${esc(u.role)}</td>
          <td class="row">${u.username === me.username ? '<span class="small muted">you</span>' : `<button class="ghost sm" data-u="${esc(u.username)}" data-act="role">Make ${u.role === 'admin' ? 'staff' : 'admin'}</button><button class="ghost sm" data-u="${esc(u.username)}" data-act="active">${u.active === false ? 'Enable' : 'Disable'}</button>`}
          <button class="ghost sm" data-u="${esc(u.username)}" data-act="pin">New PIN</button></td></tr>`).join('')}
      </tbody></table><p class="small muted">After the upgrade from the first version, each person signs in once on this phone before their account works on other phones.</p></section>
    </div>`;
  onSubmit($('#add'), async (d) => { await staffRepo.createStaff(d); toast('Staff member added'); staff(); });
  $$('[data-act]').forEach((b) => {
    b.onclick = async () => {
      const u = list.find((x) => x.username === b.dataset.u);
      let patch;
      if (b.dataset.act === 'role') patch = { role: u.role === 'admin' ? 'staff' : 'admin' };
      if (b.dataset.act === 'active') patch = { active: u.active === false };
      if (b.dataset.act === 'pin') { const pin = prompt(`New PIN for ${u.name} (4–8 digits)`); if (!pin) return; patch = { pin }; }
      try { await staffRepo.updateStaff(u.username, patch); toast('Updated'); staff(); } catch (e) { toast(e.message, true); }
    };
  });
}

// ---------- backup & export ----------
export async function backupTab() {
  await frame('backup', '<div id="k"></div>');
  const last = await device.getLastBackupAt();
  const persisted = await navigator.storage?.persisted?.().catch(() => false);
  $('#k').innerHTML = `
    <div class="grid2">
      <section class="card"><h2>Backup</h2>
        <p class="small muted">One file with every customer, visit, point and setting. Keep it on Google Drive or email it to yourself.</p>
        <p class="small">Last backup on this device: <b>${last ? fmtDateTime(last) : 'never'}</b></p>
        <button id="save">Save backup file</button></section>
      <section class="card"><h2>Restore</h2>
        <p class="small muted">Replaces the data on this device with a backup file. A copy of the current data is downloaded first, automatically.${getStatus().mode !== 'local' ? ' Because sharing is on, the restored records are also sent to the shared database.' : ''}</p>
        <input type="file" id="restore" accept="application/json,.json"></section>
      <section class="card"><h2>Export for Excel</h2>
        <p class="small muted">Spreadsheets you can open in Excel or Google Sheets.</p>
        <div class="row"><button class="secondary" id="x-cust">Customers (.csv)</button><button class="secondary" id="x-hist">Points history (.csv)</button></div></section>
      <section class="card"><h2>This device</h2>
        <p class="small">Protected from automatic clearing: <b>${persisted ? 'yes' : 'no'}</b></p>
        ${persisted ? '' : '<p class="small muted">Add this site to the home screen and open it from there, then tap below.</p><button class="ghost sm" id="persist">Ask the browser to keep data</button>'}</section>
    </div>`;
  $('#save').onclick = async () => { const b = await backup.makeBackup(); download(b.name, b.json); toast('Backup saved'); backupTab(); };
  $('#restore').onchange = async (e) => {
    const f = e.target.files[0];
    if (!f || !confirm('Replace ALL data on this device with this backup? A copy of the current data will download first.')) { e.target.value = ''; return; }
    try { const r = await backup.restore(await f.text()); download(r.safety.name, r.safety.json); toast('Backup restored. A copy of the previous data was downloaded.'); go('#/admin'); }
    catch (err) { toast(err.message, true); e.target.value = ''; }
  };
  const day = new Date().toISOString().slice(0, 10);
  $('#x-cust').onclick = async () => download(`customers-${day}.csv`, exporter.customersCsv(await loyalty.allSummaries()), 'text/csv');
  $('#x-hist').onclick = async () => {
    const names = new Map((await repo.allCustomers()).map((c) => [c.id, c.name]));
    download(`points-history-${day}.csv`, exporter.historyCsv(await repo.allLedger(), names), 'text/csv');
  };
  $('#persist')?.addEventListener('click', async () => { const ok = await navigator.storage?.persist?.().catch(() => false); toast(ok ? 'Data is protected' : 'The browser said no. Add to home screen first.', !ok); backupTab(); });
}

export async function audit() {
  await frame('audit', '<div id="a"></div>');
  const rows = await recentAudit(300);
  $('#a').innerHTML = `<section class="card table-wrap"><h2>Audit log</h2><table><thead><tr><th>When</th><th>Who</th><th>Device</th><th>Action</th><th>Details</th></tr></thead><tbody>
    ${rows.map((r) => `<tr><td>${fmtDateTime(r.at)}</td><td>${esc(r.by)}</td><td class="small muted">${esc(String(r.device || '').slice(-4))}</td><td><code>${esc(r.action)}</code></td><td class="small muted wrapword">${esc(r.details ? JSON.stringify(r.details) : '')}</td></tr>`).join('')}
  </tbody></table></section>`;
}
