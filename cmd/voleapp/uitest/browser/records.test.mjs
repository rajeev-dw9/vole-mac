// Build output, History, and a Clean scan without a result (flow.test.mjs has the rest of it).
import assert from 'node:assert/strict';
import {
  browserTests, count, has, headline, next, scanAgain, spy, words,
} from './harness.mjs';

browserTests({
  async 'build output: folders are changed once, and the page says where it looks'(tab, open) {
    await open('#/history');
    await tab.evaluate(spy + `{ const spied = window.fetch; window.fetch = (path, init) => {
      if (path === '/api/purge-paths') return Promise.resolve(new Response(JSON.stringify(window.__paths), { status: 200 }));
      if (path !== '/api/terminal') return spied(path, init);
      window.__sent.push(path); return new Promise((r) => { window.__answer = () => r(new Response('{"ok":true,"opened":true,"command":"vole purge --paths"}', { status: 200 })); }); }; }`);
    const where = `[...document.querySelectorAll('.footnote.with-button')].map((e) => e.firstElementChild.textContent)[0]`;
    const visit = async (paths) => {
      await tab.evaluate(`window.__paths = ${JSON.stringify(paths)}; location.hash = '#/history'`);
      await tab.waitFor(`document.title.startsWith('History')`);
      await tab.evaluate(`location.hash = '#/purge'`);
      await tab.waitFor(has('.footnote.with-button .btn'));
    };
    await visit({ paths: [], searches: false });
    if (await tab.evaluate(has('.disclosure'))) assert.match(await tab.evaluate(where), /^Vole looked in its usual/);
    else assert.match(await tab.evaluate(where), /^Vole looks in its usual project folders/);
    await visit({ paths: [], searches: true });
    await scanAgain(tab);
    await tab.waitFor(has('.footnote.with-button .btn'));
    assert.match(await tab.evaluate(where), /^Vole looked in its usual project folders, such as ~\/Projects/);
    const change = `document.querySelector('.footnote.with-button .btn')`;
    await tab.evaluate(`${change}.click(); ${change}.click()`);
    assert.equal(await tab.evaluate(`${change}.textContent`), 'Opening Terminal…');
    await visit({ paths: ['/srv/code'], searches: false });
    assert.equal(await tab.evaluate(where), 'Vole looks for projects in /srv/code.');
    await tab.evaluate(`${change}.click()`);
    assert.equal(await tab.evaluate(count('/api/terminal')), 1);
    await tab.evaluate('window.__answer()');
    await tab.waitFor(has('dialog[open]'), 'the answer');
    assert.equal(await tab.evaluate(`${change}.textContent + ${change}.getAttribute('aria-disabled')`), 'Change folders in Terminalnull');
  },
  async 'build output: long folders are told apart, and a failed scan is not an empty one'(tab, open) {
    await tab.size(700, 500);
    await open('#/purge');
    await tab.waitFor(has('.band-buttons [data-refresh]'));
    const long = (end) => ({ kind: 'item', path: `~/work/${'design-system-'.repeat(12)}one/packages/buttons/${end}`, size: '1.0MB', bytes: 1e6 });
    const done = { id: 99, kind: 'purge', state: 'done', result: { complete: true, report: 'x', parsed: { rows: [long('src/node_modules'), long('lib/dist')], would_free: '2.0MB', free_bytes: 2e6 } } };
    const failed = { id: 98, kind: 'purge', state: 'failed', error: 'Some project folders could not be scanned: ~/Projects.' };
    await tab.evaluate(spy + next('/api/preview/purge/start', [200, failed], [200, done]));
    await tab.evaluate(`document.querySelector('.band-buttons [data-refresh]').click()`);
    await tab.waitFor(`${headline} === 'The scan did not finish'`);
    assert.match(await tab.evaluate(`document.querySelector('.page').textContent`), /~\/Projects.*Privacy & Security/);
    await tab.evaluate(`document.querySelector('.band-buttons [data-refresh]').click()`);
    await tab.waitFor(has('.tr .text .mono, .tr .text.mono'));
    const names = await tab.evaluate(`[...document.querySelectorAll('.tr:not(.th) .text')].map((e) => [e.textContent, e.scrollWidth > e.clientWidth])`);
    assert.deepEqual(names.map(([n, cut]) => [n.split('/').at(-1), cut]), [['dist', false], ['node_modules', false]]);
  },
  async 'history: a run opens to what it handled; search narrows it to one file'(tab, open) {
    // The fake logs mix local times and times with an offset.
    await tab.timezone('UTC');
    await open('#/history');
    await tab.waitFor(has('.tr .hit'), 'the runs');
    await tab.evaluate(`document.querySelector('.tr .text.hit').focus()`);
    await tab.press('Enter');
    const items = words('.log-items li');
    assert.match((await tab.evaluate(items))[0], /com\.apple\.Music.*Could not be removed: no permission/s, 'failures first');
    const search = (text) => tab.evaluate(`{ const i = document.querySelector('[data-search]'); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input')); }`);
    await search('deriveddata');
    assert.equal((await tab.evaluate(items)).length, 1);
    await search('no such file');
    assert.equal(await tab.evaluate(`document.querySelector('.table').hidden`), true);
    // The whole path, as Finder and the log write it, finds what "~" stands for.
    const home = await tab.evaluate(`fetch('/api/about', { headers: { 'X-Vole': sessionStorage.getItem('vole-token') } }).then((r) => r.json()).then((a) => a.home)`);
    for (const start of ['~', home]) {
      await search(`${start}/Library/Caches`);
      assert.ok((await tab.evaluate(items)).length > 0, start);
    }
    // A refresh keeps the search, and the runs that were opened.
    const found = await tab.evaluate(items);
    await tab.evaluate(`document.querySelector('.statusline .right').textContent = 'old'; document.querySelector('.band-buttons [data-refresh]').click()`);
    await tab.waitFor(`document.querySelector('.statusline .right').textContent !== 'old'`, 'the second reading');
    assert.equal(await tab.evaluate(`document.querySelector('[data-search]').value`), `${home}/Library/Caches`);
    assert.deepEqual(await tab.evaluate(items), found);
    await search('');
    assert.equal((await tab.evaluate(items)).length, 5, 'the run is still open');
    await tab.timezone('');
  },
  async 'clean: a scan that found nothing offers no file list'(tab, open, app) {
    app.engine('empty=1');
    await open('#/clean');
    await scanAgain(tab);
    assert.equal(await tab.evaluate(headline), 'Nothing found to remove');
    assert.doesNotMatch(await tab.evaluate(`document.querySelector('.column').textContent`), /file list/);
  },
});
