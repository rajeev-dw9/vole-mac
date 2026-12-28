// Installers: `vole installer --dry-run`, then `vole installer` in Terminal,
// where the person picks the files.
import { h, name } from '../dom.js';
import { mountFlow } from '../flow.js';
import { INSTALLER_PLACES, installerViewModel } from '../model.js';
import { createTable } from '../table.js';
import { footnote } from '../ui.js';

const FOR_GOOD = 'What you remove in Terminal is deleted for good. It does not go to the Trash.';

// Where a scan looks: on screen before and while it runs, and when it has
// found nothing.
function placesTable() {
  const table = createTable({
    label: 'Where Vole looks',
    columns: [{ key: 'name', label: 'Where Vole looks', width: 'minmax(180px, 1fr)' }, { key: 'folder', label: 'Folder', width: 'minmax(0, 3fr)', under: true }],
  });
  table.update({ rows: INSTALLER_PLACES.map((p) => ({ id: p.source, name: p.name, cells: { folder: h('span', { class: 'cell-text mono' }, p.folder) } })) });
  return table.el;
}

function resultTable(parsed) {
  let sort = { key: 'size', dir: 'desc' };
  const table = createTable({
    label: 'Installer files',
    columns: [
      { key: 'name', label: 'Name', sort: true, width: 'minmax(220px, 5fr)' },
      { key: 'type', label: 'Kind', sort: true, width: 'minmax(0, 3fr)', hide: true },
      { key: 'place', label: 'Found in', sort: true, width: 'minmax(0, 3fr)', under: true },
      { key: 'size', label: 'Size', sort: true, num: true, width: '84px' },
    ],
    onSort: (next) => { sort = next; draw(); },
  });
  function draw() {
    table.update({
      sort,
      rows: installerViewModel(parsed, { sort }).rows.map((r) => ({
        id: r.id, name: r.name, wrap: true, cells: { type: r.type, place: r.place, size: r.size },
      })),
    });
  }
  draw();
  return table.el;
}

function review(result) {
  const vm = installerViewModel(result.parsed);
  return {
    empty: vm.empty,
    headline: vm.headline,
    line: vm.line,
    nodes: [
      vm.empty ? placesTable() : resultTable(result.parsed),
      vm.notes.map((t) => footnote(name(t))),
      vm.empty ? null : footnote('Keep an installer you could not download again.'),
    ],
  };
}

export function mount(ctx) {
  return mountFlow(ctx, {
    kind: 'installer',
    title: 'Installers',
    start: {
      headline: 'Find leftover installers',
      line: 'A scan lists disk images and packages you may no longer need. It changes nothing.',
      button: 'Scan',
      nodes: () => [placesTable(), footnote('Vole lists .dmg, .pkg, .mpkg, .iso and .xip files, and .zip files that hold an app or an installer.')],
    },
    working: {
      verb: 'Looking for installers',
      nodes: () => [placesTable()],
    },
    denied: 'If macOS asked whether Vole may open one of these folders and the answer was no, allow it in System Settings › Privacy & Security › Files and Folders.',
    review,
    action: {
      label: 'Remove in Terminal',
      texts: {
        opened: [
          'Terminal looks again and shows the files it finds, none of them ticked. Space ticks a file and Enter goes on.',
          `It then lists what you picked, and a second Enter removes it. ${FOR_GOOD}`,
          'When Terminal has finished, scan again to see what is left.',
        ],
        elsewhere: 'There you pick the files, and Vole asks before it removes them.',
      },
    },
    again: 'Scan again',
  });
}
