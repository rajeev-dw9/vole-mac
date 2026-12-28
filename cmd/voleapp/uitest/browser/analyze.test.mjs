// Analyze.
import assert from 'node:assert/strict';
import {
  browserTests, count, focus, has, headline, next, press, sleep, spy, words,
} from './harness.mjs';

// Analyze with a made-up disk; __next and 'hang' as in spy.
async function openAnalyze(tab, open) {
  await open('#/analyze');
  await tab.evaluate(spy);
  await tab.evaluate(`{ const spied = window.fetch; window.__asked = [];
    window.fetch = (path, init) => {
      if (path === '/api/reveal') { window.__sent.push(path); return Promise.resolve(new Response('{"ok":true}')); }
      if (path !== '/api/analyze') return spied(path, init);
      if (window.__next[path]?.[0] === 'hang') { window.__next[path].shift(); return new Promise((_, no) => init.signal.addEventListener('abort', () => no(new DOMException('', 'AbortError')))); }
      if (window.__next[path]?.length) return spied(path, init);
      window.__sent.push(path);
      const { path: folder, fresh } = JSON.parse(init.body);
      window.__asked.push([folder, fresh]);
      const entries = ['Private', 'OrbStack'].map((name) => ({ name, path: '/u/' + name, is_dir: true, size: 0, scan_status: 'unavailable' }));
      return Promise.resolve(new Response(JSON.stringify({ path: folder || '/', overview: !folder, entries, scan_status: 'partial', total_size: 5e9 }), { status: 200 }));
    }; }`);
}

