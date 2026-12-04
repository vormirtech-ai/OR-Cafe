// ---------- ll-push handler (appended after webpush.js by tools/build-function.mjs) ----------
// Sends one message to every customer who allowed notifications. Called from the admin panel
// with the admin's sign-in token; checks it against ll_sessions before doing anything.
// Uses the service role key that Supabase gives every Edge Function (never leaves Supabase).

const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
const CONTACT = Deno.env.get('PUSH_CONTACT') || 'mailto:owner@example.com';
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

async function rest(path, init = {}) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...init,
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
  });
  if (!res.ok) throw new Error(`database ${res.status}: ${await res.text()}`);
  // Supabase answers inserts and deletes with an EMPTY body (201/204), so never assume JSON.
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

async function sha256Hex(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function vapidKeys() {
  const rows = await rest('ll_secrets?select=key,value&key=in.(vapid_public,vapid_private)');
  const get = (k) => rows.find((r) => r.key === k)?.value;
  if (get('vapid_public') && get('vapid_private')) return { publicKey: get('vapid_public'), privateJwk: get('vapid_private') };
  const keys = await generateVapidKeys();
  await rest('ll_secrets', {
    method: 'POST',
    headers: { Prefer: 'resolution=ignore-duplicates' },
    body: JSON.stringify([{ key: 'vapid_public', value: keys.publicKey }, { key: 'vapid_private', value: keys.privateJwk }]),
  });
  return vapidKeys(); // read back: if two calls raced, both use the stored pair
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
  try {
    const { action, token, title, body } = await req.json();
    const sessions = await rest(`ll_sessions?select=username&token_hash=eq.${await sha256Hex(String(token || ''))}&expires_at=gt.${new Date().toISOString()}`);
    if (!sessions.length) return json({ error: 'auth' }, 401);
    // The CURRENT staff record decides (disabled or demoted people lose access at once).
    const staff = await rest(`ll_sync?select=payload&kind=eq.staff&ref=eq.${encodeURIComponent(sessions[0].username)}&deleted=is.false`);
    const me = staff[0]?.payload;
    if (!me || me.active === false) return json({ error: 'auth' }, 401);
    if (me.role !== 'admin') return json({ error: 'forbidden' }, 403);

    const vapid = await vapidKeys();
    const subs = await rest('ll_push_subs?select=endpoint,card_id,sub');
    if (action === 'status') return json({ ok: true, subscribers: subs.length, publicKey: vapid.publicKey });
    if (action !== 'send') return json({ error: 'unknown action' }, 400);

    // First names for {{customer_name}}: from customers (accepted) or sign-ups (not yet visited).
    const people = await rest('ll_sync?select=kind,payload&kind=in.(customers,signups)&deleted=is.false');
    const nameByCard = new Map();
    for (const p of people) {
      if (p.kind === 'signups') nameByCard.set(p.payload.i, p.payload.n);
    }
    for (const p of people) {
      if (p.kind === 'customers') for (const id of p.payload.ids || []) nameByCard.set(id, p.payload.name);
    }

    let sent = 0, failed = 0, removed = 0;
    const queue = [...subs];
    async function worker() {
      for (let s = queue.shift(); s; s = queue.shift()) {
        const first = String(nameByCard.get(s.card_id) || 'there').split(' ')[0];
        const text = JSON.stringify({
          title: String(title || 'OR coffee').slice(0, 60),
          body: String(body || '').replace(/\{\{\s*customer_name\s*\}\}/g, first).slice(0, 300),
          url: '#/card',
        });
        try {
          const r = await sendWebPush(s.sub, text, vapid, CONTACT);
          if (r.ok) sent++;
          else {
            failed++;
            if (r.gone) { await rest(`ll_push_subs?endpoint=eq.${encodeURIComponent(s.endpoint)}`, { method: 'DELETE' }); removed++; }
          }
        } catch { failed++; }
      }
    }
    await Promise.all(Array.from({ length: 8 }, worker));
    return json({ ok: true, sent, failed, removed, subscribers: subs.length });
  } catch (e) {
    return json({ error: 'server', message: String(e?.message || e) }, 500);
  }
});
