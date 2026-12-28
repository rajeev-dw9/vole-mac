// Text from the engine and names from the disk are only ever text: markup in
// them is shown, not run, and a name cannot reorder the words around it.
import assert from 'node:assert/strict';
import { browserTests, has, scanAgain, sleep } from './harness.mjs';

const EVIL = `<img src=x onerror="window.__xss=1"><script>window.__xss=2</script>'"&amp;`;
const RTL = '\u202Egpj.exe';
// Adds markup to every name, label, note and path the server sends.
const poison = `{ const real = window.fetch; const EVIL = ${JSON.stringify(EVIL + RTL)};
  const KEEP = new Set(['state', 'kind', 'scan_status', 'outcome', 'size', 'command', 'status', 'time', 'started_at', 'ended_at', 'collected_at', 'process_collected_at', 'mount', 'pressure', 'source']);
  const walk = (v, key) => Array.isArray(v) ? v.map((x) => walk(x, key))
    : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, k)]))
    : typeof v === 'string' && v && !KEEP.has(key) ? v + EVIL : v;
  window.fetch = async (path, init) => {
    const res = await real(path, init);
    if (!/^\\/api\\/(preview|apps|analyze|status|history|purge-paths|terminal)/.test(path)) return res;
    return new Response(JSON.stringify(walk(await res.json(), '')), { status: res.status, headers: { 'Content-Type': 'application/json' } }); }; }`;

async function harmless(tab, what) {
  await sleep(150);
  const found = await tab.evaluate(`({ ran: window.__xss ?? 0,
    made: [...document.querySelectorAll('#app img, #app script, #app iframe, #app object, dialog img, dialog script')].filter((e) => e.getAttribute('src') !== '/vole-mark.svg').length,
    handlers: [...document.querySelectorAll('*')].filter((e) => [...e.attributes].some((a) => /^on/i.test(a.name))).length,
    links: [...document.querySelectorAll('a')].filter((a) => !/^#/.test(a.getAttribute('href'))).length,
    shown: document.body.innerText.includes('onerror="window.__xss=1"'),
    turned: [...document.querySelectorAll('.page *, dialog *')].flatMap((e) => [...e.childNodes])
      .filter((n) => n.nodeType === 3 && /\\u202E/.test(n.data)).map((n) => n.parentElement.className + ': ' + n.data.slice(0, 60)) })`);
  assert.deepEqual(found, { ran: 0, made: 0, handlers: 0, links: 0, shown: true, turned: [] }, what);
}

browserTests({
  async 'hostile names on every page are text'(tab, open) {
    await open('#/components');
    await tab.evaluate(poison);
    const visit = async (page) => {
      await tab.evaluate(`location.hash = '#/${page}'`);
      await tab.waitFor(`document.querySelector('#nav a[href="#/${page}"] .label').textContent === document.getElementById('page-title')?.textContent`);
    };
    // The names of sections and apps are part of what makes a page work, so
    // each page is only looked at, and opened where it can be.
    for (const page of ['clean', 'optimize', 'purge', 'installers']) {
      await visit(page);
      await scanAgain(tab);
      await tab.evaluate(`document.querySelectorAll('.table button.chev[aria-expanded=false], .table button.hit[aria-expanded=false]').forEach((b) => b.click())`);
      await harmless(tab, page);
    }
    await visit('clean');
    await tab.waitFor(has('.th .tick input'));
    await tab.evaluate(`document.querySelectorAll('.tr:not(.th) .tick input').forEach((i) => { if (!i.checked) i.click(); }); document.querySelector('.band-buttons .primary').click()`);
    await tab.waitFor(has('dialog[open]'));
    await harmless(tab, 'the confirmation');
    await tab.evaluate(`document.querySelector('dialog .btn').click()`);
    await visit('apps');
    await tab.waitFor(has('.tr button.hit'));
    await tab.evaluate(`document.querySelector('.tr button.hit').click(); document.querySelector('.tr button.chev').click()`);
    await harmless(tab, 'apps');
    await visit('analyze');
    await tab.evaluate(`document.querySelector('.band-buttons .primary').click()`);
    await tab.waitFor(has('.sizes'));
    await harmless(tab, 'analyze');
    await tab.evaluate(`document.querySelector('.segmented button:last-child').click()`);
    await harmless(tab, 'the map');
    await visit('status');
    await tab.waitFor(has('.tr button.hit'));
    await tab.evaluate(`document.querySelectorAll('.tr button.hit').forEach((b) => b.click())`);
    await harmless(tab, 'status');
    await visit('history');
    await tab.waitFor(has('.tr button.hit'));
    await tab.evaluate(`document.querySelectorAll('.tr button.hit[aria-expanded=false]').forEach((b) => b.click())`);
    await harmless(tab, 'history');
  },
  async 'a real file with such a name is measured, shown and revealed'(tab, open, app) {
    const { mkdirSync, writeFileSync } = await import('node:fs');
    mkdirSync(`${app.home}/odd`);
    writeFileSync(`${app.home}/odd/<img src=x onerror=alert(1)> ${RTL}`, 'x'.repeat(9000));
    await open(`?auto=1&path=${encodeURIComponent(`${app.home}/odd`)}#/analyze`);
    await tab.waitFor(has('.sizes .tr:not(.th)'));
    assert.match(await tab.evaluate(`document.querySelector('.sizes .tr:not(.th)').textContent`), /<img src=x onerror=alert\(1\)> \[U\+202E\]gpj\.exe/);
    await tab.evaluate(`document.querySelector('.sizes button.reveal').click()`);
    await sleep(200);
    assert.equal(await tab.evaluate(`document.querySelectorAll('.toast.failed').length`), 0);
  },
}, { settings: '' });
