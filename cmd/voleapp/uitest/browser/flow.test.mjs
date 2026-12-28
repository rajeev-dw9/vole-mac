// Scan, review, confirmation and hand-off (flow.js), by way of Clean and
// Optimize.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ask, browserTests, confirmByKeyboard, count, focus, has, headline, next, scanAgain, sleep, spy, words,
} from './harness.mjs';

browserTests({
  async 'scan: all areas at once, the bar only grows, then focus and news'(tab, open) {
    await open('#/clean');
    await tab.waitFor(has('.band-buttons .btn'));
    await tab.evaluate(`document.querySelector('.band-buttons [data-refresh]').focus()`);
    await tab.press('Enter');
    await tab.waitFor(has('.segments .current'), 'the ledger');
    assert.ok(await tab.evaluate(`[...document.querySelectorAll('.ledger .tr')].some((r) => r.textContent.includes('Waiting'))`));
    let last = 0;
    let found = false;
    for (let i = 0; i < 200 && await tab.evaluate(has('.ledger')); i++) {
      const [done, words] = await tab.evaluate(`[document.querySelectorAll('.segments .done').length, ${headline}]`).catch(() => [last, '']);
      if (await tab.evaluate(has('.ledger'))) { assert.ok(done >= last, `the bar went from ${last} to ${done}`); last = done; }
      found ||= /found so far/.test(words);
      await sleep(50);
    }
    await tab.waitFor(has('.disclosure'), 'the review');
    assert.ok(last > 2, 'segments were filled');
    assert.ok(found, 'the headline counted up');
    assert.equal(await tab.evaluate(focus), 'headline');
    assert.match(await tab.evaluate(`document.getElementById('announcer').textContent`), /\d/);
    // The engine gave a lower limit, and so say the page and the sidebar.
    assert.match(await tab.evaluate(headline), /^About 2\.05\u00A0GB selected$/);
    assert.equal(await tab.evaluate(`document.querySelector('[data-nav-figure=clean]').textContent`), '15.6\u00A0GB+');
  },
  async 'clean: the ticks decide the command and outlast a visit to another page'(tab, open) {
    await open('#/clean');
    await scanAgain(tab);
    const tick = (area) => tab.evaluate(`document.querySelector('[data-focus="area:${area}|check"]').click()`);
    const go = `document.querySelector('.band-buttons .primary')`;
    await tick('Browsers');
    assert.match(await tab.evaluate(headline), /^About 752\u00A0MB selected$/);
    await tab.evaluate(`location.hash = '#/history'`);
    await tab.waitFor(`document.getElementById('page-title').textContent === 'History'`);
    await tab.evaluate(`location.hash = '#/clean'`);
    await tab.waitFor(has('.disclosure'));
    assert.match(await tab.evaluate(headline), /^About 752\u00A0MB selected$/);
    for (const area of ['Apps & utilities', 'Cloud & Office', 'Application Support']) await tick(area);
    assert.equal(await tab.evaluate(headline), 'Nothing selected');
    assert.equal(await tab.evaluate(`${go}.disabled`), true);
    await tick('App leftovers');
    await confirmByKeyboard(tab);
    await tab.waitFor(has('.command'), 'the hand-off');
    const command = await tab.evaluate(`document.querySelector('.command').textContent`);
    for (const area of ['System', 'Browsers', '"User essentials"', '"App caches"', '"Time Machine"']) assert.ok(command.includes(`--skip-section ${area}`), area);
    assert.doesNotMatch(command, /App leftovers|Large files/);
  },
  async 'clean: a file list that was cut short says so'(tab, open) {
    await open('#/clean');
    await tab.evaluate(`{ const real = window.fetch; window.fetch = async (path, init) => {
      const res = await real(path, init);
      if (!String(path).startsWith('/api/preview/clean')) return res;
      const body = await res.json();
      if (body.result?.list) body.result.list.truncated = true;
      return new Response(JSON.stringify(body), { status: res.status });
    }; }`);
    await scanAgain(tab);
    const text = await tab.evaluate(`document.querySelector('.column').textContent`);
    assert.match(text, /longer than this page can show.*clean-list\.txt.*Show the first part of the file list/);
  },
  async 'dialog: Cancel first, Enter never confirms, Back closes it and sends nothing'(tab, open) {
    await open('?auto=1#/clean');
    await tab.waitFor(has('.band-buttons .primary') + ' && ' + has('.disclosure'), 'the review');
    await tab.evaluate(spy);
    await tab.evaluate(`document.querySelector('.band-buttons .primary').click()`);
    await tab.waitFor(has('dialog[open]'));
    assert.equal(await tab.evaluate('document.activeElement.textContent'), 'Cancel');
    await tab.evaluate(`document.querySelector('.btn.destructive').focus()`);
    await tab.press('Enter');
    assert.equal(await tab.evaluate(has('dialog[open]')), true);
    await tab.evaluate(`location.hash = '#/history'`);
    await tab.waitFor(`!${has('dialog')}`);
    await sleep(200);
    assert.equal(await tab.evaluate(count('/api/terminal')), 0);
  },
  async 'one lost request does not end the page; two clicks send one command'(tab, open) {
    await open('?auto=1#/optimize');
    await tab.waitFor(has('.band-buttons .primary') + ' && ' + has('.disclosure'), 'the review');
    await tab.evaluate(spy);
    await tab.evaluate(`${next('/api/preview/optimize', 'fail')} document.querySelector('.band-buttons [data-refresh]').click()`);
    await tab.waitFor(count('/api/heartbeat') + ' > 0', 'the probe');
    await tab.waitFor(`!${has('.ledger')} && ${has('.disclosure')}`, 'the review again');
    await tab.evaluate(`document.querySelector('.band-buttons .primary').click()`);
    await tab.waitFor(has('dialog[open]'));
    await tab.evaluate(`{ const b = document.querySelector('.dialog-buttons .btn:last-child'); b.click(); b.click(); document.querySelector('.band-buttons .primary').click(); }`);
    await tab.waitFor(has('.command'), 'the hand-off');
    assert.equal(await tab.evaluate(count('/api/terminal')), 1);
  },
  async 'hand-off by keyboard: the focus goes to the headline'(tab, open) {
    await open('#/optimize');
    await scanAgain(tab);
    await confirmByKeyboard(tab);
    await tab.waitFor(has('.command'), 'the hand-off');
    assert.equal(await tab.evaluate(focus), 'headline');
  },
  async 'clean: when Terminal did not open, "Try again" asks the question again'(tab, open) {
    await open('#/clean');
    await scanAgain(tab);
    await tab.evaluate(spy + next('/api/terminal', [502, { error: 'Vole is not allowed to control Terminal', detail: 'execution error: Not authorized. (-1743)', command: 'vole clean' }]));
    await confirmByKeyboard(tab);
    await tab.waitFor(has('.head-icon.failed'), 'the message');
    assert.deepEqual(await tab.evaluate(words('.band-buttons .btn')), ['Back to the list', 'Try again']);
    const text = await tab.evaluate(`document.querySelector('.page').textContent`);
    assert.match(text, /not allowed to control Terminal\. Nothing was changed.*Automation: turn on Terminal under Vole.*Show what macOS said/);
    // A second line of the headline starts under the first, not under the icon.
    await tab.size(350, 500);
    assert.ok(await tab.evaluate(`{ const words = document.createRange(); words.selectNodeContents(document.querySelector('.headline > span:last-child'));
      const lines = [...words.getClientRects()]; lines.length > 1 && lines.every((r) => Math.abs(r.left - lines[0].left) < 1) }`), 'the headline hangs');
    await tab.size();
    await tab.evaluate(`document.querySelector('.band-buttons .primary').click()`);
    await tab.waitFor(has('dialog[open]'), 'the question');
    assert.equal(await tab.evaluate(count('/api/terminal')), 1);
    await tab.evaluate(`document.querySelector('.btn.destructive').click()`);
    await tab.waitFor(`${headline} !== 'Terminal could not be opened' && ${has('.command')}`, 'the hand-off');
    assert.equal(await tab.evaluate(count('/api/terminal')), 2);
  },
  async 'clean: what two areas share is said beside the paths and in the question'(tab, open) {
    await open('#/clean');
    const result = JSON.parse(readFileSync(new URL('../fixtures/clean-shared.json', import.meta.url), 'utf8'));
    await tab.evaluate(`{ const real = window.fetch; window.fetch = async (path, init) => {
      const res = await real(path, init);
      if (!String(path).startsWith('/api/preview/clean')) return res;
      const body = await res.json();
      if (body.result) Object.assign(body.result, ${JSON.stringify(result)});
      return new Response(JSON.stringify(body), { status: res.status });
    }; }`);
    await scanAgain(tab);
    const page = `document.querySelector('.column').innerText`;
    assert.equal(await tab.evaluate(headline), '110\u00A0MB+ selected');
    assert.match(await tab.evaluate(page), /Some folders of Apps & utilities are listed under another area/);
    await tab.evaluate(`document.querySelector('[data-focus="area:User essentials|check"]').click()`);
    assert.equal(await tab.evaluate(headline), 'About 160\u00A0MB selected');
    await tab.evaluate(`document.querySelector('[data-focus="area:Developer tools|check"]').click()`);
    await tab.evaluate(`document.querySelector('[data-focus="paths:User essentials|expand"]').click()`);
    assert.match(await tab.evaluate(`document.querySelector('.paths').textContent`), /Yarnstays with Developer tools60/);
  },
  async 'a question longer than the window shows that more follows'(tab, open) {
    await open('?auto=1#/clean');
    await tab.waitFor(has('.band-buttons .primary') + ' && ' + has('.disclosure'), 'the review');
    // The fake engine's file list is only a sample, so nothing follows from it.
    assert.doesNotMatch(await tab.evaluate(`document.querySelector('.column').innerText`), /under another area/);
    await tab.size(700, 400);
    await tab.evaluate(`document.querySelector('.band-buttons .primary').click()`);
    const line = `getComputedStyle(document.querySelector('.dialog-buttons')).boxShadow !== 'none'`;
    await tab.waitFor(`${has('dialog.more')} && ${line}`, 'the line above the buttons');
    await tab.evaluate(`document.querySelector('dialog').scrollTop = 1e4`);
    await tab.waitFor(`!(${line})`, 'no line at the end');
  },
  async 'clean: with only system caches to choose, the names stand under their heading'(tab, open, app) {
    app.engine('empty=1');
    await open('#/clean');
    await tab.evaluate(`document.querySelector('.band-buttons [data-refresh]').click()`);
    await tab.waitFor(has('.disclosure') + ' && ' + has('.tr[data-id="area:System"]'), 'the review');
    const left = (sel) => `document.querySelector('${sel}').getBoundingClientRect().left`;
    assert.equal(await tab.evaluate(has('.th .tick')), false);
    assert.ok(Math.abs(await tab.evaluate(`${left('.th .sort')} - ${left('.tr.strong .text')}`)) < 1);
  },
  async 'a lost answer from Terminal is not called a failure'(tab, open) {
    await open('#/optimize');
    await scanAgain(tab);
    await tab.evaluate(spy + next('/api/terminal', 'drop'));
    await confirmByKeyboard(tab);
    await tab.waitFor(`/did not get an answer/.test(${headline})`, 'the message');
    const text = await tab.evaluate(`document.querySelector('.page').textContent`);
    assert.match(text, /Terminal may have opened/);
    assert.doesNotMatch(text, /Nothing was changed|could not be opened/);
    // The list may be out of date, so there is no way back to it.
    assert.deepEqual(await tab.evaluate(words('.band-buttons .btn')), ['Check again']);
    assert.equal(await tab.evaluate(count('/api/terminal')), 1);
  },
  async 'an answer from before a new scan does not take its ledger away'(tab, open) {
    await open('#/optimize');
    await scanAgain(tab);
    // The refusal makes the page read the list again; that answer is held back.
    await tab.evaluate(spy + next('/api/terminal', [409, { error: 'This list was already used.' }])
      + `{ const spied = window.fetch; let first = true; window.fetch = async (path, init) => {
        const res = await spied(path, init); if (path !== '/api/preview/optimize' || !first) return res;
        first = false; await new Promise((r) => { window.__release = r; }); return res; }; }`);
    await confirmByKeyboard(tab);
    await tab.waitFor('!!window.__release', 'the held answer');
    const old = (await ask(tab, '/api/preview/optimize')).body;
    assert.equal(old.state, 'done');
    await tab.evaluate(`document.querySelector('.band-buttons [data-refresh]').click()`);
    await tab.waitFor(has('.segments .current'), 'the ledger');
    await tab.evaluate(`window.__gone = false; new MutationObserver(() => { window.__gone ||= !${has('.ledger')}; }).observe(document.querySelector('.page'), { childList: true, subtree: true }); window.__release()`);
    await sleep(500);
    assert.deepEqual(await tab.evaluate(`[window.__gone, ${has('.ledger')}]`), [false, true]);
    await tab.waitFor(`!${has('.ledger')} && ${has('.disclosure')}`, 'the review');
    assert.notEqual((await ask(tab, '/api/preview/optimize')).body.id, old.id);
  },
  async 'a refused list says so and leaves only a scan, even if it cannot be read again'(tab, open) {
    await open('#/optimize');
    await scanAgain(tab);
    await tab.evaluate(spy + next('/api/terminal', [409, { error: 'This list was already used.' }]) + next('/api/preview/optimize', 'fail', 'fail'));
    await confirmByKeyboard(tab);
    await tab.waitFor(`/already used/.test(document.querySelector('.notice')?.textContent)`, 'the reason');
    assert.deepEqual(await tab.evaluate(words('.band-buttons .btn')), ['Check again']);
    assert.equal(await tab.evaluate(`document.querySelector('.band-buttons .btn').matches('.primary:not(:disabled)')`), true);
    // The same list read again is still refused; a new scan is not.
    await tab.waitFor(count('/api/preview/optimize') + ' >= 2', 'the second reading');
    await sleep(200);
    assert.deepEqual(await tab.evaluate(words('.band-buttons .btn')), ['Check again']);
    await scanAgain(tab);
    assert.deepEqual(await tab.evaluate(words('.band-buttons .btn')), ['Check again', 'Run in Terminal…']);
  },
}, { settings: 'delay=0.3' });
