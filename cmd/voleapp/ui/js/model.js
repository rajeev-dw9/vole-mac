// Turns what the server returns into what the pages draw. Pure functions
// with no DOM, tested with `node --test`. Everything here is defensive: a
// missing or odd field becomes an empty value, never an exception.
import { formatBytes, formatCount, formatMemory, formatPercent, formatTemp, joinSize, plural, sizeBytes, spaceSize, splitSize, tildePath, clamp, parseEngineTime } from './format.js';
import { taskByName, taskById } from './tasks.js';

const arr = (v) => (Array.isArray(v) ? v : []);
const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

// A display numeral: {value, unit, plus} from a size string or a byte count;
// joinSize() writes it. plus: it is a lower limit.
export function numeral(sizeText, bytes) {
  const s = splitSize(sizeText);
  const [value, unit = ''] = formatBytes(s ? sizeBytes(sizeText) : num(bytes)).split('\u00A0');
  return { value, unit, plus: Boolean(s?.plus) };
}

// What a finished scan found, for the sidebar; '' if nothing. Clean has its
// own, cleanFound() (clean-model.js).
export function foundSize(parsed) {
  const p = parsed && typeof parsed === 'object' ? parsed : {};
  const bytes = num(p.free_bytes) || num(p.row_bytes);
  return bytes > 0 ? `${formatBytes(bytes)}${num(p.unmeasured) > 0 ? '+' : ''}` : '';
}

// ---------------------------------------------------------------- optimize
// The engine's own result of a task, where the ledger and the list need a word.
export const OUTCOME_WORD = { skipped: 'Skipped', unavailable: 'Not available', failed: 'Could not be checked' };

// The groups of the review: what would happen first, what is fine last.
const TASK_GROUPS = [
  { id: 'planned', name: 'Ready to run', what: 'These run in Terminal after you agree', word: 'Ready to run', open: true },
  { id: 'attention', name: 'Needs your attention', what: 'Vole reports these and does not change them', word: 'Needs attention', open: true },
  { id: 'failed', name: 'Could not be checked', what: 'The engine could not finish looking at these', word: 'Failed', open: true },
  { id: 'unknown', name: 'No result', what: 'The check stopped before these were finished', word: 'Not known', open: true },
  { id: 'ok', name: 'Nothing to do', what: 'Checked, and fine as they are', word: 'Nothing to do' },
  { id: 'skipped', name: 'Skipped', what: 'Not possible right now, or not on this Mac', word: 'Skipped' },
];
const TASK_GROUP_OF = { attention: 'attention', failed: 'failed', skipped: 'skipped', unavailable: 'skipped' };

// "2 orphan rule(s) \u00B7 left in place" -> "2 orphan rules, left in place"
function engineText(text) {
  return str(text)
    .replace(/\b(\d+) ([^\d()]+)\(s\)( point\b)?/g, (_, n, noun, verb = '') => (Number(n) === 1 ? `${n} ${noun}${verb ? `${verb}s` : ''}` : `${n} ${noun}s${verb}`))
    .replace(/ \u00B7 /g, ', ')
    // A preview says this too, and it repaired nothing.
    .replace(/\brepaired (\d+) so far$/, 'found $1 to remove so far');
}

export function optimizeViewModel(parsed) {
  const p = parsed && typeof parsed === 'object' ? parsed : {};
  // The engine gives every task a result; one without stopped half way.
  const results = arr(p.tasks).some((t) => str(t?.outcome));
  const tasks = arr(p.tasks).map((t, i) => {
    const group = results && !str(t?.outcome) ? 'unknown' : TASK_GROUP_OF[str(t?.outcome)] ?? (TASK_GROUPS.some((g) => g.id === str(t?.state)) ? str(t.state) : 'unknown');
    const known = taskByName(str(t?.name));
    return {
      id: `${i}`,
      title: known?.title || str(t?.name) || 'Unnamed task',
      what: known?.what || '',
      why: known?.why || '',
      clears: known?.clears || '',
      group,
      word: str(t?.outcome) === 'unavailable' ? OUTCOME_WORD.unavailable : TASK_GROUPS.find((g) => g.id === group).word,
      said: arr(t?.rows).flatMap((r) => [r?.label, ...arr(r?.more)]).map(engineText).filter(Boolean),
    };
  });
  const groups = TASK_GROUPS.map((g) => ({ ...g, tasks: tasks.filter((t) => t.group === g.id) })).filter((g) => g.tasks.length);
  const count = (id) => tasks.filter((t) => t.group === id).length;
  const planned = count('planned');
  const attention = count('attention');
  const failed = count('failed');
  const needs = attention ? `${plural(attention, 'thing')} ${attention === 1 ? 'needs' : 'need'} your attention` : '';
  const broke = failed ? `${plural(failed, 'task')} could not be checked` : '';
  let headline = planned ? `${plural(planned, 'task')} ready to run` : needs || broke || 'Nothing needs doing';
  if (!tasks.length) headline = 'No tasks were reported';
  const line = [needs, broke].filter((x) => x && x !== headline).map((x) => `${x}.`);
  line.push(planned ? 'Nothing has been changed yet.' : tasks.length ? 'No task would change anything now.' : 'The engine gave no list. The full report may say why.');
  return {
    empty: planned === 0,
    headline,
    line: line.join(' '),
    tone: !planned && (attention || failed) ? 'warn' : '',
    groups,
    planned: tasks.filter((t) => t.group === 'planned'),
    // The real run tries these again, so they may still change something.
    unsure: tasks.filter((t) => t.group === 'failed' || t.group === 'unknown'),
    attention,
    system: systemText(p.system),
    notes: [...arr(p.notes), ...arr(p.other)].map(engineText).filter(Boolean),
  };
}

// "18/32 GB RAM | 616/926 GB Disk | Uptime 6d", in words.
function systemText(text) {
  const m = /^(\d+)\/(\d+) GB RAM \| (\d+)\/(\d+) GB Disk \| Uptime (\d+)d$/.exec(str(text));
  if (!m) return str(text);
  return `Memory ${m[1]} of ${m[2]}\u00A0GB, disk ${m[3]} of ${m[4]}\u00A0GB, running for ${plural(m[5], 'day')}`;
}

// ---------------------------------------------------------------- purge
// Every folder name the engine takes for build output (MOLE_PURGE_TARGETS in
// lib/clean/purge_shared.sh; a test compares the two), and what it costs the
// person when it is gone.
export const BUILD_KINDS = [
  { name: 'Build results', note: 'Made again by the next build, which takes longer',
    folders: ['target', 'build', 'dist', 'DerivedData', '.next', '.nuxt', '.output', '.build', 'bin', 'obj', 'zig-out', '.svelte-kit', '.astro', '.cxx'] },
  { name: 'Installed packages', note: 'Downloaded again by the next install',
    folders: ['node_modules', 'Pods', 'vendor', '.terragrunt-cache'] },
  { name: 'Python environments', note: 'Stays gone until you set it up again',
    folders: ['.venv', 'venv', '.tox', '.nox'] },
  { name: 'Tool caches', note: 'Made again when the tool next runs',
    folders: ['.gradle', '.turbo', '.parcel-cache', '__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache', '.dart_tool', '.zig-cache', '.angular', '.expo'] },
  { name: 'Test reports', note: 'Written again by the next coverage run',
    folders: ['coverage'] },
];
const buildNote = (folder) => BUILD_KINDS.find((k) => k.folders.includes(folder))?.note || '';

