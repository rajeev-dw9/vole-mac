// What the browser tests share: the app with the fake engine, a tab, and the
// expressions the tests ask the page (README, "Tests").
//
//   node --test uitest/browser/*.test.mjs
//
// Every file is a process of its own with its own app, home folder and
// browser, so the files run side by side.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openBrowser, has, sleep } from '../browser.mjs';

export { has, sleep };

const APP_DIR = fileURLToPath(new URL('../..', import.meta.url));
export const ENGINE = join(APP_DIR, 'testdata/engine');

// Starts voleapp on a throwaway home folder. VOLEAPP names a program that was
// built already. --record: these tests press the buttons that open Terminal,
// Finder and the browser, so on a Mac too the app must open none of them. A
// voleapp that does not know the flag does not start.
export async function startApp(settings = '', { engineDir = ENGINE } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'vole-uitest-'));
  const engine = (lines) => writeFileSync(join(home, '.vole-fake-home'), `${lines}\n`);
  engine(settings);
  let program = process.env.VOLEAPP;
  const built = program ? '' : mkdtempSync(join(tmpdir(), 'vole-uitest-app-'));
  if (built) {
    program = join(built, 'voleapp');
    execFileSync('go', ['build', '-o', program, '.'], { cwd: APP_DIR, stdio: 'inherit' });
  }
  const server = spawn(program, ['--record', '--engine', engineDir], { env: { ...process.env, HOME: home }, stdio: ['ignore', 'pipe', 'ignore'] });
  const ended = new Promise((r) => { server.on('exit', r); });
  const url = await new Promise((resolve, reject) => {
    let said = '';
    server.stdout.on('data', (chunk) => {
      said += chunk;
      const m = /http:\/\/\S+/.exec(said);
      if (m) resolve(m[0]);
    });
    ended.then((code) => reject(new Error(`voleapp ended with ${code}`)));
  });
  return {
    url, // the one-time link
    base: new URL(url).origin,
    home,
    engine, // the settings of the fake engine from now on, see its header
    asked: () => { try { return readFileSync(join(home, '.vole-fake-args'), 'utf8').trim().split('\n'); } catch { return []; } },
    async stop() {
      server.kill();
      await ended;
      for (const dir of [home, built].filter(Boolean)) rmSync(dir, { recursive: true, force: true });
    },
  };
}

export async function openPage(tab, app, where) {
  await tab.goto('about:blank');
  await tab.goto(`${app.base}/${where}`);
  await tab.waitFor(has('.headline'), where);
}

// tests: { name: async (tab, open, app) => ... }, one after the other in one
// tab. open('?auto=1#/clean') loads a page afresh. No test may leave a
// complaint of the browser behind.
export function browserTests(tests, { settings = 'delay=0.05' } = {}) {
  let app, browser, tab;
  before(async () => {
    app = await startApp(settings);
    browser = await openBrowser();
    tab = await browser.newTab();
    app.newTab = browser.newTab;
    await tab.goto(app.url);
    await tab.waitFor(has('.sidebar nav a'), 'the app to start');
    assert.doesNotMatch(await tab.evaluate('location.href'), /t=|k=/, 'the secrets leave the address');
  });
  after(async () => { await browser?.close(); await app?.stop(); });
  const open = (where) => openPage(tab, app, where);
  for (const [name, run] of Object.entries(tests)) {
    test(name, { timeout: 60000 }, async () => {
      app.engine(settings);
      await tab.size();
      tab.problems.length = 0;
      await run(tab, open, app);
      assert.deepEqual(tab.problems, []);
    });
  }
}

export const focus = 'document.activeElement.dataset.focus || document.activeElement.className || document.activeElement.tagName';
export const headline = `document.querySelector('.headline').textContent`;
export const count = (path) => `window.__sent.filter((x) => x === ${JSON.stringify(path)}).length`;
export const words = (sel) => `[...document.querySelectorAll(${JSON.stringify(sel)})].map((e) => e.textContent)`;
// Counts requests by path. __next[path] lists what happens to the next ones:
// 'fail' never sends it, 'drop' sends it and loses the answer, [status, body]
// answers in the server's place.
export const spy = `{ const real = window.fetch; window.__sent = []; window.__next = {};
  const lost = () => { throw new TypeError('Load failed'); };
  window.fetch = async (path, init) => { window.__sent.push(path); const what = window.__next[path]?.shift();
    if (what === 'fail') lost();
    if (Array.isArray(what)) return new Response(JSON.stringify(what[1]), { status: what[0] });
    const res = await real(path, init); return what === 'drop' ? lost() : res; }; }`;
export const next = (path, ...what) => `window.__next[${JSON.stringify(path)}] = ${JSON.stringify(what)};`;
// A request as the page itself makes it; { status, body }.
export const ask = (tab, path, body) => tab.evaluate(`fetch(${JSON.stringify(path)}, { method: ${body ? "'POST'" : "'GET'"},
  headers: { 'X-Vole': sessionStorage.getItem('vole-token'), 'Content-Type': 'application/json' }, body: ${body ? `JSON.stringify(${JSON.stringify(body)})` : 'undefined'} })
  .then(async (r) => ({ status: r.status, body: await r.json() }))`);
// A new scan of the page's kind, up to its review.
export async function scanAgain(tab) {
  await tab.waitFor(has('.band-buttons [data-refresh]'));
  await tab.evaluate(`document.querySelector('.band-buttons [data-refresh]').click()`);
  await tab.waitFor(`!${has('.ledger')} && ${has('.disclosure')} && ${has('.band-buttons .primary')}`, 'the review');
}
// Presses the page's red button by way of the confirmation, with the keyboard.
export async function confirmByKeyboard(tab) {
  await tab.evaluate(`document.querySelector('.band-buttons .primary').focus()`);
  await tab.press('Enter');
  await tab.waitFor(has('dialog[open]'));
  await tab.press('Tab');
  await tab.press(' ');
}
export const press = (tab, label) => tab.evaluate(`[...document.querySelectorAll('.page button')].find((b) => b.textContent === ${JSON.stringify(label)}).click()`);
