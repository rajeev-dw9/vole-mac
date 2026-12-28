// History: `vole history --json` as runs by day, each with what it removed,
// moved to the Trash, left alone or failed on.
import { api } from '../api.js';
import { h, icon, name } from '../dom.js';
import { formatBytes, formatCount, formatWhen, plural, sentence, tildePath } from '../format.js';
import { historyViewModel, matches } from '../model.js';
import { createTable } from '../table.js';
import { pageShell, button, footnote, head, messageView, searchField } from '../ui.js';

const ITEMS_SHOWN = 100; // of one run

const COLUMNS = [
  { key: 'name', label: 'Run', width: 'minmax(200px, 2fr)' },
  { key: 'what', label: 'What happened', width: 'minmax(0, 3fr)', under: true },
  { key: 'time', label: 'Time', width: '56px', num: true },
  { key: 'size', label: 'Size', width: '88px', num: true },
];

const clockTime = (at) => (at ? new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : '');

export function mount(ctx) {
  const shell = pageShell(ctx.main, { title: 'History' });
  const home = ctx.about.home || '';
  const demo = ctx.params.get('demo') === 'working';
  let alive = true;
  let reading = false;
  let vm = null;
  let query = '';
  // Made once, so that a refresh keeps the search and the opened runs.
  const table = createTable({ label: 'Runs of Vole', columns: COLUMNS });
  const none = footnote('');
  const search = searchField({ label: 'Search files and runs', onInput: (text) => { query = text; draw(); } });

  const refresh = (label, primary = false) => button(label, { primary, refresh: true, onClick: load });

  // The opened part of a run: each thing it handled, whole paths, failures first.
  function itemList(items, more) {
    const hidden = Math.max(0, items.length - ITEMS_SHOWN) + more;
    return h('ul', { class: 'log-items' },
      items.slice(0, ITEMS_SHOWN).map((it) => h('li', {},
        h('span', { class: /^[/~]/.test(it.name) ? 'mono' : null }, name(tildePath(it.name, home))),
        h('span', { class: `result ${it.state}` }, it.state === 'failed' ? icon('cross', 'icon small') : null, h('span', {}, it.word)),
        h('span', { class: 'num' }, it.bytes > 0 ? formatBytes(it.bytes) : ''))),
      hidden > 0 ? h('li', { class: 'more' }, `${formatCount(hidden)} more ${hidden === 1 ? 'is' : 'are'} named only in the log file`) : null);
  }

  // With a search: only the runs and items that contain it, opened. A path
  // may be typed as it is shown here or as Finder and the log write it.
  function rows() {
    const q = query.trim();
    const hit = (text) => matches(tildePath(text, home), q) || matches(text, q);
    const out = [];
    for (const day of vm.days) {
      const runs = [];
      for (const run of day.runs) {
        const all = !q || hit(run.title);
        const items = all ? run.items : run.items.filter((it) => hit(it.name));
        if (!all && !items.length) continue;
        runs.push({
          id: q ? `${run.id}?` : run.id, name: run.title, mark: run.state, open: !all,
          details: items.length ? () => itemList(items, all ? run.more ?? 0 : 0) : null,
          cells: { what: run.detail, time: clockTime(run.at), size: run.size },
        });
      }
      if (runs.length) out.push({ id: `day:${day.label}`, name: day.label, strong: true, divider: out.length > 0, mark: 'none', cells: {} }, ...runs);
    }
    return out;
  }

  function draw() {
    const list = rows();
    table.update({ rows: list });
    table.el.hidden = !list.length;
    none.hidden = Boolean(list.length);
    none.textContent = list.length ? '' : 'Nothing listed here has that name. The log files may go back further.';
  }

  function show() {
    if (!vm.days.length) {
      shell.setTools();
      shell.setBody(head({ headline: 'Nothing recorded yet', line: 'What Vole removes or changes on this Mac is listed here, run by run.' }));
      shell.setButtons(refresh('Refresh'), button('Open Clean', { primary: true, onClick: () => { location.hash = '#/clean'; } }));
      shell.setStatus('');
      return;
    }
    draw();
    if (!search.isConnected) shell.setTools(search); // putting it back would take the keyboard out of it
    const line = vm.last ? [name(vm.last.title), `, ${formatWhen(vm.last.started)}. ${vm.last.detail}.`] : '';
    shell.setBody(
      head({ headline: vm.headline || 'What Vole did on this Mac', line, tone: vm.tone }),
      table.el, none,
      footnote('What is in the Trash can be put back from there. What was removed cannot be restored.'),
      vm.logs.length ? h('p', { class: 'footnote logs' }, 'Complete record: ', vm.logs.map((l, i) => [i ? ' and ' : '', h('span', { class: 'mono' }, name(tildePath(l, home)))])) : null,
    );
    shell.setButtons(refresh('Refresh'));
    shell.setStatus(vm.limited ? `The newest ${plural(vm.count, 'run')}` : plural(vm.count, 'run'), `Read at ${clockTime(Date.now())}`);
  }

  async function load() {
    if (reading) return;
    reading = true;
    if (!shell.body.childElementCount) shell.setHead({ headline: 'Reading…', line: '' });
    try {
      if (demo) return;
      const data = await api.get('/api/history');
      if (!alive) return;
      vm = historyViewModel(data);
      show();
      if (seen) shell.announceHead();
      seen = true;
    } catch (err) {
      if (!alive) return;
      shell.setTools();
      shell.setBody(messageView('History could not be read', sentence(err.message.replace(/^History could not be read: */i, '')), { failed: true }));
      shell.setButtons(refresh('Try again', true));
      shell.setStatus('');
    } finally {
      reading = false;
    }
  }
  let seen = false;

  load();
  return () => { alive = false; };
}