// Folders a sync service copies to the person's other devices.
const SYNCED = /\/Library\/(CloudStorage|Mobile Documents)\//;

// The engine speaks to somebody at a prompt; here the next step is a scan.
function keptReason(text) {
  const said = str(text)
    .replace(/\b(then )?run purge again$/, '$1scan again')
    .replace(/\bre-run purge to review it again$/, 'scan again to see it here')
    .replace(/^could not (measure|inspect) it$/, 'Vole could not $1 it');
  return said ? `${said[0].toUpperCase()}${said.slice(1)}` : 'Left alone';
}

// These lines only repeat that the list is empty.
const NO_ARTIFACTS = /^No (old project artifacts to clean|artifacts found|items selected|eligible project artifacts|artifacts could be prepared)/;

function sizeSum(items) {
  const unsized = items.filter((i) => !i.known).length;
  if (unsized === items.length) return 'Not known';
  return `${formatBytes(items.reduce((t, i) => t + i.bytes, 0))}${unsized ? '+' : ''}`;
}

// Folders are grouped by the project they lie in, the folder around them.
// "shop/packages/ui/dist" belongs to "shop" if that is a project here too.
export function purgeViewModel(parsed) {
  const p = parsed && typeof parsed === 'object' ? parsed : {};
  const all = arr(p.rows).map((r) => ({ kind: str(r?.kind), path: str(r?.path) || '(unknown)', size: str(r?.size), bytes: num(r?.bytes), reason: str(r?.reason) }));
  const items = all.filter((r) => r.kind === 'item');
  const parents = new Set(items.map((r) => r.path.slice(0, Math.max(0, r.path.lastIndexOf('/')))));
  const projectOf = (path) => {
    const parts = path.split('/');
    // Not the folders right under home: "~/dev" holds projects, it is none.
    for (let n = 3; n < parts.length - 1; n++) if (parents.has(parts.slice(0, n).join('/'))) return parts.slice(0, n).join('/');
    return parts.slice(0, -1).join('/');
  };
  const projects = new Map();
  for (const r of items) {
    const name = projectOf(r.path) || r.path;
    if (!projects.has(name)) projects.set(name, []);
    const known = sizeBytes(r.size) !== null || r.bytes > 0;
    const inside = r.path === name ? r.path : r.path.slice(name.length + 1);
    projects.get(name).push({
      id: r.path, name: inside, known, bytes: sizeBytes(r.size) ?? r.bytes,
      size: known ? spaceSize(r.size) : 'Not known',
      note: buildNote(r.path.split('/').pop()), synced: SYNCED.test(r.path),
    });
  }
  const bySize = (x, y) => y.bytes - x.bytes || x.name.localeCompare(y.name);
  const groups = [...projects].map(([name, folders]) => ({
    id: `project:${name}`, name, folders: folders.sort(bySize),
    bytes: folders.reduce((t, f) => t + f.bytes, 0), size: sizeSum(folders),
  })).sort(bySize);
  const kept = all.filter((r) => r.kind !== 'item').map((r) => ({ id: `kept:${r.path}`, name: r.path, reason: keptReason(r.reason) }));
  const other = arr(p.other).map(str).filter(Boolean);
  // Folders that took too long to measure make the total a lower limit.
  const unmeasured = num(p.unmeasured);
  const nothing = unmeasured > 0 && !(num(p.free_bytes) > 0);
  const size = nothing ? '' : joinSize({ ...(p.would_free ? numeral(p.would_free) : numeral('', p.row_bytes)), plus: unmeasured > 0 });
  return {
    empty: items.length === 0,
    size,
    headline: items.length ? `${size || plural(items.length, 'folder')} found`
      : kept.length ? 'Nothing can be removed now' : 'No old build output found',
    line: items.length
      ? `${plural(items.length, 'folder')}${unmeasured ? `, ${formatCount(unmeasured)} not measured` : ''}. In Terminal you choose which to delete for good.`
      : kept.length ? `${plural(kept.length, 'folder')} had to stay. The reasons are below.`
        // The engine found folders but would choose none of them.
        : other.some((t) => t === 'No items selected') ? `What Vole found was changed in the last ${RECENT_DAYS} days, so it is left alone.`
          : 'Vole looked in your project folders for what is listed below.',
    groups,
    kept,
    notes: other.filter((t) => !NO_ARTIFACTS.test(t)),
    free: freeSpace(p.summary),
  };
}

// MIN_AGE_DAYS in lib/clean/project.sh.
export const RECENT_DAYS = 7;

// "… | Free: 182.40GB" in a report's closing summary.
function freeSpace(summary) {
  const m = /\bFree(?: space)?: (\S+)/.exec(arr(summary?.lines).map(str).join(' | '));
  return m && splitSize(m[1]) ? spaceSize(m[1]) : '';
}

// ---------------------------------------------------------------- installers
// Where the engine looks (INSTALLER_SCAN_PATHS in bin/installer.sh), under the
// short name it prints for each (get_source_display).
export const INSTALLER_PLACES = [
  { source: 'Downloads', name: 'Downloads', folder: '~/Downloads' },
  { source: 'Desktop', name: 'Desktop', folder: '~/Desktop' },
  { source: 'Documents', name: 'Documents', folder: '~/Documents' },
  { source: 'Homebrew', name: 'Homebrew downloads', folder: '~/Library/Caches/Homebrew' },
  { source: 'Mail', name: 'Mail downloads', folder: '~/Library/Containers/com.apple.mail/Data/Library/Mail Downloads' },
  { source: 'Telegram', name: 'Telegram downloads', folder: '~/Library/Application Support/Telegram Desktop' },
  { source: 'Public', name: 'Public', folder: '~/Public' },
  { source: 'Shared', name: 'Shared', folder: '/Users/Shared' },
  { source: 'Library', name: 'Library downloads', folder: '~/Library/Downloads' },
];
const INSTALLER_KINDS = {
  dmg: 'Disk image', iso: 'Disc image', pkg: 'Installer package', mpkg: 'Installer package', xip: 'Signed archive', zip: 'Archive with an installer',
};

