// The one table every page uses: aligned columns, optional ticks, groups that
// open, sorting, keyboard. It is drawn with CSS grid and carries the ARIA
// table roles, because display: grid takes the built-in ones away.
//
//   const t = createTable({ label, columns, onCheck, onSort, ... });
//   shell.setBody(t.el);
//   t.update({ rows, sort: { key: 'size', dir: 'desc' } });
//
// update() may be called as often as needed: rows keep their identity by id,
// so focus and scrolling stay where they are. cmd/voleapp/README.md describes
// every field.
import { h, icon, name as isolated, visibleName, patchChildren } from './dom.js';

const MARKS = {
  done: { icon: 'check', cls: '', word: 'Done' },
  skipped: { icon: 'dash', cls: 'quiet', word: 'Skipped' },
  failed: { icon: 'cross', cls: 'fail', word: 'Failed' },
  warn: { icon: 'alert', cls: 'warn', word: 'Needs attention' },
  current: { icon: 'now', cls: 'now', word: 'In progress' },
  waiting: { icon: '', cls: '', word: 'Waiting' },
  none: { icon: '', cls: '', word: '' },
};

// true, false or 'mixed' for a group, from its members' ticks. Members that
// cannot be ticked (undefined) do not count.
export function groupCheck(states) {
  const known = states.filter((s) => s !== undefined && s !== null);
  if (!known.length) return undefined;
  if (known.every((s) => s === true)) return true;
  return known.some((s) => s === true || s === 'mixed') ? 'mixed' : false;
}

export function tick({ checked, label, focus, act = 'check', disabled = false }) {
  const input = h('input', { type: 'checkbox', 'aria-label': label, 'data-act': act, 'data-focus': focus, disabled });
  input.checked = checked === true;
  input.indeterminate = checked === 'mixed';
  return h('span', { class: 'tick' }, input, icon('check', 'on'), icon('dash', 'part'));
}

function cellContent(value) {
  if (value === null || value === undefined || value === '') return { nodes: [], text: '' };
  if (value instanceof Node) return { nodes: [value], text: '' };
  if (typeof value === 'object') {
    const text = visibleName(value.text);
    const shown = h('span', { class: `cell-text${value.tone ? ` ${value.tone}` : ''}`, title: value.title || null },
      value.icon ? icon(value.icon, 'icon small') : null, h('span', {}, text));
    return { nodes: [shown, value.node], text: value.title || text };
  }
  const text = visibleName(value);
  return { nodes: [h('span', { class: 'cell-text' }, text)], text };
}

let tables = 0;

