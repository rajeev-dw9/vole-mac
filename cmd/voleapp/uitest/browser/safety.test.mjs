// The promises of the page and the server together, with nothing made up in
// between: what is on the list is what the command removes, and nothing else
// ever reaches Terminal.
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ask, browserTests, confirmByKeyboard, count, has, headline, openPage, scanAgain, sleep, spy, words } from './harness.mjs';

const go = `document.querySelector('.band-buttons .primary')`;
const command = `document.querySelector('.command').textContent`;
// The sections a command leaves out.
const skipped = (line) => [...line.matchAll(/--skip-section ("[^"]*"|[^\s;]+)/g)].map(([, name]) => name.replace(/^"|"$/g, '')).sort();
const scanned = async (tab, kind) => (await ask(tab, `/api/preview/${kind}`)).body;
async function startScan(tab, kind) {
  await ask(tab, `/api/preview/${kind}/start`, {});
  for (;;) {
    const status = await scanned(tab, kind);
    if (status.state !== 'running') return status;
    await sleep(50);
  }
}

browserTests({
  async 'the server opens nothing without a preview, a confirmation and names from the list'(tab, open) {
    await open('#/history');
    const terminal = (body) => ask(tab, '/api/terminal', body);
    for (const action of ['clean', 'optimize']) {
      assert.equal((await terminal({ action })).status, 400, 'not confirmed');
      assert.equal((await terminal({ action, confirmed: true })).status, 409, 'no preview');
      assert.equal((await terminal({ action, confirmed: true, preview: 1 })).status, 409, 'no such preview');
      const { id } = await startScan(tab, action);
      assert.equal((await terminal({ action, preview: id })).status, 400, 'still not confirmed');
      assert.equal((await terminal({ action, confirmed: true, preview: id + 1 })).status, 409, 'another preview');
      if (action === 'clean') assert.equal((await terminal({ action, confirmed: true, preview: id, skip_sections: ['Browsers; rm -rf ~'] })).status, 400, 'no such section');
      assert.equal((await terminal({ action, confirmed: true, preview: id })).status, 200);
      assert.equal((await terminal({ action, confirmed: true, preview: id })).status, 409, 'used');
    }
    for (const action of ['rm', '', 'clean --dry-run']) assert.equal((await terminal({ action })).status, 400, action);
    assert.equal((await terminal({ action: 'uninstall', path: '/Applications/NotListed.app' })).status, 400);
  },
  async 'every section without a tick is left out of the command, whatever was ticked'(tab, open) {
    await open('#/clean');
    const flip = (id) => tab.evaluate(`document.querySelector('[data-focus="${id}|check"]').click()`);
    const choices = [[], ['area:System'], ['area:User essentials', 'area:Browsers'], ['all'], ['all', 'area:Developer tools', 'area:System']];
    for (const flips of choices) {
      await scanAgain(tab);
      for (const id of flips) {
        if (id === 'all') await tab.evaluate(`document.querySelector('.th .tick input').click()`);
        else await flip(id);
      }
      const boxes = await tab.evaluate(`[...document.querySelectorAll('.tr:not(.th) .tick input')].map((i) => [i.closest('.tr').dataset.id.replace('area:', ''), i.checked])`);
      const { result } = await scanned(tab, 'clean');
      const ticked = boxes.filter(([, on]) => on).map(([name]) => name);
      await confirmByKeyboard(tab);
      await tab.waitFor(has('.command'), 'the hand-off');
      const left = skipped(await tab.evaluate(command));
      // Large files and Project artifacts only report; the engine removes
      // nothing there, so they need no flag.
      const visited = [...result.sections, ...result.parsed.sections.map((s) => s.name), 'System'];
      const all = [...new Set(visited)].filter((n) => !['Large files', 'Project artifacts'].includes(n));
      assert.deepEqual(left, all.filter((n) => !ticked.includes(n)).sort(), `after ${flips}`);
    }
  },
  async 'what the dialog promises adds up to what is ticked'(tab, open) {
    await open('#/clean');
    await scanAgain(tab);
    await tab.evaluate(`${go}.click()`);
    await tab.waitFor(has('dialog[open]'));
    const size = (text) => { const [, n, unit] = /([\d.,]+)\u00A0(KB|MB|GB)/.exec(text); return Number(n.replace(',', '')) * { KB: 1e3, MB: 1e6, GB: 1e9 }[unit]; };
    const total = size(await tab.evaluate(`document.querySelector('.dialog h2').textContent`));
    const parts = (await tab.evaluate(words('.dialog-items .num'))).map(size);
    assert.ok(Math.abs(parts.reduce((a, b) => a + b, 0) - total) < 0.01 * total, `${parts} is not ${total}`);
    assert.equal(size(await tab.evaluate(headline)), total);
  },
  async 'Escape, Cancel, Enter on the red button and a click beside the dialog send nothing'(tab, open) {
    await open('#/clean');
    await scanAgain(tab);
    await tab.evaluate(spy);
    const ways = {
      Escape: () => tab.press('Escape'),
      'Enter on Cancel': () => tab.press('Enter'),
      'Space on Cancel': () => tab.press(' '),
      'a click beside it': () => tab.evaluate(`document.querySelector('dialog').click()`),
      'Enter on the red button': async () => { await tab.press('Tab'); await tab.press('Enter'); assert.ok(await tab.evaluate(has('dialog[open]'))); await tab.press('Escape'); },
    };
    for (const [way, act] of Object.entries(ways)) {
      await tab.evaluate(`${go}.focus()`);
      await tab.press('Enter');
      await tab.waitFor(has('dialog[open]'), way);
      assert.equal(await tab.evaluate('document.activeElement.textContent'), 'Cancel', way);
      await act();
      await tab.waitFor(`!${has('dialog')}`, way);
      assert.equal(await tab.evaluate(`document.activeElement === ${go}`), true, `${way}: back where it was`);
    }
    assert.equal(await tab.evaluate(count('/api/terminal')), 0);
  },
  async 'a scan that was cut short has no way to Terminal, and a new one brings it back'(tab, open, app) {
    for (const [kind, page, settings] of [['clean', 'clean', 'cut=clean'], ['clean', 'clean', 'die=clean'], ['optimize', 'optimize', 'die=optimize'], ['optimize', 'optimize', 'cut=optimize']]) {
      app.engine(settings);
      await open('#/history');
      const { id, result } = await startScan(tab, kind);
      assert.equal(result.complete, false, settings);
      await open(`#/${page}`);
      await tab.waitFor(`/did not finish|stopped early/.test(${headline})`, settings);
      assert.deepEqual(await tab.evaluate(`[...document.querySelectorAll('.band-buttons .btn')].map((b) => b.dataset.refresh)`), [''], 'only a new scan');
      assert.equal(await tab.evaluate(has('.tick')), false, 'nothing to tick');
      assert.equal((await ask(tab, '/api/terminal', { action: kind, confirmed: true, preview: id })).status, 409);
      app.engine('');
      await scanAgain(tab);
      assert.equal(await tab.evaluate(`document.querySelectorAll('.band-buttons .btn').length`), 2);
    }
  },
  async 'a scan that was stopped or failed cannot be confirmed either'(tab, open, app) {
    await open('#/clean');
    app.engine('delay=0.5');
    await tab.waitFor(has('.band-buttons [data-refresh]'));
    await tab.evaluate(`document.querySelector('.band-buttons [data-refresh]').click()`);
    await tab.waitFor(has('.segments .done'), 'the ledger');
    const { id } = await scanned(tab, 'clean');
    assert.equal((await ask(tab, '/api/terminal', { action: 'clean', confirmed: true, preview: id })).status, 409, 'while it runs');
    await tab.evaluate(`document.querySelector('.band-buttons .btn').click()`);
    await tab.waitFor(`!${has('.ledger')}`, 'the end');
    assert.match(await tab.evaluate(`document.getElementById('toasts').textContent`), /Stopped. Nothing was changed/);
    assert.equal((await ask(tab, '/api/terminal', { action: 'clean', confirmed: true, preview: id })).status, 409, 'after Stop');
    app.engine('fail=clean');
    const failed = await startScan(tab, 'clean');
    assert.equal(failed.state, 'failed');
    assert.equal((await ask(tab, '/api/terminal', { action: 'clean', confirmed: true, preview: failed.id })).status, 409);
  },
  async 'a list made before the keep list changed is refused'(tab, open, app) {
    const folder = join(app.home, '.config/vole');
    mkdirSync(folder, { recursive: true });
    await open('#/clean');
    await scanAgain(tab);
    writeFileSync(join(folder, 'whitelist'), '~/Library/Caches/com.example.keep\n');
    await confirmByKeyboard(tab);
    await tab.waitFor(has('.notice'), 'the reason');
    assert.match(await tab.evaluate(`document.querySelector('.notice').textContent`), /keep list changed/);
    assert.deepEqual(await tab.evaluate(words('.band-buttons .btn')), ['Scan again']);
    assert.equal(await tab.evaluate(has('.tick')), false);
    await scanAgain(tab);
    await confirmByKeyboard(tab);
    await tab.waitFor(has('.command'), 'the hand-off of the new list');
    rmSync(join(folder, 'whitelist'));
  },
  async 'a newer scan in another tab: the open dialog confirms nothing'(tab, open, app) {
    await open('#/clean');
    await scanAgain(tab);
    await tab.evaluate(`${go}.click()`);
    await tab.waitFor(has('dialog[open]'));
    const before = (await scanned(tab, 'clean')).id;
    const other = await app.newTab();
    await other.goto(`${app.base}/#t=${await tab.evaluate(`sessionStorage.getItem('vole-token')`)}`);
    await other.waitFor(has('.headline'));
    await openPage(other, app, '#/clean');
    await scanAgain(other);
    await other.close();
    await tab.evaluate(`document.querySelector('.btn.destructive').click()`);
    await tab.waitFor(`/newer list/.test(document.getElementById('toasts').textContent)`, 'the news');
    assert.equal(await tab.evaluate(has('.command')), false);
    assert.notEqual((await scanned(tab, 'clean')).id, before);
    assert.equal(await tab.evaluate(`${go}.disabled`), false, 'the new list can be confirmed');
  },
  async 'a newer scan that is still running, stopped or failed: the person is told that nothing opened'(tab, open, app) {
    for (const [state, settings, news] of [['running', 'delay=0.5', /newer scan is running/], ['cancelled', 'delay=0.5', /newer scan did not finish/], ['failed', 'fail=clean', /newer scan did not finish/]]) {
      app.engine('');
      await open('#/clean');
      await scanAgain(tab);
      await tab.evaluate(`${go}.click()`);
      await tab.waitFor(has('dialog[open]'));
      app.engine(settings);
      if (state === 'failed') await startScan(tab, 'clean');
      else await ask(tab, '/api/preview/clean/start', {});
      if (state === 'cancelled') await ask(tab, '/api/preview/clean/cancel', {});
      assert.equal((await scanned(tab, 'clean')).state, state);
      await tab.evaluate(`document.querySelector('.btn.destructive').click()`);
      await tab.waitFor(`/^Terminal was not opened\\./.test(document.getElementById('toasts').textContent)`, state);
      assert.match(await tab.evaluate(`document.getElementById('toasts').textContent`), news);
      assert.equal(await tab.evaluate(has('.command')), false);
      assert.equal(await tab.evaluate(has('.ledger')), state === 'running');
      await ask(tab, '/api/preview/clean/cancel', {});
    }
  },
  async 'the app itself only ever asks the engine for previews and readings'(tab, open, app) {
    app.engine('args=1');
    for (const page of ['clean', 'optimize', 'purge', 'installers']) {
      await open(`#/${page}`);
      await scanAgain(tab);
    }
    for (const page of ['apps', 'status', 'history']) { await open(`#/${page}`); await sleep(300); }
    await open('?auto=1#/analyze');
    await tab.waitFor(has('.sizes'));
    const asked = app.asked().filter((line) => line !== '--version');
    assert.ok(asked.length >= 8, String(asked));
    for (const line of asked) assert.match(line, /^(clean|optimize|purge|installer) --dry-run$|^uninstall --list$|^(status|history|analyze) /, line);
  },
}, { settings: '' });