export function installerViewModel(parsed, { sort = { key: 'size', dir: 'desc' } } = {}) {
  const p = parsed && typeof parsed === 'object' ? parsed : {};
  const rows = arr(p.rows).map((r, i) => {
    const name = str(r?.name) || '(unnamed)';
    const source = str(r?.source);
    return {
      id: `${i}:${name}`, name, bytes: num(r?.bytes),
      size: sizeBytes(r?.size) === null ? 'Not known' : spaceSize(r.size),
      place: INSTALLER_PLACES.find((x) => x.source === source)?.name || source,
      type: INSTALLER_KINDS[/\.([a-z]+)$/i.exec(name)?.[1].toLowerCase()] || '',
    };
  });
  const text = { name: 'name', place: 'place', type: 'type' }[sort.key];
  const way = sort.dir === 'asc' ? 1 : -1;
  rows.sort((x, y) => way * (text ? x[text].localeCompare(y[text]) : x.bytes - y.bytes) || x.name.localeCompare(y.name));
  const size = num(p.row_bytes) > 0 ? formatBytes(p.row_bytes) : '';
  return {
    empty: rows.length === 0,
    size,
    headline: rows.length ? `${size || plural(rows.length, 'file')} found`
      : p.none === true ? 'No installer files found' : 'The scan did not finish',
    line: rows.length ? `${plural(rows.length, 'installer file')}. In Terminal you choose which to delete for good.`
      : p.none === true ? 'Vole looked in the folders below.' : 'Scan again to get a list.',
    rows,
    notes: arr(p.other).map(str).filter(Boolean),
  };
}

// ---------------------------------------------------------------- apps
// sort: {key: 'name' | 'size', dir: 'asc' | 'desc'}. An app whose size the
// engine does not know comes last either way.
export function appsViewModel(apps, { query = '', sort = { key: 'size', dir: 'desc' }, home = '' } = {}) {
  const q = query.trim().toLowerCase();
  let rows = arr(apps).map((a, i) => {
    const path = str(a?.path);
    const cut = path.lastIndexOf('/');
    const sized = sizeBytes(a?.size) !== null;
    return {
      id: path || `app:${i}`,
      name: str(a?.name),
      byName: Boolean(a?.by_name),
      path,
      shownPath: tildePath(path, home),
      place: cut > 0 ? tildePath(path.slice(0, cut), home) : '',
      bundle: str(a?.bundle_id),
      homebrew: str(a?.source) === 'Homebrew',
      sized,
      size: sized ? spaceSize(a.size) : '',
      bytes: num(a?.size_bytes),
    };
  }).filter((r) => r.name);
  const names = new Map();
  for (const r of rows) names.set(r.name, (names.get(r.name) || 0) + 1);
  for (const r of rows) {
    // Two apps of one name are told apart by where they are.
    r.twin = names.get(r.name) > 1;
    if (r.twin) r.place = r.shownPath;
  }
  const all = rows.length;
  const totalBytes = rows.reduce((t, r) => t + r.bytes, 0);
  const unsized = rows.filter((r) => !r.sized).length;
  if (q) rows = rows.filter((r) => [r.name, r.bundle, r.path].some((t) => t.toLowerCase().includes(q)));
  const way = sort.dir === 'asc' ? 1 : -1;
  rows.sort(sort.key === 'name'
    ? (a, b) => way * a.name.localeCompare(b.name) || a.path.localeCompare(b.path)
    : (a, b) => Number(b.sized) - Number(a.sized) || way * (a.bytes - b.bytes) || a.name.localeCompare(b.name));
  return { rows, all, totalBytes, total: totalBytes > 0 ? formatBytes(totalBytes) : '', unsized };
}

// ---------------------------------------------------------------- analyze
// OrbStack's folders are the live view into its virtual machine. The engine
// does not measure them, because a look inside can start the machine or hang
// (defaultSkipDirs in cmd/analyze), so the page does not open them either.
const NOT_OPENED = new Set(['OrbStack', '.orbstack']);

const inside = (path, folder) => path === folder || path.startsWith(`${folder}/`);
const childOf = (path, folder) => inside(path, folder) && path !== folder && !path.slice(folder.length + 1).includes('/');

const locked = (text) => ({ text, locked: true });
const said = (text) => ({ text, locked: false });
const APPS_NEED = locked('Your apps need this');
const USE_CLEAN = locked('Use Clean for these');
const MACOS_NEEDS = locked('macOS needs this');
const HOMEBREW = locked('Homebrew needs this');
const DOCKER = locked('Docker manages this');
const ORBSTACK = locked('OrbStack manages this');

// Trees nobody should touch by hand; the engine's Analyze refuses them too
// (isProtectedAnalyzeDeletePath in cmd/analyze/delete.go). It also refuses
// Documents, Downloads and the like as a whole. They have no lock here on
// purpose: they are the person's own, and a page that locks them seems to say
// that nothing inside may go.
const SYSTEM_TREES = ['/System', '/bin', '/sbin', '/usr', '/private', '/dev', '/etc', '/var', '/cores',
  '/Library/Apple', '/Library/Extensions', '/Library/Keychains', '/Applications/Finder.app', '/Applications/Safari.app'];
// Folders to keep as they are, while what is inside may be the person's.
const KEEP = new Map([['/tmp', MACOS_NEEDS], ['/home', MACOS_NEEDS], ['/net', MACOS_NEEDS], ['/Network', MACOS_NEEDS],
  ['/opt', locked('Homebrew may need this')], ['/opt/homebrew', HOMEBREW],
  ['/Users', locked('Every home folder is in here')], ['/Users/Shared', locked('Shared by all accounts')],
  ['/Volumes', locked('Your other disks are in here')]]);
// What the engine's Clean goes through, by folder under the home folder.
const CLEAN_TREES = ['Library/Caches', 'Library/Logs', 'Library/Developer/Xcode/DerivedData', '.cache/uv', '.Trash'];

// What to know before removing something by hand: {text, locked}, or null
// when Vole has nothing to say. locked: leave it, or use the named page.
export function placeNote(path, home) {
  const p = str(path);
  if (!p.startsWith('/')) return null;
  // /usr/local is Homebrew's on older Macs, not part of macOS.
  if (!inside(p, '/usr/local') && SYSTEM_TREES.some((t) => inside(p, t))) return MACOS_NEEDS;
  if (KEEP.has(p)) return KEEP.get(p);
  if (home && p === home) return locked('Your home folder');
  if (home && childOf(p, '/Users')) return locked('Another account');
  if (home && inside(p, home)) {
    const under = (folder) => inside(p, `${home}/${folder}`);
    if (CLEAN_TREES.some(under)) return USE_CLEAN;
    if (under('Library/Containers/com.docker.docker')) return DOCKER;
    if (under('OrbStack') || under('.orbstack') || /^\/Library\/Group Containers\/[^/]*dev\.orbstack(\/|$)/i.test(p.slice(home.length))) return ORBSTACK;
    if (p === `${home}/Library` || childOf(p, `${home}/Library`)) return APPS_NEED;
    if (under('Library/Mobile Documents')) return said('In iCloud: deleting it here deletes it everywhere');
  }
  if (p === '/Library' || childOf(p, '/Library')) return APPS_NEED;
  if (p === '/Applications' || (p.endsWith('.app') && (childOf(p, '/Applications') || (home && childOf(p, `${home}/Applications`))))) return locked('Use Apps to uninstall');
  return null;
}

