// Analyze: `vole analyze --json [-- folder]`. It only looks: every item can
// be shown in Finder, and nothing on this page removes anything.
import { api } from '../api.js';
import { h, icon, name, toast, visibleName } from '../dom.js';
import { sizes } from '../sizes.js';
import { formatAgo, formatBytes, formatDuration, plural, sentence, tildePath } from '../format.js';
import { analyzeViewModel, crumbsFor, listItems, matches, shareText, squarify, typedFolder } from '../model.js';
import { breadcrumb, button, footnote, head, meterBar, pageShell, searchField, segmented, textField } from '../ui.js';
import { createTable } from '../table.js';

// Kept while the app is open: the folder on screen and how it is drawn.
let lastPath = null;
let view = 'list';

const FIRST_ROWS = 50;
const MORE_ROWS = 200;
const MAP_TILES = 40;
const SMALLEST_TILE = 0.004; // of the map; below that a tile is only a dot
const STANDS_OUT = 0.05; // of the map; what a single item needs beside many small ones
const CRUMBS = 4;
const LONG_NAME = 8; // characters; only a longer crumb may be shortened
const HERE = '#/analyze';

const NOT_REMOVED = 'Vole removes nothing here. Delete items yourself in Finder.';

const PLACES = [
  ['Home', '', 'Everything in your home folder'],
  ['Downloads', '/Downloads', 'Files you saved from the web, mail and chats'],
  ['Documents', '/Documents', 'Your own files'],
  ['Desktop', '/Desktop', 'What lies on your desktop'],
  ['Pictures', '/Pictures', 'Photos, with the Photos library'],
  ['Movies', '/Movies', 'Films and projects of video apps'],
  ['Music', '/Music', 'Songs, and projects of audio apps'],
  ['Library', '/Library', 'Files your apps keep'],
];

async function reveal(path) {
  try {
    const res = await api.post('/api/reveal', { path });
    toast(res.opened ? 'Shown in Finder.' : 'On a Mac, Finder now shows this item.');
  } catch (err) {
    toast(sentence(err.message), { failed: true });
  }
}

// ---------------------------------------------------------------- list

// The last column holds the size and the way to Finder, so both stay when
// the window is narrow. No listener of its own: the table passes the click on.
function sizeCell(row, id) {
  const known = row.status !== 'unavailable';
  return {
    text: known ? `${formatBytes(row.size)}${row.status === 'partial' ? '+' : ''}` : 'Not known',
    tone: known ? '' : 'quiet',
    title: row.status === 'partial' ? 'At least this much. Some of it could not be measured.' : '',
    node: h('button', {
      type: 'button', class: 'reveal', 'data-act': 'action', 'data-id': id, 'data-action': 'reveal', 'data-focus': `${id}|reveal`,
      title: 'Show in Finder', 'aria-label': `Show in Finder: ${visibleName(row.name)}`,
    }, icon('reveal')),
  };
}

function shareCell(percent, label) {
  return percent > 0 ? h('span', { class: 'share-cell' }, meterBar({ percent, label }), h('span', { class: 'num' }, shareText(percent))) : null;
}

function noteCell(note) {
  return note ? { text: note.text, icon: note.locked ? 'lock' : '', tone: note.tone || '' } : null;
}

const columns = (first, second, sort) => [
  { key: 'name', label: first, sort },
  { key: 'note', label: second, under: true, width: '232px' },
  { key: 'share', label: 'Share', width: '160px', narrow: '112px' },
  { key: 'size', label: 'Size', num: true, sort, width: '116px' },
];

const entryRow = (e) => ({
  id: e.path, name: e.name, icon: e.isDir ? 'folder' : 'file', go: e.canOpen,
  tag: e.status === 'partial' ? 'Partly measured' : '',
  cells: { note: noteCell(e.note), share: shareCell(e.share, 'Share'), size: sizeCell(e, e.path) },
});

const fileRow = (f) => ({
  id: f.path, name: f.name, icon: 'file',
  cells: {
    note: f.folder ? h('span', { class: 'cell-text mono' }, name(f.folder)) : { text: 'In this folder', tone: 'quiet' },
    share: shareCell(f.share, 'Share'), size: sizeCell(f, f.path),
  },
});

