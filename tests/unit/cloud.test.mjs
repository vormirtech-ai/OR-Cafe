import assert from 'node:assert/strict';
import { rpc, callFunction } from '../../services/cloud.js';

const conn = { url: 'https://x.supabase.co', key: 'k'.repeat(40) };
function answer(status, body) {
  globalThis.fetch = async () => ({ ok: status >= 200 && status < 300, status, json: async () => body });
}

export const tests = {
  async 'sender: an expired staff sign-in says "sign in again", not "change Supabase settings"'() {
    answer(401, { error: 'auth' });
    const r = await callFunction(conn, 'll-push', {});
    assert.equal(r.error.type, 'auth');
    assert.match(r.error.message, /sign in again/i);
    assert.doesNotMatch(r.error.message, /Verify JWT/);
  },
  async 'sender: Supabase refusing the key itself points to the anon key'() {
    answer(401, { code: 'UNAUTHORIZED_INVALID_JWT_FORMAT', message: 'Invalid JWT' });
    const r = await callFunction(conn, 'll-push', {});
    assert.equal(r.error.type, 'wrong_key');
    assert.match(r.error.message, /anon/);
  },
  async 'sender: non-admin, not deployed, success'() {
    answer(403, { error: 'forbidden' });
    assert.equal((await callFunction(conn, 'll-push', {})).error.type, 'forbidden');
    answer(404, { message: 'Function not found' });
    assert.equal((await callFunction(conn, 'll-push', {})).error.type, 'missing_function');
    answer(200, { ok: true, sent: 3 });
    assert.deepEqual((await callFunction(conn, 'll-push', {})).data, { ok: true, sent: 3 });
  },
  async 'database calls name the failure: wrong key, SQL not run, signed out, unreachable'() {
    answer(401, { message: 'Invalid API key' });
    assert.equal((await rpc(conn, 'll_status')).error.type, 'wrong_key');
    answer(404, { code: 'PGRST202', message: 'Could not find the function' });
    assert.equal((await rpc(conn, 'll_status')).error.type, 'missing_function');
    answer(400, { code: 'P0001', message: 'll_auth' });
    assert.equal((await rpc(conn, 'll_pull')).error.type, 'auth');
    globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
    assert.equal((await rpc(conn, 'll_status')).error.type, 'unreachable');
    assert.equal((await rpc(null, 'll_status')).error.type, 'not_configured');
  },
};