// The engine's names for places that often grow large (createInsightEntries
// in cmd/analyze/insights.go), in the page's words.
const INSIGHTS = {
  'iOS Backups': ['iPhone and iPad backups', 'Finder manages these'],
  'Old Downloads (90d+)': ['Old downloads', 'Not changed in 90 days'],
  'System Logs': ['App logs'],
  'Homebrew Cache': ['Homebrew cache'],
  'Xcode Simulators': ['Xcode simulators', 'Remove unused ones in Xcode'],
  'Xcode Archives': ['Xcode archives', 'Builds you kept'],
  'Spotify Cache': ['Spotify cache', 'Spotify can clear this'],
  'JetBrains Cache': ['JetBrains cache'],
  'Docker Data': ['Docker data'],
  'OrbStack Data': ['OrbStack data'],
  'pip Cache': ['pip cache'],
  'uv Cache': ['uv cache'],
  'Gradle Cache': ['Gradle cache', 'Downloaded again when needed'],
  'CocoaPods Cache': ['CocoaPods cache'],
};
const PLACES = {
  Home: 'Your files, without Library',
  'User Library': 'Files your apps keep',
  'System Library': 'Shared by all accounts',
};

function entryNote(e, home, overview) {
  if (e.status === 'unavailable') return NOT_OPENED.has(e.path.split('/').pop()) ? said('Not opened: that can start OrbStack') : { ...said('Could not be measured'), tone: 'warn' };
  const insight = e.insight && INSIGHTS[e.engineName]?.[1];
  if (insight) return said(insight);
  // The overview's rows say what a place is; the lock comes with its contents.
  if (overview && !e.insight && PLACES[e.engineName]) return said(PLACES[e.engineName]);
  return placeNote(e.path, home) || (e.cleanable ? said('Build tools usually make it again') : null);
}

export function analyzeViewModel(result, home = '') {
  const r = result && typeof result === 'object' ? result : {};
  const overview = Boolean(r.overview);
  const total = Math.max(0, num(r.total_size));
  const share = (size) => (total > 0 ? Math.min(100, (size / total) * 100) : 0);
  const entries = arr(r.entries).map((raw) => {
    const e = {
      engineName: str(raw?.name),
      name: str(raw?.name) || '(unnamed)',
      path: str(raw?.path),
      size: Math.max(0, num(raw?.size)),
      isDir: Boolean(raw?.is_dir),
      // A folder that could not be measured still opens: that says why.
      canOpen: Boolean(raw?.is_dir) && !NOT_OPENED.has(str(raw?.path).split('/').pop()),
      insight: Boolean(raw?.insight),
      cleanable: Boolean(raw?.cleanable),
      status: str(raw?.scan_status) || 'complete',
    };
    if (e.insight) e.name = INSIGHTS[e.engineName]?.[0] || e.name;
    e.share = share(e.size);
    e.note = entryNote(e, home, overview);
    return e;
  }).sort((a, b) => b.size - a.size);
  const places = entries.filter((e) => !e.insight);
  const files = arr(r.large_files).map((f) => ({ name: str(f?.name), path: str(f?.path), size: Math.max(0, num(f?.size)) }))
    .filter((f) => f.path && f.size > 0).sort((a, b) => b.size - a.size).slice(0, 20)
    .map((f) => ({ ...f, share: share(f.size), folder: folderWithin(f.path, str(r.path)) }));
  const omitted = { count: Math.max(0, num(r.omitted_count)), size: Math.max(0, num(r.omitted_size)) };
  return {
    overview,
    path: str(r.path),
    total,
    // The total is a lower limit as soon as one part of it is.
    partial: (str(r.scan_status) && str(r.scan_status) !== 'complete') || places.some((e) => e.status !== 'complete'),
    places,
    insights: entries.filter((e) => e.insight),
    files,
    omitted, // items the server left out of the list; the total counts them
    count: places.length + omitted.count,
  };
}

// The folder a file is in, seen from the folder on screen; '' for that itself.
function folderWithin(path, root) {
  const folder = path.slice(0, path.lastIndexOf('/'));
  const base = root === '/' ? '' : root;
  if (folder === base) return '';
  return folder.startsWith(`${base}/`) ? folder.slice(base.length + 1) : folder;
}

// "35%", "<1%"; '' for nothing.
export function shareText(percent) {
  const p = num(percent);
  return p <= 0 ? '' : p < 1 ? '<1%' : formatPercent(p);
}

// A Mac may store an accented letter as two characters, and the keyboard
// types one.
const fold = (text) => str(text).normalize('NFC').toLowerCase();
export const matches = (text, query) => fold(text).includes(fold(query).trim());

const byName = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
// One folder's items as the list shows them: matching, in order, and at most
// max of them; the rest is one row.
export function listItems(items, { query = '', sort = { key: 'size', dir: 'desc' }, max = Infinity } = {}) {
  const all = items.filter((e) => matches(e.name, query));
  const turn = sort.dir === 'asc' ? 1 : -1;
  all.sort((a, b) => turn * (sort.key === 'name' ? byName.compare(a.name, b.name) : a.size - b.size));
  const rest = all.slice(max);
  return { rows: all.slice(0, max), rest: { count: rest.length, size: rest.reduce((t, e) => t + e.size, 0) } };
}

// The folder meant by what was typed: "~/x" and "/x" as in Terminal, and "x"
// alone is a folder in the home folder.
export function typedFolder(text, home = '') {
  const typed = str(text).trim();
  if (typed.startsWith('/') || !home) return typed.replace(/(.)\/+$/, '$1');
  return `${home}/${typed.replace(/^~(?=\/|$)/, '')}`.replace(/\/{2,}/g, '/').replace(/(.)\/+$/, '$1');
}

// Breadcrumb for a folder: [{label, path}]. The home folder is one crumb.
export function crumbsFor(path, home) {
  const p = str(path);
  if (!p.startsWith('/')) return [];
  const out = [];
  let rest = p;
  let base = '';
  if (home && inside(p, home)) {
    out.push({ label: 'Home', path: home });
    rest = p.slice(home.length);
    base = home;
  }
  for (const part of rest.split('/').filter(Boolean)) {
    base = `${base}/${part}`;
    // Two folders are called Library.
    out.push({ label: base === '/Library' ? 'System Library' : part, path: base });
  }
  return out.length ? out : [{ label: 'Startup disk', path: '/' }];
}

// Squarified treemap (Bruls, Huizing, van Wijk). items: [{size, ...}],
// largest first. Returns [{x, y, w, h, item}] inside a w x h box. Items with
// no size are left out.
export function squarify(items, width, height) {
  const list = arr(items).filter((it) => num(it?.size) > 0);
  const total = list.reduce((t, it) => t + num(it.size), 0);
  const out = [];
  if (!(total > 0) || !(width > 0) || !(height > 0)) return out;
  const scale = (width * height) / total;
  let x = 0, y = 0, w = width, h = height;
  let row = [];
  let rowArea = 0;
  const worst = (areas, sum, side) => {
    const max = Math.max(...areas), min = Math.min(...areas);
    return Math.max((side * side * max) / (sum * sum), (sum * sum) / (side * side * min));
  };
  const flush = () => {
    if (!row.length) return;
    const side = Math.min(w, h);
    const thick = rowArea / side;
    let offset = 0;
    for (const { item, area } of row) {
      const len = area / thick;
      if (w >= h) out.push({ x, y: y + offset, w: thick, h: len, item });
      else out.push({ x: x + offset, y, w: len, h: thick, item });
      offset += len;
    }
    if (w >= h) { x += thick; w -= thick; } else { y += thick; h -= thick; }
    row = [];
    rowArea = 0;
  };
  for (const item of list) {
    const area = num(item.size) * scale;
    const side = Math.min(w, h);
    const areas = row.map((r) => r.area);
    if (row.length && worst([...areas, area], rowArea + area, side) > worst(areas, rowArea, side)) flush();
    row.push({ item, area });
    rowArea += area;
  }
  flush();
  return out;
}

