// app.js: the CUSTOMER page (index.html). It knows only customer screens: joining, the stamp card,
// restoring a card, and applying an update code. Staff screens live in staff.html / staff-app.js,
// so typing #/admin here just shows the customer home page.

import { addRoute, startRouter } from './core/router.js';
import { errorPanel } from './views/shell.js';
import * as customer from './views/customer.js';

addRoute('', 'public', customer.home);
addRoute('join', 'public', customer.join);
addRoute('card', 'public', customer.card);
addRoute('r', 'public', customer.restoreCard);
addRoute('u', 'public', customer.applyUpdate);

async function boot() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
  // Unknown routes (including any old #/admin link) fall back to the customer home page.
  await startRouter({ guardFn: async () => true, onError: errorPanel });
  window.__booted = true;
}
boot();
