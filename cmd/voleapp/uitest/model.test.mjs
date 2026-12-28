import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  numeral, foundSize, optimizeViewModel, purgeViewModel, installerViewModel, appsViewModel,
  analyzeViewModel, crumbsFor, listItems, placeNote, shareText, squarify, statusViewModel, typedFolder,
  statusProblems, statusHead, diskMark, remember, recent, uptimeText, historyViewModel, gpuFigure,
  heatRows, lastingProblem,
} from '../ui/js/model.js';

// The history fixture mixes local times and times with an offset.
process.env.TZ = 'UTC';

// The fixtures are what the server really returns for the fake engine; the
// Go test TestUIFixturesAreCurrent fails if they go stale.
const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));

// Values a careless caller or a changed engine might hand over.
const JUNK = [undefined, null, 0, 1, '', 'text', [], [1, 2], {}, { sections: 'x', rows: 5, tasks: {}, entries: null },
  { sections: [null, 1, 'a', {}, { rows: [null, 3, {}] }] }, { tasks: [null, {}, { rows: [null] }] }, { rows: [null, {}] }];

test('numeral splits a size into value and unit', () => {
  assert.deepEqual(numeral('7.90GB+'), { value: '7.90', unit: 'GB', plus: true });
  assert.deepEqual(numeral('412.7MB'), { value: '413', unit: 'MB', plus: false });
  assert.deepEqual(numeral('', 5_660_700_000), { value: '5.66', unit: 'GB', plus: false });
  assert.deepEqual(numeral(undefined, undefined), { value: '0', unit: 'B', plus: false });
});

test('the sidebar states a lower limit as one', () => {
  assert.equal(foundSize({ row_bytes: 5e6 }), '5\u00A0MB');
  assert.equal(foundSize({ free_bytes: 5e9, unmeasured: 1 }), '5.00\u00A0GB+');
  assert.equal(foundSize({ row_bytes: 0 }), '');
  for (const junk of JUNK) assert.equal(foundSize(junk), '');
});

test('optimize: what is ready to run first, then what needs a person', () => {
  const vm = optimizeViewModel(fixture('optimize'));
  assert.equal(vm.empty, false);
  assert.equal(vm.headline, '4 tasks ready to run');
  assert.equal(vm.line, '2 things need your attention. Nothing has been changed yet.');
  assert.equal(vm.tone, '');
  assert.equal(vm.system, 'Memory 18 of 32\u00A0GB, disk 616 of 926\u00A0GB, running for 6 days');
  assert.deepEqual(vm.groups.map((g) => [g.name, g.tasks.length]), [['Ready to run', 4], ['Needs your attention', 2], ['Nothing to do', 7], ['Skipped', 6]]);
  // The engine's names in plain words, its own order inside a group.
  assert.deepEqual(vm.planned.map((t) => t.title), ['Finder previews and icons', 'Old saved windows', 'Spotlight rules', 'Download history']);
  // What cannot come back is known for the confirmation.
  assert.deepEqual(vm.planned.map((t) => t.clears).filter(Boolean), ['saved window states older than 30 days', 'the list of downloaded files']);
  assert.deepEqual(vm.groups[1].tasks[0].said, ['Broken login item: Confirmed Missing (app not found)', '1 broken login item, remove via System Settings > General > Login Items']);
  assert.equal(vm.groups[1].tasks[1].said.at(-1), '1 Launch Agent points at a missing program, left in ~/Library/LaunchAgents');
  assert.equal(vm.planned[2].said[0], 'Would remove 2 orphan Spotlight rules');

  // Nothing is ready to run: the headline is what is left, and there is no action.
  const task = (name, outcome) => ({ name, outcome, state: 'ok', rows: [] });
  const calm = optimizeViewModel({ tasks: [task('A', 'unchanged')] });
  assert.deepEqual([calm.empty, calm.headline, calm.line, calm.tone], [true, 'Nothing needs doing', 'No task would change anything now.', '']);
  const one = optimizeViewModel({ tasks: [task('A', 'attention'), task('B', 'failed')] });
  assert.deepEqual([one.headline, one.line, one.tone], ['1 thing needs your attention', '1 task could not be checked. No task would change anything now.', 'warn']);

  // The task the engine died in has rows but no result: not "nothing to do".
  const died = optimizeViewModel({ tasks: [task('A', 'unchanged'), { name: 'B', state: 'ok', rows: [{ label: 'fine so far' }] }] });
  assert.deepEqual(died.groups.map((g) => g.name), ['No result', 'Nothing to do']);

  // An older engine without outcomes, and a task it has that the page does not know.
  const loose = optimizeViewModel({ tasks: [{ name: 'New Task', state: 'planned', rows: [] }, { name: 'B', state: 'weird', rows: [] }], would_apply: -1 });
  assert.equal(loose.headline, '1 task ready to run');
  assert.equal(loose.planned[0].title, 'New Task');
  assert.equal(loose.groups[1].tasks[0].word, 'Not known');
  assert.deepEqual([optimizeViewModel({}).empty, optimizeViewModel({}).headline], [true, 'No tasks were reported']);
  for (const junk of JUNK) assert.doesNotThrow(() => optimizeViewModel(junk));
});

