// Every page in every state it can be in, for browser/layout-*.test.mjs (is
// it well drawn at every size?) and screenshots.mjs (what does it look like?).
// { name, page, ready, settings?, query?, scan?, before?, steps? }
//   settings: of the fake engine, see testdata/engine/vole
//   scan: press the page's scan button and wait for the end
//   before: JavaScript that runs in the app before the page is opened
//   steps: [selector to click, what to wait for]
import { has, next, openPage, spy } from './browser/harness.mjs';

const LIST = has('.disclosure'); // a finished review ends with the full report
const PRIMARY = '.band-buttons .btn.primary';
const DIALOG = has('dialog[open]');
const APP = has('.tr button.hit');
const FAILED = has('.head-icon.failed');
const MAC = '/Applications/Vole.app/Contents/Resources/engine/vole';
const answers = (path, ...what) => spy + next(path, ...what);
const opened = (words) => answers('/api/terminal', [200, { ok: true, opened: true, command: `${MAC} ${words}` }]);
// What terminal.go says when macOS was told not to let Vole control Terminal.
const refusal = (words) => answers('/api/terminal', [502, { error: 'Vole is not allowed to control Terminal', detail: '31:40: execution error: Not authorized to send Apple events to Terminal. (-1743) exit status 1', command: `${MAC} ${words}` }]);
// Changes what the engine says about this Mac.
const status = (change) => `{ const real = window.fetch; window.fetch = async (path, init) => {
  const res = await real(path, init); if (path !== '/api/status') return res;
  const s = await res.json(); ${change} return new Response(JSON.stringify(s), { status: 200 }); }; }`;
const LOW = 'Object.assign(s.disks[0], { used: 9.7e11, used_percent: 97.5, purgeable: 0 });';
const entry = (name, size, more = {}) => ({ name, path: `/Users/me/${name}`, size, is_dir: true, scan_status: 'complete', ...more });
const HOME = answers('/api/analyze', [200, {
  path: '/Users/me', scan_status: 'partial', total_size: 151.92e9,
  entries: [entry('Movies', 61.4e9), entry('Pictures', 38.2e9), entry('Projects', 24.9e9), entry('Downloads', 14.1e9), entry('Documents', 8.72e9),
    entry('.gradle', 3.1e9, { cleanable: true }), entry('Music', 1.38e9, { scan_status: 'partial' }), entry('backup-2024.zip', 1.2e8, { is_dir: false }), entry('Desktop', 0, { scan_status: 'unavailable' })],
  large_files: [['Movies/Holiday 2025.mov', 18.4e9], ['Downloads/ubuntu-24.04-desktop-arm64.iso', 4.92e9], ['backup-2024.zip', 1.2e8]]
    .map(([path, size]) => ({ name: path.split('/').at(-1), path: `/Users/me/${path}`, size })),
}]);

