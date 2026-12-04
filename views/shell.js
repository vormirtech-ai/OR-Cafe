// views/shell.js: page frame, OR coffee logo, and the always-visible sharing indicator on staff screens.
// The indicator must never let someone believe their data is shared when it's on this device only.

import { esc, $ } from '../core/dom.js';
import { onLeave } from '../core/router.js';
import { onStatus } from '../services/sync.js';
import { fmtTime } from '../core/dom.js';
import { BRAND } from '../config/defaults.js';
import { getConnection } from '../repositories/device.js';

export const appEl = () => document.getElementById('app');

// Uses the logo file from config (BRAND.logo) when set; otherwise draws the OR coffee wordmark.
export const logoHtml = (cls = '') => `<span class="logo ${cls}">${BRAND.logo ? `<img src="${esc(BRAND.logo)}" alt="OR coffee">` : ''}<span class="logo-mark" aria-hidden="true"><b>OR</b><i>coffee</i></span></span>`;

export function shell(inner, { title = 'OR coffee', wide = false, staff = false, right = '' } = {}) {
  document.title = title;
  const el = appEl();
  el.className = 'wrap' + (wide ? ' wide' : '');
  el.innerHTML = `
    <header class="topbar no-print">
      <a class="brand" href="${staff ? '#/admin' : '#/'}">${logoHtml('logo-sm')}<span>${esc(title)}</span></a>
      <div class="row">${staff ? '<a class="sync-pill" id="sync-pill" href="#/admin/setup" title="Sharing status: tap for setup"></a>' : ''}${right}</div>
    </header>${inner}`;
  // A logo file that fails to load falls back to the wordmark (no inline onerror: the CSP forbids it).
  el.querySelectorAll('.logo img').forEach((img) => img.addEventListener('error', () => img.remove()));
  if (staff) {
    onLeave(onStatus(paintPill));
    warnSeparateCafe();
  }
}

// A device holding its own separate cafe is never joined to the shared one silently: say so plainly.
async function warnSeparateCafe() {
  const conn = await getConnection();
  if (!conn?.builtIn || conn.enabled || location.hash.startsWith('#/admin/setup')) return;
  const top = $('.topbar');
  if (!top || $('#separate-cafe')) return;
  top.insertAdjacentHTML('afterend', `<div class="notice warn no-print" id="separate-cafe">This device has its <b>own separate cafe</b> and is not using your shared database, so it shows different customers. <a href="#/admin/setup">Open Sharing → Connect</a> to switch this device to the shared cafe (its own data is backed up first).</div>`);
}

function paintPill(s) {
  const el = $('#sync-pill');
  if (!el) return;
  const q = s.queued ? ` · ${s.queued} waiting` : '';
  const [cls, text] = {
    local: ['amber', 'This device only'],
    shared: ['ok', `Shared · ${s.lastSyncAt ? fmtTime(s.lastSyncAt) : 'now'}${q}`],
    offline: ['amber', `Offline${q}`],
    needs_login: ['amber', `Sign in to share${q}`],
    error: ['err', `Sharing problem${q}`],
    loading: ['', '…'],
  }[s.mode] || ['', '…'];
  el.className = `sync-pill ${cls}`;
  el.textContent = '● ' + text;
  el.title = s.message || (s.mode === 'local' ? 'Data is stored on this device only. Tap to connect a shared database.' : 'Tap for sharing setup');
}

export function errorPanel(err) {
  console.error(err);
  const el = appEl();
  el.className = 'wrap';
  el.innerHTML = `<div class="card"><h2>Something went wrong</h2><p class="muted">${esc(err?.message || 'Please try again.')}</p><button id="reload">Reload</button></div>`;
  document.getElementById('reload').onclick = () => location.reload();
}
