// Apps: the engine's own list (`vole uninstall --list`). Selecting an app
// offers `vole uninstall -- <path>` in Terminal, where the engine lists every
// file and asks. This page removes nothing.
import { api } from '../api.js';
import { h, name } from '../dom.js';
import { formatAgo, plural, sentence } from '../format.js';
import { appsViewModel } from '../model.js';
import { openInTerminal, terminalMessage } from '../flow.js';
import { createTable } from '../table.js';
import { pageShell, head, button, searchField, detailView, footnote } from '../ui.js';

// The last list and the request for a new one outlive the page: the engine
// can take a while, and coming back must not start it a second time.
let cache = null; // {apps, at}
let pending = null;

function read() {
  if (pending) return pending;
  const mine = api.get('/api/apps').then((data) => {
    // Forgotten in between: an app may have been removed since.
    if (pending === mine) cache = { apps: Array.isArray(data?.apps) ? data.apps : [], at: Date.now() };
  }).finally(() => { if (pending === mine) pending = null; });
  pending = mine;
  return mine;
}
function forget() { cache = null; pending = null; }

// The hand-off under way: {app, answer}, app null for the engine's own
// picker. macOS may first ask whether Vole may control Terminal, which can
// take minutes, so it too outlives the page; a second one would open a second
// window that uninstalls the same app.
let handing = null;

function handOff(app) {
  const answer = openInTerminal('uninstall', app?.byName ? { path: app.path } : {}).then((outcome) => {
    handing = null; // first: the pages that wait for the answer draw next
    // It may be running now, so the list no longer holds. A Terminal that did
    // not open has changed nothing.
    if (outcome.opened || outcome.unsure) forget();
    return outcome;
  });
  handing = { app, answer };
}

const BREW_RULE = 'Homebrew removes the app itself for good. Its other files go to the Trash.';
const TRASH_RULE = 'The app and its other files go to the Trash.';

// What Terminal does next, for this app or for the engine's own picker.
function handedTexts(app) {
  const rule = !app ? 'Apps and their files go to the Trash. Only apps installed by Homebrew are removed for good, by Homebrew.'
    : app.homebrew ? `${BREW_RULE} You can install it again with Homebrew.` : `${TRASH_RULE} You can put them back from there.`;
  return {
    opened: [
      app?.byName ? 'Terminal lists every file first. Enter removes them, Esc cancels.' : 'Pick the apps in Terminal. It lists every file first; Enter removes them, Esc cancels.',
      `${rule} Personal data is kept unless you press D there and choose it.`,
      'When Terminal has finished, refresh the list here.',
    ],
    elsewhere: 'It lists every file it would remove and asks before it removes anything.',
  };
}

