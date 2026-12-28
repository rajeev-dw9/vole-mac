// sizes.js against a stand-in fetch: when the engine is told to measure again.
import test from 'node:test';
import assert from 'node:assert/strict';

const sent = [];
globalThis.fetch = async (path, init) => {
  const body = JSON.parse(init.body);
  sent.push([path, body.path ?? body.action, body.fresh]);
  return new Response(JSON.stringify(path === '/api/terminal' ? { opened: true } : { path: body.path }), { status: 200 });
};
const { sizes } = await import('../ui/js/sizes.js');
const { openInTerminal } = await import('../ui/js/flow.js');
const last = () => sent.at(-1);

test('"Measure again" sends fresh and drops what the other folders said', async () => {
  await sizes.measure('');
  assert.deepEqual(last(), ['/api/analyze', '', false]);
  await sizes.measure('/u/me/a');
  assert.ok(sizes.get('') && sizes.get('/u/me/a'));
  assert.equal(sizes.measuredAt('/u/me/a'), null, 'the engine may have used sizes it had kept');
  await sizes.measure('/u/me/a', { fresh: true });
  assert.deepEqual(last(), ['/api/analyze', '/u/me/a', true]);
  assert.ok(sizes.get('/u/me/a'));
  assert.ok(Date.now() - sizes.measuredAt('/u/me/a') < 5000);
  assert.equal(sizes.get(''), undefined);
});

test('a folder opened after a fresh overview is measured anew, once', async () => {
  await sizes.measure('/u/me/kept', { fresh: true });
  await sizes.measure('', { fresh: true });
  await sizes.measure('/u/me/kept');
  assert.equal(last()[2], true, 'something may have gone since its last measuring');
  await sizes.measure('/u/you');
  assert.deepEqual(last(), ['/api/analyze', '/u/you', true]);
  assert.ok(sizes.measuredAt('/u/you'));
  // The way back shows the overview that was just measured, with its time.
  assert.ok(sizes.get('') && sizes.measuredAt(''));
  await sizes.measure('/u/you/a');
  assert.equal(last()[2], false);
});

test('after a hand-off to Terminal no older size is used', async () => {
  await sizes.measure('/u/me');
  await sizes.measure('/u/me');
  assert.equal(last()[2], false);
  await openInTerminal('purge');
  assert.equal(sizes.get('/u/me'), undefined);
  await sizes.measure('/u/me');
  assert.equal(last()[2], true);
  // Its subfolders were measured with it; a neighbour and the overview were not.
  await sizes.measure('/u/me/a');
  assert.equal(last()[2], false);
  await sizes.measure('/u/merlin');
  assert.equal(last()[2], true);
  await sizes.measure('');
  assert.equal(last()[2], true);
  await sizes.measure('/Applications');
  assert.equal(last()[2], true);
});

test('a size asked for before the hand-off is not kept', async () => {
  const early = sizes.measure('/u/me/b');
  sizes.forget();
  await early;
  assert.equal(sizes.get('/u/me/b'), undefined);
});