// Everything under the tool row. onOpen(path) enters a folder.
function listView(vm, { onOpen }) {
  let query = '';
  let sort = { key: 'size', dir: 'desc' };
  let max = FIRST_ROWS;
  const act = {
    onOpen: (id) => { if (id === 'rest') showMore(); else onOpen(id); },
    onAction: reveal,
  };
  const main = createTable({
    label: vm.overview ? 'Places' : 'Items in this folder',
    columns: columns(vm.overview ? 'Place' : 'Name', 'Good to know', true),
    onSort: (next) => { sort = next; draw(); },
    ...act,
  });
  const large = vm.insights.length ? createTable({ label: 'Places that often grow large', columns: columns('Often large', 'Good to know'), ...act }) : null;
  const twice = large ? footnote('These are part of other places, so the total already counts them.') : null;
  const files = vm.files.length ? createTable({ label: 'Largest files', columns: columns('Largest files', 'In folder'), ...act }) : null;
  const none = footnote('');
  const left = footnote(`${plural(vm.omitted.count, 'smaller item')} (${formatBytes(vm.omitted.size)}) ${vm.omitted.count === 1 ? 'is' : 'are'} not listed. Vole lists the largest ${vm.places.length.toLocaleString('en-US')}.`);

  const blocks = [main.el, none, left, large?.el, twice, files?.el].filter(Boolean);

  // The words for a search without a result claim no more than was searched.
  function nothingFound() {
    if (vm.overview) return ['No place matches “', '”.'];
    return vm.omitted.count ? ['None of the listed items match “', '”.'] : ['No item in this folder matches “', '”.'];
  }

  function draw() {
    const { rows, rest } = listItems(vm.places, { query, sort, max });
    const shown = rows.map(entryRow);
    if (rest.count) {
      const smaller = sort.key === 'size' && sort.dir === 'desc' ? 'smaller' : 'more';
      shown.push({
        id: 'rest', name: plural(rest.count, `${smaller} item`), icon: 'none', go: true, quiet: true,
        cells: { note: 'Show more', size: { text: formatBytes(rest.size), node: h('span', { class: 'reveal' }) } },
      });
    }
    main.update({ rows: shown, sort });
    const places = vm.insights.filter((e) => matches(e.name, query));
    const found = vm.files.filter((f) => matches(f.name, query));
    large?.update({ rows: places.map(entryRow) });
    files?.update({ rows: found.map(fileRow) });
    main.el.hidden = !shown.length;
    if (large) large.el.hidden = twice.hidden = !places.length;
    if (files) files.el.hidden = !found.length;
    none.hidden = shown.length + places.length + found.length > 0;
    const [before, after] = nothingFound();
    none.replaceChildren(before, name(query.trim()), after);
    left.hidden = !vm.omitted.count;
    const top = blocks.find((el) => !el.hidden);
    for (const el of blocks) el.classList.toggle('first', el === top);
    return rows;
  }
  function showMore() {
    const from = max;
    max += MORE_ROWS;
    const next = draw()[from];
    // With the last items the row that was pressed is gone: the keyboard goes
    // on at the first new one.
    if (next && !main.el.querySelector('[data-focus="rest|open"]')) main.el.querySelector(`[data-id="${CSS.escape(next.path)}"] [data-focus]`)?.focus();
  }
  draw();
  return {
    el: h('div', { class: 'sizes' }, blocks),
    search(text) { query = text; max = FIRST_ROWS; draw(); },
    destroy() {},
  };
}

// ---------------------------------------------------------------- map