test('purge and installers', () => {
  const purge = purgeViewModel(fixture('purge'));
  assert.equal(purge.headline, '5.66\u00A0GB found');
  assert.equal(purge.line, '5 folders. In Terminal you choose which to delete for good.');
  assert.equal(purge.free, '182\u00A0GB');
  assert.deepEqual(purge.groups.map((g) => [g.name, g.size, g.folders.map((f) => f.name)]), [
    ['~/Projects/ios-app', '3.10\u00A0GB', ['DerivedData']],
    ['~/dev/api', '1.82\u00A0GB', ['target']],
    ['~/www/shop', '501\u00A0MB', ['node_modules', '.next']],
    ['~/dev/tools', '240\u00A0MB', ['.venv']],
  ]);
  assert.match(purge.groups[2].folders[0].note, /^Downloaded again/);
  assert.match(purge.groups[3].folders[0].note, /until you set it up/);
  // The person at this page has no prompt to "run purge again" at.
  assert.deepEqual(purge.kept.map((k) => k.reason), ['In use; stop what has it open, then scan again', 'Vole could not measure it']);
  const none = purgeViewModel({ rows: [], other: ['No old project artifacts to clean'] });
  assert.deepEqual([none.empty, none.headline, none.notes], [true, 'No old build output found', []]);
  assert.match(purgeViewModel({ rows: [], other: ['No items selected'] }).line, /last 7 days/);
  const stays = purgeViewModel({ rows: [{ kind: 'skipped', path: '~/x' }], other: ['Scan folder not found: ~/gone'] });
  assert.deepEqual([stays.empty, stays.headline, stays.notes], [true, 'Nothing can be removed now', ['Scan folder not found: ~/gone']]);

  // A package inside a project belongs to it; "~/dev" itself is no project.
  const item = (path) => ({ kind: 'item', path, size: '1.0MB', bytes: 1e6 });
  assert.deepEqual(purgeViewModel({ rows: [item('~/dev/node_modules'), item('~/dev/shop/node_modules'), item('~/dev/shop/packages/ui/dist'), item('~/dev/shopping/dist')] }).groups.map((g) => g.name).sort(),
    ['~/dev', '~/dev/shop', '~/dev/shopping']);
  assert.equal(purgeViewModel({ rows: [item('~/Library/CloudStorage/Dropbox/app/node_modules')] }).groups[0].folders[0].synced, true);

  const inst = installerViewModel(fixture('installer'));
  assert.equal(inst.rows.length, 5);
  assert.deepEqual(inst.rows[0], { id: '0:Xcode_16.2.xip', name: 'Xcode_16.2.xip', bytes: 2.94e9, size: '2.94\u00A0GB', place: 'Downloads', type: 'Signed archive' });
  assert.equal(inst.rows.at(-1).place, 'Homebrew downloads');
  assert.equal(inst.headline, '3.79\u00A0GB found');
  assert.equal(inst.line, '5 installer files. In Terminal you choose which to delete for good.');
  assert.deepEqual(installerViewModel(fixture('installer'), { sort: { key: 'name', dir: 'asc' } }).rows.map((r) => r.name.slice(0, 3)), ['App', 'Doc', 'ins', 'My ', 'Xco']);
  assert.equal(installerViewModel({ rows: [{ name: 'x.dmg', size: '?' }] }).rows[0].size, 'Not known');
  for (const junk of JUNK) {
    assert.doesNotThrow(() => purgeViewModel(junk));
    assert.doesNotThrow(() => installerViewModel(junk));
  }
});

test('apps: sorting, searching, and which rows can be named in Terminal', () => {
  const { apps } = fixture('apps');
  const bySize = appsViewModel(apps);
  assert.equal(bySize.all, 8);
  assert.deepEqual(bySize.rows.slice(0, 3).map((r) => r.name), ['Xcode', 'Docker', 'Google Chrome']);
  assert.equal(bySize.total, '17.0\u00A0GB');
  assert.equal(bySize.rows[0].size, '12.4\u00A0GB');
  const byName = appsViewModel(apps, { sort: { key: 'name', dir: 'asc' } });
  assert.equal(byName.rows[0].name, 'Docker');
  const found = appsViewModel(apps, { query: '  chrome ' });
  assert.deepEqual(found.rows.map((r) => r.name), ['Google Chrome']);
  assert.equal(found.all, 8);
  assert.deepEqual(appsViewModel(apps, { query: 'com.docker' }).rows.map((r) => [r.name, r.homebrew]), [['Docker', true]]);
  assert.equal(appsViewModel(apps, { query: 'zzz' }).rows.length, 0);
  assert.ok(bySize.rows.every((r) => r.byName === true));
  assert.ok(bySize.rows.every((r) => r.name !== 'Vole'), 'the server leaves Vole itself out of the list');
  assert.equal(appsViewModel([{ name: 'X', uninstall_name: 'a\\b', by_name: false }]).rows[0].byName, false);
  assert.equal(appsViewModel([{ bundle_id: 'no.name' }, null, 'x']).rows.length, 0);
  // Two apps of one name are told apart by their paths; an unknown size is
  // counted, never added as nothing, and comes last either way.
  const app = (path, size) => ({ name: path.includes('Notion') ? 'Notion' : 'Slack', path, size: size || 'N/A', size_bytes: size ? 5e6 : 0 });
  const odd = [app('/Applications/Notion.app'), app('/u/me/Applications/Notion.app', '5.0MB'), app('/Applications/Slack.app', '5.0MB')];
  for (const dir of ['asc', 'desc']) {
    const vm = appsViewModel(odd, { home: '/u/me', sort: { key: 'size', dir } });
    assert.deepEqual(vm.rows.map((r) => [r.place, r.size]), [['~/Applications/Notion.app', '5\u00A0MB'], ['/Applications', '5\u00A0MB'], ['/Applications/Notion.app', '']]);
    assert.deepEqual([vm.total, vm.unsized], ['10\u00A0MB', 1]);
  }
  for (const junk of JUNK) assert.doesNotThrow(() => appsViewModel(junk));
});

