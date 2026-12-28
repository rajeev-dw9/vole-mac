// Clean: `vole clean --dry-run` as a list with a tick per area, then
// `vole clean` in Terminal without the areas that were not ticked.
import { h, announce, toast } from '../dom.js';
import { api } from '../api.js';
import { job } from '../jobs.js';
import { mountFlow, openInTerminal } from '../flow.js';
import { areaList } from '../ledger.js';
import { statusViewModel } from '../model.js';
import { markStatus } from '../status-mark.js';
import { createTable, groupCheck } from '../table.js';
import { commandBox, detailView, disclosure, footnote, head, infoDialog, notice } from '../ui.js';
import { plural, tildePath } from '../format.js';
import {
  SYSTEM, areaName, cleanAreas, cleanFound, cleanPaths, cleanQuestion, cleanSelection, cleanSkips, cleanTicks, cleanTotalNote, cleanUnlisted, cleanViewModel,
  lastClean, startupDisk, withAreaNames,
} from '../clean-model.js';

const PATHS_SHOWN = 100;

// The ticks of the list on screen, kept while the person looks at another page.
let chosen = { id: null, ticks: new Set() };

const link = (label, onclick) => h('button', { type: 'button', class: 'link', onclick }, label);

// The engine's own editor of what is never removed; it changes a list only.
async function openProtected() {
  const outcome = await openInTerminal('clean-protect');
  if (outcome.opened) toast('Terminal is open. Choose what to keep there, then scan again.');
  else if (outcome.unsure) toast('Vole did not get an answer. Terminal may have opened: look there first.');
  else {
    infoDialog({
      title: outcome.error ? 'Terminal could not be opened' : 'On a Mac, Terminal opens here',
      content: [h('p', {}, 'This command opens the keep list:'), commandBox(outcome.command)],
    });
  }
}

function pathsRow(vm, { area, shared }, ticks, truncated, blank, home) {
  const count = vm.entries.filter((e) => e.area === area).length;
  if (!count && !shared) return [];
  const paths = `${plural(count, 'path')}${truncated ? ' or more' : ''}`;
  return [{
    id: `paths:${area}`, name: 'Files and folders', quiet: true, blank,
    cells: { what: count ? `${paths}${shared ? ', more are listed under another area' : ''}` : 'Listed under another area' },
    details: !count ? null : () => detailView({ paths: cleanPaths(vm, ticks, area).slice(0, PATHS_SHOWN).map((e) => ({ ...e, path: tildePath(e.path, home) })), more: count - PATHS_SHOWN }),
  }];
}

