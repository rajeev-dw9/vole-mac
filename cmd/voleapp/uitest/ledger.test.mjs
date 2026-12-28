import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { foundByArea, ledgerModel, ledgerWords, nameList } from '../ui/js/ledger.js';
import { groupCheck } from '../ui/js/table.js';

const NB = '\u00A0';
const states = (m) => m.areas.map((a) => a.state);

test('every announced area is on the list from the first moment', () => {
  const m = ledgerModel({ state: 'running', seen: 0, sections: ['A', 'B', 'C'] });
  assert.deepEqual(m.areas.map((a) => a.name), ['A', 'B', 'C']);
  assert.deepEqual(states(m), ['waiting', 'waiting', 'waiting']);
  assert.equal(m.known, true);
  assert.equal(m.done, 0);
  assert.equal(ledgerWords(m).headline, 'Checking…');
});

test('areas before the current one are done, with what was found', () => {
  const m = ledgerModel({
    activity: 'C', sections: ['A', 'B', 'C', 'D'],
    parsed: { sections: [
      { name: 'A', bytes: 1.5e9, rows: [{ kind: 'item', label: 'x' }, { kind: 'item', label: 'x' }, { kind: 'action', label: 'y' }, { kind: 'skipped', label: 'z' }] },
      { name: 'B', bytes: 0, rows: [{ kind: 'nothing' }] },
    ] },
  });
  assert.deepEqual(states(m), ['done', 'done', 'current', 'waiting']);
  assert.equal(m.areas[0].detail, 'x and y');
  assert.equal(m.areas[1].detail, 'Nothing found');
  assert.equal(m.done, 2);
  assert.deepEqual(ledgerWords(m), { headline: `1.50${NB}GB found so far`, line: 'Checking C. Nothing is being removed.' });
});

test('"Nothing found" is said only when nothing was left out and nothing needs a look', () => {
  const area = (...rows) => {
    const { detail, mark } = foundByArea({ sections: [{ name: 'A', rows }] }).get('A');
    return [detail, mark];
  };
  const skipped = (detail) => ({ kind: 'skipped', label: 'x', detail });
  assert.deepEqual(area(), ['Nothing found', 'done']);
  assert.deepEqual(area({ kind: 'nothing' }, { kind: 'note', label: 'n' }), ['Nothing found', 'done']);
  assert.deepEqual(area(skipped('skipped (backup in progress)')), ['Skipped: backup in progress', 'skipped']);
  assert.deepEqual(area(skipped('skipped, grant Full Disk Access')), ['Skipped: grant Full Disk Access', 'skipped']);
  assert.deepEqual(area(skipped()), ['Skipped', 'skipped']);
  assert.deepEqual(area(skipped('would skip (whitelist)'), skipped('skipped (whitelist)')), ['2 skipped: whitelist', 'skipped']);
  assert.deepEqual(area(skipped('skipped (a)'), skipped('skipped (b)')), ['2 skipped', 'skipped']);
  assert.deepEqual(area({ kind: 'review' }, { kind: 'review' }), ['2 to look at', 'done']);
  assert.deepEqual(area({ kind: 'warning' }, skipped()), ['1 to look at, 1 skipped', 'warn']);
  assert.deepEqual(area({ kind: 'item', label: 'y' }, skipped()), ['y', 'done']);
});

test('a finished task shows the engine\'s own result', () => {
  const task = (state, outcome) => {
    const { detail, mark } = foundByArea({ tasks: [{ name: 'A', state, outcome }] }).get('A');
    return [detail, mark];
  };
  assert.deepEqual(task('ok', 'unchanged'), ['Nothing to do', 'done']);
  assert.deepEqual(task('planned', 'applied'), ['Ready to run', 'done']);
  assert.deepEqual(task('ok', 'skipped'), ['Skipped', 'skipped']);
  assert.deepEqual(task('ok', 'unavailable'), ['Not available', 'skipped']);
  assert.deepEqual(task('attention', 'failed'), ['Could not be checked', 'failed']);
  assert.deepEqual(task('attention', 'attention'), ['Needs attention', 'warn']);
  // The mark is for finished areas only.
  const m = ledgerModel({ activity: 'A', sections: ['A', 'B'], parsed: { tasks: [{ name: 'A', state: 'ok', outcome: 'skipped' }] } });
  assert.deepEqual(m.areas.map((a) => a.mark), ['current', 'waiting']);
});

test('a finished area never goes back to waiting, whatever a later poll says', () => {
  const past = new Set();
  ledgerModel({ activity: 'C', sections: ['A', 'B', 'C'] }, { past });
  // The engine visits in another order than announced.
  const m = ledgerModel({ activity: 'A', sections: ['A', 'B', 'C'] }, { past });
  assert.equal(m.areas[1].state, 'done');
  assert.equal(m.areas[0].state, 'current');
  assert.equal(m.areas.filter((a) => a.state === 'waiting').length, 1); // C was only begun
});

test('an area nobody announced is added where it came up', () => {
  const past = new Set(['A']);
  const m = ledgerModel({ activity: 'X', sections: ['A', 'B'] }, { past });
  assert.deepEqual(m.areas.map((a) => [a.name, a.state]), [['A', 'done'], ['X', 'current'], ['B', 'waiting']]);
});

test('without announced areas there is a count, and never a fraction', () => {
  const past = new Set();
  for (const activity of ['A', 'B', 'C']) ledgerModel({ activity }, { past });
  const m = ledgerModel({ activity: 'C' }, { past });
  // Only what was seen finishing is counted.
  past.add('A'); past.add('B');
  const n = ledgerModel({ activity: 'C' }, { past });
  assert.equal(m.known, false);
  assert.equal(m.total, 0);
  assert.equal(ledgerWords(n).headline, 'Checking C, 2 areas done');
});

test('junk is an empty ledger, not an exception', () => {
  for (const junk of [undefined, null, 5, 'x', [], {}, { sections: 5, parsed: 'x' }, { sections: [null, 1], parsed: { sections: [null, {}], tasks: [null] } }]) {
    assert.doesNotThrow(() => ledgerWords(ledgerModel(junk)));
  }
});

test('the real clean and optimize reports fill the ledger', () => {
  const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
  const clean = foundByArea(fixture('clean'));
  assert.equal(clean.get('App caches').detail, 'Nothing found');
  assert.ok(clean.get('Browsers').bytes > 0);
  assert.match(clean.get('Browsers').detail, /Safari cache/);
  assert.equal(clean.get('Time Machine').detail, 'Skipped: backup in progress');
  assert.equal(clean.get('Large files').detail, '2 to look at');
  const optimize = foundByArea(fixture('optimize'));
  assert.ok([...optimize.values()].some((f) => f.detail === 'Ready to run'));
  assert.equal(optimize.get('Disk Health').mark, 'skipped');
});

test('names and group ticks', () => {
  assert.equal(nameList([]), '');
  assert.equal(nameList(['a']), 'a');
  assert.equal(nameList(['a', 'b', 'c']), 'a, b and c');
  assert.equal(nameList(['a', 'b', 'c', 'd']), 'a, b and 2 more');
  assert.equal(groupCheck([true, true]), true);
  assert.equal(groupCheck([true, false]), 'mixed');
  assert.equal(groupCheck([false, undefined]), false);
  assert.equal(groupCheck([undefined]), undefined);
});