test('analyze: places, insights, crumbs', () => {
  const vm = analyzeViewModel(fixture('analyze-overview'));
  assert.equal(vm.overview, true);
  assert.equal(vm.total, 304_700_000_000);
  assert.deepEqual(vm.places.map((e) => e.name), ['Home', 'User Library', 'Applications', 'System Library']);
  assert.equal(vm.insights.length, 5);
  assert.equal(vm.insights.at(-1).status, 'unavailable');
  assert.equal(shareText(vm.places[0].share), '49%');
  assert.equal(vm.partial, true, 'one place was measured only in part, so the total is a lower limit');
  assert.deepEqual(vm.insights.map((e) => e.name).slice(0, 3), ['Xcode DerivedData', 'Docker data', 'Old downloads']);
  assert.equal(vm.places[0].note.text, 'Your files, without Library');
  assert.equal(vm.insights.at(-1).note.text, 'Could not be measured');
  const folder = analyzeViewModel({ path: '/Users/me/x', entries: [{ name: 'b', path: '/Users/me/x/b', size: 5 }, { name: 'a', path: '/Users/me/x/a', size: 50, is_dir: true }, { name: 'neg', path: '/n', size: -4 }],
    large_files: Array.from({ length: 30 }, (_, i) => ({ name: `f${i}`, path: `/f${i}`, size: i })), scan_status: 'partial', total_size: 55 });
  assert.deepEqual(folder.places.map((e) => e.name), ['a', 'b', 'neg']);
  assert.equal(folder.places[2].size, 0);
  assert.equal(folder.files.length, 20);
  assert.equal(folder.files[0].name, 'f29');
  assert.equal(folder.partial, true);
  assert.equal(folder.count, 3);
  assert.equal(analyzeViewModel({ entries: [{ name: 'a' }], omitted_count: 12 }).count, 13);
  const files = analyzeViewModel({ path: '/u', large_files: [{ name: 'a', path: '/u/a', size: 2 }, { name: 'b', path: '/u/x/y/b', size: 1 }] }).files;
  assert.deepEqual(files.map((f) => f.folder), ['', 'x/y']);
  // Opening a folder that could not be measured says why. OrbStack's are the
  // exception: a look inside can start its virtual machine.
  const closed = analyzeViewModel({ path: '/u', entries: ['Private', 'OrbStack', '.orbstack'].map((name) => ({ name, path: `/u/${name}`, is_dir: true, scan_status: 'unavailable' })) });
  assert.deepEqual(closed.places.filter((e) => e.canOpen).map((e) => e.name), ['Private']);
  for (const junk of JUNK) assert.doesNotThrow(() => analyzeViewModel(junk));

  assert.deepEqual(crumbsFor('/Users/me/Library/Caches', '/Users/me'), [
    { label: 'Home', path: '/Users/me' }, { label: 'Library', path: '/Users/me/Library' }, { label: 'Caches', path: '/Users/me/Library/Caches' }]);
  assert.deepEqual(crumbsFor('/Users/me', '/Users/me'), [{ label: 'Home', path: '/Users/me' }]);
  assert.deepEqual(crumbsFor('/Applications/Xcode.app', '/Users/me'), [
    { label: 'Applications', path: '/Applications' }, { label: 'Xcode.app', path: '/Applications/Xcode.app' }]);
  assert.deepEqual(crumbsFor('/', '/Users/me'), [{ label: 'Startup disk', path: '/' }]);
  assert.deepEqual(crumbsFor('/Library', '/Users/me').map((c) => c.label), ['System Library']);
  assert.deepEqual(crumbsFor('/Users/merlin', '/Users/me').map((c) => c.label), ['Users', 'merlin']);
  assert.deepEqual(crumbsFor('relative', '/Users/me'), []);
  assert.deepEqual(crumbsFor(undefined, undefined), []);
});

test('analyze: locks and advice by folder', () => {
  const home = '/Users/me';
  const lock = (path) => { const n = placeNote(path, home); return n?.locked ? n.text : null; };
  for (const p of ['Library', 'Library/Preferences', 'Library/Application Support']) assert.equal(lock(`${home}/${p}`), 'Your apps need this', p);
  assert.equal(lock('/Library/Fonts'), 'Your apps need this');
  for (const p of ['Library/Caches', 'Library/Caches/Homebrew', 'Library/Logs', 'Library/Developer/Xcode/DerivedData', '.Trash']) assert.equal(lock(`${home}/${p}`), 'Use Clean for these', p);
  for (const p of ['/Applications', '/Applications/Xcode.app', `${home}/Applications/Tool.app`]) assert.equal(lock(p), 'Use Apps to uninstall', p);
  for (const p of ['/System/Library', '/Applications/Safari.app', '/Applications/Finder.app', '/tmp']) assert.equal(lock(p), 'macOS needs this', p);
  assert.equal(lock('/opt'), 'Homebrew may need this');
  assert.equal(lock('/opt/homebrew'), 'Homebrew needs this');
  assert.equal(lock('/Users'), 'Every home folder is in here');
  assert.equal(lock('/Users/Shared'), 'Shared by all accounts');
  assert.equal(lock('/Users/merlin'), 'Another account');
  assert.equal(lock(home), 'Your home folder');
  assert.equal(lock('/Volumes'), 'Your other disks are in here');
  assert.equal(lock(`${home}/Library/Containers/com.docker.docker/Data`), 'Docker manages this');
  assert.equal(lock(`${home}/Library/Group Containers/HUAQ24HBR6.dev.orbstack/data`), 'OrbStack manages this');
  assert.match(placeNote(`${home}/Library/Mobile Documents/com~apple~CloudDocs/a.key`, home).text, /everywhere/);
  // Nothing is claimed about a person's own files, or a folder that only
  // starts with the same letters.
  for (const p of [`${home}/Documents`, `${home}/Movies/film.mov`, `${home}/Library/Application Support/Steam`, '/usr/local/Cellar', '/opt/homebrew/Cellar', '/Volumes/Backup', '/Users/merlin/Library', '/Systematic', '/Applications/Utilities/x', 'relative', '', null]) assert.equal(placeNote(p, home), null, String(p));
  assert.equal(placeNote('/Users/me/Library', ''), null);
});

