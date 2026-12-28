// The end of things: Vole quits, dies, forgets the page, or loses its engine.
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { openBrowser } from '../browser.mjs';
import { ENGINE, has, openPage, startApp } from './harness.mjs';

let browser;
before(async () => { browser = await openBrowser(); });
after(async () => { await browser?.close(); });
async function start(t, options) {
  const app = await startApp('', options);
  t.after(() => app.stop());
  const tab = await browser.newTab();
  t.after(() => tab.close());
  await tab.goto(app.url);
  await tab.waitFor(has('.headline'));
  return { app, tab };
}
const title = `document.querySelector('.plain-message h1')?.textContent`;

test('Quit Vole asks nothing, stops the server and says what to do', async (t) => {
  const { app, tab } = await start(t);
  await tab.evaluate(`document.getElementById('menu-button').click()`);
  await tab.evaluate(`[...document.querySelectorAll('.menu button')].find((b) => b.textContent === 'Quit Vole').click()`);
  await tab.waitFor(`${title} === 'Vole has quit'`);
  await assert.rejects(fetch(app.base));
  assert.equal(await tab.evaluate(`document.querySelectorAll('.sidebar').length`), 0);
});

test('a server that is gone is noticed, also in the middle of a scan', async (t) => {
  const { app, tab } = await start(t);
  app.engine('delay=1');
  await openPage(tab, app, '#/clean');
  await tab.evaluate(`document.querySelector('.band-buttons [data-refresh]').click()`);
  await tab.waitFor(has('.ledger'));
  await app.stop();
  await tab.waitFor(`${title} === 'Vole has stopped'`, 'the message', 25000);
  assert.match(await tab.evaluate(`document.querySelector('.plain-message').textContent`), /Open Vole again to continue/);
});

test('a page without its secret shows nothing of the Mac', async (t) => {
  const { app, tab } = await start(t);
  await tab.evaluate('sessionStorage.clear()');
  await tab.goto('about:blank');
  await tab.goto(`${app.base}/#/clean`);
  await tab.waitFor(`${title} === 'This page is no longer connected'`);
  assert.equal(await tab.evaluate(has('.table')), false);
});

test('the launch link works once', async (t) => {
  const { app } = await start(t);
  const again = await fetch(app.url, { redirect: 'manual' });
  assert.notEqual(again.status, 303);
  assert.equal(again.headers.get('set-cookie'), null);
});

test('an engine that was moved away is named, and no page pretends to work', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'vole-uitest-engine-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  cpSync(ENGINE, join(folder, 'engine'), { recursive: true });
  const { app, tab } = await start(t, { engineDir: join(folder, 'engine') });
  renameSync(join(folder, 'engine'), join(folder, 'elsewhere'));
  await tab.goto('about:blank');
  await tab.goto(`${app.base}/#/clean`);
  await tab.waitFor(`${title} === 'The Vole engine is missing'`);
  assert.equal(await tab.evaluate(has('.btn')), false);
});