function mapView(vm, { onOpen }) {
  const seen = vm.places.filter((e) => e.size > 0);
  const missing = vm.places.filter((e) => e.status === 'unavailable').length;
  const sum = seen.reduce((t, e) => t + e.size, vm.omitted.size);
  const tiles = seen.slice(0, MAP_TILES).filter((e) => e.size >= sum * SMALLEST_TILE);
  const rest = { count: seen.length - tiles.length + vm.omitted.count, size: seen.slice(tiles.length).reduce((t, e) => t + e.size, vm.omitted.size) };
  // Thousands of photos of one size would be a single grey block.
  const flat = seen.length > 0 && (!tiles.length || (rest.size > sum / 2 && tiles[0].size < sum * STANDS_OUT));
  if (flat) tiles.length = 0;
  else if (rest.size > 0) tiles.push({ name: plural(rest.count, 'smaller item'), size: rest.size, rest: true });
  const box = h('ul', { class: `treemap${missing ? ' noted' : ''}`, 'aria-label': 'Sizes as a map, largest first' });
  const made = tiles.map((item) => {
    const size = `${formatBytes(item.size)}${item.status === 'partial' ? '+' : ''}`;
    const inside = [
      h('span', { class: 'tile-name' }, item.rest ? null : icon(item.isDir ? 'folder' : 'file', 'icon small'), h('span', {}, name(item.name))),
      h('span', { class: 'tile-size num' }, size),
    ];
    const about = { title: `${visibleName(item.name)}\n${size}`, class: `tile${item.canOpen ? ' dir' : ''}` };
    const el = h('li', {}, item.canOpen
      ? h('button', { ...about, type: 'button', onclick: () => onOpen(item.path) }, inside)
      : h('div', about, inside));
    box.append(el);
    return { item, el, size: item.size };
  });

  function layout() {
    const W = box.clientWidth, H = box.clientHeight;
    const rects = new Map(squarify(made, W, H).map((r) => [r.item, r]));
    for (const tile of made) {
      const r = rects.get(tile);
      tile.el.hidden = !r;
      if (!r) continue;
      for (const [prop, v] of [['left', r.x], ['top', r.y], ['width', r.w], ['height', r.h]]) tile.el.style.setProperty(prop, `${v}px`);
      // Text only where it fits; the tooltip and the list have all of it.
      tile.el.className = `${r.w < 64 || r.h < 28 ? 'bare' : ''}${r.h < 50 ? ' low' : ''}`.trim();
    }
  }
  const none = !seen.length ? `Nothing here ${missing ? 'could be measured' : 'takes up space'}, so there is no map.`
    : flat ? 'No item here stands out, so there is no map. The list shows them by size.' : '';
  const watch = new ResizeObserver(layout);
  watch.observe(box);

  return {
    el: h('div', {}, none ? footnote(none) : box,
      missing && !none ? footnote(`${plural(missing, 'item')} could not be measured and ${missing === 1 ? 'is' : 'are'} not on the map.`) : null),
    destroy() { watch.disconnect(); },
  };
}

// ---------------------------------------------------------------- page

