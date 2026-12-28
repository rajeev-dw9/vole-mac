import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import {
  CLEAN_AREAS, RULES, SYSTEM, areaName, cleanAreas, cleanFound, cleanPaths, cleanQuestion, cleanSelection, cleanSkips, cleanTicks, cleanTotalNote, cleanUnlisted, cleanViewModel,
  lastClean, startupDisk, withAreaNames,
} from '../ui/js/clean-model.js';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const fixture = (name) => JSON.parse(read(`./fixtures/${name}.json`));
const section = (name, ...rows) => ({ name, rows, bytes: 0 });
const item = (label, bytes = 1e9, more = {}) => ({ kind: 'item', label, bytes, size: `${bytes / 1e9}GB`, ...more });
const group = (vm, name) => vm.groups.find((g) => g.area === name);
const JUNK = [undefined, null, 0, '', 'text', [], [1], {}, { sections: 'x', notes: 3 }, { sections: [null, 1, {}, { rows: [null, 3, {}] }] }, { summary: { lines: [null] }, notes: [null] }];

test('every section of the engine has its words, in the engine\'s order', () => {
  const list = /CLEAN_SECTION_NAMES=\(\n([^)]+)\)/.exec(read('../../../bin/clean.sh'))[1];
  const names = [...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual([...Object.keys(CLEAN_AREAS)].sort(), [...names].sort());
  assert.deepEqual(cleanAreas().map((a) => a.area), [...names.filter((n) => n !== SYSTEM), SYSTEM]);
  // The page has its own words for two of them; the command keeps the engine's.
  assert.deepEqual(names.filter((n) => areaName(n) !== n), ['User essentials', 'Project artifacts']);
  assert.equal(withAreaNames('“User essentials” took too long, and “X” too.'), '“User caches” took too long, and “X” too.');
  assert.ok(cleanAreas().every((a) => a.detail));
});

// The names the engine prints: what it passes to safe_clean and its like, and
// what its own rows start with ("  ${ICON}${NC} Trash · would empty").
const engineLabels = () => {
  const dir = new URL('../../../lib/clean/', import.meta.url);
  const text = readdirSync(dir).filter((f) => f.endsWith('.sh')).map((f) => read(new URL(f, dir)))
    .join('\n').split('\n').filter((l) => !/^\s*#|debug_log/.test(l)).join('\n');
  return [...text.matchAll(/"([^"$\n]+)"/g), ...text.matchAll(/\$\{NC\} ([^"$\n·]+) ·/g)].map((m) => m[1]);
};