test('analyze: a long list is cut, and the rest is counted', () => {
  const items = Array.from({ length: 300 }, (_, i) => ({ name: `file ${i}`, size: i }));
  const first = listItems(items, { max: 50 });
  assert.equal(first.rows[0].name, 'file 299');
  assert.deepEqual([first.rows.length, first.rest.count, first.rest.size], [50, 250, (249 * 250) / 2]);
  assert.deepEqual(listItems(items, { query: ' FILE 29', sort: { key: 'name', dir: 'asc' } }).rows.map((e) => e.name).slice(0, 3), ['file 29', 'file 290', 'file 291']);
  assert.equal(items[0].name, 'file 0', 'the page keeps its own order');
  const accents = [{ name: 'Re\u0301sume\u0301.pdf', size: 1 }];
  for (const query of ['R\u00e9sum\u00e9', 'r\u00c9sum', 're\u0301s']) assert.equal(listItems(accents, { query }).rows.length, 1, query);
});

test('analyze: a typed folder', () => {
  const home = '/Users/me';
  for (const [typed, path] of [['~', home], ['~/', home], ['~/Movies/', `${home}/Movies`], ['Downloads', `${home}/Downloads`], [' Work/2024 ', `${home}/Work/2024`],
    ['~backup', `${home}/~backup`], ['/', '/'], ['/opt//', '/opt'], ['/Volumes/Disk/', '/Volumes/Disk']]) assert.equal(typedFolder(typed, home), path, typed);
  assert.equal(typedFolder('Downloads', ''), 'Downloads', 'without a home folder the server explains');
});

test('squarify fills the box exactly, in proportion, without overlap', () => {
  const items = [148.2, 96.4, 41.8, 18.3, 8.8, 7.1, 5.2, 1.9].map((size, i) => ({ id: i, size }));
  const W = 1000, H = 300;
  const rects = squarify(items, W, H);
  assert.equal(rects.length, items.length);
  const total = items.reduce((t, it) => t + it.size, 0);
  let area = 0;
  for (const r of rects) {
    assert.ok(r.x >= -1e-6 && r.y >= -1e-6 && r.x + r.w <= W + 1e-6 && r.y + r.h <= H + 1e-6, 'inside the box');
    assert.ok(r.w > 0 && r.h > 0);
    assert.ok(Math.abs((r.w * r.h) / (W * H) - r.item.size / total) < 1e-9, 'area is proportional to size');
    area += r.w * r.h;
  }
  assert.ok(Math.abs(area - W * H) < 1e-6);
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      const a = rects[i], b = rects[j];
      const overlap = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
      assert.ok(overlap < 1e-6, `tiles ${i} and ${j} overlap`);
    }
  }
  // The largest item gets the first tile, at the origin.
  assert.equal(rects[0].item.id, 0);
  assert.equal(rects[0].x, 0);
  assert.equal(rects[0].y, 0);

  assert.deepEqual(squarify([], W, H), []);
  assert.deepEqual(squarify([{ size: 0 }, { size: -5 }, {}], W, H), []);
  assert.deepEqual(squarify(items, 0, H), []);
  assert.deepEqual(squarify(undefined, W, H), []);
  const one = squarify([{ size: 3 }], 10, 20);
  assert.deepEqual([one[0].x, one[0].y, one[0].w, one[0].h], [0, 0, 10, 20]);
});

