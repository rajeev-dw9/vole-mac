// The plain words for the engine's maintenance tasks must keep up with the
// engine's catalog.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { optimizeViewModel } from '../ui/js/model.js';
import { question } from '../ui/js/pages/optimize.js';
import { TASKS, plainProblem, plainStatus, taskById } from '../ui/js/tasks.js';

test('every task of the catalog has plain words, in the same order', () => {
  const catalog = readFileSync(new URL('../../../lib/optimize/catalog.sh', import.meta.url), 'utf8');
  const registered = [...catalog.matchAll(/^_optimize_catalog_register (\S+) \S+ \\\n\s+"([^"]+)"/gm)].map((m) => [m[1], m[2]]);
  assert.ok(registered.length > 10);
  assert.deepEqual(TASKS.map((t) => [t.id, t.engine]), registered);
  for (const t of TASKS) {
    assert.ok(t.title && t.what && t.why, t.id);
    assert.ok(t.what.length <= 44 && t.why.length <= 40, `${t.id} fits its column`);
  }
  assert.equal(new Set(TASKS.map((t) => t.title)).size, TASKS.length);
});

test('the question before Terminal also names what a failed check may still remove', () => {
  const task = (name, outcome, label = 'x') => ({ name, outcome, state: 'ok', rows: [{ label }] });
  const planned = { ...task('Finder Cache Refresh', 'applied'), state: 'planned' };
  const ask = (...tasks) => question({ vm: optimizeViewModel({ tasks: [planned, ...tasks] }) });
  const text = (q) => q.lines.join('\n');
  // opt_fix_broken_configs: found files, then ran out of time, so "failed".
  const broken = task('Broken Config Repair', 'failed', 'Preference scan hit its time budget, repaired 3 so far');
  assert.match(text(ask(broken)), /^One task could not be checked: Broken preferences\. The engine tries it again and may run it\. That would clear for good: settings files that cannot be read\.$/m);
  assert.match(text(ask(broken, task('Usage Data', 'failed'))), /^2 tasks could not be checked: Broken preferences and App usage records\. The engine tries them again and may run them\. That would clear for good: settings files that cannot be read and app usage records older than 90 days\.$/m);
  assert.match(text(ask(task('Permission Repair', 'failed'))), /may run it\.$/m);
  assert.doesNotMatch(text(ask(task('Usage Data', 'unchanged'))), /could not be checked|for good/);
  // A preview repaired nothing.
  assert.deepEqual(optimizeViewModel({ tasks: [broken] }).groups[0].tasks[0].said, ['Preference scan hit its time budget, found 3 to remove so far']);
});

test('the ledger gets the plain names, and unknown ones as they are', () => {
  const plain = plainStatus({ activity: 'Disk Health', seen: 2, sections: ['Finder Cache Refresh', 'New Task'], parsed: { tasks: [{ name: 'New Task', state: 'ok' }] } });
  assert.deepEqual([plain.activity, plain.seen, plain.sections, plain.parsed.tasks[0]], ['Disk structure', 2, ['Finder previews and icons', 'New Task'], { name: 'New Task', state: 'ok' }]);
  for (const junk of [undefined, null, 3, {}, { sections: 'x', parsed: { tasks: 5 } }]) assert.doesNotThrow(() => plainStatus(junk));
  assert.equal(plainProblem('The scan did not finish: \u201CDisk Health\u201D stopped early.'), '\u201CDisk structure\u201D stopped early.');
  assert.equal(plainProblem(undefined), '');
  assert.equal(taskById('disk_verify').title, 'Disk structure');
});
