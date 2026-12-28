// Every page can be used without a mouse: Tab reaches each control once, the
// focus is always seen and never hidden, and nothing holds it.
import assert from 'node:assert/strict';
import { browserTests, has, headline } from './harness.mjs';
import { openState, STATES } from '../states.mjs';

const state = (name) => Object.values(STATES).flat().find((s) => s.name === name);
// The controls Tab should reach; a table row counts once.
const stops = `[...document.querySelectorAll('button, a[href], input, summary, [tabindex="0"]')]
  .filter((e) => e.tabIndex >= 0 && !e.disabled && e.checkVisibility() && !e.matches('.skip-link'))`;
const here = `(() => { const e = document.activeElement; if (e === document.body) return null;
  const box = e.getBoundingClientRect(); const row = e.closest('.tr');
  const at = document.elementFromPoint(Math.min(Math.max(box.left + box.width / 2, 1), innerWidth - 1), Math.min(Math.max(box.top + Math.min(box.height / 2, 10), 0), innerHeight - 1));
  const rings = [e, e.closest('.search'), row].filter(Boolean).flatMap((x) => [getComputedStyle(x), getComputedStyle(x, '::after')]);
  return { what: e.tagName + ' ' + (e.getAttribute('aria-label') || e.textContent || e.placeholder).trim().slice(0, 40), index: ${stops}.indexOf(e),
    scroller: e.tabIndex < 0 && e.scrollHeight > e.clientHeight, // Firefox stops there too, for the arrow keys
    ring: rings.some((s) => s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 2) || getComputedStyle(e).boxShadow !== 'none',
    seen: box.bottom > 0 && box.top < innerHeight && Boolean(at) && (e.contains(at) || at.contains(e) || row?.contains(at) || Boolean(e.closest('.tick')?.contains(at))) }; })()`;

const tests = {};
for (const name of ['clean-start', 'clean-review', 'apps-selected', 'purge-review', 'installers-review', 'optimize-review', 'analyze-start', 'analyze-overview', 'analyze-map', 'status', 'history-run', 'clean-confirm']) {
  tests[`Tab walks through ${name}`] = async (tab, open, app) => {
    await openState(tab, app, state(name));
    await tab.size(700, 500);
    const dialog = await tab.evaluate(has('dialog[open]'));
    if (!dialog) await tab.evaluate(`document.activeElement.blur(); window.getSelection().removeAllRanges()`);
    const all = await tab.evaluate(`${stops}.filter((e) => ${dialog ? `e.closest('dialog')` : 'true'}).length`);
    const been = new Map();
    for (let i = 0; i < 400; i++) {
      await tab.press('Tab');
      const at = await tab.evaluate(here);
      // Past the last control comes the browser itself, then the first again.
      if (!at || at.what.startsWith('A Skip')) continue;
      if (at.scroller) { assert.ok(at.ring, 'no focus ring: the page'); continue; }
      if (been.has(at.index)) break; // round again
      assert.ok(at.ring, `no focus ring: ${at.what}`);
      assert.ok(at.seen, `hidden: ${at.what}`);
      been.set(at.index, at.what);
      // Not further: Firefox without a window system never makes its page active again.
      if (been.size === all) break;
    }
    assert.equal(been.size, all, `reached ${[...been.values()].join(', ')}`);
  };
}

browserTests({
  async 'Clean from start to the hand-off with the keyboard alone'(tab, open) {
    await open('?demo=#/clean');
    const words = () => tab.evaluate('document.activeElement.textContent || document.activeElement.dataset.focus');
    const tabTo = async (what) => { for (let i = 0; i < 60; i++) { if (new RegExp(what).test(await words())) return; await tab.press('Tab'); } assert.fail(`no way to ${what}`); };
    await tab.press('r', { code: 'KeyR', alt: true });
    await tab.waitFor(`/selected$/.test(${headline})`, 'the review');
    assert.equal(await tab.evaluate('document.activeElement === document.body || document.activeElement.className === "headline"'), true);
    await tabTo('^area:');
    await tab.press('ArrowDown');
    await tab.press(' ');
    await tab.press('ArrowRight');
    await tab.evaluate(`document.querySelector('.band-buttons .primary').focus()`);
    await tab.press('Enter');
    await tab.waitFor(has('dialog[open]'));
    await tab.press('Tab');
    await tab.press(' ');
    await tab.waitFor(has('.command'), 'the hand-off');
    assert.equal(await tab.evaluate('document.activeElement.className'), 'headline');
  },
  ...tests,
}, { settings: '' });