test('status: every field of the macOS snapshot is read, missing ones are safe', () => {
  const vm = statusViewModel(fixture('status'));
  assert.deepEqual([vm.model, vm.chip, vm.system], ['MacBook Pro 14-inch, 2021', 'Apple M1 Pro', 'macOS Sequoia 15.2']);
  assert.equal(uptimeText(vm.uptime), 'on for 6 days');
  assert.equal(vm.cpu.cores.length, 10);
  assert.ok(vm.cpu.cores.every((c) => c >= 0 && c <= 100));
  assert.deepEqual([vm.cpu.pCores, vm.cpu.eCores], [8, 2]);
  assert.deepEqual(vm.cpu.load, [2.41, 2.1, 1.88]);
  assert.equal(vm.memory.total, 34359738368);
  assert.equal(vm.memory.pressure, 'normal');
  assert.deepEqual(vm.disks.map((d) => d.name), ['Startup disk', 'Backup']);
  // Purgeable space is not free yet; `vole status` counts the same way.
  assert.equal(vm.disks[0].free, 994662584320 - 661424963584 - 21474836480);
  assert.deepEqual([vm.disks[0].verified, vm.disks[0].failing, vm.disks[0].low], [true, false, false]);
  assert.equal(vm.disks[1].external, true);
  assert.equal(vm.trash, 1_020_000_000);
  assert.deepEqual(vm.diskIO, { read: 1.8, write: 0.6 });
  assert.deepEqual(vm.network.map((n) => n.name), ['en0', 'utun4']);
  assert.equal(vm.down.recent.length, 40);
  assert.equal(vm.down.now, vm.down.recent.at(-1), 'the figure is the end of its line');
  assert.equal(vm.proxy, '');
  assert.deepEqual(vm.batteries[0], { name: '', percent: 78, state: 'On battery, 5\u00A0h\u00A012\u00A0min left', health: 'Good', cycles: 212, capacity: 91, service: false });
  assert.deepEqual([vm.thermal.cpu, vm.thermal.battery, vm.thermal.fanSpeed], [0, 31.2, 1420]);
  assert.equal(vm.bluetooth.length, 2);
  assert.equal(vm.processes.length, 5);
  assert.equal(vm.processes[0].name, 'WindowServer');
  assert.equal(vm.gpu[0].name, 'Apple M1 Pro');
  // Without root the engine has no usage (-1); the cores say more than the note.
  assert.equal(gpuFigure(vm.gpu[0]), '16 cores');
  assert.equal(gpuFigure({ usage: 12, cores: 16, note: 'Metal 3' }), '12% in use');
  assert.equal(gpuFigure({ usage: -1, cores: 0, note: 'VRAM 8 GB' }), 'VRAM 8 GB');
  assert.equal(gpuFigure({ usage: -1, cores: 0, note: '' }), '');

  // A desktop Mac, a failing collector, an older engine: nothing throws.
  const bare = statusViewModel({ batteries: null, disks: [{}], network: [{ name: 'en0', rx_rate_mbs: 2 }], proxy: { enabled: true, type: 'HTTP', host: '10.0.0.1:8080' }, cpu: { usage: 250, per_core: [-5, 'x', 130] } });
  assert.deepEqual(bare.batteries, []);
  assert.deepEqual(bare.disks, []);
  assert.equal(bare.cpu.usage, 100);
  assert.deepEqual(bare.cpu.cores, [0, 0, 100]);
  assert.equal(bare.down.now, 2);
  assert.equal(bare.proxy, 'HTTP 10.0.0.1:8080');
  assert.equal(statusHead(bare, []).line, 'Processor is within normal limits.');
  for (const junk of JUNK) {
    const vm = statusViewModel(junk);
    assert.equal(statusHead(vm, statusProblems(vm)).headline, 'Nothing could be read');
  }
  for (const [status, left, words] of [['charging', '1:05', 'Charging, full in 1\u00A0h\u00A05\u00A0min'], ['charged', '0:00', 'Charged, on mains power'], ['discharging', '0:00', 'On battery'], ['AC attached', '', 'On mains power, not charging'], ['Unknown', '', '']]) {
    assert.equal(statusViewModel({ batteries: [{ percent: 50, status, time_left: left }] }).batteries[0].state, words);
  }
  assert.deepEqual([uptimeText(0), uptimeText(20), uptimeText(7200), uptimeText(90000)], ['', 'on for 1 minute', 'on for 2 hours', 'on for 1 day']);
});

test('status: one problem is the headline, several are counted, and the limits are the engine\'s', () => {
  const good = fixture('status');
  const problems = (change, trail) => {
    const snap = structuredClone(good);
    change(snap);
    const vm = statusViewModel(snap);
    const found = statusProblems(vm, trail);
    return { ids: found.map((p) => p.id), found, head: statusHead(vm, found) };
  };
  const fill = (d, used, total) => Object.assign(d, { used, total, used_percent: (100 * used) / total, purgeable: 0 });
  assert.deepEqual(problems(() => {}).head, { headline: 'No problems found', line: 'Storage, memory, processor and battery are within normal limits.' });

  const low = problems((s) => fill(s.disks[0], 430.6e9, 457e9));
  assert.deepEqual(low.head, { headline: 'Storage is low', line: '26.4\u00A0GB is free on the startup disk. Cleaning may free some space.', tone: 'warn' });
  assert.equal(low.found[0].fix, 'clean');
  // 90% of 2 TB leaves 200 GB; a full backup drive is what it is for.
  assert.deepEqual(problems((s) => fill(s.disks[0], 1.8e12, 2e12)).ids, []);
  assert.deepEqual(problems((s) => fill(s.disks[1], 1.99e12, 2e12)).ids, []);
  assert.equal(diskMark(100e9), 90);
  assert.equal(diskMark(2e12), 98.5);

  assert.deepEqual(problems((s) => { s.disks[1].smart_status = 'failing'; }).head.headline, 'Backup may fail soon');
  assert.deepEqual(problems((s) => { s.memory.pressure = 'warn'; }).ids, ['memory']);
  assert.deepEqual(problems((s) => { s.memory.used_percent = 89; }).ids, ['memory']);
  assert.deepEqual(problems((s) => { s.batteries[0].health = 'Service Recommended'; }).ids, ['battery:0']);
  assert.deepEqual(problems((s) => { s.batteries[0].capacity = 75; }).ids, []);
  const busy = problems((s) => { s.process_alerts = [{ name: 'mds_stores', window: '5m0s' }]; });
  assert.equal(busy.head.headline, 'mds_stores is keeping the processor busy');
  assert.match(busy.head.line, /for 5 minutes\./);

  const two = problems((s) => { fill(s.disks[0], 430.6e9, 457e9); s.memory.pressure = 'critical'; s.disks[1].smart_status = 'failing'; });
  assert.deepEqual(two.ids, ['disk:/Volumes/Backup', 'storage', 'memory']);
  assert.equal(two.head.headline, 'Three things need attention');

  // Only a lasting load counts, not one busy moment.
  const load = (seconds, cpu) => Array.from({ length: seconds / 2 + 1 }, (_, i) => ({ t: i * 2000, cpu, temp: 50 }));
  assert.deepEqual(problems(() => {}, load(4, 99)).ids, []);
  assert.deepEqual(problems(() => {}, load(20, 99)).ids, ['cpu']);
  assert.deepEqual(problems(() => {}, [...load(20, 30), { t: 22000, cpu: 100, temp: 95 }]).ids, []);
});

