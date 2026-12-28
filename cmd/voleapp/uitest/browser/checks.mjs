// What must be true of every page in every state, at every window size.
// Returns what is wrong, in words; the tests expect an empty list.
export const lookOver = `(() => {
  const wrong = [];
  const seen = (e) => e.checkVisibility() && getComputedStyle(e).visibility !== 'hidden' && e.getBoundingClientRect().width > 1;
  const words = (e) => (e.getAttribute('aria-label') || e.textContent || e.title || '').trim();
  const say = (e) => e.tagName.toLowerCase() + '.' + e.getAttribute('class') + ' "' + words(e).slice(0, 40) + '"';
  const dialog = document.querySelector('dialog[open]');
  for (const e of document.querySelectorAll('body, .scroller, .statusline, .band, .tools, dialog[open], .notice')) {
    if (e.scrollWidth > e.clientWidth + 1) wrong.push('too wide: ' + say(e));
  }
  for (const e of document.querySelectorAll('button, a, input, summary')) {
    if (!seen(e)) continue;
    const box = e.getBoundingClientRect();
    if (!words(e) && !e.labels?.length) wrong.push('no name: ' + say(e));
    if (box.left < -1 || box.right > innerWidth + 1) wrong.push('outside the window: ' + say(e));
    if (e.matches('.btn') && e.scrollWidth > e.clientWidth + 1) wrong.push('words cut off: ' + say(e));
  }
  // A dialog has to keep its buttons in sight, whatever its text.
  if (dialog) for (const e of dialog.querySelectorAll('.dialog-buttons .btn')) {
    const box = e.getBoundingClientRect();
    if (box.top < 0 || box.bottom > innerHeight + 1) wrong.push('button out of sight: ' + say(e));
  }
  const main = [...document.querySelectorAll('.page .btn.primary')].filter(seen);
  if (main.length > 1) wrong.push('more than one main button: ' + main.map(say).join(', '));
  if (main.length && main[0].nextElementSibling) wrong.push('the main button is not the last: ' + say(main[0]));
  if ([...document.querySelectorAll('.btn.destructive')].some((e) => !e.closest('dialog'))) wrong.push('red outside a dialog');
  const text = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (text.nextNode()) {
    const [t, e] = [text.currentNode.data, text.currentNode.parentElement];
    if (!t.trim() || !e || e.closest('script, noscript, svg')) continue;
    if (!e.closest('.report, .command') && /undefined|NaN|\\[object|\\bnull\\b|Infinity/.test(t)) wrong.push('not a word: "' + t.slice(0, 60) + '"');
    if (/\\bMole\\b/.test(t) && !/Mole CLI|Mole project/.test(t)) wrong.push('the other name: "' + t.slice(0, 60) + '"');
    if (seen(e) && parseFloat(getComputedStyle(e).fontSize) < 11.99) wrong.push('small text: ' + say(e) + ' ' + getComputedStyle(e).fontSize);
  }
  if (!document.querySelector('.headline')?.textContent.trim()) wrong.push('no headline');
  // Words of the band and its buttons never lie on each other.
  const [a, b] = ['.band-text', '.band-buttons'].map((s) => document.querySelector(s)?.getBoundingClientRect());
  if (a && b && b.width && a.right > b.left + 1 && a.bottom > b.top + 1 && b.bottom > a.top + 1) wrong.push('the band overlaps its buttons');
  // Neither do the cells of a table row.
  for (const row of document.querySelectorAll('.table .tr')) {
    const cells = [...row.querySelectorAll(':scope > .cell')].filter(seen).map((c) => c.getBoundingClientRect());
    for (let i = 0; i < cells.length; i++) for (let j = i + 1; j < cells.length; j++) {
      const [x, y] = [cells[i], cells[j]];
      if (x.right > y.left + 1 && y.right > x.left + 1 && x.bottom > y.top + 1 && y.bottom > x.top + 1) wrong.push('cells overlap: ' + say(row));
    }
  }
  return [...new Set(wrong)];
})()`;
