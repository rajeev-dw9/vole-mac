// Status: what needs attention, then live readings of this Mac.
import { api } from '../api.js';
import { h, name, visibleName, announce, patch } from '../dom.js';
import {
  formatBytes, formatCount, formatMemory, formatPercent, formatRate, formatTemp, sentence,
} from '../format.js';
import {
  statusViewModel, statusProblems, statusHead, remember, recent, uptimeText, diskMark, gpuFigure, heatRows, MEMORY_MARK, RECENT,
} from '../model.js';
import { markStatus } from '../status-mark.js';
import { createTable } from '../table.js';
import {
  pageShell, button, notice, meterBar, sparkline, detailView, footnote,
} from '../ui.js';

const POLL_MS = 2000;
const FIXES = { clean: ['Open Clean', '#/clean'] };

// Kept while the app is open, so a look at another page does not end the line.
let trail = [];

const clock = (date) => date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const list = (...parts) => parts.filter(Boolean).join(', ');

// ---------------------------------------------------------------- rows

function line(values, label, max) {
  return sparkline({ values, label: `${label}, last 2 minutes`, max, points: RECENT }) || '';
}

function processorRow(vm) {
  const { cpu } = vm;
  const used = recent(trail, 'cpu');
  const cores = cpu.pCores || cpu.eCores ? `${cpu.pCores} performance, ${cpu.eCores} efficiency` : cpu.coreCount ? formatCount(cpu.coreCount) : '';
  return {
    id: 'cpu', name: 'Processor',
    now: formatPercent(cpu.usage),
    detail: `Recent peak ${formatPercent(Math.max(cpu.usage, ...used))}`,
    graph: line(used, 'Processor use', 100),
    facts: [
      ['Chip', vm.chip],
      ['Cores', cores],
      ['Use of each core', cpu.cores.map((v) => formatPercent(v)).join(' ')],
      ['Average load', cpu.load.some((l) => l > 0) ? `${cpu.load.map((l) => l.toFixed(2)).join(', ')} over 1, 5 and 15 minutes` : ''],
      ['Processes', vm.procs ? list(formatCount(vm.procs), vm.zombies > 0 && `${formatCount(vm.zombies)} of them ended but not cleared by the app that started them`) : ''],
      ...vm.gpu.map((g) => ['Graphics', list(g.name === vm.chip ? '' : visibleName(g.name), gpuFigure(g))]),
    ],
  };
}

function memoryRow({ memory: m }) {
  if (!m.total) return null;
  return {
    id: 'memory', name: 'Memory',
    now: `${formatMemory(m.available)} available`,
    detail: `of ${formatMemory(m.total)}`,
    graph: (tone) => meterBar({ percent: m.percent, label: 'Memory in use', tone, mark: MEMORY_MARK }),
    facts: [
      ['In use', formatMemory(m.used)],
      ['File cache', m.cached ? `${formatMemory(m.cached)}, given back when apps need it` : ''],
      ['Swap on disk', m.swapTotal ? `${formatMemory(m.swapUsed)} of ${formatMemory(m.swapTotal)}` : ''],
      ['Pressure', { normal: 'Normal', warn: 'Raised', critical: 'Critical' }[m.pressure] || ''],
    ],
  };
}

function diskRow(d, vm) {
  return {
    id: `disk:${d.mount}`, name: d.name, problem: d.low ? 'storage' : '',
    now: `${formatBytes(d.free)} free`,
    // Where most of what is left can be purged, a small figure beside a bar
    // with room in it needs the reason.
    detail: d.failing ? { text: 'Reports a fault', tone: 'fail', icon: 'alert' }
      : list(`of ${formatBytes(d.total)}`, d.external && 'external', d.purgeable > d.free && `${formatBytes(d.purgeable)} purgeable`),
    graph: (tone) => meterBar({ percent: d.percent, label: `${d.name} in use`, tone, mark: d.startup ? diskMark(d.total) : null }),
    facts: [
      ['In use', `${formatBytes(d.used)} of ${formatBytes(d.total)}`],
      ['Can be purged', d.purgeable ? `${formatBytes(d.purgeable)}, which macOS clears by itself when it needs the space` : ''],
      ['Trash', d.startup && vm.trash ? `${vm.trashApprox ? 'At least ' : ''}${formatBytes(vm.trash)}` : ''],
      ['Built-in check', d.failing ? 'Reports a fault' : d.verified ? 'No fault reported' : ''],
      ['All disks now', d.startup ? `Reading ${formatRate(vm.diskIO.read)}, writing ${formatRate(vm.diskIO.write)}` : ''],
    ],
  };
}

function networkRow(id, label, flow, facts) {
  return {
    id, name: label,
    now: formatRate(flow.now),
    detail: flow.recent.length > 1 ? `Recent peak ${formatRate(Math.max(...flow.recent))}` : '',
    // At least 100 KB/s high, so that background chatter looks like it.
    graph: line(flow.recent, `${label} rate`, 0.1),
    facts,
  };
}