// ---------------------------------------------------------------- status
// Where Vole starts to warn: the engine's own limits (cmd/status,
// metrics_health.go), so the page and `vole status` agree.
const LIMITS = { diskPercent: 90, diskFree: 30e9, memory: 88, cpu: 85, temp: 85, batteryCapacity: 60 };
const SERVICE = ['check battery', 'permanent battery failure', 'service recommended', 'service battery', 'replace soon', 'replace now'];
export const MEMORY_MARK = LIMITS.memory;

// How full a disk is, in percent, when the engine calls it low: 90% used and
// less than 30 GB free. On a large disk the second one decides.
export function diskMark(total) {
  return Math.max(LIMITS.diskPercent, total > 0 ? 100 * (1 - LIMITS.diskFree / total) : 0);
}

// The engine knows disks by where they are mounted.
function diskName(mount) {
  if (mount === '/') return 'Startup disk';
  return /^\/Volumes\/([^/]+)$/.exec(mount)?.[1] || mount;
}

// The one figure of a graphics chip. The engine reads the usage only as root
// and says -1 otherwise.
export function gpuFigure(g) {
  if (g.usage > 0) return `${formatPercent(g.usage)} in use`;
  if (g.cores > 0) return plural(g.cores, 'core');
  return g.note;
}

export function statusViewModel(snap) {
  const obj = (v) => (v && typeof v === 'object' ? v : {});
  const s = obj(snap);
  const hw = obj(s.hardware), cpu = obj(s.cpu), mem = obj(s.memory), th = obj(s.thermal), io = obj(s.disk_io), proxy = obj(s.proxy), hist = obj(s.network_history);
  const network = arr(s.network).map((n) => ({ name: str(n?.name), rx: num(n?.rx_rate_mbs), tx: num(n?.tx_rate_mbs), ip: str(n?.ip) })).filter((n) => n.name);
  // The history is the total of all connections, so its last value is too.
  const rx = arr(hist.rx_history).map(num), tx = arr(hist.tx_history).map(num);
  const disks = arr(s.disks).map((d) => {
    const mount = str(d?.mount), used = num(d?.used), total = num(d?.total), purgeable = num(d?.purgeable);
    const percent = clamp(d?.used_percent ?? (100 * used) / total, 0, 100);
    const startup = mount === '/';
    return {
      mount, name: diskName(mount), startup, used, total, percent, purgeable, external: Boolean(d?.external),
      // `used` leaves out what macOS can purge; like the engine, count only
      // what is free right now.
      free: Math.max(0, total - used - purgeable),
      // The engine looks at the startup disk only: a full backup drive is
      // what it is for.
      low: startup && total > 0 && percent >= LIMITS.diskPercent && total - used < LIMITS.diskFree,
      failing: /^fail/i.test(str(d?.smart_status)), verified: /^verified$/i.test(str(d?.smart_status)),
    };
  }).filter((d) => d.mount && d.total > 0).sort((a, b) => Number(b.startup) - Number(a.startup));
  return {
    at: Date.parse(str(s.collected_at)) || 0,
    model: str(hw.model), chip: str(hw.cpu_model), system: str(hw.os_version),
    uptime: num(s.uptime_seconds),
    procs: num(s.procs),
    cpu: {
      known: Number.isFinite(cpu.usage),
      usage: clamp(cpu.usage, 0, 100),
      cores: cpu.per_core_estimated ? [] : arr(cpu.per_core).map((v) => clamp(v, 0, 100)),
      load: [num(cpu.load1), num(cpu.load5), num(cpu.load15)],
      coreCount: num(cpu.core_count) || num(cpu.logical_cpu),
      pCores: num(cpu.p_core_count),
      eCores: num(cpu.e_core_count),
    },
    gpu: arr(s.gpu).map((g) => ({ name: str(g?.name), usage: num(g?.usage), cores: num(g?.core_count), note: str(g?.note) })).filter((g) => g.name),
    memory: {
      used: num(mem.used), total: num(mem.total), available: num(mem.available) || Math.max(0, num(mem.total) - num(mem.used)),
      percent: clamp(mem.used_percent, 0, 100),
      swapUsed: num(mem.swap_used), swapTotal: num(mem.swap_total),
      cached: num(mem.cached), pressure: str(mem.pressure),
    },
    disks,
    trash: num(s.trash_size),
    trashApprox: Boolean(s.trash_approx),
    diskIO: { read: num(io.read_rate), write: num(io.write_rate) },
    network,
    down: { now: rx.at(-1) ?? num(network[0]?.rx), recent: rx.slice(-RECENT) },
    up: { now: tx.at(-1) ?? num(network[0]?.tx), recent: tx.slice(-RECENT) },
    proxy: proxy.enabled ? [str(proxy.type), str(proxy.host)].filter(Boolean).join(' ') || 'On' : '',
    batteries: arr(s.batteries).map((b) => {
      const health = str(b?.health), capacity = num(b?.capacity);
      return {
        name: str(b?.name), // only a source that is not the built-in battery, such as a UPS
        percent: clamp(b?.percent, 0, 100), state: batteryState(str(b?.status), str(b?.time_left)),
        health, cycles: num(b?.cycle_count), capacity,
        service: SERVICE.includes(health.trim().toLowerCase()) || (capacity > 0 && capacity < LIMITS.batteryCapacity),
      };
    }),
    thermal: {
      cpu: num(th.cpu_temp), gpu: num(th.gpu_temp), battery: num(th.battery_temp),
      fanSpeed: num(th.fan_speed), fanCount: num(th.fan_count),
      systemPower: num(th.system_power), adapterPower: num(th.adapter_power),
    },
    sensors: arr(s.sensors).map((x) => ({ label: str(x?.label), value: num(x?.value), unit: str(x?.unit) })).filter((x) => x.label),
    bluetooth: arr(s.bluetooth).map((b) => ({ name: str(b?.name), connected: Boolean(b?.connected), battery: str(b?.battery) })).filter((b) => b.name),
    processes: arr(s.top_processes).map((p) => ({ name: str(p?.name), pid: num(p?.pid), command: str(p?.command), cpu: num(p?.cpu), memory: num(p?.memory), memoryBytes: num(p?.memory_bytes) })).filter((p) => p.name),
    processesStale: s.process_stale === true,
    alerts: arr(s.process_alerts).map((a) => ({ name: str(a?.name), window: str(a?.window) })).filter((a) => a.name),
    zombies: num(s.zombie_count),
  };
}