function review(result, status, home) {
  const expected = result.sections ?? [];
  const vm = cleanViewModel(result.parsed, { list: result.list, expected });
  const cutShort = result.complete === false || Boolean(result.problem);
  const refused = job('clean').refused?.id === status.id;
  const fixed = cutShort || refused; // a list that only a new scan can replace
  if (chosen.id !== status.id) chosen = { id: status.id, ticks: cleanTicks(vm) };
  const { ticks } = chosen;
  const all = [...vm.groups.map((g) => g.area), ...(vm.system ? [SYSTEM] : [])];
  let sort = { key: 'size', dir: 'desc' };
  let go = null;
  const title = head({ headline: '' });
  const total = footnote();
  total.hidden = true;

  function flip(areas, on) {
    for (const a of areas) if (on) ticks.add(a); else ticks.delete(a);
    draw();
    announce(cleanSelection(vm, ticks).headline);
  }
  const table = createTable({
    label: 'What can be removed',
    columns: [
      { key: 'name', label: 'Name', sort: true, width: 'minmax(220px, 2fr)' },
      { key: 'what', label: 'If you remove it', width: 'minmax(0, 3fr)', under: true },
      { key: 'size', label: 'Size', sort: true, num: true, width: '96px' },
    ],
    onCheck: (id, on) => flip([id.replace(/^area:/, '')], on),
    onCheckAll: (on) => flip(all, on),
    onSort: (next) => { sort = next; draw(); },
  });

  const by = (a, b) => (sort.key === 'name' ? a.name.localeCompare(b.name) : a.bytes - b.bytes) * (sort.dir === 'asc' ? 1 : -1);
  const quiet = (text) => ({ text, tone: 'quiet' });
  const largest = vm.groups[0]?.id;
  const check = (area) => (fixed ? undefined : ticks.has(area));
  const blank = !fixed; // rows without a tick keep its place

  function rows() {
    const unlisted = cleanUnlisted(vm, ticks);
    const out = [...vm.groups].sort(by).map((g) => ({
      id: g.id, name: g.name, strong: true, divider: true, open: g.id === largest, check: check(g.area),
      cells: { what: g.what, size: g.size || quiet('Not known') },
      children: [...[...g.items].sort(by).map((i) => ({
        id: i.id, name: i.name, blank, cells: { what: i.what, size: i.size || quiet('Not known') },
        details: i.parts.length ? () => detailView({ paths: i.parts }) : null,
      })), ...pathsRow(vm, g, fixed ? new Set() : ticks, result.list?.truncated, blank, home)],
    }));
    if (vm.system && !fixed) {
      out.push({
        id: `area:${SYSTEM}`, name: 'System caches', strong: true, divider: true, check: check(SYSTEM),
        cells: { what: unlisted ? `Not scanned. ${unlisted}` : 'Not scanned: this needs your password. If you include it, Terminal asks for it.', size: quiet('Not known') },
      });
    }
    if (cutShort) {
      out.push(...vm.unchecked.map((name, i) => ({ id: `unchecked:${name}`, name: areaName(name), quiet: true, divider: i === 0, cells: { what: 'Not checked' } })));
    }
    if (vm.look.length) {
      out.push({
        id: 'look', name: 'For you to look at', divider: true, blank,
        cells: { what: `${plural(vm.look.length, 'thing')}. Vole does not remove ${vm.look.length === 1 ? 'it' : 'these'}.` },
        children: vm.look.map((x) => ({
          id: x.id, name: x.name, blank, wrap: !x.what && !x.size,
          cells: { what: x.buildOutput ? { text: x.what.replace(/\s*·?\s*see Build output$/i, ''), node: h('a', { class: 'link', href: '#/purge' }, 'Open Build output') } : x.what, size: x.size ? quiet(x.size) : '' },
        })),
      });
    }
    if (vm.kept.length) {
      out.push({
        id: 'kept', name: 'Left alone', divider: true, blank, cells: { what: `${plural(vm.kept.length, 'thing')}, with the reason for each` },
        children: vm.kept.map((x) => ({ id: x.id, name: x.name, blank, cells: { what: x.why } })),
      });
    }
    if (out.length) out[0].divider = false;
    return out;
  }

  function draw() {
    table.update({ rows: rows(), sort, all: fixed || all.length < 2 ? undefined : groupCheck(all.map((a) => ticks.has(a))) });
    if (cutShort) {
      title.set({
        headline: 'The scan did not finish', tone: 'warn',
        line: `${withAreaNames(result.problem || 'This list may be incomplete.').replace(/^The scan did not finish: /, '')} Scan again before you remove anything.`,
      });
      return;
    }
    if (refused) {
      const found = cleanFound(vm);
      title.set({ headline: found ? `${found} found` : 'This list is out of date', line: 'Scan again to choose what to remove.' });
      return;
    }
    const now = cleanSelection(vm, ticks);
    title.set(all.length ? { headline: now.headline, line: now.line }
      : { headline: 'Nothing found to remove', line: `Vole checked ${vm.checked > 0 ? plural(vm.checked, 'area') : 'this Mac'}.` });
    total.textContent = cleanTotalNote(vm, ticks);
    total.hidden = !total.textContent;
    if (go) go.disabled = now.count === 0;
  }
  draw();

  const after = [];
  // A scan that found nothing writes a list with only its explanation in it.
  if (result.list?.sections?.length) {
    const cut = Boolean(result.list.truncated);
    if (cut) after.push(footnote('The list of files is longer than this page can show. The whole list is in ', h('span', { class: 'mono' }, '~/.config/vole/clean-list.txt'), '.'));
    after.push(disclosure(cut ? 'Show the first part of the file list' : 'Show the file list', result.list.text));
  }
  return {
    empty: !all.length,
    told: cutShort,
    nodes: [
      title,
      vm.unreadable ? notice({ title: 'Vole could not read some places.', text: 'Allow Vole in System Settings › Privacy & Security › Full Disk Access, then scan again.' }) : null,
      table.el,
      total,
      !vm.groups.length && !cutShort ? footnote('Need more space? ', h('a', { class: 'link', href: '#/analyze' }, 'See what takes it up'), ' or ', h('a', { class: 'link', href: '#/apps' }, 'remove apps you do not use'), '.') : null,
      vm.groups.length && !fixed ? footnote('An area is removed as a whole. To always keep something in it, ', link('change your keep list', openProtected), ' and scan again.') : null,
    ],
    after,
    status: vm.free ? `Free now ${vm.free}` : '',
    onButton(button) { go = button; draw(); },
    question: () => cleanQuestion(vm, ticks),
    skip: () => cleanSkips(vm, ticks, expected),
  };
}

export function mount(ctx) {
  const facts = new AbortController();
  // The state of the disk takes the engine a moment, so the page starts with
  // words that are true without it.
  const title = head({ headline: 'Find space to free up', line: 'A scan lists what can be removed. It changes nothing.' });
  const last = h('span', {});
  let asked = false;
  function loadFacts() {
    if (asked) return;
    asked = true;
    const get = (path, use) => api.get(path, { signal: facts.signal }).then(use).catch(() => { /* left out */ });
    get('/api/status', (s) => {
      markStatus(statusViewModel(s));
      const disk = startupDisk(s);
      if (disk?.low) title.set({ headline: disk.headline, tone: 'warn', line: 'Storage is low. A scan lists what can be removed. It changes nothing.' });
      else if (disk) title.set({ headline: disk.headline });
    });
    get('/api/history', (s) => { last.textContent = lastClean(s); });
  }

  const unmount = mountFlow(ctx, {
    kind: 'clean',
    title: 'Clean',
    lede: '',
    start: {
      head: title,
      button: 'Scan',
      status: last,
      nodes() {
        loadFacts();
        return [areaList(cleanAreas()), footnote('Vole leaves your documents, photos and passwords alone. Only the Trash may hold such files, and it is never selected for you.')];
      },
    },
    working: { verb: 'Checking', unit: 'area', title: areaName, demo: 'Developer tools', demoStatus: { sections: cleanAreas().map((a) => a.area).filter((n) => n !== SYSTEM) } },
    review: (result, status) => review(result, status, ctx.about?.home),
    action: {
      label: 'Remove in Terminal…',
      // The engine's clean has no confirmation of its own, so this dialog is it.
      confirm: (view) => view.question(),
      body: (view) => ({ skip_sections: view.skip() }),
      texts: {
        opened: [
          'Vole is removing the ticked areas. Follow it in the Terminal window.',
          'If it asks about system caches, press Enter and type your password, or press Space to leave them out. The first time, it may also ask you to press Enter for macOS permissions.',
          'When Terminal says it has finished, come back and scan again to see what is left.',
        ],
        elsewhere: 'It removes the areas you ticked right away.',
      },
    },
    again: 'Scan again',
  });
  return () => { facts.abort(); unmount(); };
}