function batteryRow(b, i, vm) {
  return {
    id: `battery:${i}`, name: b.name || 'Battery',
    now: formatPercent(b.percent),
    detail: b.service ? { text: 'Needs service', tone: 'warn', icon: 'alert' } : b.state,
    graph: meterBar({ percent: b.percent, label: `${b.name || 'Battery'} charge` }),
    facts: b.name ? [] : [
      ['State', b.state],
      ['Condition', b.health],
      ['Full charge', b.capacity ? `${formatPercent(b.capacity)} of the original` : ''],
      ['Charge cycles', b.cycles ? formatCount(b.cycles) : ''],
      ['Temperature', vm.thermal.battery > 0 ? formatTemp(vm.thermal.battery) : ''],
      ['Power in use', vm.thermal.systemPower > 0 ? `${vm.thermal.systemPower.toFixed(1)}\u00A0W` : ''],
      ['Power adapter', vm.thermal.adapterPower > 0 ? `${Math.round(vm.thermal.adapterPower)}\u00A0W` : ''],
    ],
  };
}

function temperatureRows(vm) {
  const temps = recent(trail, 'temp').filter((v) => v > 0);
  return heatRows(vm).map((r) => ({
    ...r,
    facts: r.facts.map(([label, v]) => [visibleName(label), v]),
    graph: r.id === 'temp' && vm.thermal.cpu > 0 ? line(temps, 'Processor temperature', 100) : '',
  }));
}

function bluetoothRow({ bluetooth: all }) {
  if (!all.length) return null;
  const on = all.filter((b) => b.connected);
  const charge = (called, b) => [called, b.battery ? ` ${visibleName(b.battery)}` : ''];
  return {
    id: 'bluetooth', name: 'Bluetooth',
    now: `${formatCount(on.length)} connected`,
    // The charge stays behind its name, also behind a right-to-left one.
    detail: on.length ? h('span', { class: 'cell-text', title: on.map((b) => charge(`\u2068${visibleName(b.name)}\u2069`, b).join('')).join(', ') },
      on.map((b, i) => [i ? ', ' : '', charge(name(b.name), b)])) : '',
    facts: all.map((b) => [visibleName(b.name), b.connected ? (b.battery ? `Connected, battery at ${b.battery}` : 'Connected') : 'Not connected']),
  };
}

function resourceRows(vm, problems) {
  const addresses = [...vm.network.filter((n) => n.ip).map((n) => [visibleName(n.name), n.ip]), ['Proxy', vm.proxy]];
  const rows = [
    vm.cpu.known && processorRow(vm),
    memoryRow(vm),
    ...vm.disks.map((d) => diskRow(d, vm)),
    ...(vm.network.length ? [networkRow('down', 'Download', vm.down, addresses), networkRow('up', 'Upload', vm.up, [])] : []),
    ...vm.batteries.map((b, i) => batteryRow(b, i, vm)),
    ...temperatureRows(vm),
    bluetoothRow(vm),
  ].filter(Boolean);
  return rows.map((r) => {
    // The figure is marked when it is the problem; a worn battery or a
    // failing disk says so in its detail instead.
    const tone = problems.some((p) => p.id === (r.problem ?? r.id)) && !r.detail?.tone ? 'warn' : '';
    const facts = r.facts.filter(([, v]) => v);
    return {
      id: r.id, name: r.name,
      cells: {
        now: tone ? { text: r.now, tone, icon: 'alert' } : r.now,
        detail: r.detail,
        graph: typeof r.graph === 'function' ? r.graph(tone) : r.graph,
      },
      details: facts.length ? () => detailView({ facts }) : null,
    };
  });
}

const processRows = (vm) => vm.processes.map((p) => ({
  id: p.pid, name: p.name,
  cells: { cpu: formatPercent(p.cpu), memory: p.memoryBytes ? formatMemory(p.memoryBytes) : formatPercent(p.memory, 1) },
  details: () => detailView({ facts: [['Process', String(p.pid)]], paths: p.command ? [{ path: p.command }] : [] }),
}));

// ---------------------------------------------------------------- page

