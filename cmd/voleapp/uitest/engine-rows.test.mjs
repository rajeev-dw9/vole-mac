// What the pages make of the less common rows and outcomes the engine
// reports. The shapes come from parse.go; the numbers' formatting is tested in
// format.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cleanViewModel } from '../ui/js/clean-model.js';
import { optimizeViewModel, purgeViewModel, installerViewModel, BUILD_KINDS, INSTALLER_PLACES } from '../ui/js/model.js';

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));

test('clean: the less common rows keep what the engine says about them', () => {
  const vm = cleanViewModel(fixture('clean'));
  const row = (name) => vm.groups.flatMap((g) => g.items).find((i) => i.name === name);
  assert.equal(row('Slack cache').what, '4 items');
  assert.match(row('Python bytecode cache · ~/www').what, /2 left alone\.$/);
  assert.match(row('Notion Service Worker').what, /3 protected\.$/);
  assert.equal(row('Orphaned app container stubs').size, '');
  assert.match(row('Data of removed apps').size, /233/);
  assert.equal(cleanViewModel({ sections: [{ rows: [{ kind: 'action', label: 'X' }] }] }).groups[0].items[0].what, '');
});

test('optimize: "Ready to run" lists exactly the tasks the headline counts', () => {
  const vm = optimizeViewModel(fixture('optimize'));
  assert.equal(vm.headline, '4 tasks ready to run');
  assert.equal(vm.planned.length, 4);
  assert.equal(vm.groups.find((g) => g.id === 'planned').tasks.length, 4);
  const word = (title) => vm.groups.flatMap((g) => g.tasks).find((t) => t.title === title).word;
  assert.equal(word('Broken preferences'), 'Nothing to do');
  assert.equal(word('Disk structure'), 'Skipped');
  assert.equal(word('Old notifications'), 'Not available');
});

test('purge: unknown sizes are said, never counted as nothing', () => {
  const unknown = { kind: 'item', path: '~/dev/huge', size: 'unknown' };
  const all = purgeViewModel({ rows: [unknown, unknown], would_free: '0B', free_bytes: 0, unmeasured: 2 });
  assert.equal(all.headline, '2 folders found');
  assert.match(all.line, /^2 folders, 2 not measured\./);
  assert.equal(all.groups[0].size, 'Not known');
  assert.equal(all.groups[0].folders[0].size, 'Not known');
  const some = purgeViewModel({ rows: [unknown, { kind: 'item', path: '~/a', size: '5.00GB' }], would_free: '5.00GB', free_bytes: 5e9, unmeasured: 1 });
  assert.equal(some.headline, '5.00\u00A0GB+ found');
  // Everything found had to stay: that is not "nothing found".
  assert.equal(purgeViewModel({ rows: [{ kind: 'skipped', path: '~/x' }] }).headline, 'Nothing can be removed now');
});

test('installers: "none found" only when the engine said so', () => {
  assert.equal(installerViewModel({ rows: [], none: false }).headline, 'The scan did not finish');
  assert.equal(installerViewModel({ rows: [], none: true }).headline, 'No installer files found');
});

// The pages say what the engine looks for, so they must know all of it.
test('build output and installers: the lists on the pages are the engine\u2019s', () => {
  const engine = (file) => readFileSync(new URL(`../../../${file}`, import.meta.url), 'utf8');
  const list = (text, name) => text.split(`${name}=(`)[1].split('\n)')[0].split('\n').map((l) => /^\s*"([^"]+)"/.exec(l)?.[1]).filter(Boolean);
  const targets = list(engine('lib/clean/purge_shared.sh'), 'MOLE_PURGE_TARGETS');
  assert.ok(targets.length > 20);
  assert.deepEqual(BUILD_KINDS.flatMap((k) => k.folders).sort(), targets.sort());
  const installer = engine('bin/installer.sh');
  const folders = INSTALLER_PLACES.map((p) => p.folder.replace('~', '$HOME'));
  for (const path of list(installer, 'INSTALLER_SCAN_PATHS')) assert.ok(folders.some((f) => path === f || path.startsWith(`${f}/`)), path);
  for (const { source } of INSTALLER_PLACES) assert.ok(installer.includes(`echo "${source}"`), source);
});
