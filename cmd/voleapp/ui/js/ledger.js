// The ledger: progress as a list that completes itself (design/DESIGN.md,
// "Progress"). The first half is arithmetic with no DOM, tested with
// `node --test`; the second half draws it.
import { formatBytes, formatCount, plural } from './format.js';
import { h } from './dom.js';
import { createTable } from './table.js';
import { OUTCOME_WORD } from './model.js';

const arr = (v) => (Array.isArray(v) ? v : []);
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const text = (v) => (typeof v === 'string' ? v : '');

// "npm cache, Go build cache and 3 more"
export function nameList(names, max = 2) {
  const list = names.filter(Boolean);
  if (list.length <= max + 1) return list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : list[0] || '';
  return `${list.slice(0, max).join(', ')} and ${list.length - max} more`;
}

const TASK_WORD = { planned: 'Ready to run', ok: 'Nothing to do', attention: 'Needs attention' };

// "skipped (backup in progress)", "would skip (whitelist)" -> the reason alone.
function skipReason(detail) {
  const said = text(detail).replace(/^(would skip|skipped|stopped)\b[\s,:·]*/i, '').trim();
  return said.replace(/^\(([^()]*)\)$/, '$1');
}

// An area without anything to remove: "Nothing found" only if the engine
// looked everywhere and has nothing to tell the person.
function nothingRemovable(rows) {
  const skipped = rows.filter((r) => r?.kind === 'skipped');
  const look = rows.filter((r) => r?.kind === 'review' || r?.kind === 'warning').length;
  const reasons = [...new Set(skipped.map((r) => skipReason(r.detail)))];
  const why = reasons.length === 1 && reasons[0] ? `: ${reasons[0]}` : '';
  if (look) return { detail: `${formatCount(look)} to look at${skipped.length ? `, ${formatCount(skipped.length)} skipped` : ''}`, mark: rows.some((r) => r?.kind === 'warning') ? 'warn' : 'done' };
  if (skipped.length) return { detail: `${skipped.length > 1 ? `${formatCount(skipped.length)} skipped` : 'Skipped'}${why}`, mark: 'skipped' };
  return { detail: 'Nothing found', mark: 'done' };
}

const TASK_MARK = { skipped: 'skipped', unavailable: 'skipped', failed: 'failed', attention: 'warn' };

// What the engine has reported per area so far: name -> {detail, bytes, mark}.
// mark is what a finished area gets: done, skipped, failed or warn.
export function foundByArea(parsed) {
  const found = new Map();
  for (const sec of arr(parsed?.sections)) {
    const rows = arr(sec?.rows);
    const labels = nameList([...new Set(rows.filter((r) => r?.kind === 'item' || r?.kind === 'action').map((r) => text(r.label)))]);
    found.set(text(sec?.name), { ...(labels ? { detail: labels, mark: 'done' } : nothingRemovable(rows)), bytes: num(sec?.bytes) });
  }
  for (const task of arr(parsed?.tasks)) {
    // The engine's own result comes first: a skipped task has the state "ok".
    found.set(text(task?.name), {
      detail: OUTCOME_WORD[task?.outcome] || TASK_WORD[task?.state] || 'Checked',
      bytes: 0,
      mark: TASK_MARK[task?.outcome] || TASK_MARK[task?.state] || 'done',
    });
  }
  return found;
}

// status: a running job from /api/preview/{kind}: {activity, seen, sections?,
// parsed?}. names: the areas when the server does not list them. past: names
// already finished in earlier calls; it only grows, so nothing that was
// ticked goes back to waiting when a poll misses a short area.
export function ledgerModel(status, { names = [], past = new Set() } = {}) {
  const s = status && typeof status === 'object' ? status : {};
  const announced = arr(s.sections).length ? arr(s.sections) : names;
  const planned = [...new Set(announced.map(text).filter(Boolean))];
  const known = planned.length > 0;
  const activity = text(s.activity);
  const found = foundByArea(s.parsed);

  // Everything before the current area is done; so is any area the engine
  // has already closed. An area that was not announced goes where it came up.
  const list = [...planned];
  if (activity && !list.includes(activity)) {
    const last = list.findLastIndex((n) => past.has(n) || found.has(n));
    list.splice(last + 1, 0, activity);
  }
  for (const n of [...past, ...found.keys()]) {
    if (n && !list.includes(n)) list.splice(activity ? list.indexOf(activity) : list.length, 0, n);
  }
  const here = list.indexOf(activity);
  const areas = list.map((n, i) => {
    const state = i === here ? 'current' : i < here || past.has(n) || found.has(n) ? 'done' : 'waiting';
    if (state === 'done') past.add(n);
    const f = found.get(n);
    return { name: n, state, detail: f?.detail || '', bytes: f?.bytes || 0, mark: state === 'done' ? f?.mark || 'done' : state };
  });
  const done = areas.filter((a) => a.state === 'done').length;
  return {
    areas, known, done, total: known ? areas.length : 0, activity,
    bytes: areas.reduce((t, a) => t + a.bytes, 0),
  };
}

