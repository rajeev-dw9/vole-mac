// Build output: `vole purge --dry-run`, then `vole purge` in Terminal, where
// the person picks the folders. The engine cannot be told which ones, so this
// page has no ticks.
import { api } from '../api.js';
import { h, name } from '../dom.js';
import { mountFlow, openInTerminal, terminalMessage } from '../flow.js';
import { formatCount, plural, tildePath } from '../format.js';
import { nameList } from '../ledger.js';
import { BUILD_KINDS, RECENT_DAYS, purgeViewModel } from '../model.js';
import { createTable } from '../table.js';
import { button, footnote, infoDialog } from '../ui.js';

// The engine's list editor on its way to Terminal. macOS may first ask for
// permission, so this outlives the page; a second one would open a second editor.
let changing = null;

const FOR_GOOD = 'What you remove in Terminal is deleted for good. It does not go to the Trash.';

// What a scan looks for: on screen before and while it runs, and when it has
// found nothing. The engine does not say how far a scan has come.
function kindsTable() {
  const table = createTable({
    label: 'What Vole looks for',
    columns: [
      { key: 'name', label: 'What Vole looks for', width: 'minmax(168px, 2fr)' },
      { key: 'folders', label: 'Folders named', width: 'minmax(0, 3fr)', hide: true },
      { key: 'note', label: 'If you remove it', width: 'minmax(0, 4fr)', under: true },
    ],
  });
  table.update({
    rows: BUILD_KINDS.map((k) => ({
      id: k.name, name: k.name, cells: { folders: h('span', { class: 'cell-text mono', title: k.folders.join(', ') }, k.folders.slice(0, 3).join(', ')), note: k.note },
    })),
  });
  return table.el;
}

function resultTable(vm) {
  let sort = { key: 'size', dir: 'desc' };
  const largest = vm.groups.find((g) => g.folders.length > 1)?.id;
  const table = createTable({
    label: 'Build output',
    columns: [
      { key: 'name', label: 'Folder', sort: true, width: 'minmax(220px, 4fr)' },
      { key: 'note', label: 'If you remove it', width: 'minmax(0, 5fr)', under: true },
      { key: 'size', label: 'Size', sort: true, num: true, width: '84px' },
    ],
    onSort: (next) => { sort = next; draw(); },
  });
  function draw() {
    const way = sort.dir === 'asc' ? 1 : -1;
    const by = (a, b) => way * (sort.key === 'name' ? a.name.localeCompare(b.name) : a.bytes - b.bytes);
    const row = (f, title = f.name) => ({
      id: f.id, name: title, path: true, wrap: true,
      cells: {
        note: f.synced ? { text: 'In cloud storage: it may disappear from your other devices too', tone: 'warn' } : f.note,
        size: f.known ? f.size : { text: f.size, tone: 'quiet' },
      },
    });
    // A project with one folder is that folder; a group would only repeat it.
    const rows = [...vm.groups].sort(by).map((g) => (g.folders.length === 1 ? row(g.folders[0], g.folders[0].id) : {
      id: g.id, name: g.name, path: true, wrap: true, strong: true, open: g.id === largest,
      cells: { note: `${plural(g.folders.length, 'folder')}: ${nameList(g.folders.map((f) => f.name))}`, size: g.size },
      children: [...g.folders].sort(by).map((f) => row(f)),
    }));
    if (vm.kept.length) {
      rows.push({
        id: 'kept', name: 'Left alone', strong: true, divider: rows.length > 0, open: !vm.groups.length,
        cells: { note: `${plural(vm.kept.length, 'folder')} that cannot be removed now` },
        children: vm.kept.map((k) => ({ id: k.id, name: k.name, path: true, wrap: true, cells: { note: k.reason } })),
      });
    }
    table.update({ rows, sort });
  }
  draw();
  return table.el;
}

