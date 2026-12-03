// tests/browser/mock-postgrest.mjs: a stand-in for Supabase's REST API that runs the REAL ll-setup.sql
// in PGlite. Only what the app uses: POST /rest/v1/rpc/<fn>, the apikey check, CORS, and PostgREST's
// error shapes (404 PGRST202 for an unknown function, 400 with the SQL error message).

import http from 'node:http';
import { freshDb, asAnon, SIGNATURES } from '../sql/pg.mjs';

export const TEST_KEY = 'test-anon-key-0123456789abcdef';

export async function startMock(port) {
  const pg = await freshDb();
  let chain = Promise.resolve();                         // PGlite has one connection: run calls one at a time
  const serial = (fn) => (chain = chain.then(fn, fn));
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'apikey, authorization, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };

  const server = http.createServer(async (req, res) => {
    const send = (status, body) => { res.writeHead(status, { ...cors, 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
    if (req.headers.apikey !== TEST_KEY) return send(401, { message: 'Invalid API key' });
    const m = req.url.match(/^\/rest\/v1\/rpc\/(\w+)$/);
    if (!m) return send(404, { message: 'not found' });
    const fn = m[1];
    // Like PostgREST's schema cache: a function that isn't in the database is a 404 PGRST202.
    const exists = SIGNATURES[fn] && (await serial(() => pg.query('select 1 from pg_proc where proname = $1', [fn]))).rows.length;
    if (!exists) return send(404, { code: 'PGRST202', message: `Could not find the function public.${fn} in the schema cache` });
    let body = '';
    for await (const chunk of req) body += chunk;
    const args = body ? JSON.parse(body) : {};
    try { send(200, await serial(() => asAnon(pg, fn, args, SIGNATURES[fn]))); }
    catch (e) { send(400, { code: e.code || 'P0001', message: e.message }); }
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${port}`, pg, close: async () => { server.close(); await pg.close(); } };
}
