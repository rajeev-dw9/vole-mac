// The frame every page shares: keyboard, tables, dialogs, sidebar, menu.
import assert from 'node:assert/strict';
import {
  browserTests, focus, has, headline, sleep,
} from './harness.mjs';

browserTests({
  async 'skip link moves the focus and keeps the page'(tab, open) {
    await open('#/history');
    await tab.press('Tab');
    assert.equal(await tab.evaluate(focus), 'skip-link');
    await tab.press('Enter');
    assert.equal(await tab.evaluate('location.hash + document.activeElement.id'), '#/historymain');
  },
  async 'table: arrows walk, Space ticks, Right opens, focus stays through redraws'(tab, open) {
    await open('#/components');
    await tab.evaluate(`document.querySelector('[data-focus="dev|check"]').focus()`);
    await tab.press('ArrowDown');
    assert.equal(await tab.evaluate(focus), 'npm|check');
    const before = await tab.evaluate(headline);
    await tab.press(' ');
    assert.notEqual(await tab.evaluate(headline), before);
    assert.equal(await tab.evaluate(focus), 'npm|check');
    assert.equal(await tab.evaluate(`document.querySelector('[data-focus="dev|check"]').indeterminate`), true);
    await tab.press('ArrowRight');
    assert.equal(await tab.evaluate(`document.querySelectorAll('.detail').length`), 1);
    assert.equal(await tab.evaluate(focus), 'npm|check');
    // Sorting moves rows; the button keeps the focus.
    await tab.evaluate(`document.querySelector('[data-focus="sort|name"]').focus()`);
    await tab.press('Enter');
    assert.equal(await tab.evaluate(focus), 'sort|name');
    assert.equal(await tab.evaluate(`document.querySelector('[aria-sort=ascending]').textContent.trim()`), 'Name');
    // A click anywhere on a row is a click on its tick.
    await tab.evaluate(`document.querySelector('[data-id="trash"] .hit').click()`);
    assert.equal(await tab.evaluate(`document.querySelector('[data-focus="trash|check"]').checked`), true);
  },
  async 'table: a redraw moves bars and keeps the focus in opened rows'(tab, open) {
    await open('#/components');
    await tab.evaluate(`(async () => {
      const [{ createTable }, { meterBar, detailView, button }] = await Promise.all([import('/js/table.js'), import('/js/ui.js')]);
      const t = createTable({ label: 'T', columns: [{ key: 'name', label: 'Name', width: '200px' }, { key: 'bar', label: 'Bar', width: '200px' }] });
      document.querySelector('.column').replaceChildren(t.el);
      window.__draw = (percent, mark) => t.update({ rows: [{ id: 'a', name: 'A', open: true, mark, cells: { bar: percent === null ? '' : meterBar({ percent, label: 'Used' }) },
        details: () => detailView({ actions: [button('Show', { onClick() {} }), button('Keep', { onClick() {} })] }) }] });
      window.__draw(20);
    })()`);
    const width = `(document.querySelector('.column .meter span').getBoundingClientRect().width / document.querySelector('.column .meter').getBoundingClientRect().width).toFixed(2)`;
    const lead = `document.querySelector('.column [data-id="a"]').style.getPropertyValue('--lead')`;
    assert.equal(await tab.evaluate(width), '0.20');
    assert.equal(await tab.evaluate(lead), '20px');
    await tab.evaluate(`[...document.querySelectorAll('.detail button')].at(-1).focus(); window.__draw(80, 'done')`);
    await sleep(300); // the bar eases
    assert.equal(await tab.evaluate(width), '0.80');
    assert.equal(await tab.evaluate(lead), '48px');
    assert.equal(await tab.evaluate('document.activeElement.textContent'), 'Keep');
  },
  async 'the consequence is never cut short'(tab, open) {
    for (const [width, height] of [[1100, 760], [700, 500]]) {
      await tab.size(width, height);
      await open('#/components');
      assert.ok(await tab.evaluate(`document.querySelector('.column').textContent.includes('cannot be restored after this.')`));
      assert.deepEqual(await tab.evaluate(`[...document.querySelectorAll('.under .cell-text')].filter((e) => e.scrollWidth > e.clientWidth).map((e) => e.textContent)`), [], `${width}`);
    }
  },
  async 'sidebar: a figure gives way before the name of the page'(tab, open) {
    await open('?auto=1#/purge');
    await tab.waitFor(has('.disclosure'));
    for (const font of ['', '18px serif']) {
      await tab.evaluate(`document.getElementById('nav').style.font = '${font}'`);
      const cut = `(() => { const a = document.querySelector('#nav a[aria-current="page"]'); const box = a.getBoundingClientRect();
        const [label, figure] = ['.label', '.figure'].map((s) => a.querySelector(s)); const f = figure.getBoundingClientRect();
        return [label.scrollWidth > label.clientWidth, Math.round(box.height), figure.textContent !== '', f.top >= box.bottom || f.bottom <= box.bottom + 1]; })()`;
      assert.deepEqual(await tab.evaluate(cut), [false, 32, true, true], font);
    }
  },
  async 'menu and shortcuts by keyboard'(tab, open) {
    await open('#/history');
    await tab.evaluate(`document.getElementById('menu-button').focus()`);
    await tab.press('Enter');
    await tab.press('ArrowDown');
    assert.equal(await tab.evaluate('document.activeElement.textContent'), 'About Vole');
    await tab.press('Escape');
    assert.equal(await tab.evaluate('document.activeElement.id'), 'menu-button');
    await tab.press('2', { code: 'Digit2', alt: true });
    assert.equal(await tab.evaluate('location.hash'), '#/apps');
  },
  async 'at 200% in the smallest window every name can still be read'(tab, open) {
    await tab.size(350, 250, 2);
    for (const page of ['?show=review#/components', '?show=ledger#/components', '?show=pieces#/components', '#/analyze', '#/apps', '?demo=start#/clean', '?auto=1#/clean', '?auto=1#/purge', '?auto=1#/installers']) {
      await open(page);
      await tab.waitFor(has('.table') + (page.includes('auto') ? ` && ${has('.disclosure')}` : ''));
      assert.equal(await tab.evaluate(`Math.max(...[...document.querySelectorAll('.scroller, body')].map((e) => e.scrollWidth - e.clientWidth))`), 0, page);
      assert.ok(await tab.evaluate(`Math.min(...[...document.querySelectorAll('.table .text')].map((e) => e.getBoundingClientRect().width))`) >= 24, page);
    }
  },
  async 'nine tabs, and every one still answers'(tab, open, app) {
    await open('#/history');
    const token = await tab.evaluate(`sessionStorage.getItem('vole-token')`);
    const more = [];
    for (let i = 0; i < 8; i++) {
      const t = await app.newTab();
      await t.goto(`${app.base}/#t=${token}`);
      await t.waitFor(has('.headline'), `tab ${i + 2}`);
      more.push(t);
    }
    assert.equal(await tab.evaluate(`Promise.race([fetch('/api/about', { headers: { 'X-Vole': sessionStorage.getItem('vole-token') } }).then((r) => r.status), new Promise((r) => setTimeout(() => r('frozen'), 3000))])`), 200);
    for (const t of more) await t.close();
  },
});