export function createTable({
  label, columns, onCheck, onCheckAll, onExpand, onOpen, onAction, onSort, highlight = false,
}) {
  const id = `t${++tables}`;
  const open = new Map(); // row id -> opened by the person (true) or closed (false)
  let state = { rows: [], sort: null, all: undefined };
  let byId = new Map();

  const mid = columns.filter((c) => !c.under && !c.hide);
  const tiny = columns.filter((c, i) => i === 0 || (i === columns.length - 1 && !c.under));
  const template = (list) => list.map((c) => c.width || 'minmax(0, 1fr)').join(' ');
  const small = (list) => list.map((c, i) => (i === 0 ? 'minmax(0, 1fr)' : c.narrow || c.width || 'auto')).join(' ');
  const at = (list, c) => list.indexOf(c) + 1;

  const el = h('div', {
    class: `table${highlight ? ' highlight' : ''}`, role: 'table', 'aria-label': label,
    style: { '--cols': template(columns), '--cols-mid': small(mid), '--cols-tiny': small(tiny) },
  });

  // Where a column stands in each of the three widths (0: not shown there).
  function place(c) {
    const m = at(mid, c), t = at(tiny, c);
    const cls = `cell${c.num ? ' num' : ''}${c.under ? ' under' : ''}${!m && !c.under ? ' hide-mid' : ''}${!t && !c.under ? ' hide-tiny' : ''}`;
    return { class: cls, style: { '--c': String(at(columns, c)), '--cm': String(m || 1), '--ct': String(t || 1) } };
  }

  const isOpen = (row) => (open.has(row.id) ? open.get(row.id) : Boolean(row.open));
  const opens = (row) => Boolean(row.children?.length || row.details);

  function headRow() {
    return h('div', { class: 'tr th', role: 'row', 'data-key': 'head' }, columns.map((c, i) => {
      const sorted = state.sort?.key === c.key;
      const place_ = place(c);
      const text = c.sort && onSort
        ? h('button', { type: 'button', class: 'sort', 'data-act': 'sort', 'data-id': c.key, 'data-focus': `sort|${c.key}` },
          sorted ? icon(state.sort.dir === 'asc' ? 'up' : 'down', 'icon tiny') : null, c.label)
        : h('span', { class: c.quiet ? 'visually-hidden' : null }, c.label);
      return h('div', {
        ...place_, class: `${place_.class}${i === 0 ? ' name' : ''}`, role: 'columnheader',
        'aria-sort': c.sort && onSort ? (sorted ? (state.sort.dir === 'asc' ? 'ascending' : 'descending') : 'none') : null,
      },
      i === 0 && state.hasChevrons ? h('span', { class: 'chev' }) : null,
      i > 0 || !state.hasTicks ? null
        : onCheckAll && state.all !== undefined ? tick({ checked: state.all, label: 'All', focus: 'all', act: 'all' })
          : h('span', { class: 'indent', style: { width: '28px' } }),
      i === 0 && state.hasMarks ? h('span', { class: 'mark' }) : null,
      text);
    }));
  }

  function rowEl(row, level) {
    const chev = opens(row);
    const expanded = chev && isOpen(row);
    const main = row.check !== undefined ? 'check' : row.go ? 'open' : chev ? 'expand' : '';
    // The indent of the name's text, so a second line can stand under it.
    const lead = level * 28 + (state.hasChevrons ? 20 : 0) + (row.check !== undefined || row.locked || row.blank ? 28 : 0) + (state.hasMarks ? 28 : 0) + (row.icon ? 28 : 0);
    const cls = ['tr', row.strong && 'strong', row.quiet && 'quiet', row.current && 'current',
      row.divider && 'divider', main && 'live', row.check === true && !row.children && 'picked', row.wrap && 'wrap'].filter(Boolean).join(' ');
    const mark = state.hasMarks ? MARKS[row.mark] || MARKS.none : null;
    const nameText = row.path ? h('span', { class: 'mono' }, isolated(row.name)) : isolated(row.name);
    const cells = columns.map((c, i) => {
      const { class: cc, style } = place(c);
      if (i > 0) {
        const { nodes, text } = cellContent(row.cells?.[c.key]);
        const actions = c.actions ? (row.actions || []) : [];
        return h('div', { class: `${cc}${!nodes.length && !actions.length ? ' empty' : ''}`, role: 'cell', style, title: c.num ? null : text || null }, nodes,
          actions.map((a) => h('button', {
            type: 'button', class: 'link', 'data-act': 'action', 'data-id': row.id, 'data-action': a.id,
            'data-focus': `${row.id}|${a.id}`, title: a.title || null, 'aria-label': `${a.label}: ${visibleName(row.name)}`,
          }, a.label)));
      }
      return h('div', { class: `${cc} name`, role: 'cell', style },
        level ? h('span', { class: 'indent', style: { width: `${level * 28}px` } }) : null,
        !state.hasChevrons ? null : chev && main !== 'expand'
          ? h('button', {
            type: 'button', class: 'chev', 'data-act': 'expand', 'data-id': row.id, 'data-focus': `${row.id}|expand`,
            'aria-expanded': String(expanded), 'aria-label': `Details of ${visibleName(row.name)}`,
          }, icon(expanded ? 'down' : 'right', 'icon small'))
          : h('span', { class: 'chev' }, chev ? icon(expanded ? 'down' : 'right', 'icon small') : null),
        row.check !== undefined ? tick({ checked: row.check, label: visibleName(row.name), focus: `${row.id}|check` })
          : row.locked ? h('span', { class: 'locked', title: row.locked }, icon('lock'), h('span', { class: 'visually-hidden' }, `${row.locked}. `))
            : row.blank ? h('span', { class: 'indent', style: { width: '28px' } }) : null,
        mark ? h('span', { class: `mark ${mark.cls}` }, mark.icon ? icon(mark.icon) : null, mark.word ? h('span', { class: 'visually-hidden' }, `${mark.word}: `) : null) : null,
        row.icon ? icon(row.icon, 'icon rowicon') : null,
        main === 'open' || main === 'expand'
          ? h('button', {
            type: 'button', class: 'text hit', 'data-act': main, 'data-id': row.id, 'data-focus': `${row.id}|${main}`,
            'aria-expanded': main === 'expand' ? String(expanded) : null, title: visibleName(row.name),
          }, nameText)
          : h('span', { class: 'text', title: visibleName(row.title || row.name) }, nameText),
        row.tag ? h('span', { class: 'tagtext' }, row.tag) : null);
    });
    const under = columns.some((c) => c.under && row.cells?.[c.key]);
    return h('div', {
      class: `${cls}${under ? ' has-under' : ''}`, role: 'row', 'data-key': `r:${row.id}`, 'data-id': row.id,
      'aria-current': row.current === true ? 'step' : row.current || null, style: { '--lead': `${lead}px` },
    },
    // A click anywhere on the row is a click on its tick.
    main === 'check' ? h('span', { class: 'hit', 'data-act': 'toggle', 'aria-hidden': 'true' }) : null,
    cells);
  }

  function rowsOf(rows, level, out) {
    for (const row of rows) {
      byId.set(String(row.id), row);
      out.push(rowEl(row, level));
      if (!isOpen(row)) continue;
      if (row.details) {
        const content = typeof row.details === 'function' ? row.details() : row.details;
        out.push(h('div', { class: 'tr detail', role: 'row', 'data-key': `d:${row.id}`, style: { '--lead': `${(level + 1) * 28 + 20}px` } },
          h('div', { class: 'detail-cell', role: 'cell', 'aria-colspan': String(columns.length) }, content)));
      }
      if (row.children?.length) rowsOf(row.children, level + 1, out);
    }
    return out;
  }

  // The page fills the opened part of a row with its own controls, and those
  // are made anew by every redraw: remember the focus by its place in there.
  const controls = (detail) => [...(detail?.querySelectorAll('button, input, select, a[href], summary, [tabindex]') ?? [])];
  const rowWithKey = (key) => [...el.children].find((r) => r.dataset.key === key);
  function placeInDetail(active) {
    const detail = active?.closest('.detail');
    return detail ? { key: detail.dataset.key, index: controls(detail).indexOf(active) } : null;
  }
  function focusInDetail({ key, index }) {
    const now = controls(rowWithKey(key));
    // If the row closed or lost its controls, the row itself takes over.
    const target = now[Math.min(index, now.length - 1)] ?? controls(rowWithKey(key.replace(/^d:/, 'r:')))[0];
    target?.focus({ preventScroll: true });
  }

  function render() {
    byId = new Map();
    const every = (rows, test) => rows.some((r) => test(r) || (r.children && every(r.children, test)));
    state.hasChevrons = every(state.rows, opens);
    state.hasTicks = state.rows.some((r) => r.check !== undefined || r.locked);
    state.hasMarks = every(state.rows, (r) => r.mark !== undefined);
    const active = el.contains(document.activeElement) ? document.activeElement : null;
    const focused = active?.dataset.focus;
    const inDetail = placeInDetail(active);
    patchChildren(el, [headRow(), ...rowsOf(state.rows, 0, [])]);
    if (inDetail && !el.contains(document.activeElement)) focusInDetail(inDetail);
    if (focused && document.activeElement?.dataset?.focus !== focused) {
      el.querySelector(`[data-focus="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    }
  }

  function expand(row, want = !isOpen(row)) {
    if (!opens(row) || isOpen(row) === want) return;
    open.set(row.id, want);
    render();
    onExpand?.(row.id, want);
  }

  const rowAt = (node) => byId.get(node.closest('.tr')?.dataset.id ?? '');

  el.addEventListener('change', (e) => {
    const act = e.target.dataset.act;
    if (act === 'all') onCheckAll?.(e.target.checked);
    else if (act === 'check') onCheck?.(rowAt(e.target).id, e.target.checked);
    // The page decides; if it did not change the row, show what is true.
    render();
  });
  el.addEventListener('click', (e) => {
    const target = e.target.closest('[data-act]');
    if (!target || !el.contains(target)) return;
    const row = rowAt(target);
    switch (target.dataset.act) {
      case 'toggle': target.parentElement.querySelector('.tick input')?.click(); break;
      case 'expand': expand(row); break;
      case 'open': onOpen?.(row.id); break;
      case 'action': onAction?.(row.id, target.dataset.action); break;
      case 'sort': {
        const key = target.dataset.id;
        const first = columns.find((c) => c.key === key)?.num ? 'desc' : 'asc';
        const dir = state.sort?.key !== key ? first : state.sort.dir === 'asc' ? 'desc' : 'asc';
        onSort?.({ key, dir });
        break;
      }
      default:
    }
  });
  // Up and Down walk the rows, Left and Right close and open them.
  el.addEventListener('keydown', (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    const row = e.target.closest('.tr');
    if (!row || e.target.closest('.detail')) return;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const spec = rowAt(row);
      if (!spec || !opens(spec)) return;
      expand(spec, e.key === 'ArrowRight');
    } else {
      const step = e.key === 'ArrowDown' ? 'nextElementSibling' : 'previousElementSibling';
      let next = row[step];
      while (next && !next.querySelector('.tick input, .hit[data-focus]')) next = next[step];
      next?.querySelector('.tick input, .hit[data-focus]').focus();
    }
    e.preventDefault();
  });

  return {
    el,
    id,
    update(next = {}) { state = { ...state, ...next }; render(); },
    expand(rowId, want = true) { const row = byId.get(String(rowId)); if (row) expand(row, want); },
  };
}