const scan = (page, name, more = {}) => ({ name: `${page}-${name}`, page, scan: true, ready: LIST, ...more });
const CLEAN = [
  { name: 'clean-start', page: 'clean', query: 'demo=start', ready: `/ free of /.test(document.querySelector('.headline').textContent)` },
  { name: 'clean-start-low', page: 'clean', query: 'demo=start', before: status(LOW), ready: has('.head-icon.warn') },
  { name: 'clean-working', page: 'clean', settings: 'delay=0.6', steps: [[`.band-buttons [data-refresh]`, `document.querySelectorAll('.segments .done').length >= 5`]] },
  scan('clean', 'review'),
  scan('clean', 'review-open', { steps: [['[data-id="area:Browsers"] button.chev', `document.querySelectorAll('.table button.chev[aria-expanded=true]').length > 1`]] }),
  scan('clean', 'review-end', { steps: [['.tr[data-id="kept"] button', `(document.querySelector('.scroller').scrollTop = 1e5) && true`]] }),
  scan('clean', 'nothing-selected', { steps: [['.th .tick input', 'true'], ['.th .tick input', `/^Nothing/.test(document.querySelector('.headline').textContent)`]] }),
  scan('clean', 'confirm', { steps: [[PRIMARY, DIALOG]] }),
  scan('clean', 'confirm-everything', { steps: [['.th .tick input', 'true'], [PRIMARY, DIALOG]] }),
  scan('clean', 'terminal', { before: opened('clean --skip-section "User essentials" --skip-section "App caches" --skip-section System'), steps: [[PRIMARY, DIALOG], ['.btn.destructive', has('.command')]] }),
  scan('clean', 'terminal-failed', { before: refusal('clean --skip-section System'), steps: [[PRIMARY, DIALOG], ['.btn.destructive', FAILED]] }),
  scan('clean', 'terminal-lost', { before: answers('/api/terminal', 'drop'), steps: [[PRIMARY, DIALOG], ['.btn.destructive', has('.head-icon.warn')]] }),
  scan('clean', 'refused', { before: answers('/api/terminal', [409, { error: 'Your keep list changed. Scan again.' }]), steps: [[PRIMARY, DIALOG], ['.btn.destructive', has('.notice')]] }),
  scan('clean', 'empty', { settings: 'empty=1' }),
  scan('clean', 'cut-short', { settings: 'cut=clean' }),
  scan('clean', 'failed', { settings: 'fail=clean', ready: FAILED }),
];
const REST_OF_FREE = [
  { name: 'apps-reading', page: 'apps', query: 'demo=working', ready: 'true' },
  { name: 'apps-list', page: 'apps', ready: APP },
  { name: 'apps-selected', page: 'apps', ready: APP, steps: [['.tr [data-act=open]', has('.current')], ['.tr button.chev', has('.detail')]] },
  { name: 'apps-terminal', page: 'apps', ready: APP, before: opened('uninstall -- /Applications/Xcode.app'), steps: [['.tr [data-act=open]', has('.current')], [PRIMARY, has('.command')]] },
  { name: 'apps-empty', page: 'apps', settings: 'empty=1', ready: `/No apps/.test(document.querySelector('.headline').textContent)` },
  { name: 'apps-failed', page: 'apps', settings: 'fail=uninstall', ready: FAILED },
  { name: 'purge-start', page: 'purge', query: 'demo=start', ready: has('.footnote .btn') },
  { name: 'purge-working', page: 'purge', query: 'demo=working', ready: has('.tr') },
  scan('purge', 'review'),
  scan('purge', 'left-alone', { steps: [['.tr[data-id="kept"] button', 'true']] }),
  scan('purge', 'folders', { before: opened('purge --paths'), steps: [['.footnote .btn', DIALOG]] }),
  scan('purge', 'terminal', { before: opened('purge'), steps: [[PRIMARY, has('.command')]] }),
  scan('purge', 'empty', { settings: 'empty=1' }),
  scan('purge', 'failed', { settings: 'cut=purge', ready: FAILED }),
  { name: 'installers-start', page: 'installers', query: 'demo=start', ready: has('.tr') },
  { name: 'installers-working', page: 'installers', query: 'demo=working', ready: has('.tr') },
  scan('installers', 'review'),
  scan('installers', 'terminal', { before: opened('installer'), steps: [[PRIMARY, has('.command')]] }),
  scan('installers', 'empty', { settings: 'empty=1' }),
  scan('installers', 'failed', { settings: 'cut=installer', ready: FAILED }),
];
const REST = [
  { name: 'optimize-start', page: 'optimize', query: 'demo=start', ready: has('.table') },
  { name: 'optimize-working', page: 'optimize', query: 'demo=working', ready: has('.ledger') },
  scan('optimize', 'review'),
  scan('optimize', 'confirm', { steps: [[PRIMARY, DIALOG]] }),
  scan('optimize', 'terminal', { before: opened('optimize'), steps: [[PRIMARY, DIALOG], ['.dialog-buttons .primary', has('.command')]] }),
  scan('optimize', 'nothing-to-do', { settings: 'empty=1' }),
  scan('optimize', 'one-task-failed', { settings: 'taskfail=1', steps: [[PRIMARY, DIALOG]] }),
  scan('optimize', 'cut-short', { settings: 'die=optimize' }),
  scan('optimize', 'failed', { settings: 'cut=optimize', ready: FAILED }),
  { name: 'analyze-start', page: 'analyze', ready: has('.tr') },
  { name: 'analyze-working', page: 'analyze', query: 'auto=1', settings: 'delay=5', ready: has('.band-buttons .btn') },
  { name: 'analyze-overview', page: 'analyze', query: 'auto=1', ready: has('.sizes .tr') },
  { name: 'analyze-map', page: 'analyze', query: 'auto=1', ready: has('.sizes .tr'), steps: [['.segmented button:last-child', has('.tile')]] },
  { name: 'analyze-folder', page: 'analyze', before: HOME, ready: has('.tr'), steps: [['.tr .hit', has('.crumbs li:nth-child(2)')]] },
  { name: 'analyze-folder-map', page: 'analyze', before: HOME, ready: has('.tr'), steps: [['.tr .hit', has('.crumbs li:nth-child(2)')], ['.segmented button:last-child', has('.tile')]] },
  { name: 'analyze-failed', page: 'analyze', query: 'auto=1', settings: 'fail=analyze', ready: FAILED },
  { name: 'status', page: 'status', ready: `/ available$/.test(document.querySelector('[data-id=memory]')?.textContent)` },
  { name: 'status-open', page: 'status', ready: has('.tr'), steps: [['.tr button.hit', has('.detail')]] },
  { name: 'status-long-names', page: 'status', before: status("const long = 'N'.repeat(100); s.bluetooth = [{ name: long, connected: true, battery: '82%' }]; if (s.network?.[0]) s.network[0].name = long;"), ready: has('.tr[data-id=bluetooth]'), steps: ['down', 'bluetooth'].map((id) => [`.tr[data-id=${id}] button.hit`, `/NNNN/.test(document.querySelector('.detail')?.textContent)`]) },
  { name: 'status-storage-low', page: 'status', before: status(LOW), ready: has('.head-icon.warn') },
  { name: 'status-two-problems', page: 'status', before: status(`${LOW} s.memory.pressure = 'critical'; s.memory.used_percent = 95; s.memory.available = 1.6 * 2 ** 30;`), ready: `document.querySelectorAll('.notice').length === 2` },
  { name: 'status-failed', page: 'status', before: answers('/api/status', ...Array(20).fill([502, { error: 'Status could not be read: the engine stopped' }])), ready: FAILED },
  { name: 'history', page: 'history', ready: has('.tr .hit') },
  { name: 'history-run', page: 'history', ready: has('.tr .hit'), steps: [['.tr .text.hit', has('.log-items')]] },
  { name: 'history-empty', page: 'history', settings: 'empty=1', ready: `/^Nothing recorded/.test(document.querySelector('.headline').textContent)` },
  { name: 'history-failed', page: 'history', settings: 'fail=history', ready: FAILED },
  { name: 'menu', page: 'history', ready: has('.tr .hit'), steps: [['#menu-button', has('.menu')]] },
  { name: 'shortcuts', page: 'history', ready: has('.tr .hit'), steps: [['#menu-button', has('.menu')], ['.menu button', DIALOG]] },
  { name: 'about', page: 'history', ready: has('.tr .hit'), steps: [['#menu-button', has('.menu')], ['.menu button:nth-child(2)', DIALOG]] },
  { name: 'components', page: 'components', ready: has('.table') },
  { name: 'components-dialog', page: 'components', query: 'part=dialog', ready: DIALOG },
  ...['ledger', 'unknown', 'areas', 'pieces'].map((part) => ({ name: `components-${part}`, page: 'components', query: `show=${part}`, ready: has('.table') })),
];
// In parts that take about as long.
export const STATES = { clean: CLEAN, free: REST_OF_FREE, rest: REST };

const REFRESH = `document.querySelector('.band-buttons [data-refresh]')`;
export async function openState(tab, app, state) {
  app.engine(state.settings ?? '');
  await openPage(tab, app, `?${state.query ?? ''}#/components`);
  if (state.before) await tab.evaluate(state.before);
  // Again from inside, so that what `before` changed is still there.
  if (state.page !== 'components') {
    await tab.evaluate(`location.hash = '#/${state.page}'`);
    await tab.waitFor(`document.querySelector('#page-title')?.textContent !== 'Components' && ${has('.headline')}`, state.name);
  }
  if (state.scan) {
    await tab.waitFor(REFRESH, `${state.name}: the scan button`);
    const button = `scan-${state.name}`;
    await tab.evaluate(`{ const b = ${REFRESH}; b.id = '${button}'; b.click(); }`);
    await tab.waitFor(`${REFRESH} && !document.getElementById('${button}')`, `${state.name}: the end of the scan`);
  }
  if (state.ready) await tab.waitFor(state.ready, state.name);
  for (const [selector, then] of state.steps ?? []) {
    await tab.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
    await tab.waitFor(then, `${state.name} after ${selector}`);
  }
}