// The words above the ledger. verb: "Checking"; unit: "area".
export function ledgerWords(model, { verb = 'Checking', unit = 'area', calm = 'Nothing is being removed.' } = {}) {
  const doing = model.activity ? `${verb} ${model.activity}` : `${verb}…`;
  const count = !model.known && model.done > 0 ? `, ${plural(model.done, unit)} done` : '';
  const headline = model.bytes > 0 ? `${formatBytes(model.bytes)} found so far` : `${doing}${count}`;
  const line = model.bytes > 0 ? `${doing}${count}. ${calm}` : calm;
  return { headline, line };
}

// ---------------------------------------------------------------- drawing

// A 6px bar with one segment per part. states: "done", "current", "waiting".
function segmentedBar({ label, states = [] }) {
  const el = h('div', { class: 'segments', role: 'progressbar', 'aria-label': label, 'aria-valuemin': '0' });
  let shown = 0;
  function set(next, words) {
    // Never backwards, whatever a late answer says.
    const done = Math.max(shown, next.filter((x) => x === 'done').length);
    shown = done;
    el.setAttribute('aria-valuemax', String(next.length));
    el.setAttribute('aria-valuenow', String(done));
    el.setAttribute('aria-valuetext', words || `${done} of ${next.length}`);
    while (el.children.length < next.length) el.append(h('span'));
    while (el.children.length > next.length) el.lastChild.remove();
    next.forEach((state, i) => { el.children[i].className = i < done ? 'done' : state === 'current' ? 'current' : ''; });
  }
  set(states);
  return { el, set };
}

const LEDGER_COLUMNS = (labels) => [
  { key: 'name', label: labels.name, width: 'minmax(180px, 2fr)' },
  { key: 'found', label: labels.found, width: 'minmax(0, 3fr)', under: true },
  { key: 'size', label: labels.size, width: '104px', num: true },
];

// The live list while the engine works. update(status) takes a job status;
// it returns the model, so the page can set its headline from ledgerWords().
// title: what the page calls an area, when that is not the engine's name.
export function createLedger({ names = [], unit = 'area', verb = 'Checking', labels = {}, sizes = true, title = (name) => name } = {}) {
  const words = { name: 'Area', found: 'Found', size: sizes ? 'Size' : 'State', ...labels };
  const past = new Set();
  const bar = segmentedBar({ label: 'Progress' });
  const caption = h('p', { class: 'segments-caption' });
  const progress = h('div', { class: 'progress', hidden: true }, bar.el, caption);
  const table = createTable({ label: words.name, columns: LEDGER_COLUMNS(words) });
  const el = h('div', { class: 'ledger' }, progress, table.el);
  let before = '';
  function update(status) {
    // The engine works on one area at a time: when it names the next one,
    // the one before is finished.
    if (before && status?.activity && status.activity !== before) past.add(before);
    before = status?.activity || before;
    const model = ledgerModel(status, { names, past });
    progress.hidden = !model.known;
    if (model.known) {
      const said = `${formatCount(model.done)} of ${plural(model.total, unit)} checked`;
      caption.textContent = said;
      bar.set(model.areas.map((a) => a.state), said);
    }
    table.update({
      rows: model.areas.map((a) => ({
        id: a.name, name: title(a.name), mark: a.mark, current: a.state === 'current', quiet: a.state === 'waiting',
        cells: {
          found: a.state === 'current' ? `${verb}…` : a.detail,
          size: a.state === 'waiting' ? { text: 'Waiting', tone: 'quiet' }
            : a.bytes > 0 ? formatBytes(a.bytes) : '',
        },
      })),
    });
    return { ...model, activity: title(model.activity) };
  }
  update({});
  return { el, update };
}

// Before a scan: what will be checked, in plain words.
// areas: [{name, detail, last}]; last: what the last scan found, if known.
export function areaList(areas, { labels = {} } = {}) {
  const last = areas.some((a) => a.last);
  const columns = LEDGER_COLUMNS({ name: 'What Vole checks', found: 'What it holds', size: 'Last time', ...labels });
  const table = createTable({ label: 'What Vole checks', columns: last ? columns : columns.slice(0, 2) });
  table.update({ rows: areas.map((a) => ({ id: a.name, name: a.name, cells: { found: a.detail, size: a.last || '' } })) });
  return table.el;
}
