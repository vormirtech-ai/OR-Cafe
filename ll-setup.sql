-- ll-setup.sql: shared database for the OR coffee loyalty app.
-- Paste into Supabase → SQL Editor → Run. Safe to run again: it changes nothing and loses nothing.
--
-- Security model: the table is LOCKED. The public "anon" key (which is printed inside the
-- sign-up QR) can only call these functions:
--   ll_status, ll_signup, ll_card, ll_subscribe, ll_unsubscribe  - no sign-in (customers)
--   ll_login, ll_found                                          - signing in / first setup
--   ll_push, ll_pull                                            - need a staff sign-in token
-- Nobody can read customers' names or mobile numbers with the anon key alone.

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

-- ---------- one table for every kind of record ----------
create table if not exists ll_sync (
  kind       text        not null,
  ref        text        not null,
  payload    jsonb       not null default '{}'::jsonb,
  deleted    boolean     not null default false,
  updated_at timestamptz not null default now(),
  primary key (kind, ref)
);
create index if not exists ll_sync_changed_idx on ll_sync (updated_at, kind, ref);
create index if not exists ll_sync_mobile_idx on ll_sync ((payload->>'mobile')) where kind in ('visits', 'ledger', 'unlocks');

-- The server stamps the time; a device with a wrong clock can't skip or hide work.
-- clock_timestamp(), not now(): rows in one long transaction still get increasing times.
create or replace function ll_touch() returns trigger language plpgsql as $$
begin
  new.updated_at = clock_timestamp();
  return new;
end;
$$;
drop trigger if exists ll_sync_touch on ll_sync;
create trigger ll_sync_touch before insert or update on ll_sync
  for each row execute function ll_touch();

-- ---------- private tables (never synced to devices) ----------
create table if not exists ll_sessions (
  token_hash text primary key,
  username   text not null,
  role       text not null,
  expires_at timestamptz not null
);
create table if not exists ll_login_failures (
  username text not null,
  at       timestamptz not null default now()
);
create index if not exists ll_login_failures_idx on ll_login_failures (username, at);
create table if not exists ll_push_subs (
  endpoint   text primary key,
  card_id    text not null,
  sub        jsonb not null,
  created_at timestamptz not null default now()
);
create table if not exists ll_secrets (
  key   text primary key,
  value text not null
);

-- Opens the 24-hour first-setup window (see ll_found). Only while no staff exist.
insert into ll_secrets (key, value) values ('opened_at', now()::text)
on conflict (key) do update set value = excluded.value
  where not exists (select 1 from ll_sync where kind = 'staff' and not deleted);

alter table ll_sync           enable row level security;
alter table ll_sessions       enable row level security;
alter table ll_login_failures enable row level security;
alter table ll_push_subs      enable row level security;
alter table ll_secrets        enable row level security;
-- No policies on purpose: RLS with no policy means the anon key sees nothing.
drop policy if exists "app access" on ll_sync;
revoke all on ll_sync, ll_sessions, ll_login_failures, ll_push_subs, ll_secrets from anon;

-- ---------- helpers ----------
-- The role comes from the CURRENT staff record, not the session: disabling someone or changing
-- their role takes effect at once on every device, not when their 30-day session ends.
create or replace function ll_role(p_token text) returns text
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare r text;
begin
  select st.payload->>'role' into r
    from ll_sessions se
    join ll_sync st on st.kind = 'staff' and st.ref = se.username and not st.deleted
   where se.token_hash = encode(digest(coalesce(p_token, ''), 'sha256'), 'hex')
     and se.expires_at > now()
     and coalesce((st.payload->>'active')::boolean, true);
  if r is null then raise exception 'll_auth'; end if;
  return r;
end;
$$;

-- ---------- public: status ----------
create or replace function ll_status() returns jsonb
language sql security definer set search_path = public, extensions, pg_temp as $$
  select jsonb_build_object(
    'version', 1,
    'rows',  (select count(*) from ll_sync where not deleted and kind <> 'audit'),
    'staff', (select count(*) from ll_sync where kind = 'staff' and not deleted));
$$;

-- ---------- sign in ----------
-- Returns an error object instead of raising, so the failed-attempt row is kept (rate limit).
create or replace function ll_login(p_username text, p_pin text) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare
  u text := lower(btrim(coalesce(p_username, '')));
  s jsonb;
  tok text;