export function mount(ctx) {
  const shell = pageShell(ctx.main, { title: 'Status' });
  let alive = true;
  let paused = false;
  let asking = false;
  let timer = null;
  let have = false;
  let failures = 0;
  let readAt = null; // when the readings on the page arrived
  let said = '';     // the headline that was last read aloud
  let why = '';      // the reason the last reading failed
  let machine = '';
  const demo = ctx.params.get('demo') === 'working';

  const resources = createTable({
    label: 'Resources',
    columns: [
      { key: 'name', label: 'Resource', width: '172px' },
      { key: 'detail', label: 'Detail', width: 'minmax(0, 1fr)', under: true },
      { key: 'graph', label: 'Recent use, or how full', width: 'minmax(0, 1fr)', narrow: 'minmax(0, 0.8fr)', quiet: true },
      { key: 'now', label: 'Now', width: '156px', num: true },
    ],
  });
  const processes = createTable({
    label: 'Busiest processes',
    columns: [
      { key: 'name', label: 'Busiest processes', width: 'minmax(0, 1fr)' },
      { key: 'memory', label: 'Memory', width: '96px', num: true },
      { key: 'cpu', label: 'Processor', width: '136px', num: true },
    ],
  });
  const notices = h('div');
  const processNote = footnote('100% is one processor core. A process can use several.');
  const processPart = h('div', { class: 'part' }, processes.el, processNote);

  const pause = button('Pause', { onClick: () => {
    paused = !paused;
    pause.textContent = paused ? 'Resume' : 'Pause';
    stamp();
    if (failures > 1) showStopped();
    if (!paused) tick();
  } });
  const again = button('Try again', { primary: true, refresh: true, onClick: () => { showReading(); tick(); } });
  // Links, not buttons: they only go to another page.
  const fixLink = (fix, small) => h('a', { class: `btn${small ? ' small' : ' primary'}`, href: FIXES[fix][1] }, FIXES[fix][0]);
  const bandFix = Object.fromEntries(Object.keys(FIXES).map((fix) => [fix, fixLink(fix, false)]));

  function stamp() {
    let right = 'Updates every 2 seconds';
    if (paused) right = readAt ? `Paused at ${clock(readAt)}` : 'Paused';
    else if (!have) right = '';
    else if (failures) right = `Last reading at ${clock(readAt)}`;
    shell.setStatus(have ? machine : '', right);
  }

  function showReading() {
    shell.setHead({ headline: 'Reading…', line: '' });
    shell.setButtons();
    shell.setStatus('');
  }

  function showStopped() {
    shell.setHead({ headline: 'The readings have stopped', line: `What you see is from ${clock(readAt)}. ${paused ? '' : 'Vole keeps trying. '}${why}`, tone: 'warn' });
  }

  function draw(vm) {
    const problems = statusProblems(vm, trail);
    const head = statusHead(vm, problems);
    shell.setHead({ ...head, headline: visibleName(head.headline), line: visibleName(head.line) });
    shell.setButtons(pause, problems.length === 1 && problems[0].fix ? bandFix[problems[0].fix] : null);
    // One problem is the headline; two or more are told one by one.
    patch(notices, h('div', {}, problems.length < 2 ? null : problems.map((p) => {
      const el = notice({ title: `${visibleName(p.title)}.`, text: visibleName(p.text), action: p.fix ? fixLink(p.fix, true) : null });
      el.dataset.key = p.id;
      return el;
    })));
    resources.update({ rows: resourceRows(vm, problems) });
    processes.update({ rows: processRows(vm) });
    processPart.hidden = !vm.processes.length;
    machine = list(vm.model, vm.system, uptimeText(vm.uptime));

    // Read aloud only when the answer changes, not every two seconds.
    const saying = [head.headline, ...problems.map((p) => p.id)].join();
    if (saying !== said) {
      if (problems.length > 1) announce([head.headline, ...problems.map((p) => p.title)].join('. '));
      else shell.announceHead();
      said = saying;
    }
    markStatus(vm);
  }

  async function tick() {
    clearTimeout(timer);
    // A hidden tab asks for nothing, so the engine can stop as well.
    if (!alive || paused || demo || asking || document.hidden) return;
    asking = true;
    try {
      const vm = statusViewModel(await api.get('/api/status'));
      // A reading that was on its way when the person pressed Pause is dropped.
      if (!alive || paused) return;
      vm.at ||= Date.now();
      trail = remember(trail, vm);
      readAt = new Date();
      failures = 0;
      if (!have) shell.setBody(notices, resources.el, processPart);
      have = true;
      draw(vm);
      stamp();
    } catch (err) {
      if (!alive || paused) return;
      why = sentence(err.message.replace(/^Status could not be read: /, ''));
      if (!have) {
        shell.setHead({ headline: 'Status could not be read', line: why, tone: 'failed' });
        shell.setButtons(again);
        shell.announceHead();
        return;
      }
      failures += 1;
      stamp();
      // One lost reading is no news.
      if (failures > 1) {
        showStopped();
        if (failures === 2) { shell.announceHead(); said = ''; }
      }
    } finally {
      asking = false;
      if (alive && !paused && have) timer = setTimeout(tick, POLL_MS);
    }
  }

  document.addEventListener('visibilitychange', tick);
  showReading();
  tick();
  return () => {
    alive = false;
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', tick);
  };
}
