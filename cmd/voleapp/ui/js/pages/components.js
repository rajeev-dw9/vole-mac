// A sheet of every shared component with made-up data, for checking the
// drawing against design/DESIGN.md. Not in the sidebar; open #/components
// (?show=ledger|unknown|areas|pieces picks a part, ?part=dialog opens the dialog).
import { head, pageShell, button, notice, searchField, segmented, breadcrumb, meterBar, sparkline, detailView, footnote, confirmDialog, commandBox } from '../ui.js';
import { h } from '../dom.js';
import { formatBytes } from '../format.js';
import { createTable, groupCheck } from '../table.js';
import { createLedger, ledgerWords, areaList } from '../ledger.js';

const AREAS = ['Browsers', 'App caches', 'Cloud & Office', 'Time Machine', 'Developer tools', 'Apps & utilities', 'App leftovers', 'Large files', 'System'];
const row = (label) => ({ kind: 'item', label });
const RUNNING = {
  seen: 5, activity: 'Developer tools', sections: AREAS,
  parsed: { sections: [
    { name: 'Browsers', bytes: 1.168e9, rows: [row('Safari cache'), row('Firefox cache')] },
    { name: 'App caches', bytes: 0, rows: [{ kind: 'nothing', label: 'Nothing to clean' }] },
    { name: 'Cloud & Office', bytes: 123e6, rows: [row('Word cache'), row('Dropbox cache'), row('Teams cache'), row('OneDrive logs')] },
    { name: 'Time Machine', bytes: 0, rows: [{ kind: 'skipped', label: 'Time Machine cleanup', detail: 'skipped (backup in progress)' }] },
  ] },
};

const GROUPS = [
  { id: 'dev', name: 'Developer tools', what: 'Downloads and results that build tools make again', items: [
    { id: 'npm', name: 'npm cache', what: 'Packages download again when a project needs them', bytes: 1.64e9, paths: [['~/.npm/_cacache/content-v2', 1.58e9], ['~/.npm/_cacache/index-v5', 6e7]] },
    { id: 'go', name: 'Go build cache', what: 'The next build takes longer', bytes: 1.28e9 },
    { id: 'long', name: 'A cache with a very long name that has to be cut somewhere sensible', what: 'The next check takes longer', bytes: 18e6 },
  ] },
  { id: 'web', name: 'Browsers', what: 'Pages load slower the first time', items: [
    { id: 'ff', name: 'Firefox cache', what: 'Pages load slower the first time', bytes: 812e6 },
    { id: 'rtl', name: '\u05EA\u05D9\u05E7\u05D9\u05D9\u05D4 12', what: 'Names in any script stay in place', bytes: 356e6 },
  ] },
  { id: 'trash', name: 'Trash', what: 'Your deleted files, 42 items. They cannot be restored after this.', items: [{ id: 'tr', name: 'Trash', bytes: 1.1e9, what: '' }] },
];