begin
  if (select count(*) from ll_login_failures where username = u and at > now() - interval '15 minutes') >= 10 then
    return jsonb_build_object('error', 'locked');
  end if;
  select payload into s from ll_sync where kind = 'staff' and ref = u and not deleted;
  if s is null
     or coalesce((s->>'active')::boolean, true) = false
     or s->>'pinHash' is null
     or s->>'pinHash' <> encode(digest((s->>'salt') || ':' || coalesce(p_pin, ''), 'sha256'), 'hex') then
    insert into ll_login_failures (username) values (u);
    return jsonb_build_object('error', 'bad_login');
  end if;
  delete from ll_login_failures where username = u;
  delete from ll_sessions where expires_at < now();
  tok := encode(gen_random_bytes(24), 'hex');
  insert into ll_sessions values (encode(digest(tok, 'sha256'), 'hex'), u, s->>'role', now() + interval '30 days');
  return jsonb_build_object('token', tok, 'username', u, 'name', s->>'name', 'role', s->>'role',
                            'expires_at', now() + interval '30 days');
end;
$$;

-- ---------- first setup: only while the database has no staff ----------
create or replace function ll_found(p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
begin
  perform pg_advisory_xact_lock(hashtext('ll_found'));
  if exists (select 1 from ll_sync where kind = 'staff' and not deleted) then
    return jsonb_build_object('error', 'already_founded');
  end if;
  -- Whoever connects first becomes admin, so that window is kept short: 24 hours after the SQL was
  -- (re-)run. Running the SQL again re-opens it, but only while the database has no staff.
  if (select value::timestamptz from ll_secrets where key = 'opened_at') < now() - interval '24 hours' then
    return jsonb_build_object('error', 'setup_window_closed');
  end if;
  if not exists (select 1 from jsonb_array_elements(p_rows) e
                  where e->>'kind' = 'staff' and e->'payload'->>'role' = 'admin' and e->'payload'->>'pinHash' is not null) then
    return jsonb_build_object('error', 'need_admin');
  end if;
  insert into ll_sync (kind, ref, payload)
  select e->>'kind', e->>'ref', e->'payload'
    from jsonb_array_elements(p_rows) e
   where e->>'kind' in ('staff', 'settings') and e->>'ref' is not null
  on conflict (kind, ref) do update set payload = excluded.payload, deleted = false;
  return jsonb_build_object('ok', true);
end;
$$;

-- ---------- staff devices: push and pull ----------
create or replace function ll_push(p_token text, p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare
  r text := ll_role(p_token);
  n int;
begin
  if exists (select 1 from jsonb_array_elements(p_rows) e
              where e->>'kind' not in ('customers','visits','ledger','badges','unlocks','tables','settings','staff','signups','audit','offers')
                 or (r <> 'admin' and e->>'kind' not in ('customers','visits','ledger','unlocks','signups','audit'))
                 -- points are whole numbers; anything else is refused before it can reach a balance
                 or (e->>'kind' = 'ledger' and coalesce(e->'payload'->>'delta', '') !~ '^-?[0-9]{1,9}$')
                 or (e->>'kind' = 'visits' and coalesce(e->'payload'->>'points', '') !~ '^-?[0-9]{1,9}$')) then
    raise exception 'll_forbidden';
  end if;
  -- Staff (not admin): no deleting, no editing history, and only visit (+) / redeem (−) entries.
  if r <> 'admin' and exists (
       select 1 from jsonb_array_elements(p_rows) e
        where coalesce((e->>'deleted')::boolean, false)
           or (e->>'kind' = 'ledger' and not (
                 (e->'payload'->>'kind' = 'visit'  and (e->'payload'->>'delta')::int > 0) or
                 (e->'payload'->>'kind' = 'redeem' and (e->'payload'->>'delta')::int < 0)))
           or (e->>'kind' in ('ledger', 'visits', 'audit') and exists (
                 select 1 from ll_sync s where s.kind = e->>'kind' and s.ref = e->>'ref' and s.payload is distinct from e->'payload'))) then
    raise exception 'll_forbidden';
  end if;
  -- A changed PIN ends every existing sign-in of that person (other phones must sign in again).
  delete from ll_sessions where username in (
    select e->>'ref' from jsonb_array_elements(p_rows) e
      join ll_sync s on s.kind = 'staff' and s.ref = e->>'ref'
     where e->>'kind' = 'staff' and e->'payload' ? 'pinHash' and e->'payload'->>'pinHash' is distinct from s.payload->>'pinHash');
  insert into ll_sync (kind, ref, payload, deleted)
  select e->>'kind', e->>'ref', coalesce(e->'payload', '{}'::jsonb), coalesce((e->>'deleted')::boolean, false)
    from jsonb_array_elements(p_rows) e
   where e->>'ref' is not null
  on conflict (kind, ref) do update
    set payload = case
          -- Devices never receive PIN hashes, so an edit that arrives without one keeps the stored hash.
          when ll_sync.kind = 'staff' and not (excluded.payload ? 'pinHash')
            then excluded.payload || jsonb_build_object('salt', ll_sync.payload->'salt', 'pinHash', ll_sync.payload->'pinHash')
          else excluded.payload end,
        deleted = excluded.deleted;
  get diagnostics n = row_count;
  return jsonb_build_object('ok', true, 'count', n);
end;
$$;

-- Keyset paging on (updated_at, kind, ref): rows sharing a timestamp are never split or skipped.
create or replace function ll_pull(p_token text, p_ts timestamptz, p_kind text, p_ref text, p_limit int) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
begin
  perform ll_role(p_token);
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'kind', x.kind, 'ref', x.ref, 'deleted', x.deleted, 'updated_at', x.updated_at,
             'payload', case when x.kind = 'staff' then x.payload - 'salt' - 'pinHash' else x.payload end)
           order by x.updated_at, x.kind, x.ref)
      from (select * from ll_sync
             where (updated_at, kind, ref) > (coalesce(p_ts, '-infinity'::timestamptz), coalesce(p_kind, ''), coalesce(p_ref, ''))
             order by updated_at, kind, ref
             limit least(greatest(coalesce(p_limit, 500), 1), 1000)) x), '[]'::jsonb);