// pmset's words ("discharging", "AC attached") and its h:mm.
function batteryState(status, left) {
  const [, hours, minutes] = /^(\d+):(\d\d)$/.exec(left) || [];
  const time = [Number(hours) > 0 && `${Number(hours)}\u00A0h`, Number(minutes) > 0 && `${Number(minutes)}\u00A0min`].filter(Boolean).join('\u00A0');
  switch (status.toLowerCase()) {
    case 'discharging': return time ? `On battery, ${time} left` : 'On battery';
    case 'charging': return time ? `Charging, full in ${time}` : 'Charging';
    case 'finishing charge': return 'Almost charged';
    case 'charged': return 'Charged, on mains power';
    case 'ac attached': return 'On mains power, not charging';
    default: return '';
  }
}

export function uptimeText(seconds) {
  const s = num(seconds);
  if (s <= 0) return '';
  if (s < 3600) return `on for ${plural(Math.max(1, Math.floor(s / 60)), 'minute')}`;
  if (s < 86400) return `on for ${plural(Math.floor(s / 3600), 'hour')}`;
  return `on for ${plural(Math.floor(s / 86400), 'day')}`;
}

// The last two minutes. The engine keeps them for the network; for the
// processor and the temperature the page keeps them here.
export const RECENT = 60; // points, one every STEP
const STEP = 2000;
const GAP = 10000; // without readings for this long, the line starts again

// Adds a reading to the list and returns the list.
export function remember(trail, vm) {
  const last = trail.at(-1);
  if (last?.t === vm.at) return trail;
  const kept = last && vm.at > last.t && vm.at - last.t <= GAP ? trail.filter((p) => vm.at - p.t <= RECENT * STEP) : [];
  return [...kept, { t: vm.at, cpu: vm.cpu.usage, temp: vm.thermal.cpu }];
}

// One value per step up to the newest one: a reading that came late or was
// missed must not stretch or shorten the line.
export function recent(trail, key) {
  const out = [];
  const end = trail.at(-1)?.t;
  for (let k = 0, i = trail.length - 1; k < RECENT; k++) {
    const t = end - k * STEP;
    while (i >= 0 && trail[i].t > t + STEP / 2) i -= 1;
    if (i < 0) break;
    out.unshift(trail[i][key]);
  }
  return out;
}

// The average of the last 20 seconds; 0 until there are ten of them. One busy
// moment is no problem, and the headline must not come and go with it.
function lasting(trail, key) {
  const end = trail.at(-1)?.t;
  const some = trail.filter((p) => end - p.t <= 20000);
  if (!some.length || end - some[0].t < 10000) return 0;
  return some.reduce((sum, p) => sum + p[key], 0) / some.length;
}

// What needs attention, the worst first: {id, title, text, tone, fix, stays}.
// fix: the page that can help. stays: true after the page is left, too.
export function statusProblems(vm, trail = []) {
  const out = [];
  for (const d of vm.disks) {
    if (d.failing) out.push({ id: `disk:${d.mount}`, title: `${d.name} may fail soon`, text: 'Its built-in check reports a fault. Copy your files to another disk now.', tone: 'failed', stays: true });
  }
  const low = vm.disks.find((d) => d.low);
  if (low) out.push({ id: 'storage', title: 'Storage is low', text: `${formatBytes(low.free)} is free on the startup disk. Cleaning may free some space.`, tone: 'warn', fix: 'clean', stays: true });
  const m = vm.memory;
  if (m.pressure === 'warn' || m.pressure === 'critical' || m.percent > LIMITS.memory) {
    out.push({ id: 'memory', title: 'Memory is low', text: `${formatMemory(m.available)} of ${formatMemory(m.total)} is available. Quitting apps you do not need gives some back.`, tone: 'warn' });
  }
  const busy = lasting(trail, 'cpu');
  if (vm.alerts.length) {
    const names = vm.alerts.map((a) => a.name);
    const one = names.length === 1;
    const time = goDuration(vm.alerts[0].window);
    out.push({
      id: 'cpu', tone: 'warn',
      title: one ? `${names[0]} is keeping the processor busy` : `${names.length} processes are keeping the processor busy`,
      text: `${one ? 'It has' : `${names.slice(0, -1).join(', ')} and ${names.at(-1)} have each`} used a whole core or more${time ? ` for ${time}` : ''}. ${one ? 'If it is an app you are not waiting for, quit it.' : 'Quit those you are not waiting for.'}`,
    });
  } else if (busy > LIMITS.cpu) {
    const top = vm.processesStale ? null : vm.processes.reduce((a, b) => (b.cpu > (a?.cpu ?? 50) ? b : a), null);
    out.push({ id: 'cpu', title: 'The processor is busy', text: `${formatPercent(busy)} of it is in use.${top ? ` ${top.name} uses the most.` : ''} Other apps may respond slowly.`, tone: 'warn' });
  }
  const heat = lasting(trail, 'temp');
  if (heat > LIMITS.temp) out.push({ id: 'temp', title: 'The processor is hot', text: `It is at about ${formatTemp(heat)}. Quit heavy apps and keep the air vents clear.`, tone: 'warn' });
  vm.batteries.forEach((b, i) => {
    if (!b.service) return;
    const says = SERVICE.includes(b.health.trim().toLowerCase()) ? `macOS reports \u201C${b.health}\u201D.` : '';
    const holds = b.capacity > 0 ? `It holds ${formatPercent(b.capacity)} of its original charge.` : '';
    out.push({ id: `battery:${i}`, title: `${b.name || 'The battery'} needs service`, text: [says, holds].filter(Boolean).join(' '), tone: 'warn', stays: true });
  });
  return out;
}

// The problem that stays marked in the sidebar after a reading; `before` is
// the one marked so far. The engine's first reading after a start has no
// battery and no result of a disk's own check, and not seen is not repaired.
export function lastingProblem(vm, before = null) {
  const now = statusProblems(vm).find((p) => p.stays) ?? null;
  if (!before) return now;
  const disk = vm.disks.find((d) => `disk:${d.mount}` === before.id);
  if (disk) return disk.failing || disk.verified ? now : before;
  const unseen = before.id === 'storage' ? !vm.disks.some((d) => d.startup) : before.id.startsWith('battery:') && !vm.batteries.length;
  return now ?? (unseen ? before : null);
}

// The rows about heat and power: {id, name, now, detail, facts}. The engine
// gives what macOS tells without a password, on most Macs only the battery's
// temperature and the speed of the fans, so the first temperature it has leads.
export function heatRows(vm) {
  const { thermal: t, sensors } = vm;
  const celsius = (s) => /^°?C$/.test(s.unit);
  const temps = [['Processor', t.cpu], ['Graphics', t.gpu], ['Battery', t.battery], ...sensors.filter(celsius).map((s) => [s.label, s.value])]
    .filter(([, v]) => v > 0).map(([label, v]) => [label, formatTemp(v)]);
  // A speed counts without a number of fans; 0 only says "off" with one.
  const speed = t.fanSpeed > 0 ? `${formatCount(t.fanSpeed)}\u00A0rpm` : '';
  const off = !speed && t.fanCount > 0;
  const out = [];
  if (temps.length) {
    const facts = [...temps, ...sensors.filter((s) => !celsius(s)).map((s) => [s.label, `${s.value}\u00A0${s.unit}`])];
    out.push({
      id: 'temp', name: 'Temperature', now: temps[0][1],
      detail: `${temps[0][0]}${speed ? `, fans at ${speed}` : off ? ', fans are off' : ''}`,
      facts: facts.length > 1 ? facts : [], // one alone is in the row already
    });
  } else if (speed || off) {
    out.push({ id: 'fans', name: 'Fans', now: speed || 'Off', detail: '', facts: [] });
  }
  // With a built-in battery this figure is among the battery's details.
  if (t.systemPower > 0 && !vm.batteries.some((b) => !b.name)) {
    out.push({ id: 'power', name: 'Power', now: `${t.systemPower.toFixed(1)}\u00A0W`, detail: 'Used by the whole Mac', facts: [] });
  }
  return out;
}

