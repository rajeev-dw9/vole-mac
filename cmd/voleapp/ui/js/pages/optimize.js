// Optimize: `vole optimize --dry-run` as a list of tasks, then
// `vole optimize` in Terminal.
import { h, visibleName } from '../dom.js';
import { mountFlow } from '../flow.js';
import { plural } from '../format.js';
import { nameList } from '../ledger.js';
import { optimizeViewModel } from '../model.js';
import { createTable } from '../table.js';
import { TASKS, plainProblem, plainStatus } from '../tasks.js';
import { detailView, footnote, head } from '../ui.js';

// Every task before a check: what it does and when that helps.
function taskList() {
  const table = createTable({
    label: 'Maintenance tasks',
    columns: [
      { key: 'name', label: 'Task', width: '200px' },
      { key: 'what', label: 'What it does', width: 'minmax(0, 1fr)', under: true },
      { key: 'why', label: 'Good to know', width: 'minmax(0, 1fr)', hide: true },
    ],
  });
  table.update({ rows: TASKS.map((t) => ({ id: t.id, name: t.title, cells: { what: t.what, why: t.why } })) });
  return table.el;
}

const TONE = { attention: 'warn', failed: 'fail' };

// The sentence beside a task: what it does if it would run, else what the
// check said about it.
function sentence(task) {
  if (task.group === 'planned' || !task.said.length) return task.what;
  // The engine names each finding and sums up in the last row.
  return task.group === 'attention' ? task.said.at(-1) : task.said[0];
}

function details(task) {
  const lines = task.said.map((t) => h('div', {}, visibleName(t)));
  const planned = task.group === 'planned';
  return () => detailView({
    facts: [
      ['What it does', sentence(task) === task.what ? '' : task.what],
      ['Good to know', task.why],
      // The engine words a preview as if it had happened.
      planned ? ['Expected result', lines] : ['This check', lines.length > 1 ? lines : ''],
    ].filter(([, v]) => v.length),
  });
}

function review(result) {
  const vm = optimizeViewModel(result.parsed);
  const cutShort = result.complete === false || Boolean(result.problem);
  const table = createTable({
    label: 'Maintenance tasks',
    columns: [
      { key: 'name', label: 'Task', width: 'minmax(220px, 2fr)' },
      { key: 'what', label: 'What it does, or what the check found', width: 'minmax(0, 3fr)', under: true },
      { key: 'state', label: 'State', width: '148px', num: true },
    ],
  });
  const rows = vm.groups.map((g, i) => ({
    id: `group:${g.id}`, name: g.name, strong: true, divider: i > 0, open: Boolean(g.open),
    cells: { what: cutShort && g.id === 'planned' ? 'These can run after a complete check' : g.what, state: plural(g.tasks.length, 'task') },
    children: g.tasks.map((t) => ({
      id: t.id, name: t.title,
      cells: { what: sentence(t), state: TONE[g.id] ? { text: t.word, tone: TONE[g.id], icon: 'alert' } : { text: t.word, tone: 'quiet' } },
      details: details(t),
    })),
  }));
  if (vm.notes.length) {
    rows.push({
      id: 'notes', name: 'About this Mac', strong: true, divider: rows.length > 0,
      cells: { what: vm.notes.length === 1 ? vm.notes[0] : 'What the engine noticed besides the tasks', state: '' },
      children: vm.notes.length === 1 ? [] : vm.notes.map((n, i) => ({ id: `note:${i}`, name: n, wrap: true, cells: {} })),
    });
  }
  if (rows.length) table.update({ rows });
  return {
    vm,
    empty: vm.empty,
    told: true,
    status: vm.system,
    nodes: [
      cutShort
        ? head({ headline: 'The check stopped early', line: `${plainProblem(result.problem) || 'The list below is not complete.'} Check again before you run any task.`, tone: 'warn' })
        : head({ headline: vm.headline, line: vm.line, tone: vm.tone }),
      rows.length ? table.el : null,
    ],
  };
}

// What the person agrees to: every task by name, and what cannot come back.
export function question({ vm }) {
  const n = vm.planned.length;
  const clears = vm.planned.map((t) => t.clears).filter(Boolean);
  const shown = n > 6 ? vm.planned.slice(0, 5) : vm.planned;
  const unsure = vm.unsure.map((t) => t.title);
  const mayClear = vm.unsure.map((t) => t.clears).filter(Boolean);
  const [them, tasks] = unsure.length === 1 ? ['it', 'One task'] : ['them', plural(unsure.length, 'task')];
  return {
    title: `Run ${plural(n, 'maintenance task')}?`,
    lines: [
      'Terminal opens and Vole\u2019s engine starts at once. It looks at each task again and runs what is still needed.',
      clears.length ? `This clears for good: ${nameList(clears, clears.length)}.` : '',
      // The engine runs every task, also one the check could not judge. Up
      // here, because the notes can be scrolled out of a small window.
      unsure.length ? [`${tasks} could not be checked: ${nameList(unsure, unsure.length)}. The engine tries ${them} again and may run ${them}.`,
        mayClear.length ? `That would clear for good: ${nameList(mayClear, mayClear.length)}.` : ''].filter(Boolean).join(' ') : '',
    ],
    items: [...shown.map((t) => ({ name: t.title, size: '' })), ...(n > shown.length ? [{ name: `${n - shown.length} more`, size: '', rest: true }] : [])],
    notes: [
      { icon: 'lock', text: 'Terminal asks for your password first. Without it, the tasks that need it are skipped.' },
      vm.attention ? `${vm.attention === 1 ? 'The thing that needs' : `The ${vm.attention} things that need`} your attention will not be changed.` : '',
    ],
    confirmLabel: `Run ${plural(n, 'task')}`,
    danger: false, // maintenance, not a removal
  };
}

export function mount(ctx) {
  return mountFlow(ctx, {
    kind: 'optimize',
    title: 'Optimize',
    noun: 'check',
    start: {
      headline: 'Find out what this Mac needs',
      line: `Vole checks ${TASKS.length} maintenance tasks. Checking changes nothing; tasks run in Terminal, after you agree.`,
      button: 'Check',
      nodes: () => [taskList(), footnote('Your documents, photos and passwords are not part of any task.')],
    },
    working: {
      verb: 'Checking', unit: 'task', calm: 'Nothing is being changed.', sizes: false,
      labels: { name: 'Task', found: 'Result' },
      plain: plainStatus,
      demo: 'Spotlight Optimization',
      demoStatus: {
        seen: 10,
        sections: TASKS.map((t) => t.engine),
        parsed: {
          tasks: TASKS.slice(0, 9).map((t, i) => ({ name: t.engine, state: i < 2 ? 'planned' : 'ok', outcome: ['applied', 'applied', 'unchanged', 'skipped', 'skipped', 'unchanged', 'unchanged', 'skipped', 'unchanged'][i] })),
        },
      },
    },
    review,
    action: {
      label: 'Run in Terminal…',
      // The engine's optimize runs every task without asking, so this dialog
      // is the confirmation.
      confirm: question,
      texts: {
        opened: [
          'Terminal is open and Vole\u2019s engine is running the tasks now. It asks for your password there.',
          'When it has finished, check again here to see what is left. History keeps a record of the run.',
        ],
        elsewhere: 'It asks for your password first. After that the tasks run without another question.',
      },
    },
    again: 'Check again',
  });
}