end;
$$;

-- ---------- customers' phones (no sign-in) ----------
-- A sign-up is a REQUEST: it becomes a customer only when staff scan the card at the counter.
create or replace function ll_signup(p_card jsonb, p_token text) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare
  id text := coalesce(p_card->>'i', '');
  nm text := btrim(coalesce(p_card->>'n', ''));
  mb text := regexp_replace(coalesce(p_card->>'m', ''), '[^0-9+]', '', 'g');
begin
  if id !~ '^[0-9a-f]{16,64}$' or length(nm) not between 2 and 60
     or length(regexp_replace(mb, '[^0-9]', '', 'g')) not between 8 and 15 then
    return jsonb_build_object('error', 'invalid');
  end if;
  if coalesce((select payload->>'signup_token' from ll_sync where kind = 'settings' and ref = 'main'), '') <> coalesce(p_token, '') then
    return jsonb_build_object('error', 'old_qr');
  end if;
  if (select count(*) from ll_sync where kind = 'signups' and updated_at > now() - interval '1 minute') >= 30 then
    return jsonb_build_object('error', 'busy');
  end if;
  -- Ceiling on sign-ups still waiting for their first visit, so a script can't fill the free database.
  if (select count(*) from ll_sync where kind = 'signups' and not coalesce((payload->>'accepted')::boolean, false)) >= 5000 then
    return jsonb_build_object('error', 'busy');
  end if;
  insert into ll_sync (kind, ref, payload)
  values ('signups', id, jsonb_build_object('id', id, 'i', id, 'n', nm, 'm', mb, 'c', now(),
                                            'o', coalesce(p_card->>'o', 'false') in ('true', '1'), 'accepted', false))
  on conflict (kind, ref) do nothing;
  return jsonb_build_object('ok', true);
end;
$$;

-- Offers/posters customers can see right now: active, not past their end date, newest first.
-- Only the list goes in ll_card (small); each poster image is fetched once by ll_offer_image and
-- cached on the phone, keyed by "v" (changes when the offer is edited).
create or replace function ll_offers_now() returns jsonb
language sql security definer set search_path = public, extensions, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', o.ref, 'title', o.payload->>'title', 'text', o.payload->>'text', 'until', o.payload->>'until',
           'img', (o.payload->>'image') is not null, 'v', floor(extract(epoch from o.updated_at))::bigint)
         order by o.updated_at desc), '[]'::jsonb)
    from (select ref, payload, updated_at from ll_sync
           where kind = 'offers' and not deleted and coalesce((payload->>'active')::boolean, true)
             -- end date compared as 'YYYY-MM-DD' text: a malformed date can never raise an error and break every card
             and case when payload->>'until' ~ '^\d{4}-\d{2}-\d{2}$'
                      then payload->>'until' >= to_char(now() at time zone 'Asia/Kolkata', 'YYYY-MM-DD')
                      else true end
           order by updated_at desc limit 6) o;
$$;

create or replace function ll_offer_image(p_id text) returns jsonb
language sql security definer set search_path = public, extensions, pg_temp as $$
  select coalesce(
    (select jsonb_build_object('image', payload->>'image') from ll_sync
      where kind = 'offers' and ref = p_id and not deleted and coalesce((payload->>'active')::boolean, true)),
    jsonb_build_object('error', 'invalid'));