// Go's "5m0s" in words.
function goDuration(text) {
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)(?:\.\d+)?s)?$/.exec(text) || [];
  return [[m[1], 'hour'], [m[2], 'minute'], [m[3], 'second']].filter(([n]) => Number(n) > 0).map(([n, unit]) => plural(n, unit)).join(' ');
}

const COUNT_WORDS = ['', '', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'];
// The page's answer. One problem is the headline itself; several are counted
// here and explained in notices.
export function statusHead(vm, problems) {
  if (problems.length === 1) return { headline: problems[0].title, line: problems[0].text, tone: problems[0].tone };
  if (problems.length) return { headline: `${COUNT_WORDS[problems.length] || problems.length} things need attention`, line: 'Everything else is working normally.' };
  // Only what was really looked at.
  const seen = [vm.disks.some((d) => d.startup) && 'storage', vm.memory.total > 0 && 'memory', vm.cpu.known && 'processor', vm.thermal.cpu > 0 && 'temperature', vm.batteries.length > 0 && 'battery'].filter(Boolean);
  if (!seen.length) return { headline: 'Nothing could be read', line: 'macOS gave no readings for this Mac. Vole keeps trying.', tone: 'warn' };
  const words = seen.length > 1 ? `${seen.slice(0, -1).join(', ')} and ${seen.at(-1)}` : seen[0];
  return { headline: 'No problems found', line: `${words[0].toUpperCase()}${words.slice(1)} ${seen.length > 1 ? 'are' : 'is'} within normal limits.` };
}

// ---------------------------------------------------------------- history
const COMMAND_WORD = {
  clean: 'Clean', uninstall: 'Uninstall', optimize: 'Optimize', purge: 'Build output',
  installer: 'Installers', analyze: 'Analyze', slim: 'Slim', touchid: 'Touch ID for sudo', remove: 'Remove Vole',
};
// These log what they did without marking a start or an end.
const NO_MARKERS = new Set(['touchid', 'remove']);

// Every status mole_delete writes to the deletions log (lib/core/file_ops.sh)
// except "ok". Only the ones in LEFT are the engine's own decision; anything
// else, also a status this page does not know, is a failure.
const LEFT = {
  rejected: 'Vole protects this place',
  'privacy-denied': 'macOS denied access',
  'mutable-parent': 'not safe to remove as administrator',
  'identity-changed': 'it changed after it was listed',
  'ownership-unverified': 'it changed or could not be checked',
  'app-reappeared': 'the app is installed again',
};
const STOPPED = { 'timed-out': 'Stopped, it took too long', interrupted: 'Stopped before it was finished' };

function deletionResult(status, mode) {
  if (['ok', 'removed', 'trashed'].includes(status)) return { state: 'done', word: mode === 'trash' ? 'Moved to Trash' : 'Removed' };
  if (LEFT[status]) return { state: 'skipped', word: `Left in place: ${LEFT[status]}` };
  if (STOPPED[status]) return { state: 'failed', word: `${STOPPED[status]}${mode === 'permanent' ? '. Part of it may be gone' : ''}` };
  return { state: 'failed', word: mode === 'trash' ? 'Could not be moved to the Trash' : 'Could not be removed' };
}

const FAIL_WORD = {
  error: '', 'sudo error': '', 'task outcome': '', 'trash-failed': '', 'symlink removal failed': '',
  protected: 'Vole protects this place',
  'permission denied': 'no permission', 'auth required': 'no administrator access', 'auth failed': 'no administrator access',
  'sip/mdm protected': 'macOS protects it', 'readonly filesystem': 'the disk is read-only',
  'removal timed out': 'it took too long, part of it may be gone',
};

const withReason = (word, why) => (why ? `${word}: ${why}` : word);

// One row of the operations log: what it is called and what became of it.
function operationResult(command, action, path, detail) {
  if (action === 'TASK_FAILED') {
    if (path === 'interrupted' || path === 'session') return { name: 'The run itself', state: 'failed', word: path === 'session' ? 'Ended with an error' : 'Was interrupted' };
    return { name: taskById(path)?.title ?? path, state: 'failed', word: 'Task failed' };
  }
  if (action === 'REBUILT') {
    const word = { 'touchid enabled': 'Turned on', 'touchid disabled': 'Turned off' }[detail] ?? 'Changed';
    return { name: taskById(path)?.title ?? path, state: 'done', word: taskById(path) ? 'Done' : word };
  }
  if (action === 'FAILED') {
    const trash = command === 'analyze'; // it only ever moves to the Trash, so nothing is half gone
    const why = trash && detail === 'removal timed out' ? 'it took too long' : FAIL_WORD[detail] ?? detail;
    return { name: path, state: 'failed', word: withReason(deletionResult('error', trash ? 'trash' : 'permanent').word, why), why };
  }
  // "15.2MB", "12 files, 3.4MB", "owner command: 411.6MB"
  const bytes = sizeBytes(detail.split(/, |: /).at(-1));
  if (action === 'TRASHED') return { name: path, state: 'done', word: 'Moved to Trash', bytes };
  const word = detail.startsWith('owner command') ? 'Cleaned by its own tool'
    : detail === 'dock entry' ? 'Removed from the Dock' : detail === 'login item' ? 'Login item removed' : 'Removed';
  return { name: path, state: 'done', word, bytes };
}

const STATE_ORDER = { failed: 0, skipped: 1, done: 2 };
const TOGETHER_MS = 10_000; // the two logs write the same removal moments apart
const TRAILING_MS = 5_000; // a background step may log after the end marker

// The deletions log knows the exact size and why something stayed; the
// operations log knows the run, and is alone in naming what Clean removed.
function historyItems(d) {
  const real = (x) => !/-dry-run$/.test(str(x?.command)) && str(x?.status) !== 'dry-run' && str(x?.path);
  const items = arr(d.operations).filter(real).map((o) => ({
    ...operationResult(str(o.command), str(o.action), str(o.path), str(o.detail)),
    path: str(o.path), command: str(o.command), run: str(o.run_id), at: parseEngineTime(o.timestamp)?.getTime() ?? 0, counted: true,
  }));
  const byPath = new Map();
  for (const it of items) byPath.set(it.path, [...(byPath.get(it.path) ?? []), it]);
  for (const x of arr(d.deletions).filter(real)) {
    const at = parseEngineTime(x.timestamp)?.getTime() ?? 0;
    const result = deletionResult(str(x.status), str(x.mode));
    if (result.state === 'done' && Number.isFinite(x.size_kb)) result.bytes = x.size_kb * 1024;
    const same = (byPath.get(str(x.path)) ?? []).find((it) => !it.matched && Math.abs(it.at - at) <= TOGETHER_MS && (it.state === 'done') === (result.state === 'done'));
    // "error" and "trash-failed" give no reason; the other log may have one.
    if (same && ['error', 'trash-failed'].includes(str(x.status))) result.word = withReason(result.word, same.why);
    if (same) Object.assign(same, result, { matched: true });
    else items.push({ ...result, name: str(x.path), path: str(x.path), command: '', run: '', at });
  }
  return items.sort((a, b) => b.at - a.at);
}

// "38 items removed, 3 left alone": the first part names what is counted.
function countText(parts) {
  return parts.filter(([n]) => n > 0).map(([n, noun, what], i) => `${i && noun === 'item' ? formatCount(n) : plural(n, noun)} ${what}`).join(', ');
}

function dayLabel(at, now) {
  const d = new Date(at);
  const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / 86_400_000);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: d.getFullYear() === new Date(now).getFullYear() ? undefined : 'numeric' });
}