function review(shell) {
  const picked = new Set(['npm', 'go', 'long', 'ff', 'rtl']);
  let sort = { key: 'size', dir: 'desc' };
  const all = GROUPS.flatMap((g) => g.items);
  const total = () => all.filter((i) => picked.has(i.id)).reduce((t, i) => t + i.bytes, 0);
  const table = createTable({
    label: 'What can be removed',
    columns: [
      { key: 'name', label: 'Name', sort: true, width: 'minmax(220px, 2fr)' },
      { key: 'what', label: 'If you remove it', width: 'minmax(0, 3fr)', under: true },
      { key: 'size', label: 'Size', sort: true, num: true, width: '84px' },
    ],
    onCheckAll: (on) => { for (const i of all) if (on) picked.add(i.id); else picked.delete(i.id); draw(); },
    onCheck: (id, on) => {
      const group = GROUPS.find((g) => g.id === id);
      for (const i of group ? group.items : [{ id }]) if (on) picked.add(i.id); else picked.delete(i.id);
      draw();
    },
    onSort: (next) => { sort = next; draw(); },
  });
  function draw() {
    const by = (a, b) => (sort.key === 'name' ? a.name.localeCompare(b.name) : a.bytes - b.bytes) * (sort.dir === 'asc' ? 1 : -1);
    const groups = GROUPS.map((g) => ({ ...g, bytes: g.items.reduce((t, i) => t + i.bytes, 0) })).sort(by);
    table.update({
      sort,
      all: groupCheck(all.map((i) => picked.has(i.id))),
      rows: groups.map((g, n) => ({
        id: g.id, name: g.name, strong: true, divider: n > 0, open: n === 0,
        check: groupCheck(g.items.map((i) => picked.has(i.id))),
        cells: { what: g.what, size: formatBytes(g.bytes) },
        children: g.items.length > 1 ? [...g.items].sort(by).map((i) => ({
          id: i.id, name: i.name, check: picked.has(i.id),
          cells: { what: i.what, size: formatBytes(i.bytes) },
          details: i.paths ? () => detailView({ facts: [['What it is', 'Packages npm has downloaded'], ['If you remove it', i.what]], paths: i.paths.map(([path, size]) => ({ path, size: formatBytes(size) })), more: 3, actions: [button('Always keep', { small: true })] }) : null,
        })) : undefined,
      })).concat([{ id: 'sys', name: 'System caches', locked: 'Needs your password', divider: true, cells: { what: { text: 'Needs your password. Terminal asks for it.', tone: 'quiet' } } }]),
    });
    const bytes = total();
    shell.setHead(bytes ? { headline: `${formatBytes(bytes)} selected`, line: `${picked.size} of ${all.length} items. Nothing has been removed yet.` } : { headline: 'Nothing selected', line: 'Tick what you want to remove.' });
    go.disabled = !bytes;
    go.textContent = bytes ? `Remove ${formatBytes(bytes)}…` : 'Remove…';
  }
  const ask = () => confirmDialog({
    title: `Permanently remove ${formatBytes(total())}?`,
    lines: ['These items do not go to the Trash. The tools that made them build them again when needed.'],
    items: [{ name: 'npm cache', size: formatBytes(1.64e9) }, { name: 'Go build cache', size: formatBytes(1.28e9) }, { name: 'Firefox cache', size: formatBytes(812e6) }, { name: '2 more items', size: formatBytes(374e6), rest: true }],
    notes: [{ icon: 'lock', text: 'You will be asked for your password once, for System items.' }],
    confirmLabel: `Remove ${formatBytes(total())}`,
  });
  const go = button('Remove…', { primary: true, onClick: ask });
  shell.setBody(table.el, footnote('Left alone: 8 things, because an app is using them or Vole could not check them.'));
  shell.setButtons(button('Scan again', { refresh: true }), go);
  shell.setStatus('Free now 26.4\u00A0GB', 'Scanned 1 minute ago');
  draw();
  return ask;
}

