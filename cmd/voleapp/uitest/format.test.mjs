import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatBytes, splitSize, spaceSize, plural, formatCount, formatPercent, formatRate, formatDuration,
  formatTemp, formatMemory, formatAgo, sizeBytes, tildePath, parseEngineTime, formatWhen, sentence, clamp,
} from '../ui/js/format.js';

const NB = '\u00A0';
// Expected texts are written with a plain space; the page's never breaks.
const eq = (got, want, msg) => assert.equal(got, want.replace(/(\d) (?=[A-Zms°h%])/g, `$1${NB}`), msg);

test('formatBytes: three significant figures for GB and TB, whole MB and KB', () => {
  const table = [
    [0, '0 B'], [512, '512 B'], [999, '999 B'], [1000, '1 KB'], [1500, '2 KB'], [12_000, '12 KB'],
    [999_600, '1 MB'], [1_000_000, '1 MB'], [148_200_000, '148 MB'], [999_400_000, '999 MB'], [999_600_000, '1.00 GB'],
    [1_000_000_000, '1.00 GB'], [2_310_000_000, '2.31 GB'], [9_996_000_000, '10.0 GB'], [26_440_000_000, '26.4 GB'],
    [99_960_000_000, '100 GB'], [304_700_000_000, '305 GB'], [999_600_000_000, '1.00 TB'],
    [2_000_398_934_016, '2.00 TB'],
  ];
  for (const [n, want] of table) eq(formatBytes(n), want, `formatBytes(${n})`);
  for (const bad of [-1, NaN, Infinity, 'x', undefined, null]) {
    assert.equal(formatBytes(bad), 'Not known', `formatBytes(${bad})`);
  }
});

test('splitSize and spaceSize read the engine\'s size strings', () => {
  assert.deepEqual(splitSize('7.90GB+'), { value: '7.90', unit: 'GB', plus: true });
  assert.deepEqual(splitSize('412.7MB'), { value: '412.7', unit: 'MB', plus: false });
  assert.deepEqual(splitSize('12 KB'), { value: '12', unit: 'KB', plus: false });
  assert.deepEqual(splitSize('1M'), { value: '1', unit: 'M', plus: false });
  for (const bad of ['', 'unknown', 'Kept', '1.2.3GB', 'GB', null, undefined, '12 items']) assert.equal(splitSize(bad), null);
  eq(spaceSize('7.90GB+'), '7.90 GB+');
  eq(spaceSize('12.60GB'), '12.6 GB');
  eq(spaceSize('148.2MB'), '148 MB');
  eq(spaceSize('0B'), '0 B');
  assert.equal(sizeBytes('1.5G'), 1.5e9);
  assert.equal(sizeBytes('unknown'), null);
  assert.equal(spaceSize('unknown'), 'unknown');
  assert.equal(spaceSize(undefined), '');
});

test('counts, percentages, rates, durations, temperatures', () => {
  assert.equal(plural(1, 'item'), '1 item');
  assert.equal(plural(309, 'item'), '309 items');
  assert.equal(plural(0, 'folder'), '0 folders');
  assert.equal(plural(1203, 'item'), '1,203 items');
  assert.equal(plural(2, 'process', 'processes'), '2 processes');
  assert.equal(formatCount('x'), '0');
  assert.equal(formatPercent(56.2), '56%');
  assert.equal(formatPercent(18.25, 1), '18.3%');
  assert.equal(formatPercent(-4), '0%');
  assert.equal(formatPercent('x'), 'Not known');
  eq(formatRate(1.8), '1.8 MB/s');
  eq(formatRate(0.25), '250 KB/s');
  eq(formatRate(0), '0 KB/s');
  assert.equal(formatRate(-1), 'Not known');
  eq(formatDuration(900), '1 s');
  eq(formatDuration(61_000), '1 min 1 s');
  eq(formatDuration(3_780_000), '1 h 3 min');
  eq(formatTemp(52.5), '53 °C');
  assert.equal(formatTemp(0), 'Not known');
  assert.equal(clamp(140, 0, 100), 100);
  assert.equal(clamp('x', 0, 100), 0);
});

test('tildePath shortens only the home folder itself', () => {
  assert.equal(tildePath('/Users/me/Library/Caches', '/Users/me'), '~/Library/Caches');
  assert.equal(tildePath('/Users/me', '/Users/me'), '~');
  assert.equal(tildePath('/Users/merlin/x', '/Users/me'), '/Users/merlin/x');
  assert.equal(tildePath('/Applications', '/Users/me'), '/Applications');
  assert.equal(tildePath('/x', ''), '/x');
  assert.equal(tildePath(undefined, '/Users/me'), '');
});

test('parseEngineTime reads both shapes the history JSON uses (tests/history.bats)', () => {
  const local = parseEngineTime('2026-05-24 10:00:01');
  assert.equal(local.getFullYear(), 2026);
  assert.equal(local.getMonth(), 4);
  assert.equal(local.getHours(), 10);
  assert.equal(local.getSeconds(), 1);
  const zoned = parseEngineTime('2026-05-24T10:00:03+0000');
  assert.equal(zoned.toISOString(), '2026-05-24T10:00:03.000Z');
  assert.equal(parseEngineTime('2026-05-24T10:00:03+05:30').toISOString(), '2026-05-24T04:30:03.000Z');
  for (const bad of ['', 'yesterday', null, undefined, '2026-13-45 99:99:99x']) assert.equal(parseEngineTime(bad), null);
  // Unreadable text is shown as it is rather than hidden.
  assert.equal(formatWhen('\u001b[2Jgarbage'), '\u001b[2Jgarbage');
  const now = new Date(2026, 4, 24, 12, 0, 0);
  assert.equal(formatWhen('2026-05-24 10:00:01', now), 'Today 10:00');
  assert.match(formatWhen('2026-05-10 09:05:00', now), /^10 May, 09:05$/);
  assert.match(formatWhen('2025-12-31 23:59:00', now), /^31 Dec 2025, 23:59$/);
});

test('memory is counted in 1024s: a 16 GB Mac has 16.0 GB', () => {
  eq(formatMemory(16 * 2 ** 30), '16.0 GB');
  eq(formatMemory(62.6 * 2 ** 30), '62.6 GB');
  eq(formatMemory(1.6 * 2 ** 30), '1.60 GB');
  eq(formatMemory(512 * 2 ** 20), '512 MB');
  eq(formatMemory(128 * 2 ** 30), '128 GB');
  assert.equal(formatMemory(undefined), 'Not known');
});

test('formatAgo', () => {
  assert.equal(formatAgo(20_000), 'just now');
  assert.equal(formatAgo(60_000), '1 minute ago');
  assert.equal(formatAgo(3 * 3_600_000), '3 hours ago');
  assert.equal(formatAgo(50 * 3_600_000), '2 days ago');
  assert.equal(formatAgo('x'), 'just now');
});

test('sentence: engine errors get a capital and a full stop, once', () => {
  assert.equal(sentence('failed to collect data'), 'Failed to collect data.');
  assert.equal(sentence(' Scan again. '), 'Scan again.');
  assert.equal(sentence('allow it?'), 'Allow it?');
  assert.equal(sentence(''), '');
  assert.equal(sentence(undefined), '');
});