// Runs by day, newest first, each with the items the logs name.
export function historyViewModel(data, { now = Date.now() } = {}) {
  const d = data && typeof data === 'object' ? data : {};
  const ids = new Set();
  // The engine leaves previews out (--no-previews); they changed nothing.
  const runs = arr(d.sessions).filter((s) => s && typeof s === 'object' && !/-dry-run$/.test(str(s.command))).map((s, i) => {
    const a = s.actions && typeof s.actions === 'object' ? s.actions : {};
    const command = str(s.command);
    const ended = Boolean(str(s.ended_at)) || NO_MARKERS.has(command);
    const changed = num(a.removed) + num(a.trashed) + num(a.rebuilt);
    const tasks = command === 'optimize' ? num(a.rebuilt) : 0;
    const failed = num(a.failed) + num(s.failed_tasks);
    const counts = countText([
      [num(a.removed), 'item', 'removed'], [num(a.trashed), 'item', 'moved to Trash'],
      [num(a.rebuilt), command === 'optimize' ? 'task' : 'item', command === 'optimize' ? 'done' : 'changed'],
      [num(a.other), 'item', 'noted'], [num(a.skipped), 'item', 'left alone'],
      [num(a.failed), 'item', 'failed'], [num(s.failed_tasks), 'task', 'failed'],
    ]);
    const bytes = sizeBytes(s.size) || 0;
    // The same after a refresh, when newer runs stand above it.
    let id = `run-${command}-${str(s.run_id) || str(s.started_at)}`;
    if (ids.has(id)) id += `-${i}`;
    ids.add(id);
    return {
      id,
      run: str(s.run_id), command, title: COMMAND_WORD[command] || command || 'Run',
      at: parseEngineTime(s.started_at)?.getTime() ?? 0, end: parseEngineTime(s.ended_at)?.getTime() ?? Infinity,
      started: str(s.started_at), ended, failed, changed, tasks,
      state: failed ? (changed ? 'warn' : 'failed') : !ended ? 'warn' : changed ? 'done' : 'skipped',
      detail: [counts || (ended ? 'Nothing was changed' : ''), ended ? '' : 'No end recorded: stopped early or still running',
        str(s.attribution) === 'ambiguous' ? 'May include items of another run at the same time' : ''].filter(Boolean).join('. '),
      size: bytes > 0 && changed > 0 ? formatBytes(bytes) : '',
      verb: num(a.removed) && num(a.trashed) ? 'removed or moved to Trash' : num(a.trashed) ? 'moved to Trash' : num(a.rebuilt) && !num(a.removed) ? 'changed' : 'removed',
      items: [],
      total: num(a.removed) + num(a.trashed) + num(a.rebuilt) + failed,
    };
  }).sort((x, y) => y.at - x.at);

  // How long a run may claim a removal that names no command. Without an end
  // that is until the next run or for a day, or it would collect all later ones.
  let next = Infinity;
  for (const r of runs) {
    if (NO_MARKERS.has(r.command)) { r.claims = -Infinity; continue; }
    r.claims = r.end === Infinity ? Math.min(next, r.at + 86_400_000) : r.end + TRAILING_MS;
    next = r.at;
  }

  const byRun = new Map(runs.filter((r) => r.run).map((r) => [`${r.command} ${r.run}`, r]));
  const loose = new Map();
  for (const it of historyItems(d)) {
    // An old log has no run ids; the time and the command decide then.
    const home = it.run ? byRun.get(`${it.command} ${it.run}`)
      : runs.find((r) => (it.command ? it.command === r.command && it.at <= r.end + TRAILING_MS : it.at <= r.claims) && r.at <= it.at + 1000);
    if (home) { home.items.push(it); continue; }
    // A run too old for the list: its rows are not worth a line of their own.
    if (it.run) continue;
    const key = new Date(it.at).toDateString();
    if (!loose.has(key)) loose.set(key, { id: `loose-${key}`, title: 'Other removals', at: it.at, state: 'none', detail: 'Not part of a listed run', size: '', items: [], total: 0 });
    loose.get(key).items.push(it);
  }
  for (const r of runs) {
    r.more = Math.max(0, r.total - r.items.filter((it) => it.counted).length);
    r.items.sort((x, y) => STATE_ORDER[x.state] - STATE_ORDER[y.state] || (y.bytes || 0) - (x.bytes || 0) || y.at - x.at);
    const apps = new Set(r.items.filter((it) => it.state === 'done' && /\.app$/.test(it.path)).map((it) => it.path.split('/').pop().slice(0, -4)));
    if (r.command === 'uninstall' && apps.size === 1) r.title = `Uninstall ${[...apps][0]}`;
  }
  const days = [];
  for (const r of [...runs, ...loose.values()].sort((x, y) => y.at - x.at)) {
    const label = r.at ? dayLabel(r.at, now) : 'Date not known';
    if (days.at(-1)?.label !== label) days.push({ label, runs: [] });
    days.at(-1).runs.push(r);
  }

  const last = runs[0];
  const logs = d.logs && typeof d.logs === 'object' ? d.logs : {};
  return {
    days, count: runs.length, limited: num(d.limit) > 0 && runs.length >= num(d.limit),
    ...lastRunWords(last),
    last,
    logs: [str(logs.operations), str(logs.deletions)].filter(Boolean),
  };
}

// What the page says first: what the newest run did.
function lastRunWords(run) {
  if (!run) return { headline: '', tone: '' };
  let headline = 'Nothing was changed in the last run';
  if (!run.ended) headline = 'The last run did not record its end';
  else if (run.size) headline = `${run.size} ${run.verb} in the last run`;
  else if (run.failed && !run.changed) headline = 'The last run failed';
  // Optimize also logs each file a task removed: those are not tasks.
  else if (run.changed) headline = `${run.tasks ? `${plural(run.tasks, 'task')} done` : `${plural(run.changed, 'item')} ${run.verb}`} in the last run`;
  return { headline, tone: !run.ended || (run.failed && !run.changed) ? 'warn' : '' };
}