function pieces(shell) {
  const table = createTable({
    label: 'Resources',
    columns: [
      { key: 'name', label: 'Resource', width: 'minmax(120px, 1fr)' }, { key: 'now', label: 'Now', width: '104px', num: true },
      { key: 'graph', label: 'Last 2 minutes', width: 'minmax(0, 2fr)', hide: true }, { key: 'detail', label: 'Detail', width: 'minmax(0, 1.5fr)', under: true },
    ],
  });
  const wave = Array.from({ length: 40 }, (_, i) => 20 + 12 * Math.sin(i / 3) + (i % 7));
  table.update({ rows: [
    { id: 'cpu', name: 'Processor', cells: { now: '15%', graph: sparkline({ values: wave, label: 'Processor use', max: 100 }), detail: 'Peak 41%' } },
    { id: 'disk', name: 'Macintosh HD', cells: { now: { text: '26.4\u00A0GB free', tone: 'warn' }, graph: meterBar({ percent: 94, label: 'Used', tone: 'warn', mark: 90 }), detail: 'of 457\u00A0GB' } },
    { id: 'disk2', name: 'Backup drive', cells: { now: '469\u00A0GB free', graph: meterBar({ percent: 65, label: 'Used', mark: 90 }), detail: 'of 1.34\u00A0TB' } },
  ] });
  const folders = createTable({
    label: 'Folders', highlight: true, onOpen() {}, onAction() {}, onCheck() {},
    columns: [{ key: 'name', label: 'Name', width: 'minmax(180px, 2fr)' }, { key: 'share', label: 'Share', width: 'minmax(0, 1fr)', hide: true }, { key: 'act', label: 'Action', quiet: true, actions: true, num: true, width: '112px' }, { key: 'size', label: 'Size', num: true, width: '84px' }],
  });
  const reveal = [{ id: 'reveal', label: 'Show in Finder' }];
  folders.update({ rows: [
    { id: 'lib', name: 'Library', icon: 'folder', go: true, locked: 'Your apps need this', cells: { share: meterBar({ percent: 60, label: 'Share' }), size: '60.1\u00A0GB' }, actions: reveal },
    { id: 'mov', name: 'Movies', icon: 'folder', go: true, check: true, cells: { share: meterBar({ percent: 30, label: 'Share' }), size: '30.2\u00A0GB' }, actions: reveal },
    { id: 'zip', name: 'photos.zip', icon: 'file', check: false, cells: { share: meterBar({ percent: 10, label: 'Share' }), size: '9.71\u00A0GB' }, actions: reveal },
  ] });
  shell.setTools(breadcrumb([{ label: 'This Mac', onClick() {} }, { label: 'Home', onClick() {} }, { label: 'Pictures' }]),
    h('span', { class: 'push' }), segmented({ label: 'View', options: [{ id: 'list', label: 'List' }, { id: 'map', label: 'Map' }], value: 'list', onChange() {} }),
    searchField({ label: 'Search apps', onInput() {} }));
  shell.setBody(head({ headline: 'Two things need attention', line: 'Everything else is working normally.' }),
    notice({ title: 'Storage is low.', text: '26.4\u00A0GB is free on Macintosh HD. Cleaning may free some space.', action: button('Open Clean', { small: true }) }),
    table.el, h('div', { style: { height: '24px' } }), folders.el, commandBox('/Applications/Vole.app/Contents/Resources/engine/vole clean'));
  shell.setButtons(button('Pause'), button('Unavailable', { disabled: true }));
  shell.setStatus('MacBook Pro, on for 6 days', 'Updates every 2 seconds');
}

export function mount(ctx) {
  const shell = pageShell(ctx.main, { title: 'Components' });
  const show = ctx.params.get('show');
  if (show === 'ledger' || show === 'unknown') {
    const ledger = createLedger();
    const status = show === 'ledger' ? RUNNING : { ...RUNNING, sections: undefined };
    shell.setBody(ledger.el);
    shell.setHead(ledgerWords(ledger.update(status)));
    shell.setButtons(button('Stop'));
    shell.setStatus('Started at 14:32');
  } else if (show === 'areas') {
    shell.setBody(head({ headline: '26.4\u00A0GB free of 457\u00A0GB', line: 'A scan lists what can be removed. It changes nothing.' }), areaList([
      { name: 'Browsers', detail: 'Copies of web pages and images. Sign-ins and history stay.', last: '640\u00A0MB' },
      { name: 'Developer tools', detail: 'Downloads and results that build tools can make again', last: '1.21\u00A0GB' },
      { name: 'Large files', detail: 'Listed for you to look at, never removed', last: { text: 'Not removed', tone: 'quiet' } },
    ]), footnote('Documents, photos and passwords are never part of a scan.'));
    shell.setButtons(button('Scan', { primary: true }));
  } else if (show === 'pieces') pieces(shell);
  else {
    const ask = review(shell);
    if (ctx.params.get('part') === 'dialog') ask();
  }
}
