// Somebody who clicks and types without looking: whatever happens, no error,
// no broken page, and never a command that was not confirmed in the dialog.
// MONKEY_SEED repeats a run, MONKEY_SECONDS makes it longer.
import assert from 'node:assert/strict';
import { ask, browserTests, has, openPage } from './harness.mjs';
import { lookOver } from './checks.mjs';

const SECONDS = Number(process.env.MONKEY_SECONDS) || 25;
const SETTINGS = ['', '', 'delay=0.1', 'delay=0.4', 'empty=1', 'cut=clean', 'die=optimize', 'fail=clean', 'fail=history', 'taskfail=1', 'fail=analyze', 'cut=purge'];
const SIZES = [[1100, 760], [1100, 760], [820, 620], [700, 500], [350, 250, 2]];
const KEYS = ['Tab', 'Tab', 'Enter', ' ', 'Escape', 'ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'a', '/', '~'];

function dice(seed) {
  let a = seed >>> 0;
  return (n) => { a = (a + 0x6D2B79F5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; };
}
// Notes every request to Terminal, and whether the dialog's button had just
// been pressed. Quit Vole does nothing here, also by keyboard: it would end the
// run (lifecycle.test.mjs has it).
const watch = `{ const real = window.fetch; window.__terminal = []; let agreed = 0;
  document.addEventListener('click', (e) => { if (e.target.closest?.('.menu button')?.textContent === 'Quit Vole') e.stopImmediatePropagation();
    if (e.target.closest?.('dialog .dialog-buttons .btn:last-child')) agreed = performance.now(); }, true);
  window.fetch = (path, init) => { if (path === '/api/terminal') { const body = JSON.parse(init.body);
    window.__terminal.push({ ...body, agreed: performance.now() - agreed < 1000 }); } return real(path, init); }; }`;

async function monkey(tab, app, seed) {
  const roll = dice(seed);
  const did = [];
  let sent = 0;
  await openPage(tab, app, '#/clean');
  await tab.evaluate(watch);
  const check = async () => {
    assert.deepEqual(tab.problems, []);
    for (const t of (await tab.evaluate('window.__terminal ?? []')).slice(sent)) {
      sent += 1;
      if (['clean', 'optimize'].includes(t.action)) assert.ok(t.confirmed && t.preview && t.agreed, `not confirmed: ${JSON.stringify(t)}`);
    }
  };
  try {
    for (const end = Date.now() + SECONDS * 1000; Date.now() < end;) {
      const what = roll(20);
      if (what === 0) { app.engine(SETTINGS[roll(SETTINGS.length)]); did.push('settings'); }
      else if (what === 1) { const size = SIZES[roll(SIZES.length)]; did.push(`size ${size}`); await tab.size(...size); }
      else if (what === 2) { did.push('back'); await tab.evaluate(`history.length > 2 && document.title.includes('Vole') && location.hash !== '#/clean' && history.back()`); }
      else if (what < 8) { const key = KEYS[roll(KEYS.length)]; did.push(`key ${key}`); await tab.press(key); }
      else if (what < 9) { const n = String(1 + roll(8)); did.push(`page ${n}`); await tab.press(n, { code: `Digit${n}`, alt: true }); }
      else {
        did.push(await tab.evaluate(`(() => { const root = document.querySelector('dialog[open]') ?? document.querySelector('.menu') ?? document;
          const all = [...root.querySelectorAll('button, a, input, summary, .tr .hit')].filter((e) => e.checkVisibility() && !e.disabled);
          const e = all[${roll(1e6)} % (all.length || 1)]; if (!e) return 'nothing';
          const what = 'click ' + (e.getAttribute('aria-label') || e.textContent || e.placeholder || e.dataset.focus || '').slice(0, 40);
          if (e.matches('input:not([type=checkbox])')) e.focus(); e.click(); return what; })()`));
      }
      await check();
      if (did.length % 10 === 0) assert.deepEqual(await tab.evaluate(`document.querySelector('.headline') ? ${lookOver} : []`), []);
    }
    // It still works.
    app.engine('');
    await tab.size();
    assert.equal((await ask(tab, '/api/about')).status, 200);
    await openPage(tab, app, '#/history');
    await tab.waitFor(has('.tr .hit'), 'History after all that');
  } catch (err) {
    err.message += `\nMONKEY_SEED=${seed}, the last of ${did.length} steps: ${did.slice(-12).join('; ')}`;
    throw err;
  }
  console.log(`seed ${seed}: ${did.length} steps, ${sent} hand-offs`);
}

const seed = Number(process.env.MONKEY_SEED) || (Date.now() % 1e6);
browserTests({
  async 'clicking and typing at random breaks nothing'(tab, open, app) { await monkey(tab, app, seed); },
}, { settings: '' });