test('what goes for good is known by a name the engine really prints, and never starts ticked', () => {
  const labels = engineLabels();
  const strict = RULES.filter(([, r]) => r.hold || r.slow || r.final || r.later);
  assert.ok(strict.length > 4);
  for (const [name, rule] of strict) {
    assert.ok(labels.some((l) => name.test(l)), `the engine prints nothing like ${name}`);
    assert.ok(rule.hold || rule.slow, `${name} would start ticked`);
  }
  const downloads = /local -a labels=\((".*incomplete.*")\)/.exec(read('../../../lib/clean/user.sh'))[1].match(/[^"]{2,}/g);
  assert.equal(downloads.length, 3);
  for (const label of downloads) {
    const vm = cleanViewModel({ sections: [section('User essentials', item('User app cache'), item(label))] });
    assert.equal(cleanTicks(vm).size, 0, label);
    assert.equal(vm.groups[0].what, 'Apps make these again. Some start slower the first time. Also removes unfinished downloads for good.');
    assert.ok(cleanQuestion(vm, new Set(['User essentials'])).lines.includes('Gone for good: unfinished downloads.'), label);
  }
  for (const g of cleanViewModel(fixture('clean')).groups) assert.ok(!g.ticked || !(g.finals.length || g.later.length || g.trash), g.name);
});

test('what was found is the sum of the list, whatever the engine totals', () => {
  assert.equal(cleanFound(cleanViewModel(fixture('clean'))), '15.6\u00A0GB+');
  assert.equal(cleanFound(cleanViewModel({ potential: '9.00GB', sections: [section('Browsers', item('Safari cache'))] })), '1.00\u00A0GB');
  assert.equal(cleanFound(cleanViewModel({ sections: [section('Browsers', item('Safari cache', 0))] })), '');
  for (const junk of JUNK) assert.equal(cleanFound(cleanViewModel(junk)), '');
});

test('areas by size, with the consequence; only what is made again starts ticked', () => {
  const vm = cleanViewModel(fixture('clean'));
  assert.deepEqual(vm.groups.slice(0, 4).map((g) => [g.name, g.size]), [['Device backups & firmware', '6.40\u00A0GB'], ['Developer tools', '4.10\u00A0GB+'], ['User caches', '2.77\u00A0GB+'], ['Browsers', '1.30\u00A0GB']]);
  assert.deepEqual([...cleanTicks(vm)].sort(), ['Application Support', 'Apps & utilities', 'Browsers', 'Cloud & Office']);
  assert.equal(group(vm, 'User essentials').what, 'Apps make these again. Some start slower the first time. Also removes unfinished downloads and the Trash with 12 items for good.');
  assert.equal(group(vm, 'Developer tools').what, 'Packages download again, and the next builds take longer. Also removes unusable simulators for good.');
  assert.match(group(vm, 'Virtualization').what, /take long/);
  assert.ok(vm.groups.every((g) => g.what), 'every area states its consequence');
  const brew = group(vm, 'Developer tools').items.find((i) => i.name === 'Homebrew cleanup');
  assert.deepEqual(brew.parts[0], { path: 'openjdk 26.0.2.1', size: '398\u00A0MB' });
  // No size is not a size of 0.
  assert.equal(group(vm, 'Developer tools').items.find((i) => i.name === 'Go build cache').size, '');
  assert.equal(group(vm, 'Virtualization').size, '');
  assert.equal(vm.free, '182\u00A0GB');
});

test('an area of a newer engine is listed but not ticked', () => {
  const vm = cleanViewModel({ sections: [section('Something new', item('New cache'))] });
  assert.equal(vm.groups.length, 1);
  assert.equal(cleanTicks(vm).size, 0);
});

test('what stays has a reason in plain words, what is only reported is not removed', () => {
  const vm = cleanViewModel(fixture('clean'));
  const why = (name) => vm.kept.find((k) => k.name === name)?.why;
  assert.equal(why('Chrome, Firefox, Dropbox'), 'Open during the scan. Close and scan again to include.');
  assert.equal(why('GitHub CLI cache'), 'On your keep list');
  assert.equal(why('Time Machine cleanup'), 'A backup is running');
  assert.equal(why('Obsidian web cache'), 'Vole could not tell whether its app is open');
  assert.ok(vm.kept.every((k) => k.why && !/process state|whitelist|skipped/.test(k.why)));
  const artifacts = vm.look.find((l) => l.buildOutput);
  assert.deepEqual([artifacts.what, artifacts.size], ['14 folders · see Build output', '6.40\u00A0GB']);
  assert.equal(vm.look.find((l) => l.name === 'Xcode Archives').what, '');
  assert.ok(!vm.groups.some((g) => ['Large files', 'Project artifacts'].includes(g.area)));
  assert.equal(cleanViewModel({ other: ['Disk still 93% full'] }).look[0].name, 'Disk still 93% full');
});

test('places Vole may not read are said; a Trash that is not listed is not emptied', () => {
  const vm = cleanViewModel({ sections: [section('User essentials', item('User app cache'), { kind: 'skipped', label: 'Trash', detail: 'skipped, grant Full Disk Access to your terminal' })] });
  assert.equal(vm.unreadable, true);
  // The server adds --keep-trash, so the caches can go without it.
  assert.deepEqual([...cleanTicks(vm)], ['User essentials']);
  assert.equal(vm.kept[0].why, 'macOS does not let Vole read this');
  assert.doesNotMatch(cleanQuestion(vm, new Set(['User essentials'])).lines.slice(1).join(' '), /Trash/);
  const bare = cleanViewModel({ sections: [section('App leftovers', { kind: 'skipped', label: 'Skipped: No permission to access Library folders' })] });
  assert.deepEqual([bare.unreadable, bare.kept[0].name, bare.kept[0].why], [true, 'App leftovers', 'macOS does not let Vole read this']);
});

test('the command leaves out everything that was not ticked', () => {
  const vm = cleanViewModel(fixture('clean'), { expected: ['User essentials', 'App caches', 'Browsers', 'Large files', 'Project artifacts'] });
  const skips = cleanSkips(vm, new Set(['Browsers']), ['User essentials', 'App caches', 'Browsers', 'Large files']);
  // Also where nothing was found, and system caches, which were not scanned.
  for (const name of ['User essentials', 'App caches', 'Time Machine', 'Developer tools', SYSTEM]) assert.ok(skips.includes(name), name);
  for (const name of ['Browsers', 'Large files', 'Project artifacts']) assert.ok(!skips.includes(name), name);
  assert.ok(!cleanSkips(vm, new Set([SYSTEM])).includes(SYSTEM));
});

test('headline and line follow the ticks', () => {
  const vm = cleanViewModel(fixture('clean'));
  const now = cleanSelection(vm, cleanTicks(vm));
  assert.deepEqual([now.headline, now.line], ['About 2.05\u00A0GB selected', '4 of 10 areas. Nothing has been removed yet.']);
  assert.equal(cleanSelection(vm, new Set(['Browsers'])).headline, '1.30\u00A0GB selected');
  assert.equal(cleanSelection(vm, new Set(vm.groups.map((g) => g.area))).headline, 'About 15.6\u00A0GB selected'); // the areas without a find are left out
  assert.equal(cleanSelection(vm, new Set()).headline, 'Nothing selected');
  const unsized = cleanSelection(vm, new Set(['Virtualization']));
  assert.deepEqual([unsized.headline, unsized.line], ['1 area selected', 'The size is not known. 1 of 10 areas. Nothing has been removed yet.']);
  const nothing = cleanViewModel({ sections: [section('Browsers', { kind: 'nothing', label: 'Nothing to clean' })], notes: ['System caches are not in this preview'] });
  assert.equal(cleanSelection(nothing, new Set()).headline, 'Nothing found to remove');
  assert.equal(cleanSelection(nothing, new Set([SYSTEM])).headline, '1 area selected');
});

test('the question adds up and says what does not come back', () => {
  const vm = cleanViewModel(fixture('clean'));
  const plain = cleanQuestion(vm, new Set(['Browsers']));
  assert.equal(plain.title, 'Permanently remove 1.30\u00A0GB?');
  assert.match(plain.lines[0], /Terminal.*Nothing goes to the Trash/);
  assert.doesNotMatch(plain.lines.join(' '), /for good|cannot be restored/);
  assert.deepEqual(plain.items, [{ name: 'Chrome profile caches', size: '890\u00A0MB' }, { name: 'Safari cache', size: '413\u00A0MB' }]);
  assert.equal(plain.notes[0], 'Chrome, Firefox and Dropbox were open during the scan. If closed by then, their caches may be removed too, and so may other items listed under Left alone.');

  const more = cleanQuestion(vm, new Set(['User essentials', 'App leftovers', 'Virtualization', SYSTEM]));
  assert.equal(more.title, 'Permanently remove about 3.00\u00A0GB?');
  assert.ok(more.lines.includes('Files in the Trash cannot be restored, nor any you add before it is emptied.'));
  assert.ok(more.lines.includes('Gone for good: unfinished downloads and settings and files of removed apps. Slow to download again: virtual machine images.'));
  assert.deepEqual(more.items.at(-1), { name: '6 more items', rest: true, size: '259\u00A0MB+' });
  assert.equal(more.notes[0].icon, 'lock');
  assert.equal(cleanQuestion(vm, new Set([SYSTEM])).title, 'Permanently remove system caches?');
  // Only leftovers: nothing is made again, so the page does not say so.
  assert.doesNotMatch(cleanQuestion(vm, new Set(['App leftovers'])).lines.join(' '), /make caches again/);
});

// fixtures/clean-shared.json is what the server made of a dry run of the real
// engine, in a home folder with 160 MB in ~/Library/Caches: Yarn 60, Brave 40,
// Bob 30, Tencent Video 20 and one more app 10, and a file in the Trash.
const shared = (change = () => {}) => {
  const f = fixture('clean-shared');
  change(f.list.sections);
  return cleanViewModel(f.parsed, { list: f.list });
};
const ALL = ['User essentials', 'Developer tools', 'Apps & utilities'];

test('a folder that two areas list is counted once, as in the total of the engine', () => {
  const vm = shared();
  assert.equal(fixture('clean-shared').parsed.potential_bytes, 160e6);
  assert.equal(vm.groups.reduce((t, g) => t + g.bytes, 0), 270e6);
  assert.equal(cleanFound(vm), '160\u00A0MB+'); // the size of the pip cache is not known
  assert.equal(cleanSelection(vm, new Set(ALL)).bytes, 160e6);
  // Only these two are ticked, so the total of the engine is no help.
  assert.equal(cleanSelection(vm, new Set(['Developer tools', 'Apps & utilities'])).bytes, 110e6);
  const q = cleanQuestion(vm, new Set(ALL));
  assert.match(q.title, /about 160\u00A0MB\?$/);
  assert.deepEqual(q.items.at(-1), { name: 'Counted twice, or kept for another area', rest: true, size: '\u2212110\u00A0MB' });
  assert.match(cleanTotalNote(vm, new Set(ALL)), /counted once/);
  // Never more than that total, also without the file list.
  const { parsed } = fixture('clean-shared');
  assert.equal(cleanSelection(cleanViewModel(parsed), new Set(ALL)).bytes, 160e6);
  // What Homebrew would free is not part of it.
  parsed.sections[4].rows.push({ kind: 'action', label: 'Homebrew cleanup', detail: 'would free 1.00GB', bytes: 1e9 });
  assert.equal(cleanSelection(cleanViewModel(parsed), new Set(ALL)).bytes, 1160e6);
});

test('a swept folder stays while the area it belongs to is not ticked', () => {
  const vm = shared();
  const now = cleanSelection(vm, new Set(['User essentials']));
  assert.deepEqual([now.bytes, now.headline], [100e6, 'About 100\u00A0MB selected']); // without Yarn
  vm.groups.forEach((g) => { g.lower = false; });
  assert.equal(cleanSelection(vm, new Set(['User essentials'])).headline, 'Up to 100\u00A0MB selected');
  assert.equal(cleanQuestion(vm, new Set(['User essentials'])).title, 'Permanently remove up to 100\u00A0MB?');
  assert.match(cleanTotalNote(vm, new Set(['User essentials'])), /stays, so less may be removed/);
  assert.ok(cleanQuestion(vm, new Set(['User essentials'])).lines.includes('A folder that belongs to an area that is left out stays.'));
  const note = (ticks) => cleanPaths(vm, new Set(ticks), 'User essentials').find((p) => p.path.endsWith('/Yarn')).note;
  assert.equal(note(['User essentials']), 'stays with Developer tools');
  assert.equal(note(ALL), '');
  // An area that sweeps nothing takes all it lists.
  assert.equal(cleanSelection(vm, new Set(['Developer tools'])).headline, '60\u00A0MB selected');
});

test('a path under an area without a tick that goes anyway is said', () => {
  const ticks = new Set(['Apps & utilities']);
  assert.match(cleanTotalNote(shared(), ticks), /^Some folders of Apps & utilities are listed under another area\. They are removed too/);
  assert.equal(cleanTotalNote(shared(), new Set(['Developer tools'])), '');
  // A list that does not add up to the total of the engine proves nothing.
  assert.equal(cleanTotalNote(shared((sections) => sections[0].entries.shift()), ticks), '');
  // A file list that repeats the path under each area says which it is.
  const path = '/Users/me/Library/Caches/com.tencent.tenvideo';
  const vm = shared((sections) => sections.push({ name: 'Apps & utilities', entries: [
    { path, note: `20.0MB, counted under ${path}` }, { path: '/Users/me/Library/Caches/com.bob-build.Bob', note: '30.0MB' }] }));
  assert.equal(cleanTotalNote(vm, ticks), '');
  const paths = (...areas) => cleanPaths(vm, new Set(areas), 'User essentials').find((p) => p.path === path).note;
  assert.deepEqual([paths('Apps & utilities'), paths('User essentials'), paths(...ALL)], ['goes with Apps & utilities', 'stays with Apps & utilities', '']);
  assert.equal(cleanSelection(vm, new Set(ALL)).bytes, 160e6);
  assert.equal(cleanSelection(vm, new Set(['User essentials', 'Apps & utilities'])).bytes, 100e6);
});

test('a folder under an area without a tick is marked when something in it goes', () => {
  const folder = '/Users/me/Library/Caches/Yarn';
  const vm = shared(); // Developer tools lists Yarn/v1
  const note = (area, ...ticked) => cleanPaths(vm, new Set(ticked), area).find((p) => p.path.startsWith(folder)).note;
  assert.equal(note('User essentials', 'Developer tools'), 'partly goes with Developer tools');
  assert.equal(note('User essentials', 'Apps & utilities'), '');
  assert.equal(note('User essentials', 'User essentials'), 'stays with Developer tools');
  assert.equal(note('User essentials', ...ALL), '');
  assert.equal(note('Developer tools', 'User essentials'), '');
});

test('an app that was open is named, also when no row says so', () => {
  const ask = (rows, line) => cleanQuestion(cleanViewModel({ sections: [section('Browsers', item('Safari cache'), ...rows)], summary: { lines: [line] }, notes: ['System caches are not in this preview'] }), new Set(['Browsers'])).notes;
  assert.deepEqual(ask([], 'Skipped in this preview · Chrome, Firefox'), ['Chrome and Firefox were open during the scan. If closed by then, their caches may be removed too.']);
  assert.match(ask([], 'Skipped in this preview · Chrome')[0], /^Chrome was open/);
  assert.match(ask([{ kind: 'skipped', label: 'Firefox caches', detail: 'skipped (process state unknown)' }], '')[0], /if that app is closed by then/);
  assert.deepEqual(ask([], ''), []);
  // System caches alone: no app's caches are touched.
  const vm = cleanViewModel(fixture('clean'));
  assert.equal(cleanQuestion(vm, new Set([SYSTEM])).notes.length, 1);
});

test('the password reaches further than the system caches, and both the row and the question say so', () => {
  const vm = cleanViewModel(fixture('clean'));
  const said = (...areas) => {
    const text = cleanUnlisted(vm, new Set(areas));
    assert.equal(cleanQuestion(vm, new Set(areas)).lines.includes(text), Boolean(text));
    return text;
  };
  assert.equal(said(SYSTEM, 'Developer tools'), 'With your password, Xcode\u2019s system caches are removed too. They are not in this list.');
  assert.equal(said(SYSTEM, 'App leftovers'), 'With your password, background services of removed apps are removed too. They are not in this list.');
  assert.match(said(SYSTEM, 'App leftovers', 'Developer tools'), /Xcode\u2019s system caches and background services of removed apps/);
  assert.equal(said('Developer tools', 'App leftovers'), '');
  assert.equal(said(SYSTEM, 'Browsers'), '');
  // Every step of the engine that needs the password outside its own section.
  const steps = ['dev.sh', 'apps.sh'].flatMap((f) => [...read(`../../../lib/clean/${f}`).matchAll(/\n(\w+)\(\) \{(?:\n\s+#[^\n]*)*\n\s+\[\[ "\$\{SYSTEM_CLEAN:-true\}" == "true" \]\] \|\| return 0/g)].map((m) => m[1]));
  assert.deepEqual(steps.sort(), ['clean_orphaned_system_services', 'clean_xcode_documentation_cache', 'clean_xcode_system_coresimulator_caches']);
});

test('a scan that was cut short names what it did not reach', () => {
  const vm = cleanViewModel({ sections: [section('Browsers', item('Safari cache'))] }, { expected: ['Browsers', 'Developer tools', 'Time Machine'] });
  assert.deepEqual(vm.unchecked, ['Developer tools', 'Time Machine']);
});

test('the start page says only what is known', () => {
  assert.deepEqual(startupDisk(fixture('status')), { headline: '312\u00A0GB free of 995\u00A0GB', low: false });
  assert.equal(startupDisk({ disks: [{ mount: '/', total: 100e9, used: 94e9 }] }).low, true);
  for (const junk of JUNK) assert.equal(startupDisk(junk), null);
  assert.match(lastClean(fixture('history')), /^Last cleaned 19 Dec.* \(7\.90\u00A0GB removed\)$/);
  assert.equal(lastClean({ sessions: [{ command: 'clean', ended_at: '', actions: { removed: 3 } }, { command: 'clean-dry-run', ended_at: 'x', actions: { removed: 3 } }] }), '');
  for (const junk of JUNK) assert.equal(lastClean(junk), '');
});

test('junk never throws', () => {
  for (const junk of JUNK) {
    const vm = cleanViewModel(junk, { expected: junk });
    assert.doesNotThrow(() => { cleanSelection(vm, cleanTicks(vm)); cleanQuestion(vm, new Set([SYSTEM])); cleanSkips(vm, new Set(), junk); }, JSON.stringify(junk));
  }
});
