// tests/sql/pg.mjs: a real PostgreSQL (PGlite, Postgres compiled to WebAssembly) with the roles
// Supabase has, so ll-setup.sql is tested exactly as it will run there.

import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

export const SETUP_SQL_PATH = path.join(import.meta.dirname, '..', '..', 'll-setup.sql');

export async function freshDb() {
  const pg = new PGlite({ extensions: { pgcrypto } });
  await pg.exec(`
    do $$ begin
      if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
      if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
    end $$;`);
  await runSetup(pg);
  return pg;
}

export async function runSetup(pg) {
  await pg.exec(await readFile(SETUP_SQL_PATH, 'utf8'));
}

// Calls a function the way PostgREST does for the anon key: as role anon, named arguments.
export async function asAnon(pg, fn, args = {}, types = {}) {
  const names = Object.keys(args);
  const params = names.map((n) => (types[n] === 'jsonb' ? JSON.stringify(args[n]) : args[n]));
  const call = `select ${fn}(${names.map((n, i) => `${n} => $${i + 1}${types[n] ? '::' + types[n] : ''}`).join(', ')}) as r`;
  await pg.exec('set role anon');
  try { return (await pg.query(call, params)).rows[0].r; }
  finally { await pg.exec('reset role'); }
}

export const SIGNATURES = {
  ll_status: {},
  ll_login: { p_username: 'text', p_pin: 'text' },
  ll_found: { p_rows: 'jsonb' },
  ll_push: { p_token: 'text', p_rows: 'jsonb' },
  ll_pull: { p_token: 'text', p_ts: 'timestamptz', p_kind: 'text', p_ref: 'text', p_limit: 'int' },
  ll_signup: { p_card: 'jsonb', p_token: 'text' },
  ll_card: { p_card_id: 'text' },
  ll_subscribe: { p_card_id: 'text', p_sub: 'jsonb' },
  ll_unsubscribe: { p_endpoint: 'text' },
  ll_offer_image: { p_id: 'text' },
};
