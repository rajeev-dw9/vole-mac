// Apps.
import assert from 'node:assert/strict';
import {
  ask, browserTests, count, focus, has, headline, next, sleep, spy, words,
} from './harness.mjs';

browserTests({
  async 'apps: keyboard sorts, searches and selects without losing its place'(tab, open) {
    await open('#/apps');
    await tab.waitFor(has('.tr button.hit'), 'the list');
    const first = `document.querySelector('.tr button.hit').textContent`;
    assert.equal(await tab.evaluate(first), 'Xcode');
    await tab.evaluate(`document.querySelector('[data-focus="sort|name"]').focus()`);
    await tab.press('Enter');
    assert.equal(await tab.evaluate(focus), 'sort|name');
    assert.equal(await tab.evaluate(first), 'Docker');
    await tab.evaluate(`document.querySelector('[data-search]').focus()`);
    for (const key of 'slack') await tab.press(key);
    assert.deepEqual(await tab.evaluate(words('.tr button.hit')), ['Slack']);
    assert.equal(await tab.evaluate('document.activeElement.value'), 'slack');
    assert.equal(await tab.evaluate(`document.querySelector('.band-buttons .primary').disabled`), true);
    await tab.evaluate(`document.querySelector('.tr button.hit').focus()`);
    await tab.press('Enter');
    assert.equal(await tab.evaluate(headline), 'Slack selected');
    assert.match(await tab.evaluate(focus), /Slack\.app\|open/);
    assert.equal(await tab.evaluate(`document.querySelector('.band-buttons .primary').disabled`), false);
  },
  async 'apps: once Terminal is open the old list is gone; Homebrew is told apart'(tab, open) {
    await open('#/apps');
    await tab.waitFor(has('.tr button.hit'), 'the list');
    const opened = [200, { ok: true, opened: true, command: 'vole uninstall' }];
    const choose = async (name) => {
      // The app that was selected before the hand-off still is.
      if (await tab.evaluate(headline) !== `${name} selected`) await tab.evaluate(`[...document.querySelectorAll('.tr button.hit')].find((b) => b.textContent === '${name}').click()`);
      await tab.evaluate(`document.querySelector('.band-buttons .primary').click()`);
      await tab.waitFor(has('.command'), 'the hand-off');
      return tab.evaluate(`document.querySelector('.page').textContent`);
    };
    await tab.evaluate(spy + next('/api/terminal', [502, { error: 'No permission', command: 'vole' }], opened, opened));
    // Nothing was opened, so the list is still true.
    await choose('Slack');
    assert.deepEqual(await tab.evaluate(words('.band-buttons .btn')), ['Back to the list', 'Try again']);
    await tab.evaluate(`document.querySelector('.band-buttons .btn').click()`);
    assert.equal(await tab.evaluate(count('/api/apps')), 0);
    assert.match(await choose('Slack'), /its other files go to the Trash. You can put them back/);
    assert.deepEqual(await tab.evaluate(words('.band-buttons .btn')), ['Refresh the list']);
    // Coming back to the page reads the list again as well.
    await tab.evaluate(`location.hash = '#/history'`);
    await tab.waitFor(`document.title.startsWith('History')`);
    await tab.evaluate(`location.hash = '#/apps'`);
    await tab.waitFor(has('.tr button.hit'), 'the new list');
    assert.equal(await tab.evaluate(count('/api/apps')), 1);
    const text = await choose('Docker');
    assert.match(text, /Homebrew removes the app itself for good/);
    assert.doesNotMatch(text, /put them back/);
  },
  async 'apps: why Terminal did not open is a sentence'(tab, open, app) {
    await open('#/apps');
    await tab.waitFor(has('.tr button.hit'), 'the list');
    const uninstall = async () => {
      await tab.evaluate(`document.querySelector('.band-buttons .primary').click()`);
      await tab.waitFor(`${headline} === 'Terminal could not be opened'`);
      return tab.evaluate(`document.querySelector('.line').textContent`);
    };
    await tab.evaluate(`document.querySelector('.tr button.hit').click()`);
    // Another tab reads the list again, and the app is gone.
    app.engine('empty=1');
    assert.deepEqual((await ask(tab, '/api/apps')).body.apps, []);
    assert.equal(await uninstall(), 'That app is not in the list; refresh the list and try again. Nothing was changed.');
    await tab.evaluate(`document.querySelector('.band-buttons .btn').click()`);
    // macOS said no (macTerminal in terminal.go).
    await tab.evaluate(spy + next('/api/terminal', [502, { error: 'Vole is not allowed to control Terminal', detail: '31:40: execution error: Not authorized to send Apple events to Terminal. (-1743) exit status 1', command: 'vole uninstall' }]));
    assert.equal(await uninstall(), 'Vole is not allowed to control Terminal. Nothing was changed.');
    assert.match(await tab.evaluate(`document.querySelector('.disclosure').textContent`), /^Show what macOS said31:40: execution error/);
    // Trying again asks for the same app.
    await tab.evaluate(spy + next('/api/terminal', [200, { ok: true, opened: true, command: 'vole uninstall' }]));
    await tab.evaluate(`document.querySelector('.band-buttons .primary').click()`);
    await tab.waitFor(`${headline} === 'Continue in Terminal'`);
  },
  async 'apps: a list that comes late does not replace the message; two apps of one name'(tab, open) {
    await open('#/history');
    await tab.evaluate(spy + next('/api/terminal', [200, { ok: true, opened: true, command: 'vole uninstall' }]));
    await tab.evaluate(`{ const spied = window.fetch; window.__calls = 0; const app = (path) => ({ name: 'Notion', path, size: '1.0MB', size_bytes: 1e6, source: 'App', by_name: true });
      window.fetch = (path, init) => path !== '/api/apps' ? spied(path, init) : new Promise((r) => { window.__calls += 1;
        window.__answer = () => r(new Response(JSON.stringify({ apps: [app('/Applications/Notion.app'), app('/Applications/Old/Notion.app')] }), { status: 200 })); }); }`);
    await tab.evaluate(`location.hash = '#/apps'`);
    await tab.waitFor(`/Reading your apps/.test(${headline})`);
    // Leaving and coming back joins the request that is under way.
    await tab.evaluate(`location.hash = '#/history'`);
    await tab.waitFor(`document.title.startsWith('History')`);
    await tab.evaluate(`location.hash = '#/apps'`);
    await tab.waitFor(`/Reading your apps/.test(${headline})`);
    assert.equal(await tab.evaluate('window.__calls'), 1);
    await tab.evaluate(`document.querySelector('.band-buttons .btn').click()`);
    await tab.waitFor(has('.command'), 'the hand-off');
    await tab.evaluate('window.__answer()');
    await sleep(200);
    assert.equal(await tab.evaluate(headline), 'Continue in Terminal');
    // What came late was read before Terminal opened: read again.
    await tab.evaluate(`document.querySelector('.band-buttons .btn').click()`);
    await sleep(100);
    assert.equal(await tab.evaluate('window.__calls'), 2);
    await tab.evaluate('window.__answer()');
    await tab.waitFor(has('.tr button.hit'), 'the list');
    assert.deepEqual(await tab.evaluate(words('.tr:not(.th) .under')), ['Goes to the Trash \u00B7 /Applications/Notion.app', 'Goes to the Trash \u00B7 /Applications/Old/Notion.app']);
    // In a narrow window that is all that tells them apart.
    await tab.size(700, 500);
    assert.equal(await tab.evaluate(`document.querySelector('.narrow-only').checkVisibility()`), true);
    await tab.size(1100, 760);
    assert.equal(await tab.evaluate(`document.querySelector('.narrow-only').checkVisibility()`), false);
  },
  async 'apps: Terminal answers after the list; its answer is shown, and a second click sends nothing'(tab, open) {
    const buttons = `[...document.querySelectorAll('.page .btn')].map((b) => [b.textContent, b.getAttribute('aria-disabled')])`;
    const click = (label) => tab.evaluate(`[...document.querySelectorAll('.page .btn')].find((b) => b.textContent === '${label}').click()`);
    const opening = 'Opening Terminal…';
    for (const [status, body, said, left] of [
      [502, { error: 'Vole may not control Terminal', command: 'vole uninstall' }, 'Terminal could not be opened', ['Back to the list', 'Try again']],
      [200, { ok: true, opened: true, command: 'vole uninstall' }, 'Continue in Terminal', ['Refresh the list']],
    ]) {
      await open('#/history');
      // Both answers wait until the test gives them.
      await tab.evaluate(`{ const real = window.fetch; window.__sent = []; window.__give = {};
        window.fetch = (path, init) => { if (!['/api/apps', '/api/terminal'].includes(path)) return real(path, init);
          window.__sent.push(path); return new Promise((r) => { window.__give[path] = async (s, b) => r(b ? new Response(JSON.stringify(b), { status: s }) : await real(path, init)); }); };
        location.hash = '#/apps'; }`);
      await tab.waitFor(`/Reading your apps/.test(${headline})`);
      await click('Choose in Terminal');
      assert.deepEqual(await tab.evaluate(buttons), [[opening, 'true']]);
      await tab.evaluate(`window.__give['/api/apps']()`);
      await tab.waitFor(has('.tr button.hit'), 'the list');
      assert.deepEqual(await tab.evaluate(buttons), [['Refresh', null], ['Uninstall in Terminal', 'true'], [opening, 'true']]);
      await tab.evaluate(`document.querySelector('.tr button.hit').click()`);
      await click('Uninstall in Terminal');
      await click(opening);
      // Leaving the page and coming back is no way around it either.
      await tab.evaluate(`location.hash = '#/history'`);
      await tab.waitFor(`document.title.startsWith('History')`);
      await tab.evaluate(`location.hash = '#/apps'`);
      await tab.waitFor(has('.tr button.hit'), 'the list');
      await click(opening);
      assert.equal(await tab.evaluate(count('/api/terminal')), 1);
      await click('Refresh');
      await tab.waitFor(`/Reading your apps/.test(${headline})`);
      await tab.evaluate(`document.querySelector('.band-buttons .btn').focus()`);
      await tab.evaluate(`window.__give['/api/terminal'](${status}, ${JSON.stringify(body)})`);
      await tab.waitFor(`${headline} === '${said}'`, 'the answer');
      assert.equal(await tab.evaluate(`document.querySelector('.command').textContent`), 'vole uninstall');
      assert.equal(await tab.evaluate(focus), 'headline');
      assert.deepEqual(await tab.evaluate(words('.band-buttons .btn')), left);
      await tab.evaluate(`window.__give['/api/apps']()`);
      await sleep(200);
      assert.equal(await tab.evaluate(headline), said, 'the late list replaces nothing');
    }
  },
});
