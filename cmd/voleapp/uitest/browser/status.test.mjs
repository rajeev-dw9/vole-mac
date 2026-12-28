// Status.
import assert from 'node:assert/strict';
import {
  browserTests, focus, headline, next, press, sleep, words,
} from './harness.mjs';

browserTests({
  async 'status: readings go on under the keyboard; one problem is the headline, two are notices'(tab, open) {
    // demo=start: Clean is opened below, and may have a finished scan by then.
    await open('?demo=start#/history');
    // Changes what the engine says; __fail loses every reading.
    await tab.evaluate(`{ const real = window.fetch; window.__asked = 0; window.__change = () => {};
      window.fetch = async (path, init) => {
        if (path !== '/api/status') return real(path, init);
        window.__asked += 1;
        if (window.__fail) return new Response('{"error":"Status could not be read: the engine stopped"}', { status: 502 });
        const snap = await (await real(path, init)).json(); window.__change(snap);
        return new Response(JSON.stringify(snap), { status: 200 }); }; }
      location.hash = '#/status'`);
    await tab.waitFor(`${headline} === 'No problems found'`, 'the first reading');
    const nextReading = async () => { const n = await tab.evaluate('window.__asked'); await tab.waitFor(`window.__asked > ${n + 1}`, 'the next reading'); };
    // An open row and the focus outlast the redraws.
    await tab.evaluate(`document.querySelector('[data-focus="memory|expand"]').focus()`);
    await tab.press('Enter');
    await nextReading();
    assert.equal(await tab.evaluate(focus), 'memory|expand');
    assert.match(await tab.evaluate(`document.querySelector('.detail').textContent`), /18\.0\u00A0GB/);
    await tab.evaluate(`window.__change = (s) => { Object.assign(s.disks[0], { used: 9.7e11, used_percent: 97.5, purgeable: 0 }); }`);
    await tab.waitFor(`${headline} === 'Storage is low'`);
    assert.deepEqual(await tab.evaluate(words('.band-buttons .btn')), ['Pause', 'Open Clean']);
    assert.match(await tab.evaluate(`document.getElementById('announcer').textContent`), /Storage is low/);
    await tab.evaluate(`{ const before = window.__change; window.__change = (s) => { before(s); s.memory.pressure = 'critical'; }; }`);
    await tab.waitFor(`${headline} === 'Two things need attention'`);
    assert.deepEqual(await tab.evaluate(words('.notice strong')), ['Storage is low.', 'Memory is low.']);
    assert.deepEqual(await tab.evaluate(words('.band-buttons .btn')), ['Pause']);
    await tab.evaluate(`document.querySelector('.notice .btn').focus()`);
    await nextReading();
    assert.equal(await tab.evaluate('document.activeElement.textContent'), 'Open Clean');
    // Pause keeps its focus and stops the questions.
    await tab.evaluate(`document.querySelector('.band-buttons .btn').focus()`);
    await nextReading();
    await tab.press('Enter');
    assert.equal(await tab.evaluate('document.activeElement.textContent'), 'Resume');
    await sleep(300);
    const asked = await tab.evaluate('window.__asked');
    await sleep(2500);
    assert.equal(await tab.evaluate('window.__asked'), asked);
    assert.match(await tab.evaluate(`document.querySelector('.statusline .right').textContent`), /^Paused at \d\d:\d\d$/);
    // Old readings are not passed off as live ones.
    await tab.evaluate(`window.__fail = true; document.activeElement.click()`);
    await tab.waitFor(`${headline} === 'The readings have stopped'`);
    const why = `document.querySelector('.band-text').textContent`;
    assert.match(await tab.evaluate(why), /Vole keeps trying\. The engine stopped\.$/);
    // Paused, nothing is tried any more, and the line does not say so.
    await press(tab, 'Pause');
    assert.match(await tab.evaluate(why), /What you see is from \d\d:\d\d\. The engine stopped\.$/);
    await press(tab, 'Resume');
    assert.match(await tab.evaluate(why), /Vole keeps trying\./);
    await tab.evaluate('window.__fail = false');
    await tab.waitFor(`${headline} === 'Two things need attention'`);
    // A lasting problem stays marked in the sidebar.
    await tab.evaluate(`location.hash = '#/history'`);
    await tab.waitFor(`document.querySelector('h1').textContent === 'History'`);
    const mark = `document.querySelector('[data-nav-figure=status]').textContent`;
    assert.equal(await tab.evaluate(mark), 'Storage is low');
    // Clean reads the disk too, and takes the mark away when there is room again.
    await tab.evaluate(`window.__change = () => {}; location.hash = '#/clean'`);
    await tab.waitFor(`/^312.GB free/.test(${headline})`);
    assert.equal(await tab.evaluate(mark), '');
    await tab.evaluate(`window.__change = (s) => { Object.assign(s.disks[0], { used: 9.7e11, used_percent: 97.5, purgeable: 0 }); }; location.hash = '#/history'`);
    await tab.evaluate(`setTimeout(() => { location.hash = '#/clean'; }, 100)`);
    await tab.waitFor(`${mark} === 'Storage is low'`);
  },
  async 'status: no figure is cut or left without its reason'(tab, open) {
    await open('#/history');
    await tab.evaluate(`{ const real = window.fetch; window.fetch = async (path, init) => {
      if (path !== '/api/status') return real(path, init);
      const s = await (await real(path, init)).json();
      Object.assign(s.disks[0], { total: 500e9, used: 380e9, used_percent: 76, purgeable: 118e9 });
      Object.assign(s.memory, { available: 1023 * 2 ** 20, used_percent: 97, pressure: 'critical' });
      s.bluetooth = [{ name: '\u05D0\u05D5\u05D6\u05E0\u05D9\u05D5\u05EA', connected: true, battery: '82%' }, { name: 'Magic Keyboard', connected: true, battery: '64%' }];
      return new Response(JSON.stringify(s), { status: 200 }); }; }
      location.hash = '#/status'`);
    await tab.waitFor(`${headline} === 'Memory is low'`);
    const row = (id, sel) => `document.querySelector('.tr[data-id="${id}"] ${sel}')`;
    for (const [width, height] of [[1100, 760], [700, 500]]) {
      await tab.size(width, height);
      const cut = `[...document.querySelectorAll('.table .cell.num .cell-text, .table .cell.num .cell-text > span')].filter((e) => e.scrollWidth > e.clientWidth && getComputedStyle(e).display !== 'inline').map((e) => e.textContent)`;
      assert.deepEqual(await tab.evaluate(cut), [], `at ${width}`);
    }
    await tab.size();
    assert.equal(await tab.evaluate(row('disk:/', '.under') + '.textContent'), 'of 500\u00A0GB, 118\u00A0GB purgeable');
    // The charge stands behind a right-to-left name, as behind any other.
    assert.equal(await tab.evaluate(`{ const t = ${row('bluetooth', '.under .cell-text')}; const names = t.querySelectorAll('bdi');
      const r = document.createRange(); r.selectNodeContents(names[0].nextSibling); names.length === 2 && r.getBoundingClientRect().left >= names[0].getBoundingClientRect().right - 1; }`), true);
  },
});
