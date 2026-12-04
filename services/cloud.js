// services/cloud.js: the only module that talks to the shared database (Supabase PostgREST RPC).
// Invariant: never throws. Every call has a timeout and returns { ok:true, data } or
// { ok:false, error:{ type, message } } with a message a person can act on.

import { SYNC } from '../config/defaults.js';

const APP_ERRORS = {
  bad_login: 'Wrong username or PIN.',
  locked: 'Too many wrong PINs for this username. Wait 15 minutes and try again.',
  already_founded: 'This shared database already has a cafe in it.',
  need_admin: 'An admin account is needed to start a shared database.',
  invalid: 'Some details were not valid. Check the name and mobile number.',
  old_qr: 'This table QR code is no longer active. Please ask staff for help.',
  busy: 'Lots of sign-ups right now. Please try again in a minute.',
  setup_window_closed: 'For safety, a new shared database must be started within 24 hours of running the setup SQL. Run ll-setup.sql again in Supabase, then connect.',
};

const fail = (type, message) => ({ ok: false, error: { type, message } });

export async function rpc(conn, fn, args = {}, { timeoutMs = SYNC.requestTimeoutMs } = {}) {
  if (!conn?.url || !conn?.key) return fail('not_configured', 'Not connected to a shared database.');
  const url = String(conn.url).trim().replace(/\/+$/, '') + '/rest/v1/rpc/' + fn;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { apikey: conn.key, Authorization: `Bearer ${conn.key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(args),
      signal: ctrl.signal,
    });
  } catch {
    return fail('unreachable', ctrl.signal.aborted
      ? 'The shared database did not answer in time. Check the internet connection.'
      : 'Could not reach the shared database. Check the internet connection and the Project URL.');
  } finally { clearTimeout(timer); }

  let body = null;
  try { body = await res.json(); } catch {}
  if (res.ok) {
    if (body && typeof body === 'object' && !Array.isArray(body) && typeof body.error === 'string')
      return fail(body.error, APP_ERRORS[body.error] || body.error);
    return { ok: true, data: body };
  }
  return fail(...classify(res.status, body, fn));
}

// Calls the push-sender Edge Function (supabase/functions/ll-push). Same never-throw contract.
export async function callFunction(conn, name, payload, { timeoutMs = 60000 } = {}) {
  if (!conn?.url || !conn?.key) return fail('not_configured', 'Not connected to a shared database.');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(String(conn.url).replace(/\/+$/, '') + '/functions/v1/' + name, {
      method: 'POST',
      headers: { apikey: conn.key, Authorization: `Bearer ${conn.key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    });
  } catch {
    return fail('unreachable', 'Could not reach the notification sender. Check the internet connection.');
  } finally { clearTimeout(timer); }
  let body = null;
  try { body = await res.json(); } catch {}
  if (res.ok && !body?.error) return { ok: true, data: body };
  // Our function's own answers first: a 401 {"error":"auth"} means the STAFF sign-in expired,
  // not that Supabase refused the key, and must say so.
  if (body?.error === 'auth') return fail('auth', 'Your sign-in has expired. Sign out, sign in again while online, then try again.');
  if (body?.error === 'forbidden') return fail('forbidden', 'Only an admin can send notifications.');
  if (res.status === 404) return fail('missing_function', `The ${name} function isn't deployed yet. See "Notifications sender" under Sharing.`);
  if (res.status === 401) return fail('wrong_key', `Supabase refused this app's key for ${name}. Use the legacy "anon" key (Project Settings → API Keys → Legacy) under Sharing.`);
  return fail('server', body?.message || body?.error || `The notification sender returned an error (${res.status}).`);
}

function classify(status, body, fn) {
  const code = String(body?.code || '');
  const msg = String(body?.message || body?.msg || body?.error || '');
  if (status === 401 || code === 'PGRST301' || /api key|apikey|jwt/i.test(msg))
    return ['wrong_key', 'The API key was rejected. Copy the "anon public" key from Supabase → Project Settings → API.'];
  if (code === 'PGRST202' || code === '42883' || (status === 404 && /function/i.test(msg)) || /function .* does not exist/i.test(msg))
    return ['missing_function', `The database function ${fn} is missing. Run ll-setup.sql in the Supabase SQL editor (shown below).`];
  if (code === '42P01' || /relation .* does not exist/i.test(msg))
    return ['missing_table', 'The ll_sync table is missing. Run ll-setup.sql in the Supabase SQL editor (shown below).'];
  if (/ll_auth/.test(msg)) return ['auth', 'Signed out of the shared database. Sign in again to keep sharing.'];
  if (/ll_forbidden/.test(msg)) return ['forbidden', 'This account is not allowed to change that.'];
  if (status === 404) return ['wrong_url', 'Nothing answered at that address. Check the Project URL (it looks like https://xxxx.supabase.co).'];
  return ['server', msg ? `The shared database said: ${msg}` : `The shared database returned an error (${status}).`];
}