export function mount(ctx) {
  const shell = pageShell(ctx.main, { title: 'Analyze' });
  const home = ctx.about.home || '';
  const demo = ctx.params.get('demo') === 'working';
  let alive = true;
  let controller = null; // of the measurement that is running
  let shown = null; // the folder on screen; null: the first page
  let content = null;
  let timers = [];

  const labelOf = (path) => (path ? crumbsFor(path, home).at(-1)?.label || path : 'This Mac');
  const folderName = (path) => h('span', { class: 'folder-name', title: visibleName(labelOf(path)) }, name(labelOf(path)));

  function stopWaiting() {
    controller?.abort();
    controller = null;
    timers.forEach(clearTimeout);
    timers = [];
  }

  function crumbs(path) {
    const parts = [{ label: 'This Mac', path: '' }, ...(path ? crumbsFor(path, home) : [])];
    // A deep folder keeps the row to one line: the levels left out are
    // reached one by one through the dots.
    if (parts.length > CRUMBS) {
      const out = parts.splice(1, parts.length - CRUMBS + 1);
      parts.splice(1, 0, { label: '…', title: out.at(-1).label, path: out.at(-1).path });
    }
    const nav = breadcrumb(parts.map((p) => ({ label: p.label, title: p.title, onClick: () => open(p.path) })));
    nav.querySelectorAll('li').forEach((li, i) => li.classList.toggle('long', parts[i].label.length > LONG_NAME));
    return nav;
  }

  function setContent(next, ...nodes) {
    content?.destroy();
    content = next;
    shell.setBody(...nodes, next?.el);
  }

  // The headline: the answer, never more certain than the measurement.
  function words(vm, path) {
    const size = formatBytes(vm.total);
    if (vm.overview) {
      if (!vm.total && vm.partial) return { headline: 'Nothing could be measured', line: 'macOS may not let Vole look into your folders. Choose Measure again after you allowed it.' };
      return { headline: `${vm.partial ? 'At least ' : ''}${size} of files and apps`, line: 'Largest first, without macOS itself and other accounts.' };
    }
    if (!vm.count) {
      return vm.partial
        ? { headline: [folderName(path), ' could not be measured'], line: 'Vole could not look into this folder.' }
        : { headline: [folderName(path), ' is empty'], line: 'There is nothing in this folder.' };
    }
    return {
      headline: [folderName(path), ` holds ${vm.partial ? 'at least ' : ''}${size}`],
      line: [`${plural(vm.count, 'item')}, largest first. `,
        vm.partial ? 'Some could not be measured.' : 'Vole does not know if you still need them.'],
    };
  }

  function paintAge(path) {
    const at = sizes.measuredAt(path);
    shell.setStatus(NOT_REMOVED, at ? `Measured ${formatAgo(Date.now() - at)}` : 'Sizes may be up to 7 days old');
  }

  function show(path, { push = true } = {}) {
    stopWaiting();
    const result = sizes.get(path);
    const vm = analyzeViewModel(result, home);
    shown = path;
    lastPath = path;
    // The browser's Back button returns to the folder before. The address
    // stays the same: folder names have no place in the browser's history.
    // Coming back through the sidebar makes an entry without a folder: it gets
    // this one, or Back from a subfolder would miss it.
    if (history.state?.folder !== path) history[push ? 'pushState' : 'replaceState']({ folder: path }, '');

    const lists = vm.places.length || vm.insights.length || vm.files.length;
    const draw = () => {
      const next = !lists ? null : view === 'map' ? mapView(vm, { onOpen: open }) : listView(vm, { onOpen: open });
      setContent(next, head(words(vm, path)));
      search.hidden = view === 'map' || !vm.count;
    };
    const search = searchField({ label: vm.overview ? 'Search places' : 'Search folder', onInput: (text) => content.search?.(text) });
    const views = segmented({
      label: 'View', value: view, options: [{ id: 'list', label: 'List' }, { id: 'map', label: 'Map' }],
      onChange: (id) => { view = id; search.querySelector('input').value = ''; draw(); },
    });
    shell.setTools(crumbs(path), lists ? h('div', { class: 'tools-right' }, search, views) : null);
    shell.setButtons(
      button('Measure again', { refresh: true, onClick: () => open(path, { fresh: true }) }),
      vm.overview ? null : button('Show in Finder', { primary: true, onClick: () => reveal(path) }));
    draw();
    paintAge(path);
    timers.push(setInterval(() => paintAge(path), 30000));
  }

  // What is there while the engine measures: for the whole Mac the places it
  // goes through, for a folder that is measured again its last sizes.
  function showWorking(path, since) {
    shell.setTools(crumbs(path));
    const again = sizes.get(path) && path === shown;
    if (!again) setContent(null, path ? null : startTable({ waiting: true }).el);
    shell.setHead({
      headline: path ? ['Measuring ', folderName(path), '…'] : 'Measuring this Mac…',
      line: again ? 'These are the sizes from before.' : 'Large folders can take a few minutes. Nothing is changed.',
    });
    shell.setButtons(button('Stop', { onClick: () => { stopWaiting(); goBack(); } }));
    const tick = () => shell.setStatus(NOT_REMOVED, `Measuring for ${formatDuration(Date.now() - since)}`);
    shell.setStatus(NOT_REMOVED);
    timers.push(setInterval(tick, 1000));
  }

  function goBack() {
    if (shown !== null && sizes.get(shown)) show(shown, { push: false });
    else start();
  }

  async function open(path, { fresh = false, push = true } = {}) {
    stopWaiting();
    if (!fresh && sizes.get(path)) { show(path, { push }); shell.announceHead(); return; }
    controller = new AbortController();
    const { signal } = controller;
    const since = Date.now();
    // An answer that comes at once needs no page of its own.
    timers.push(setTimeout(() => showWorking(path, since), fresh || demo ? 0 : 200));
    if (demo) return;
    try {
      await sizes.measure(path, { fresh, signal });
      if (!alive || signal.aborted) return;
      // Kept unless Terminal was asked to remove something meanwhile.
      if (!sizes.get(path)) { open(path, { push }); return; }
      show(path, { push });
      shell.announceHead();
    } catch (err) {
      // Stopped, or replaced by another folder of this page.
      if (!alive || signal.aborted || err?.name === 'AbortError') return;
      stopWaiting();
      showProblem(path, err);
      shell.announceHead();
    }
  }

  function showProblem(path, err) {
    const why = String(err.message || '').replace(/^The folder could not be measured: /, '').replace(/^failed to scan directory: /, '');
    const refused = /operation not permitted|permission denied/i.test(why);
    const replaced = err.status === 409;
    shell.setTools(crumbs(path));
    setContent(null, head(replaced ? {
      headline: 'Measuring was stopped',
      line: 'Another Vole window started a measurement. Only one runs at a time.',
    } : {
      headline: [folderName(path), ' could not be measured'], tone: 'failed',
      line: refused ? 'macOS did not let Vole look inside. You can allow it in System Settings, under Privacy & Security, Files and Folders.' : sentence(why),
    }), startTable().el);
    shell.setButtons(button('Back', { onClick: goBack }),
      button('Try again', { primary: true, refresh: true, onClick: () => open(path, { fresh: true }) }));
    shell.setStatus(NOT_REMOVED);
  }

  function startTable({ waiting = false } = {}) {
    const rows = waiting
      ? [['Home', home, 'Your files, without Library'], ['User Library', `${home}/Library`, 'Files your apps keep'],
        ['Applications', '/Applications', 'Installed apps'], ['System Library', '/Library', 'Shared by all accounts']]
      : [...(home ? PLACES.map(([label, sub, what]) => [label, home + sub, what]) : []), ['Applications', '/Applications', 'Installed apps']];
    const table = createTable({
      label: 'Places to measure',
      columns: [
        { key: 'name', label: waiting ? 'Being measured' : 'Or measure one place' },
        { key: 'what', label: 'What it holds', under: true, width: 'minmax(0, 1.4fr)' },
        { key: 'path', label: 'Folder', width: 'minmax(0, 1fr)', narrow: '180px' },
      ],
      onOpen: open,
    });
    table.update({
      rows: rows.map(([label, path, what]) => ({
        id: path, name: label, icon: 'folder', go: !waiting,
        cells: { what, path: h('span', { class: 'cell-text mono' }, name(tildePath(path, home))) },
      })),
    });
    return table;
  }

  function start() {
    shown = null;
    lastPath = null;
    // Analyze in the sidebar leads here and keeps the entry's old folder.
    if (history.state?.folder !== undefined) history.replaceState(null, '');
    const field = textField({ label: 'Folder to measure', placeholder: 'Another folder, such as ~/Projects', onEnter: go });
    function go(text = field.value.trim()) {
      if (text) open(typedFolder(text, home));
      else field.focus();
    }
    shell.setTools(field, button('Measure folder', { onClick: () => go() }));
    setContent(null, head({ headline: 'See what takes up space', line: 'Vole measures your folders and lists the largest first. Nothing is changed.' }),
      startTable().el);
    shell.setButtons(button('Measure this Mac', { primary: true, refresh: true, onClick: () => open('') }));
    shell.setStatus(NOT_REMOVED);
  }

  const onBack = (e) => {
    if (!location.hash.startsWith(HERE)) return; // on the way to another page
    const folder = e.state?.folder;
    if (typeof folder === 'string') open(folder, { push: false });
    else { stopWaiting(); start(); }
  };
  addEventListener('popstate', onBack);

  const folder = history.state?.folder ?? lastPath;
  if (demo) open('');
  else if (ctx.params.get('auto') === '1') open(ctx.params.get('path') || '');
  else if (typeof folder === 'string' && sizes.get(folder)) show(folder, { push: false });
  else start();

  return () => {
    alive = false;
    removeEventListener('popstate', onBack);
    stopWaiting();
    content?.destroy();
  };
}
