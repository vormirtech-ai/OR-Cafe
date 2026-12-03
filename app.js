// app.js: start-up and routes. Each route names the role it needs; the guard below enforces it,
// and every repository write checks the role again (the screen is not a security boundary).

import { addRoute, startRouter, go } from './core/router.js';
import { current } from './core/session.js';
import * as db from './db/idb.js';
import { startSync } from './services/sync.js';
import { getConnection } from './repositories/device.js';
import { allStaff } from './repositories/staff.js';
import { shell, errorPanel } from './views/shell.js';
import * as customer from './views/customer.js';
import * as staff from './views/staff.js';
import * as admin from './views/admin.js';
import * as setupView from './views/setup.js';
import { toast } from './core/dom.js';

// ---- customer (public) ----
addRoute('', 'public', customer.home);
addRoute('join', 'public', customer.join);
addRoute('card', 'public', customer.card);
addRoute('r', 'public', customer.restoreCard);
addRoute('u', 'public', customer.applyUpdate);
addRoute('pair', 'public', setupView.pair);

// ---- staff / admin ----
const ADMIN_TABS = {
  scan: ['staff', staff.counter],
  customers: ['admin', (id) => (id ? admin.customerDetail(id) : admin.customers())],
  notify: ['admin', admin.notifyTab],
  rules: ['admin', admin.rules],
  badges: ['admin', admin.badges],
  'signup-qr': ['admin', admin.signupQr],
  staff: ['admin', admin.staff],
  backup: ['admin', admin.backupTab],
  audit: ['admin', admin.audit],
  setup: ['setup', setupView.setup],
};
addRoute('admin', 'staff', async (tab = 'scan', id) => {
  const [role, view] = ADMIN_TABS[tab] || ADMIN_TABS.scan;
  if (role === 'admin' && current()?.role !== 'admin') { toast('Only an admin can open that.', true); return go('#/admin'); }
  return view(id);
});

async function hasLocalCafe() { return (await allStaff()).length > 0; }

// Customer phones never sync; the loop starts the first time a staff screen opens.
let syncStarted = false;

async function guard(role, name) {
  if (role === 'public') return true;
  if (!syncStarted) { syncStarted = true; startSync(); }
  const tab = location.hash.split('/')[2] || 'scan';
  // Sharing setup is reachable before anyone exists on this device (to JOIN a shared cafe).
  if (name === 'admin' && tab === 'setup' && (current()?.role === 'admin' || !(await hasLocalCafe()))) return true;
  if (current()) return true;
  if (!(await hasLocalCafe()) && !(await getConnection())?.enabled) return () => staff.welcome();
  return () => staff.login(location.hash);
}

async function boot() {
  try { await db.open(); }
  catch (err) { return errorPanel(new Error(`This browser can't store data here (${err.message}). Open the site in Chrome or Safari, not a private window.`)); }
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
  navigator.storage?.persist?.().catch(() => {});
  await startRouter({ guardFn: guard, onError: errorPanel });
  window.__booted = true;
}
boot();