test('status: heat, fans and power are shown whichever of them the engine gives', () => {
  const rows = (change) => {
    const snap = fixture('status');
    change(snap);
    return heatRows(statusViewModel(snap)).map((r) => [r.name, r.now, r.detail, r.facts.length]);
  };
  // A real MacBook: no processor temperature, no number of fans.
  assert.deepEqual(rows(() => {}), [['Temperature', '31\u00A0°C', 'Battery, fans at 1,420\u00A0rpm', 0]]);
  // A desktop Mac, and the same one with a UPS.
  const desktop = (s) => { s.batteries = null; s.thermal = { cpu_temp: 0, gpu_temp: 0, battery_temp: 0, fan_speed: 1200, fan_count: 0, system_power: 38.5 }; };
  const power = ['Power', '38.5\u00A0W', 'Used by the whole Mac', 0];
  assert.deepEqual(rows(desktop), [['Fans', '1,200\u00A0rpm', '', 0], power]);
  assert.deepEqual(rows((s) => { desktop(s); s.batteries = [{ name: 'Back-UPS', percent: 100, status: 'charged' }]; }).at(-1), power);
  // An engine that knows more.
  assert.deepEqual(rows((s) => {
    Object.assign(s.thermal, { cpu_temp: 52.5, gpu_temp: 48, fan_speed: 0, fan_count: 2 });
    s.sensors = [{ label: 'SSD', value: 41, unit: 'C' }, { label: 'Lid', value: 90, unit: 'deg' }];
  }), [['Temperature', '53\u00A0°C', 'Processor, fans are off', 5]]);
  assert.deepEqual(rows((s) => { s.thermal = {}; s.sensors = [{ label: 'SSD', value: 41, unit: 'C' }]; }), [['Temperature', '41\u00A0°C', 'SSD', 0]]);
  assert.deepEqual(rows((s) => { s.thermal = null; }), []);
  for (const junk of JUNK) assert.deepEqual(heatRows(statusViewModel(junk)), []);
});

test('status: the sidebar mark goes when the problem is gone, not when a reading leaves it out', () => {
  const mark = (change, before) => {
    const snap = fixture('status');
    change(snap);
    return lastingProblem(statusViewModel(snap), before)?.title ?? null;
  };
  const problem = (change) => { const snap = fixture('status'); change(snap); return lastingProblem(statusViewModel(snap)); };
  const full = (s) => Object.assign(s.disks[0], { used: 9.7e11, used_percent: 97.5, purgeable: 0 });
  const low = problem(full), worn = problem((s) => { s.batteries[0].capacity = 40; }), failing = problem((s) => { s.disks[0].smart_status = 'failing'; });
  assert.deepEqual([low.id, worn.id, failing.id], ['storage', 'battery:0', 'disk:/']);
  assert.equal(problem((s) => { s.memory.pressure = 'critical'; }), null, 'memory comes and goes');
  for (const before of [low, worn, failing]) assert.equal(mark(() => {}, before), null);
  // The engine's first reading: no batteries, no disk check yet.
  const first = (s) => { s.batteries = null; for (const d of s.disks) d.smart_status = 'unknown'; };
  assert.equal(mark(first, low), null);
  assert.equal(mark(first, worn), 'The battery needs service');
  assert.equal(mark(first, failing), 'Startup disk may fail soon');
  assert.equal(mark((s) => { first(s); full(s); }, worn), 'Storage is low');
  assert.equal(mark((s) => { s.disks = []; }, low), 'Storage is low');
  assert.equal(mark((s) => { s.disks = [s.disks[1]]; }, failing), null, 'a disk that was taken out');
});

test('status: the recent line has one value for every two seconds, and a gap starts it again', () => {
  const at = (t, usage) => ({ at: t, cpu: { usage }, thermal: { cpu: 50 } });
  let trail = [];
  for (const [t, v] of [[100000, 1], [102000, 2], [106000, 4], [108100, 5]]) trail = remember(trail, at(t, v));
  assert.equal(remember(trail, at(108100, 9)), trail, 'the same reading twice is one');
  assert.deepEqual(recent(trail, 'cpu'), [1, 2, 2, 4, 5], 'a missed reading does not shorten it');
  for (let t = 110000; t < 400000; t += 2000) trail = remember(trail, at(t, 7));
  assert.equal(recent(trail, 'cpu').length, 60);
  assert.ok(trail.length <= 61);
  assert.deepEqual(recent(remember(trail, at(500000, 3)), 'cpu'), [3]);
  assert.deepEqual(recent(remember(trail, at(1000, 3)), 'cpu'), [3], 'the clock was set back');
  assert.deepEqual(recent([], 'cpu'), []);
});