export function mount(ctx) {
  const home = ctx.about?.home;
  let folders = null; // where the engine looks; null until the server said it
  let searches = false; // no list yet: the next scan searches the home folder

  async function changeFolders() {
    if (changing) return;
    const at = location.hash;
    changing = openInTerminal('purge-paths').finally(() => { changing = null; });
    showChanging();
    const outcome = await changing;
    showChanging();
    if (location.hash !== at) return;
    // Its words without the page's headline: this is a side step.
    const [first, ...rest] = terminalMessage(outcome, {
      opened: ['Vole\u2019s list of project folders is open in Terminal. Change it there, then scan again.'],
      elsewhere: 'There you can edit the list of project folders.',
    });
    infoDialog({ title: first.parts.headline, content: h('div', { class: 'dialog-body' }, h('p', {}, first.parts.line), rest) });
  }

  let change = null; // the button on the page now
  function showChanging() {
    change.textContent = changing ? 'Opening Terminal…' : 'Change folders in Terminal';
    // Not `disabled`: that would drop the keyboard's place on the page.
    if (changing) change.setAttribute('aria-disabled', 'true');
    else change.removeAttribute('aria-disabled');
  }

  // With no folders on its list the engine searches the home folder once, or
  // uses its usual ones. After a whole scan the list is empty only if it used
  // those; a search that was cut short is not saved either.
  const unlisted = (result) => {
    if (result?.complete === false) return '';
    if (searches && !result) return 'The first scan finds your project folders by itself.';
    return `Vole ${result ? 'looked' : 'looks'} in its usual project folders, such as ~/Projects and ~/dev.`;
  };

  // One line that says where the scan looks, and the way to change it.
  const where = (result = null) => {
    const el = footnote('');
    change = button('', { small: true, onClick: changeFolders });
    showChanging();
    changing?.then(showChanging); // pressed before the page was left
    const mine = change;
    const say = () => {
      const shown = folders?.slice(0, 3).map((p) => tildePath(p, home)) ?? [];
      const more = (folders?.length ?? 0) - shown.length;
      const list = shown.flatMap((p, i) => [i ? (i === shown.length - 1 && !more ? ' and ' : ', ') : '', h('span', { class: 'mono' }, name(p))]);
      el.replaceChildren(h('span', {}, shown.length ? ['Vole looks for projects in ', list, more ? ` and ${formatCount(more)} more` : '', '.']
        : unlisted(result)), mine);
    };
    el.classList.add('with-button');
    if (folders) say();
    api.get('/api/purge-paths').then((res) => { folders = Array.isArray(res?.paths) ? res.paths : []; searches = res?.searches === true; say(); }).catch(() => { /* the line stays out */ });
    return el;
  };

  function review(result) {
    const vm = purgeViewModel(result.parsed);
    return {
      empty: vm.empty,
      headline: vm.headline,
      line: vm.line,
      status: vm.free ? `Free now ${vm.free}` : '',
      nodes: [
        vm.groups.length || vm.kept.length ? resultTable(vm) : kindsTable(),
        vm.notes.map((t) => footnote(name(t))),
        vm.empty ? null : footnote(`Folders changed in the last ${RECENT_DAYS} days are not in this list. Terminal shows them too, without a tick.`),
        where(result),
      ],
    };
  }

  return mountFlow(ctx, {
    kind: 'purge',
    title: 'Build output',
    start: {
      headline: 'Find old build output',
      line: 'A scan lists folders in your projects that can be made again. It changes nothing.',
      button: 'Scan',
      nodes: () => [kindsTable(), where()],
    },
    working: {
      verb: 'Looking through your projects',
      calm: 'With many projects this takes a few minutes. Nothing is being removed.',
      nodes: () => [kindsTable()],
    },
    denied: 'If macOS asked whether Vole may open one of these folders and the answer was no, allow it in System Settings › Privacy & Security › Files and Folders.',
    review,
    action: {
      label: 'Remove in Terminal',
      texts: {
        opened: [
          'Terminal looks again and shows the folders it finds, with the old ones ticked. Space changes a tick and Enter goes on.',
          `It then lists what you picked, and a second Enter removes it. ${FOR_GOOD}`,
          'When Terminal has finished, scan again to see what is left.',
        ],
        elsewhere: 'There you pick the folders, and Vole asks before it removes them.',
      },
    },
    again: 'Scan again',
  });
}
