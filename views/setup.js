// views/setup.js: connecting the shared database, pairing more staff devices, and the notification
// sender. Before a device adopts an existing shared database (which REPLACES its local data) it asks,
// says how many records would be lost, and downloads a backup first.

import { esc, $, onSubmit, toast, download, highlight } from '../core/dom.js';
import { go } from '../core/router.js';
import { current } from '../core/session.js';
import { decodeJson } from '../core/b64.js';
import { qrSvg } from '../core/qr.js';
import { SETUP_SQL } from '../config/setup-sql.js';
import * as connect from '../services/connect.js';
import * as device from '../repositories/device.js';
import * as backup from '../services/backup.js';
import { syncNow, getStatus } from '../services/sync.js';
import { senderStatus } from '../services/notify.js';
import { shell } from './shell.js';
import { staffTabs, staffRight, wireSignOut } from './staff.js';

export function pair(payload) {
  try { const p = decodeJson(payload); sessionStorage.setItem('ll_pair', JSON.stringify({ url: p.u, key: p.k })); toast('Connection details filled in. Enter your username and PIN.'); }
  catch { toast('This pairing link is not valid.', true); }
  location.replace('#/admin/setup');
}

export async function setup() {
  const conn = await device.getConnection();
  const draft = JSON.parse(sessionStorage.getItem('ll_pair') || 'null');
  const signedIn = current();
  const st = getStatus();
  const on = !!conn?.enabled;
  shell(`${signedIn ? staffTabs('setup') : ''}
    <div class="grid2">
      <section class="card">
        <h2>Sharing</h2>
        ${on
          ? `<div class="notice ok">Shared: this device syncs with <b>${esc(conn.url.replace(/^https?:\/\//, ''))}</b>.${st.queued ? ` ${st.queued} change(s) waiting to upload.` : ''}${st.message ? `<br>${esc(st.message)}` : ''}</div>
             <div class="row"><button class="secondary" id="sync">Sync now</button><button class="ghost sm" id="off">Stop sharing on this device</button></div>`
          : `<div class="notice warn">This device only. Customers, visits and points are stored on this device. If it's lost or reset, they're gone unless you have a backup.</div>`}
        <form id="conn" style="margin-top:12px">
          <div class="field"><label>Supabase Project URL</label><input name="url" placeholder="https://xxxx.supabase.co" value="${esc(draft?.url || conn?.url || '')}" autocomplete="off"></div>
          <div class="field"><label>anon public key</label><input name="key" placeholder="eyJhbGciOi…" value="${esc(draft?.key || conn?.key || '')}" autocomplete="off"><div class="small muted">Supabase → Project Settings → API. Never paste the service_role key here.</div></div>
          <div class="field"><label>Your username</label><input name="username" autocapitalize="none" value="${esc(signedIn?.username || '')}"></div>
          <div class="field"><label>Your PIN</label><input name="pin" type="password" inputmode="numeric" autocomplete="current-password"></div>
          <div class="row"><button type="button" class="secondary" id="test">Test connection</button><button type="submit">${on ? 'Reconnect' : 'Connect'}</button></div>
          <div id="conn-result" aria-live="polite"></div>
        </form>
      </section>
      <section class="card">
        ${on ? `<h2>Add another staff phone</h2><p class="small muted">Scan this with the new phone's camera. It fills in the connection; then that person signs in with their own username and PIN.</p><div class="qr-box">${qrSvg(connect.pairingLink(conn))}</div><button class="ghost sm" id="copy-pair">Copy pairing link</button>` : ''}
        <h2 ${on ? 'style="margin-top:18px"' : ''}>1 · Create the database (once)</h2>
        <ol class="small steps"><li>Create a free project at <b>supabase.com</b>.</li><li>Open <b>SQL Editor</b>, paste the setup SQL, click <b>Run</b>. It's safe to run again.</li><li>Copy the Project URL and anon key from <b>Project Settings → API</b> into this form.</li></ol>
        <div class="row"><button class="secondary sm" id="copy-sql">Copy setup SQL</button><button class="ghost sm" id="show-sql">Show</button></div>
        <pre class="sql hidden" id="sql">${esc(SETUP_SQL)}</pre>
        <h2 style="margin-top:18px">2 · Notifications sender (once)</h2>
        <ol class="small steps"><li>In Supabase: <b>Edge Functions → Deploy a new function → Via editor</b>, name it <code>ll-push</code>.</li><li>Replace the code with the sender code (button below) and <b>Deploy</b>.</li><li>Open the function's <b>Details</b> and turn <b>off</b> "Verify JWT" (the function checks your staff sign-in itself).</li></ol>
        <div class="row"><button class="secondary sm" id="copy-fn">Copy sender code</button>${on && signedIn?.role === 'admin' ? '<button class="ghost sm" id="test-fn">Test sender</button>' : ''}</div>
        <div id="fn-result"></div>
      </section>
    </div>`, { title: 'Sharing setup', staff: true, wide: true, right: signedIn ? staffRight() : '<a class="ghost sm btn" href="#/admin">Back</a>' });
  wireSignOut();

  const copy = async (text, what) => { try { await navigator.clipboard.writeText(text); toast(`${what} copied`); } catch { download(what === 'Setup SQL' ? 'll-setup.sql' : 'll-push-index.ts', text, 'text/plain'); } };
  $('#copy-sql').onclick = () => copy(SETUP_SQL, 'Setup SQL');
  $('#show-sql').onclick = () => $('#sql').classList.toggle('hidden');
  $('#copy-fn').onclick = async () => {
    try { copy(await (await fetch('supabase/functions/ll-push/index.ts')).text(), 'Sender code'); }
    catch { toast('Could not load the sender code. Check the internet connection.', true); }
  };
  $('#test-fn')?.addEventListener('click', async () => {
    const r = await senderStatus();
    $('#fn-result').innerHTML = r.ok ? `<div class="notice ok small">Sender works. ${r.data.subscribers} phone(s) subscribed.</div>` : `<div class="notice err small">${esc(r.error.message)}</div>`;
  });
  $('#copy-pair')?.addEventListener('click', () => copy(connect.pairingLink(conn), 'Pairing link'));
  $('#sync')?.addEventListener('click', async () => { const s = await syncNow(); toast(s.mode === 'shared' ? 'Synced' : s.message || 'Not synced', s.mode !== 'shared'); setup(); });
  $('#off')?.addEventListener('click', async () => {
    if (!confirm('Stop sharing on this device? Its data stays here; other devices are not affected.')) return;
    await connect.disconnect(); toast('Sharing stopped on this device'); setup();
  });

  const form = $('#conn');
  const say = (html) => { $('#conn-result').innerHTML = html; };
  const readConn = () => { try { return connect.cleanConnection(Object.fromEntries(new FormData(form))); } catch (e) { highlight(form.querySelector(`[name=${e.field}]`)); throw e; } };

  $('#test').onclick = async () => {
    let c; try { c = readConn(); } catch (e) { return toast(e.message, true); }
    say('<p class="small muted">Testing…</p>');
    const r = await connect.inspect(c);
    say(r.ok
      ? `<div class="notice ok small">Connected. ${r.empty ? 'The shared database is empty: connecting will upload this cafe to it.' : `The shared database already has a cafe (${Number(r.remoteRows) || 0} records).`}</div>`
      : `<div class="notice err small"><b>${esc({ unreachable: "Can't reach it", wrong_key: 'Wrong key', missing_function: 'Setup SQL not run', missing_table: 'Setup SQL not run', wrong_url: 'Wrong URL' }[r.error.type] || 'Problem')}:</b> ${esc(r.error.message)}</div>`);
    if (!r.ok && ['missing_function', 'missing_table'].includes(r.error.type)) highlight('#copy-sql');
  };

  onSubmit(form, async (d) => {
    const c = readConn();
    if (!d.username) throw Object.assign(new Error('Enter your username.'), { field: 'username' });
    if (!d.pin) throw Object.assign(new Error('Enter your PIN.'), { field: 'pin' });
    const r = await connect.inspect(c);
    if (!r.ok) { say(`<div class="notice err small">${esc(r.error.message)}</div>`); return; }
    if (r.empty) {
      if (!signedIn || signedIn.role !== 'admin') throw new Error('Set up your cafe on this device first (or sign in as its admin), then connect.');
      if (!confirm('Start the shared database with this device\'s cafe? Everything on this device will be uploaded.')) return;
      const f = await connect.found(c, d.username, d.pin);
      if (!f.ok) throw new Error(f.error.message);
    } else {
      if (r.localRows > 0) {
        if (!confirm(`This device has ${Number(r.localRows) || 0} record(s) of its own. Joining REPLACES them with the shared cafe's data.\n\nA backup of this device's data will download first. Continue?`)) return;
        if (signedIn?.role === 'admin') { const b = await backup.makeBackup(); download(b.name.replace('backup', 'before-joining'), b.json); }
        else throw new Error('Sign in as this device\'s admin first so its data can be backed up before joining.');
      }
      const j = await connect.join(c, d.username, d.pin);
      if (!j.ok) throw new Error(j.error.message);
    }
    sessionStorage.removeItem('ll_pair');
    toast('Sharing is on');
    go('#/admin');
  });
}
