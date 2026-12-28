// api.js against a stand-in fetch: one lost request is not a stopped server.
import test from 'node:test';
import assert from 'node:assert/strict';

const calls = [];
let answer;
globalThis.fetch = async (path, init) => {
  calls.push(`${init.method || 'GET'} ${path}`);
  return answer(path, init);
};
const { api, onConnectionLost, probe } = await import('../ui/js/api.js');
probe.pauseMs = 1;
const lost = [];
onConnectionLost((kind) => lost.push(kind));

const ok = (body) => new Response(JSON.stringify(body), { status: 200 });
const reset = (fn) => { calls.length = 0; lost.length = 0; answer = fn; };

test('a GET that fails once is tried again when Vole still answers', async () => {
  let failed = false;
  reset((path) => {
    if (path === '/api/status' && !failed) { failed = true; throw new TypeError('Load failed'); }
    return ok({ fine: true });
  });
  assert.deepEqual(await api.get('/api/status'), { fine: true });
  assert.deepEqual(calls, ['GET /api/status', 'POST /api/heartbeat', 'GET /api/status']);
  assert.deepEqual(lost, []);
});

test('a POST is never sent twice', async () => {
  reset((path) => {
    if (path === '/api/terminal') throw new TypeError('Load failed');
    return ok({});
  });
  await assert.rejects(api.post('/api/terminal', { action: 'clean' }), (err) => err.status === -1);
  assert.equal(calls.filter((c) => c === 'POST /api/terminal').length, 1);
  assert.deepEqual(lost, []);
});

test('only silence for every try means Vole has stopped; callers share the tries', async () => {
  reset(() => { throw new TypeError('Load failed'); });
  const all = await Promise.allSettled([api.get('/api/status'), api.get('/api/apps')]);
  assert.ok(all.every((r) => r.status === 'rejected' && r.reason.status === 0));
  assert.equal(calls.filter((c) => c === 'POST /api/heartbeat').length, probe.tries);
  assert.deepEqual(new Set(lost), new Set(['stopped']));
});

test('an unreadable or cut answer is an error, never an empty result', async () => {
  reset(() => new Response('{"entries": [', { status: 200 }));
  await assert.rejects(api.get('/api/apps'), (err) => err.status === -1);
  reset(() => ({ ok: true, status: 200, json: async () => { throw new DOMException('gone', 'AbortError'); } }));
  await assert.rejects(api.get('/api/apps'), (err) => err.name === 'AbortError');
});

test('errors: by status, in the body of a late answer, and signed out', async () => {
  reset(() => new Response('{"error":"Scan first."}', { status: 409 }));
  await assert.rejects(api.post('/api/terminal'), (err) => err.status === 409 && err.message === 'Scan first.');
  reset(() => ok({ error: 'Too large', status: 502, command: 'vole' }));
  await assert.rejects(api.post('/api/analyze'), (err) => err.status === 502 && err.body.command === 'vole');
  reset(() => new Response('{}', { status: 401 }));
  await assert.rejects(api.get('/api/about'), (err) => err.status === 401);
  assert.deepEqual(lost, ['signed-out']);
});