$$;

-- A card id is 32 random hex characters; knowing it is what lets a phone read that one card.
create or replace function ll_card(p_card_id text) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare
  c jsonb; s jsonb; pub jsonb; mb text; pts bigint; vis bigint; badges jsonb;
begin
  if coalesce(p_card_id, '') !~ '^[0-9a-f]{16,64}$' then return jsonb_build_object('error', 'invalid'); end if;
  select payload into s from ll_sync where kind = 'settings' and ref = 'main';
  pub := jsonb_build_object('n', s->>'cafe_name', 'pv', (s->>'points_per_visit')::int, 'rt', (s->>'reward_threshold')::int,
                            'rn', s->>'reward_name', 'ig', s->>'instagram_url', 'of', s->>'current_offer');
  select payload into c from ll_sync where kind = 'customers' and not deleted and payload->'ids' ? p_card_id limit 1;
  if c is null then
    return jsonb_build_object('status', case when exists (select 1 from ll_sync where kind = 'signups' and ref = p_card_id) then 'pending' else 'unknown' end,
                              's', pub, 'offers', ll_offers_now(), 'vapid', (select value from ll_secrets where key = 'vapid_public'));
  end if;
  mb := c->>'mobile';
  select coalesce(sum((payload->>'delta')::bigint), 0) into pts from ll_sync
   where kind = 'ledger' and not deleted and payload->>'mobile' = mb;
  select count(*) into vis from ll_sync
   where kind = 'visits' and not deleted and payload->>'mobile' = mb and not coalesce((payload->>'voided')::boolean, false);
  select coalesce(jsonb_agg(jsonb_build_array(b.payload->>'icon', b.payload->>'name') order by u.payload->>'at'), '[]'::jsonb) into badges
    from ll_sync u join ll_sync b on b.kind = 'badges' and b.ref = u.payload->>'badgeId'
   where u.kind = 'unlocks' and not u.deleted and u.payload->>'mobile' = mb;
  return jsonb_build_object('status', case when c->>'status' = 'blocked' then 'blocked' else 'active' end,
                            'n', c->>'name', 'p', pts, 'v', vis, 'b', badges, 'at', now(), 's', pub,
                            'offers', ll_offers_now(), 'vapid', (select value from ll_secrets where key = 'vapid_public'));
end;
$$;

create or replace function ll_subscribe(p_card_id text, p_sub jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
begin
  if coalesce(p_card_id, '') !~ '^[0-9a-f]{16,64}$' or coalesce(p_sub->>'endpoint', '') !~ '^https://'
     or p_sub->'keys'->>'p256dh' is null or p_sub->'keys'->>'auth' is null or length(p_sub::text) > 2000 then
    return jsonb_build_object('error', 'invalid');
  end if;
  if (select count(*) from ll_push_subs) >= 50000 then return jsonb_build_object('error', 'busy'); end if;
  insert into ll_push_subs (endpoint, card_id, sub) values (p_sub->>'endpoint', p_card_id, p_sub)
  on conflict (endpoint) do update set card_id = excluded.card_id, sub = excluded.sub;
  -- At most 5 phones/browsers per card: the oldest is dropped.
  delete from ll_push_subs where endpoint in (
    select endpoint from ll_push_subs where card_id = p_card_id order by created_at desc offset 5);
  return jsonb_build_object('ok', true);
end;
$$;

create or replace function ll_unsubscribe(p_endpoint text) returns jsonb
language sql security definer set search_path = public, extensions, pg_temp as $$
  delete from ll_push_subs where endpoint = p_endpoint;
  select jsonb_build_object('ok', true);
$$;

-- ---------- access ----------
revoke all on function ll_role(text) from public, anon;
revoke all on function ll_offers_now() from public, anon;
grant usage on schema public to anon;
-- The notification sender (Edge Function) reads these with the service_role key. Granted explicitly so
-- it works even when the project was created with "Grant API access to new tables" turned off.
grant usage on schema public to service_role;
grant select on ll_sync, ll_sessions to service_role;
grant select, insert on ll_secrets to service_role;
grant select, delete on ll_push_subs to service_role;
grant execute on function ll_status(), ll_login(text, text), ll_found(jsonb), ll_push(text, jsonb),
  ll_pull(text, timestamptz, text, text, int), ll_signup(jsonb, text), ll_card(text),
  ll_subscribe(text, jsonb), ll_unsubscribe(text), ll_offer_image(text) to anon;

-- PostgREST caches the schema; without this the app is told the functions don't exist.
notify pgrst, 'reload schema';