test('history: runs by day, with what each one handled', () => {
  const vm = historyViewModel(fixture('history'), { now: new Date(2026, 11, 19, 12).getTime() });
  assert.deepEqual(vm.days.map((d) => d.label), ['Today', 'Yesterday', 'Tuesday 15 December', 'Thursday 10 December']);
  const [clean, uninstall, optimize, purge] = vm.days.map((d) => d.runs[0]);
  assert.equal(vm.count, 4);
  assert.equal(vm.headline, '7.90\u00A0GB removed in the last run');
  assert.deepEqual([clean.title, clean.state, clean.detail, clean.size], ['Clean', 'warn', '38 items removed, 3 left alone, 1 failed', '7.90\u00A0GB']);
  // Failures first, then the largest; the operations log alone names most of these.
  assert.deepEqual(clean.items.map((it) => [it.name.split('/').pop(), it.state, it.word]), [
    ['com.apple.Music', 'failed', 'Could not be removed: no permission'],
    ['Shop-dkgqzvylwqbmbhfkqkxgzcdvtnwe', 'done', 'Removed'],
    ['com.example.editor', 'done', 'Removed'],
    ['brew cleanup', 'done', 'Cleaned by its own tool'],
  ]);
  assert.equal(clean.items[3].bytes, 411.6e6);
  assert.equal(clean.more, 35, 'what the logs count but this list does not name');
  assert.deepEqual([uninstall.title, uninstall.detail], ['Uninstall Slack', '14 items moved to Trash']);
  // One removal in both logs is one row; a refusal says why and shows no size.
  assert.deepEqual(uninstall.items.map((it) => [it.name.split('/').pop(), it.state, it.word, Boolean(it.bytes)]), [
    ['Slack', 'skipped', 'Left in place: macOS denied access', false], ['Slack.app', 'done', 'Moved to Trash', true]]);
  assert.deepEqual([optimize.state, optimize.detail, optimize.size], ['warn', '12 tasks done, 1 task failed', '']);
  assert.deepEqual(optimize.items.map((it) => [it.name, it.word]), [['App databases', 'Task failed'], ['Finder previews and icons', 'Done'], ['Download history', 'Done']]);
  assert.deepEqual([purge.title, purge.state, purge.detail], ['Build output', 'warn', 'No end recorded: stopped early or still running']);
  assert.equal(vm.logs.length, 2);
});

test('history: only what is really gone reads as removed', () => {
  // Every status lib/core/file_ops.sh passes to _mole_delete_log.
  const source = readFileSync(new URL('../../../lib/core/file_ops.sh', import.meta.url), 'utf8');
  const written = new Set([...source.matchAll(/_mole_delete_log "[^"]*" "[^"]*" "([a-z][a-z-]*)"/g), ...source.matchAll(/(?:_status|status_label|refusal_reason)="([a-z][a-z-]*)"/g)].map((m) => m[1]));
  for (const known of ['ok', 'dry-run', 'rejected', 'privacy-denied', 'mutable-parent', 'identity-changed', 'ownership-unverified', 'app-reappeared', 'invalid-mode', 'trash-failed', 'timed-out', 'interrupted', 'error']) {
    assert.ok(written.has(known), `the engine still writes ${known}`);
  }
  for (const mode of ['trash', 'permanent']) {
    for (const status of [...written, 'something-new']) {
      const { days } = historyViewModel({ deletions: [{ path: '/a/b', mode, status, size_kb: 486621, timestamp: '2026-12-18T18:30:20+0000' }] });
      if (status === 'dry-run') { assert.deepEqual(days, []); continue; }
      const [item] = days[0].runs[0].items;
      assert.equal(item.state === 'done', status === 'ok', `${mode} ${status}`);
      assert.equal(/^(Removed|Moved to Trash)$/.test(item.word), status === 'ok', `${status}: ${item.word}`);
      assert.equal(Boolean(item.bytes), status === 'ok', `${status} shows no size`);
    }
  }
});

test('history: previews, failures and odd logs', () => {
  const run = (session, more = {}) => historyViewModel({ sessions: [{ started_at: '2026-12-10 20:01:00', ended_at: '2026-12-10 20:02:00', ...session }], ...more }).days[0].runs[0];
  assert.deepEqual(historyViewModel({ sessions: [], deletions: [] }).days, []);
  // A preview changed nothing, so it is not something Vole has done.
  assert.deepEqual(historyViewModel({ sessions: [{ command: 'clean-dry-run', size: '30.0MB' }, { command: 'clean' }], operations: [{ command: 'clean-dry-run', action: 'REMOVED', path: '/x' }] })
    .days.flatMap((d) => d.runs.map((r) => r.title)), ['Clean']);
  // Failed tasks and unknown rows are counted, never "nothing was changed".
  assert.deepEqual([run({ command: 'optimize', failed_tasks: 2 }).detail, run({ command: 'optimize', failed_tasks: 2 }).state], ['2 tasks failed', 'failed']);
  assert.equal(run({ command: 'clean', actions: { other: 3 } }).detail, '3 items noted');
  assert.deepEqual([run({ command: 'clean' }).detail, run({ command: 'clean' }).state], ['Nothing was changed', 'skipped']);
  assert.equal(historyViewModel({ sessions: [{ command: 'clean', started_at: '2026-12-10 20:01:00', ended_at: '2026-12-10 20:02:00', actions: { failed: 1 } }] }).headline, 'The last run failed');
  // Rows without a run id go to the run of that command at that time.
  const old = historyViewModel({ sessions: [{ command: 'purge', started_at: '2026-12-10 20:01:00', ended_at: '2026-12-10 20:02:00', actions: { removed: 1 } }], operations: [
    { command: 'purge', action: 'REMOVED', path: '/w/a', detail: '3.4MB', timestamp: '2026-12-10 20:01:30' },
    { command: 'clean', action: 'REMOVED', path: '/w/b', detail: '1KB', timestamp: '2026-12-10 20:01:30' }] }).days[0].runs.find((r) => r.command === 'purge');
  assert.deepEqual(old.items.map((it) => it.path), ['/w/a']);
  // A deletion of no listed run is still shown.
  const alone = historyViewModel({ deletions: [{ path: '/w/c', mode: 'permanent', status: 'ok', size_kb: 1, timestamp: '2026-12-10T20:01:30+0000' }] });
  assert.equal(alone.days[0].runs[0].title, 'Other removals');
  for (const junk of [...JUNK, { sessions: [null, 1, {}], deletions: [null, {}], operations: [null, { path: 'x' }], logs: 3 }]) assert.doesNotThrow(() => historyViewModel(junk));
});