browserTests({
  async 'analyze: Measure again reaches the engine; OrbStack stays closed'(tab, open) {
    await openAnalyze(tab, open);
    const openRow = (name) => tab.evaluate(`{ const el = [...document.querySelectorAll('.sizes *')].find((e) => !e.childElementCount && e.textContent === '${name}'); el.click(); }`);
    const asked = () => tab.evaluate('JSON.stringify(window.__asked)').then(JSON.parse);
    await press(tab, 'Measure this Mac');
    await tab.waitFor(has('.sizes'), 'the overview');
    await press(tab, 'Measure again');
    await sleep(200);
    assert.deepEqual(await asked(), [['', false], ['', true]]);
    assert.match(await tab.evaluate(`document.querySelector('.statusline .right').textContent`), /^Measured just now/);
    await openRow('OrbStack');
    await sleep(200);
    assert.equal((await asked()).length, 2);
    await openRow('Private');
    await sleep(200);
    // The overview was measured again, which says nothing about its folders.
    assert.deepEqual((await asked()).at(-1), ['/u/Private', true]);
  },
  async 'analyze: by keyboard, Show in Finder does not open the folder; Back returns'(tab, open) {
    await openAnalyze(tab, open);
    await press(tab, 'Measure this Mac');
    await tab.waitFor(has('.sizes'));
    await tab.evaluate(`document.querySelector('[data-focus="/u/Private|reveal"]').focus()`);
    await tab.press('Enter');
    assert.equal(await tab.evaluate(count('/api/reveal')), 1);
    assert.equal(await tab.evaluate(count('/api/analyze')), 1);
    await tab.evaluate(`document.querySelector('[data-focus="/u/Private|open"]').focus()`);
    await tab.press('Enter');
    await tab.waitFor(`${headline}.startsWith('Private')`, 'the folder');
    assert.equal(await tab.evaluate(`document.activeElement.className`), 'headline', 'the keyboard is not left on nothing');
    await tab.evaluate('history.back()');
    await tab.waitFor(`${headline}.includes('files and apps')`, 'the overview again');
    await tab.evaluate('history.back()');
    await tab.waitFor(`${headline}.startsWith('See what')`, 'the first page');
    assert.equal(await tab.evaluate('location.hash'), '#/analyze', 'no folder name in the address');
  },
  async 'analyze: stopped by another window, refused by macOS, stopped by hand'(tab, open) {
    await openAnalyze(tab, open);
    await tab.evaluate(next('/api/analyze', [409, { error: 'x' }], [502, { error: 'The folder could not be measured: failed to scan directory: open /u: operation not permitted' }], 'hang'));
    await press(tab, 'Measure this Mac');
    await tab.waitFor(`${headline} === 'Measuring was stopped'`);
    await press(tab, 'Try again');
    await tab.waitFor(`${headline}.endsWith('could not be measured')`);
    assert.match(await tab.evaluate(`document.querySelector('.line').textContent`), /System Settings/);
    await press(tab, 'Try again');
    await tab.waitFor(`${headline}.startsWith('Measuring')`);
    await press(tab, 'Stop');
    await tab.waitFor(`${headline}.startsWith('See what')`);
  },
  async 'analyze: a folder with thousands of files stays quick and says what is left out'(tab, open) {
    await openAnalyze(tab, open);
    const entries = Array.from({ length: 2000 }, (_, i) => ({ name: `f${i}`, path: `/u/f${i}`, size: 5000 - i }));
    await tab.evaluate(next('/api/analyze', [200, { path: '/u', entries, total_size: 9e6, omitted_count: 18000, omitted_size: 1e6 }]));
    await press(tab, 'Measure this Mac');
    await tab.waitFor(has('.sizes'));
    assert.equal(await tab.evaluate(`document.querySelectorAll('.sizes .tr').length`), 52, 'header, 50 items, the rest');
    assert.match(await tab.evaluate(`document.querySelector('.sizes').textContent`), /1,950 smaller items.*18,000 smaller items/);
    await tab.evaluate(`{ const s = document.querySelector('[data-search]'); s.value = 'f1999'; s.dispatchEvent(new Event('input')); }`);
    assert.deepEqual(await tab.evaluate(words('.sizes .name .text')), ['f1999']);
  },
  async 'analyze: Back finds the folder again after a visit to another page'(tab, open) {
    await openAnalyze(tab, open);
    // Folders inside folders: __next has no names, so every answer holds "A".
    await tab.evaluate(`{ const made = window.fetch; window.fetch = (path, init) => { if (path !== '/api/analyze') return made(path, init);
      const { path: folder } = JSON.parse(init.body);
      return Promise.resolve(new Response(JSON.stringify({ path: folder || '/', overview: !folder, entries: [{ name: 'A', path: folder + '/A', is_dir: true, size: 5e9 }], total_size: 5e9 }))); }; }`);
    const sidebar = (id) => tab.evaluate(`document.querySelector('#nav a[href="#/${id}"]').click()`);
    const at = (path) => tab.waitFor(`document.querySelector('.crumbs .here')?.title === '${path.split('/').at(-1)}' && document.querySelectorAll('.crumbs li').length === ${path.split('/').length}`, path);
    await press(tab, 'Measure this Mac');
    await tab.waitFor(has('[data-focus="/A|open"]'));
    await tab.evaluate(`document.querySelector('[data-focus="/A|open"]').click()`);
    await at('/A');
    await sidebar('history');
    await tab.waitFor(`document.title.startsWith('History')`);
    await sidebar('analyze');
    await at('/A');
    await tab.evaluate(`document.querySelector('[data-focus="/A/A|open"]').click()`);
    await at('/A/A');
    await tab.evaluate('history.back()');
    await at('/A');
    // The first page belongs to no folder, however it was reached.
    await sidebar('analyze');
    await tab.waitFor(`${headline}.startsWith('See what')`, 'the first page');
    assert.equal(await tab.evaluate('history.state?.folder ?? null'), null);
  },
  async 'analyze: the search covers every table, and says what it did not search'(tab, open) {
    await openAnalyze(tab, open);
    const search = (text) => tab.evaluate(`{ const s = document.querySelector('[data-search]'); s.value = ${JSON.stringify(text)}; s.dispatchEvent(new Event('input')); }`);
    // Only what can be seen.
    const seen = (sel) => tab.evaluate(`[...document.querySelectorAll(${JSON.stringify(sel)})].filter((e) => e.offsetParent).map((e) => e.textContent)`);
    await tab.evaluate(next('/api/analyze',
      [200, { path: '/', overview: true, total_size: 9e9, entries: [{ name: 'Home', path: '/u', is_dir: true, size: 9e9 }, { name: 'Docker Data', path: '/u/d', is_dir: true, size: 3e9, insight: true }] }],
      [200, { path: '/u', total_size: 9e9, omitted_count: 7, omitted_size: 10, entries: [{ name: 'Re\u0301sume\u0301.pdf', path: '/u/r', size: 9e9 }] }]));
    await press(tab, 'Measure this Mac');
    await tab.waitFor(has('.sizes'));
    await search('docker');
    assert.deepEqual(await seen('.sizes .name .text'), ['Docker data']);
    assert.deepEqual(await seen('.sizes .footnote'), ['These are part of other places, so the total already counts them.']);
    await search('zebra');
    assert.deepEqual(await seen('.sizes .table'), []);
    assert.deepEqual(await seen('.sizes .footnote'), ['No place matches “zebra”.']);
    await search('');
    assert.deepEqual(await seen('.sizes .name .text'), ['Home', 'Docker data']);
    await tab.evaluate(`document.querySelector('[data-focus="/u|open"]').click()`);
    await tab.waitFor(`${headline}.startsWith('u ')`);
    await search('R\u00e9sum\u00e9'); // a Mac may store the accents as characters of their own
    assert.equal((await seen('.sizes .name .text')).length, 1);
    await search('x'.repeat(300));
    assert.match((await seen('.sizes .footnote'))[0], /^None of the listed items match/);
    assert.ok(await tab.evaluate(`document.querySelector('.scroller').scrollWidth <= document.querySelector('.scroller').clientWidth`), 'a long word stays in the window');
  },
  async 'analyze: Show more keeps the keyboard in the list'(tab, open) {
    await openAnalyze(tab, open);
    const entries = Array.from({ length: 300 }, (_, i) => ({ name: `f${i}`, path: `/u/f${i}`, size: 5000 - i, is_dir: i === 250 }));
    await tab.evaluate(next('/api/analyze', [200, { path: '/u', entries, total_size: 9e6 }]));
    await press(tab, 'Measure this Mac');
    await tab.waitFor(has('[data-focus="rest|open"]'));
    await tab.evaluate(`document.querySelector('[data-focus="rest|open"]').focus()`);
    await tab.press('Enter');
    assert.equal(await tab.evaluate(focus), 'rest|open', 'there is still more');
    await tab.press('Enter');
    assert.equal(await tab.evaluate(`document.querySelectorAll('.sizes .tr').length`), 301);
    assert.equal(await tab.evaluate(focus), '/u/f250|open', 'the first of the new rows');
  },
  async 'analyze: a map only where it shows something'(tab, open) {
    await openAnalyze(tab, open);
    const alike = Array.from({ length: 2000 }, (_, i) => ({ name: `f${i}`, path: `/u/f${i}`, size: 5000 }));
    const one = [{ name: 'big', path: '/u/big', size: 4e6 }, ...alike];
    await tab.evaluate(next('/api/analyze', [200, { path: '/u', entries: alike, total_size: 1e8, omitted_count: 18000, omitted_size: 9e7 }], [200, { path: '/u', entries: one, total_size: 1.4e7 }]));
    await press(tab, 'Measure this Mac');
    await tab.waitFor(has('.sizes'));
    await press(tab, 'Map');
    assert.equal(await tab.evaluate(has('.treemap')), false);
    assert.match(await tab.evaluate(`document.querySelector('.footnote').textContent`), /^No item here stands out/);
    await press(tab, 'Measure again');
    await tab.waitFor(has('.treemap'));
    assert.deepEqual(await tab.evaluate(words('.tile-name')), ['big', '2,000 smaller items']);
    await press(tab, 'List');
  },
  async 'analyze: a folder can be typed as in Terminal, or by name'(tab, open) {
    await openAnalyze(tab, open);
    await tab.evaluate(`document.querySelector('.field').focus()`);
    for (const key of 'Movies') await tab.press(key);
    await tab.press('Enter');
    await tab.waitFor(`${headline}.startsWith('Movies')`);
    assert.match(await tab.evaluate('window.__asked[0][0]'), /^\/.*\/Movies$/);
  },
  async 'analyze: the breadcrumb stays on one line in a small window'(tab, open) {
    await tab.size(700, 500);
    await openAnalyze(tab, open);
    const deep = '/one/two/three/Verzeichnis mit sehr langem Namen und noch mehr/Cache';
    const entries = [{ name: 'deep', path: deep, is_dir: true, size: 5 }];
    await tab.evaluate(next('/api/analyze', [200, { path: '/', overview: true, entries, total_size: 5 }]));
    await press(tab, 'Measure this Mac');
    await tab.waitFor(has('.sizes'));
    const tall = `document.querySelector('.tools').offsetHeight`;
    const before = await tab.evaluate(tall);
    await tab.evaluate(`document.querySelector('.sizes .hit').click()`);
    await tab.waitFor(`document.querySelectorAll('.crumbs li').length === 4`);
    assert.equal(await tab.evaluate(tall), before);
    assert.ok(await tab.evaluate(`[...document.querySelectorAll('.crumbs li')].every((li) => li.offsetTop === document.querySelector('.crumbs li').offsetTop)`));
    assert.deepEqual(await tab.evaluate(words('.crumbs li:not(.long)')), ['This Mac', '…', 'Cache'], 'these are never shortened');
    assert.ok(await tab.evaluate(`(({ scrollWidth, clientWidth }) => scrollWidth <= clientWidth)(document.querySelector('.crumbs'))`), 'nothing runs into the search field');
  },
});