export function mount(ctx) {
  const shell = pageShell(ctx.main, { title: 'Apps' });
  let query = '';
  let sort = { key: 'size', dir: 'desc' };
  let selected = '';
  // Counts what the page shows. A list that arrives late must not replace
  // what the person is reading by then.
  let view = 0;
  let clock = null;
  let mounted = true;
  let openers = []; // the buttons on the page that open Terminal

  function show() {
    view += 1;
    clearInterval(clock);
    openers = [];
    shell.setTools();
    shell.setStatus('');
    return view;
  }

  // Not `disabled`: that would drop the keyboard's place on the page.
  function markBusy({ el, picks }) {
    el.setAttribute('aria-disabled', 'true');
    if (picks === !handing.app) el.textContent = 'Opening Terminal…';
  }
  // A button that opens Terminal for the app that app() gives, or for the
  // engine's own picker.
  function opener(label, { app, ...options } = {}) {
    const el = button(label, { ...options, onClick: () => { if (!handing) { handOff(app ? app() : null); follow(); } } });
    openers.push({ el, picks: !app });
    if (handing) markBusy(openers.at(-1));
    return el;
  }

  // The list may arrive or be read again meanwhile; the answer is shown over
  // whatever the page holds by then.
  async function follow() {
    openers.forEach(markBusy);
    const { app, answer } = handing;
    const outcome = await answer;
    if (!mounted) return;
    show();
    shell.setBody(terminalMessage(outcome, handedTexts(app)));
    shell.setButtons(
      cache ? button('Back to the list', { onClick: showList }) : null,
      outcome.retry ? opener('Try again', { primary: true, app: app ? () => app : null })
        : button('Refresh the list', { primary: true, refresh: true, onClick: load }));
    shell.announceHead();
  }

  function showList() {
    show();
    const { apps, at } = cache;
    const choose = opener('Choose several in Terminal', { title: 'Opens a list of all apps in Terminal, where you can pick more than one' });
    const refresh = button('Refresh', { refresh: true, onClick: load });
    const go = opener('Uninstall in Terminal', { primary: true, app: () => pick() });
    const table = createTable({
      label: 'Apps',
      columns: [
        { key: 'name', label: 'Name', sort: true, width: 'minmax(200px, 5fr)' },
        { key: 'place', label: 'Location', width: 'minmax(0, 4fr)', hide: true },
        { key: 'after', label: 'If you uninstall it', width: 'minmax(0, 4fr)', under: true },
        { key: 'size', label: 'Size', sort: true, num: true, width: '84px' },
      ],
      onOpen: (id) => { selected = selected === id ? '' : id; draw(); },
      onSort: (next) => { sort = next; draw(); },
    });
    const none = footnote('');
    const model = (q) => appsViewModel(apps, { query: q, sort, home: ctx.about?.home });
    const pick = () => model('').rows.find((a) => a.id === selected);

    function draw() {
      const vm = model(query);
      const app = pick();
      table.update({
        sort,
        rows: vm.rows.map((a) => ({
          id: a.id, name: a.name, go: true, current: a.id === selected && 'true',
          cells: {
            place: h('span', { class: 'cell-text mono' }, name(a.place)),
            // In a narrow window the place is only shown where it tells two
            // apps of one name apart.
            after: h('span', { class: 'cell-text' }, a.homebrew ? 'Homebrew removes it for good' : 'Goes to the Trash',
              a.twin ? h('span', { class: 'narrow-only' }, ' \u00B7 ', h('span', { class: 'mono' }, name(a.place))) : null),
            size: a.size || { text: 'Not known', tone: 'quiet' },
          },
          details: () => detailView({
            facts: [['Identifier', a.bundle], ['If you uninstall it', a.homebrew ? BREW_RULE : TRASH_RULE]],
            paths: a.path ? [{ path: a.shownPath }] : [],
          }),
        })),
      });
      table.el.hidden = !vm.rows.length;
      none.hidden = vm.rows.length > 0;
      none.replaceChildren('No app matches “', name(query.trim()), '”.');
      if (app) {
        shell.setHead({
          headline: [name(app.name), ' selected'],
          line: app.byName ? `${app.homebrew ? BREW_RULE : TRASH_RULE} Terminal asks first.`
            : 'Its path cannot be passed to Terminal safely. Pick the app in the list that opens there.',
        });
      } else {
        const size = vm.total ? `${vm.total} in total${vm.unsized ? `, ${vm.unsized} of unknown size` : ''}. ` : '';
        shell.setHead({ headline: `${plural(vm.all, 'app')} installed`, line: `${size}Select one to uninstall.` });
      }
      go.disabled = !app;
      shell.setStatus(query.trim() ? `${vm.rows.length} of ${plural(vm.all, 'app')} shown` : '', `Read ${formatAgo(Date.now() - at)}`);
    }

    if (!apps.length) {
      shell.setBody(head({ headline: 'No apps found', line: 'The engine found no app it could uninstall.' }));
      shell.setButtons(button('Refresh', { primary: true, refresh: true, onClick: load }));
      return;
    }
    if (!pick()) selected = '';
    shell.setBody(table.el, none);
    shell.setTools(
      searchField({ label: `Search ${plural(apps.length, 'app')}`, value: query, onInput: (v) => { query = v; draw(); } }),
      h('span', { class: 'push' }), choose);
    shell.setButtons(refresh, go);
    draw();
    clock = setInterval(draw, 30000); // "Read 3 minutes ago"
  }

  async function load() {
    const mine = show();
    shell.setBody(head({ headline: 'Reading your apps…', line: 'This can take a minute the first time. Nothing is being removed.' }));
    shell.setButtons(opener('Choose in Terminal'));
    if (ctx.params.get('demo') === 'working') return;
    let problem = '';
    try {
      await read();
    } catch (err) {
      problem = err.message.replace(/^The app list could not be read: /, '');
    }
    if (view !== mine) return;
    if (problem) {
      show();
      shell.setBody(head({ headline: 'The app list could not be read', line: `${sentence(problem)} Nothing was changed.`, tone: 'failed' }));
      shell.setButtons(opener('Choose in Terminal'), button('Try again', { primary: true, refresh: true, onClick: load }));
    } else if (cache) showList();
    else { load(); return; } // forgotten while it was on its way
    shell.announceHead();
  }
  // "Refresh" throws the old list away; a request under way is joined.
  if (cache && !pending) showList();
  else load();
  if (handing) follow();

  return () => { mounted = false; show(); };
}