test('history: what an optimize run did is counted in tasks, not in files', () => {
  const optimize = (actions) => historyViewModel({ sessions: [{ command: 'optimize', run_id: 'o', started_at: '2026-12-10 20:01:00', ended_at: '2026-12-10 20:02:00', size: '0B', actions }] });
  const both = optimize({ removed: 3, rebuilt: 2 });
  assert.deepEqual([both.headline, both.last.detail], ['2 tasks done in the last run', '3 items removed, 2 tasks done']);
  assert.equal(optimize({ removed: 1 }).headline, '1 item removed in the last run');
});

test('history: a run without an end does not collect what came later', () => {
  const at = (path, timestamp) => ({ path, timestamp, mode: 'trash', status: 'ok', size_kb: 5 });
  const vm = historyViewModel({
    sessions: [
      { command: 'optimize', run_id: 'b', started_at: '2026-12-24 09:00:00', ended_at: '2026-12-24 09:01:00', actions: { rebuilt: 1 } },
      { command: 'clean', run_id: 'a', started_at: '2026-12-20 09:00:00', ended_at: '' },
    ],
    deletions: [at('/w/during', '2026-12-20T09:00:30+0000'), at('/w/next-day', '2026-12-21T09:30:00+0000'), at('/w/later', '2026-12-25T10:00:00+0000')],
  });
  assert.deepEqual(vm.days.flatMap((d) => d.runs.map((r) => [r.title, r.items.map((it) => it.path)])), [
    ['Other removals', ['/w/later']], ['Optimize', []], ['Other removals', ['/w/next-day']], ['Clean', ['/w/during']]]);
  // The next run ends it too, even within the day.
  const soon = historyViewModel({
    sessions: [
      { command: 'purge', run_id: 'b', started_at: '2026-12-20 09:10:00', ended_at: '2026-12-20 09:11:00' },
      { command: 'clean', run_id: 'a', started_at: '2026-12-20 09:00:00', ended_at: '' },
    ],
    deletions: [at('/w/later', '2026-12-20T10:00:00+0000')],
  });
  assert.equal(soon.days[0].runs[0].title, 'Other removals');
});

test('history: Touch ID and Remove Vole write no end, and nothing is wrong', () => {
  // bin/touchid.sh and lib/manage/remove.sh log one row and open no session.
  for (const file of ['../../../bin/touchid.sh', '../../../lib/manage/remove.sh']) {
    assert.doesNotMatch(readFileSync(new URL(file, import.meta.url), 'utf8'), /log_operation_session_start/, file);
  }
  const vm = historyViewModel({
    sessions: [{ command: 'touchid', run_id: '', attribution: 'command', started_at: '2026-12-10 20:01:00', ended_at: '', size: '0B', actions: { rebuilt: 1 } }],
    operations: [{ command: 'touchid', run_id: '', action: 'REBUILT', path: '/etc/pam.d/sudo_local', detail: 'touchid enabled', timestamp: '2026-12-10 20:01:00' }],
    deletions: [{ path: '/w/c', mode: 'trash', status: 'ok', size_kb: 1, timestamp: '2026-12-10T20:01:03+0000' }],
  });
  assert.deepEqual([vm.headline, vm.tone], ['1 item changed in the last run', '']);
  const run = vm.days[0].runs.find((r) => r.command === 'touchid');
  assert.deepEqual([run.title, run.state, run.detail, run.items.map((it) => it.word)], ['Touch ID for sudo', 'done', '1 item changed', ['Turned on']]);
});

test('history: a failure keeps the reason only one of the logs has', () => {
  const words = (command, detail, deletion) => historyViewModel({
    sessions: [{ command, run_id: 'r', started_at: '2026-12-10 20:01:00', ended_at: '2026-12-10 20:02:00', actions: { failed: 1 } }],
    operations: [{ command, run_id: 'r', action: 'FAILED', path: '/w/a', detail, timestamp: '2026-12-10 20:01:30' }],
    deletions: deletion ? [{ path: '/w/a', size_kb: 9, timestamp: '2026-12-10T20:01:30+0000', ...deletion }] : [],
  }).days[0].runs[0].items.map((it) => it.word);
  const permanent = { mode: 'permanent', status: 'error' };
  assert.deepEqual(words('clean', 'permission denied', permanent), ['Could not be removed: no permission']);
  assert.deepEqual(words('clean', 'error', permanent), ['Could not be removed']);
  // The deletions log is the more exact one when it has a reason itself.
  assert.deepEqual(words('clean', 'removal timed out', { mode: 'permanent', status: 'timed-out' }), ['Stopped, it took too long. Part of it may be gone']);
  // cmd/analyze/oplog.go: every reason it can write, with and without the partner.
  const trash = { mode: 'trash', status: 'trash-failed' };
  for (const partner of [trash, null]) {
    assert.deepEqual(words('analyze', 'trash-failed', partner), ['Could not be moved to the Trash']);
    assert.deepEqual(words('analyze', 'permission denied', partner), ['Could not be moved to the Trash: no permission']);
    assert.deepEqual(words('analyze', 'protected', partner), ['Could not be moved to the Trash: Vole protects this place']);
    assert.deepEqual(words('analyze', 'removal timed out', partner), ['Could not be moved to the Trash: it took too long']);
  }
});
