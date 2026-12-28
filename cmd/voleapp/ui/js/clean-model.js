// What the Clean page says and offers, worked out from the engine's dry run.
// Pure functions with no DOM, tested with `node --test`. A missing or odd
// field becomes an empty value, never an exception.
//
// The engine can leave out whole sections only, so an area has one tick. An
// area starts ticked only if everything in it is made again by itself; one
// thing that is not (`hold`) unticks it and gives the reason.
import { formatBytes, formatCount, formatWhen, plural, sentence, sizeBytes, spaceSize } from './format.js';
import { statusViewModel } from './model.js';

const arr = (v) => (Array.isArray(v) ? v : []);
const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

export const SYSTEM = 'System';

// The engine's sections (CLEAN_SECTION_NAMES in bin/clean.sh), in its order.
// The command and the engine's reports use these names; name: what the page
// says instead. holds: before a scan; gone: what removing the area means; hold: never
// ticked by itself; final, later: as in RULES below; lists: the engine only
// reports here and removes nothing.
export const CLEAN_AREAS = {
  'User essentials': { name: 'User caches', holds: 'Caches and logs of your apps, and the Trash', gone: 'Apps make these again. Some start slower the first time.' },
  'App caches': { holds: 'Previews, icons and other files that macOS and its apps make again', gone: 'macOS and its apps make these again.' },
  Browsers: { holds: 'Copies of web pages and images. Sign-ins and history stay.', gone: 'Pages load slower the first time. Sign-ins and history stay.' },
  'Cloud & Office': { holds: 'Temporary files of Microsoft Office, Dropbox, OneDrive and others', gone: 'The apps make these again. Your documents stay.' },
  'Developer tools': { holds: 'Downloads and results that build tools make again', gone: 'Packages download again, and the next builds take longer.' },
  'Apps & utilities': { holds: 'Temporary files of chat, mail, media and design apps', gone: 'The apps make these again when you use them.' },
  Virtualization: { holds: 'Downloads and temporary files of virtual machine apps', gone: 'Downloaded again when a virtual machine needs them.' },
  'Application Support': { holds: 'Logs and caches that apps keep next to their settings', gone: 'Apps make these again. Their settings stay.' },
  'App leftovers': { holds: 'Files of apps you have removed. Never selected for you.', gone: 'Settings and files of removed apps, gone for good.', hold: true, final: 'settings and files of removed apps' },
  'Apple Silicon updates': { holds: 'Old downloads for running Intel apps', gone: 'macOS downloads these again if it needs them.' },
  'Device backups & firmware': { holds: 'System files downloaded for an iPhone or iPad. Backups stay.', gone: 'Downloads again, slowly, when you restore a device.', hold: true, later: 'device system files' },
  'Time Machine': { holds: 'Backups that never finished. Finished backups stay.', gone: 'Backups that never finished. Finished backups stay.', hold: true, final: 'unfinished backups' },
  'Large files': { holds: 'Listed for you to look at, never removed', lists: true },
  'Project artifacts': { name: 'Build output', holds: 'Counted only. You remove them on the Build output page.', lists: true },
  [SYSTEM]: { holds: 'Not scanned. You can include it later; Terminal then asks for your password.', gone: 'Old logs, reports and caches of macOS.', hold: true },
};

// What the page calls an area of the engine.
export function areaName(section) {
  return (Object.hasOwn(CLEAN_AREAS, section) && CLEAN_AREAS[section].name) || section;
}
// A sentence of the server that quotes one: “User essentials” took too long.
export function withAreaNames(text) {
  return str(text).replace(/“([^”]+)”/g, (_, name) => `“${areaName(name)}”`);
}

// "a", "a and b", "a, b and c"
function listed(words) {
  return words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : words[0] ?? '';
}

// What removing one thing means, by the name the engine gives it. The first
// match counts; a name nothing matches gets no sentence, not a guess.
// hold: goes for good, so the area is not ticked by itself; slow: comes back,
// but not quickly, with the same result; final and later: how the last
// question names what goes for good and what is slow to get back. The tests
// check that the names in here are ones the engine prints.
export const RULES = [
  [/^Trash$/, {
    what: 'Files you deleted. They cannot be restored after this.',
    hold: (n) => `the Trash${n ? ` with ${plural(n, 'item')}` : ''}`,
  }],
  [/^Recent items/, {
    what: 'Lists of recently opened files and servers start empty',
    hold: () => 'the lists of recent items',
    final: 'the lists of recent items',
  }],
  // A row for every file, so no row knows how many there are.
  [/\bincomplete downloads$/, {
    what: 'Has to be downloaded again from the beginning',
    hold: () => 'unfinished downloads',
    final: 'unfinished downloads',
  }],
  [/^Instruments unsaved traces$/, {
    what: 'Recordings that were closed without saving',
    hold: () => 'unsaved Instruments recordings',
    final: 'unsaved Instruments recordings',
  }],
  [/^(Tart caches|Lima download cache)$/, {
    what: 'Images download again when they are needed',
    slow: 'Virtual machine images can take long.',
    later: 'virtual machine images',
  }],
  [/^Mail attachments/, { what: 'Copies of old attachments. Your messages keep the originals.' }],
  [/^User app cache$/, { what: 'Apps make these again when you open them' }],
  [/^Sandboxed app caches|^Application Support logs/, { what: 'Apps make these again. Their settings stay.' }],
  [/^Saved application states$/, { what: 'Apps open without the windows of last time' }],
  [/old versions?\b|^Obsolete |stale update|old releases/i, { what: 'The version in use stays' }],
  [/^Data of removed apps$/, { what: 'Settings and files of apps that are no longer installed' }],
  [/^Orphaned app container stubs$/, { what: 'Empty folders that removed apps left behind' }],
  [/^Orphaned services$/, { what: 'Background programs of apps that are no longer installed' }],
  [/firmware$/, { what: 'System files for restoring an iPhone or iPad' }],
  [/^Incomplete (APFS )?backup/, { what: 'A backup that never finished' }],
  [/^(npm|pnpm|tnpm|Yarn|Corepack|Bun)\b/, { what: 'Packages download again when a project needs them' }],
  [/^(pip|uv|Poetry|conda|pyenv|Ruby|gem|PHP Composer|CocoaPods|Dart Pub|Rust|Rustup|Swift package|Go module|CPAN|Opam|Maven|Gradle)\b/i, { what: 'Downloaded again when a project needs them' }],
  [/^Go build cache$|^(Webpack|Parcel|Turbo|Vite|Bazel|Zig)\b/, { what: 'The next build takes longer' }],
  [/^(ESLint|Prettier|Ruff|MyPy|Pytest|SonarQube)\b/, { what: 'The next check takes longer' }],
  [/^(Python bytecode|Flutter|Next\.js|Project)\b.*cache/, { what: 'Made again the next time the project runs' }],
  [/^Homebrew/, { what: 'Old versions and downloads. Installed software stays.' }],
  [/^Docker/, { what: 'Unused image layers. The next image build takes longer.' }],
  [/DerivedData|Xcode.*build products/, { what: 'Xcode builds these projects from the start next time' }],
  [/unavailable simulators$/, {
    what: 'Simulators without a system version. They cannot start.',
    hold: () => 'unusable simulators',
    final: 'unusable simulators',
  }],
  [/^Leaked automation browsers$/, { what: 'Browsers a test tool left running are closed' }],
  [/Service Worker$/, { what: 'Pages keep working, and store these files again' }],
  [/crash reports$/i, { what: 'Reports of past crashes' }],
  [/\blogs?$/i, { what: 'Records for finding faults. Apps start new ones.' }],
  [/(temp files|temporary files|temp|temporary)$/i, { what: 'Left over from work that has ended' }],
  [/thumbnails$/i, { what: 'Previews are drawn again' }],
];
// The rest of the names say what they are; the area says what it means.
const CACHE = { what: '' };

function ruleFor(label) {
  return RULES.find(([test]) => test.test(label))?.[1] ?? CACHE;
}

// "skipped (process state unknown)" -> why it stays, in plain words.
const REASONS = [
  [/Full Disk Access|No permission|denied/i, 'macOS does not let Vole read this'],
  [/whitelist/i, 'On your keep list'],
  [/process state unknown|crash handler state|updater state/i, 'Vole could not tell whether its app is open'],
  [/open-file check/i, 'Vole could not tell whether it is in use'],
  [/siz(e|ing) unavailable|metadata unavailable/i, 'Its size could not be measured'],
  [/backup in progress/i, 'A backup is running'],
  [/timed out|time limit|slow\/incomplete/i, 'Checking it took too long'],
  [/scan (unavailable|incomplete)/i, 'It could not be checked completely'],
];
function reasonFor(text) {
  const known = REASONS.find(([test]) => test.test(text));
  if (known) return known[1];
  const inUse = /\b([\w .-]+?) (started|running|busy)\b/.exec(text);
  if (inUse) return `${inUse[1].replace(/^(skipped|stopped) /, '')} is open`;
  const said = text.replace(/^(would skip|skipped|stopped)\b[\s,:·]*/i, '').replace(/^\((.*)\)$/, '$1').trim();
  return said ? sentence(said).replace(/\.$/, '') : 'Left alone by the engine';
}

const UNREADABLE = /Full Disk Access|No permission to access/i;

// Lines the engine prints under a row: "openjdk 26.0.2.1 · 397.6MB".
function part(line) {
  const at = line.lastIndexOf(' · ');
  const size = at > 0 ? line.slice(at + 3) : '';
  return sizeBytes(size) === null ? { path: line, size: '' } : { path: line.slice(0, at), size: spaceSize(size) };
}

function itemOf(row, id) {
  const label = str(row.label) || '(unnamed)';
  const rule = ruleFor(label);
  const count = num(row.items);
  const extra = /^(\d+) (skipped|protected)$/.exec(str(row.detail));
  const said = [rule.what || (count > 1 ? plural(count, 'item') : ''),
    extra ? `${extra[1]} ${extra[2] === 'skipped' ? 'left alone' : 'protected'}` : ''].filter(Boolean);
  // Two pieces read as sentences, one as a phrase.
  const what = said.length > 1 ? said.map(sentence).join(' ') : said[0] || '';
  const bytes = num(row.bytes);
  const lower = /\+$/.test(str(row.size)) || bytes === 0;
  return {
    id, name: label, what,
    bytes, lower, size: bytes > 0 ? `${formatBytes(bytes)}${/\+$/.test(str(row.size)) ? '+' : ''}` : '',
    hold: rule.hold ? rule.hold(count) : '', slow: rule.slow ?? '', final: rule.final ?? '', later: rule.later ?? '', parts: arr(row.more).map(str).filter(Boolean).map(part),
  };
}

// Things the engine reports for the person and does not touch.
function lookOf(row, id) {
  const label = str(row.label) || '(unnamed)';
  const size = row.size && row.kind === 'review' ? spaceSize(row.size) : '';
  let detail = str(row.detail);
  if (row.size) detail = detail.split(' · ').map((p) => p.replace(new RegExp(`(^|[ ,(]+)${str(row.size).replace(/[.+]/g, '\\$&')}\\)?`), '')).filter(Boolean).join(' · ');
  detail = [detail, ...arr(row.more).map(str)].filter(Boolean).join(' · ');
  detail = detail.replace(/\b(\d+) dirs?\b/g, (_, n) => plural(n, 'folder'));
  return { id, name: label, what: sentence(detail).replace(/\.$/, ''), size, buildOutput: label === 'Build artifacts' };
}

// Three areas sweep whole folders (~/Library/Caches and Logs, the containers of
// apps, Application Support), and the others list some of the same folders
// again. The engine removes such a folder once. While an area of its own is
// left out, it keeps the folder (_clean_skipped_section_owns and
// _clean_skipped_leftovers_own in lib/clean/user.sh).
const SWEEPS = new Set(['User essentials', 'App caches', 'Application Support']);
const OWNERS = Object.keys(CLEAN_AREAS).filter((n) => !CLEAN_AREAS[n].lists
  && ![SYSTEM, 'User essentials', 'Application Support', 'Device backups & firmware', 'Time Machine'].includes(n));

// The engine rounds every size it prints, so sums of them differ a little.
const ROUNDING = 0.01;

// The engine's file list (GET preview/clean, result.list) as
// [{area, path, bytes}]; bytes 0: not measured.
function listEntries(list) {
  return arr(list?.sections).flatMap((sec) => arr(sec?.entries).map((e) => ({
    area: str(sec.name), path: str(e?.path).replace(/(.)\/+$/, '$1'), bytes: sizeBytes(str(e?.note).split(',')[0]) ?? 0,
  }))).filter((e) => e.path.startsWith('/'));
}

// The folders above a path, the nearest first.
function* above(path) {
  for (let at = path.lastIndexOf('/'); at > 0; at = path.lastIndexOf('/', at - 1)) yield path.slice(0, at);
}

// What becomes of the listed paths with these areas ticked: a Map from entry
// to {goes, twice, owner}. goes: a run removes it; twice: its bytes are in
// another line as well; owner: the area that is not ticked and keeps it.
function fates(entries, ticks) {
  const owner = new Map(); // a path an area without a tick lists, or a folder around one
  for (const e of entries) {
    if (ticks.has(e.area) || SWEEPS.has(e.area)) continue;
    for (const p of [e.path, ...above(e.path)]) if (!owner.has(p)) owner.set(p, e.area);
  }
  const out = new Map();
  const going = new Map(); // path -> its size is known
  for (const e of entries) {
    if (!ticks.has(e.area)) continue;
    const keeps = SWEEPS.has(e.area) ? owner.get(e.path) : undefined;
    if (keeps) { out.set(e, { goes: false, twice: false, owner: keeps }); continue; }
    out.set(e, { goes: true, twice: going.has(e.path), owner: '' });
    going.set(e.path, going.get(e.path) || e.bytes > 0);
  }
  for (const [e, fate] of out) if (fate.goes && [...above(e.path)].some((p) => going.get(p))) fate.twice = true;
  return out;
}

// parsed: the report; list: the engine's file list; expected: the sections the
// engine set out to visit.
export function cleanViewModel(parsed, { list = null, expected = [] } = {}) {
  const p = parsed && typeof parsed === 'object' ? parsed : {};
  const entries = listEntries(list);
  // The list is whole if it adds up to the total of the engine.
  const total = num(p.potential_bytes);
  const once = [...fates(entries, new Set(entries.map((e) => e.area)))].reduce((t, [e, f]) => t + (f.twice ? 0 : e.bytes), 0);
  const whole = total > 0 && Math.abs(once - total) <= total * ROUNDING;
  const groups = [];
  const kept = [];
  const look = [];
  let unreadable = false;
  const visited = new Set();
  arr(p.sections).forEach((sec, s) => {
    const name = str(sec?.name) || 'Other';
    visited.add(name);
    const area = Object.hasOwn(CLEAN_AREAS, name) ? CLEAN_AREAS[name] : {};
    const items = [];
    let keptHere = 0;
    arr(sec?.rows).forEach((row, r) => {
      const id = `${s}.${r}`;
      const kind = str(row?.kind);
      if (kind === 'item' || kind === 'action') items.push(itemOf(row, id));
      else if (kind === 'skipped') {
        const said = `${str(row.label)} ${str(row.detail)}`;
        if (UNREADABLE.test(said)) unreadable = true;
        keptHere++;
        const bare = !row.detail && /^skip(ped|ping)\b/i.test(str(row.label));
        kept.push({ id, name: bare ? areaName(name) : str(row.label) || '(unnamed)', why: reasonFor(row.detail ? str(row.detail) : str(row.label)) });
      } else if (kind === 'nothing' || !row || typeof row !== 'object') { /* the area found nothing */ }
      else look.push(lookOf(row, id));
    });
    if (!items.length) return;
    // The Trash last: "the Trash with 12 items and ..." would read as its content.
    const forGood = [...new Set([...items].sort((a, b) => (a.name === 'Trash') - (b.name === 'Trash')).map((i) => i.hold).filter(Boolean))];
    const holds = [
      forGood.length ? `Also removes ${listed(forGood)} for good.` : '',
      ...new Set(items.map((i) => i.slow)),
    ].filter(Boolean);
    const bytes = items.reduce((t, i) => t + i.bytes, 0);
    const lower = items.some((i) => i.lower);
    // A path that two areas list stands in the file list under the first one
    // only, so a later area can add up to more than its own paths.
    const own = entries.filter((e) => e.area === name).reduce((t, e) => t + e.bytes, 0);
    const shared = whole
      ? arr(sec.rows).filter((r) => r?.kind === 'item').reduce((t, r) => t + num(r.bytes), 0) - own : 0;
    groups.push({
      shared: shared > bytes * ROUNDING ? shared : 0,
      before: arr(p.sections).slice(0, s).map((x) => str(x?.name)), // the areas it can share them with
      id: `area:${name}`, area: name, name: areaName(name), bytes, lower,
      size: bytes > 0 ? `${formatBytes(bytes)}${lower ? '+' : ''}` : '',
      what: [area.gone, ...holds].filter(Boolean).join(' '),
      // An area this version does not know is never ticked by itself.
      ticked: !holds.length && !area.hold && Boolean(area.gone),
      finals: [area.final, ...items.map((i) => i.final)].filter(Boolean),
      later: [area.later, ...items.map((i) => i.later)].filter(Boolean),
      // A Trash that is not listed stays: the server then adds --keep-trash.
      trash: items.some((i) => i.name === 'Trash'),
      again: !area.hold && items.some((i) => !i.hold && !i.slow),
      keptHere,
      items: items.sort((a, b) => b.bytes - a.bytes),
    });
  });
  groups.sort((a, b) => b.bytes - a.bytes);
  arr(p.other).map(str).filter(Boolean).forEach((text, i) => look.push({ id: `other.${i}`, name: text, what: '', size: '', buildOutput: false }));
  const busy = arr(p.summary?.lines).map((l) => /^Skipped in this preview · (.+)$/.exec(str(l))?.[1]).find(Boolean);
  if (busy) kept.unshift({ id: 'busy', name: busy, why: 'Open during the scan. Close and scan again to include.' });
  const notes = arr(p.notes).map(str);
  const free = notes.map((n) => /Free space: (\S+)/.exec(n)?.[1]).find((s) => sizeBytes(s) !== null);
  const names = arr(expected).map(str).filter(Boolean);
  return {
    groups, kept, look, unreadable,
    // Apps that were open, which the engine names only in its summary.
    busy: (busy ?? '').split(', ').filter(Boolean),
    // Shown as a row of its own: the app has no administrator rights, so the
    // scan never covers it, and it is only touched if the person ticks it.
    system: !visited.has(SYSTEM) && notes.some((n) => /^System caches/.test(n)),
    free: free ? spaceSize(free) : '',
    checked: names.length || visited.size,
    unchecked: names.filter((n) => !visited.has(n)),
    visited: [...visited],
    known: new Set([...names, ...visited]),
    entries,
    // No choice of areas frees more than the engine's own total, which counts
    // every folder once. Only what Homebrew would free is not part of it.
    most: total > 0 ? total + arr(p.sections).flatMap((s) => arr(s?.rows))
      .filter((r) => r?.kind === 'action' && /^would free /.test(str(r.detail))).reduce((t, r) => t + num(r.bytes), 0) : Infinity,
  };
}

// What the ticked areas free: every folder counted once, and none that a run
// keeps because its own area is not ticked. The sizes beside the rows can add
// up to more; less says by how much.
function cleanBytes(vm, ticks) {
  const rows = vm.groups.filter((g) => ticks.has(g.area)).reduce((t, g) => t + g.bytes, 0);
  let less = 0;
  for (const [e, fate] of fates(vm.entries, ticks)) if (!fate.goes || fate.twice) less += e.bytes;
  const listing = new Set(vm.entries.map((e) => e.area));
  for (const g of vm.groups) {
    if (ticks.has(g.area) && g.before.every((n) => ticks.has(n) || !listing.has(n))) less += g.shared;
  }
  const bytes = Math.min(Math.max(0, rows - less), vm.most);
  return rows - bytes > rows * ROUNDING ? { bytes, less: rows - bytes } : { bytes: rows, less: 0 };
}

// The paths of one area for its "Files and folders" row: [{path, size, note}].
// note: where a path, or something in it, goes along with another area, or
// stays because of one.
export function cleanPaths(vm, ticks, area) {
  const fate = fates(vm.entries, ticks);
  const goesWith = new Map();
  const partWith = new Map();
  for (const [e, f] of fate) {
    if (!f.goes) continue;
    if (!SWEEPS.has(e.area) && !goesWith.has(e.path)) goesWith.set(e.path, e.area);
    for (const p of above(e.path)) if (!partWith.has(p)) partWith.set(p, e.area);
  }
  const noteOf = (e) => {
    if (ticks.has(area)) {
      const { owner } = fate.get(e);
      return owner && `stays with ${areaName(owner)}`;
    }
    const whole = [e.path, ...above(e.path)].map((p) => goesWith.get(p)).find(Boolean);
    if (whole) return `goes with ${areaName(whole)}`;
    return partWith.has(e.path) ? `partly goes with ${areaName(partWith.get(e.path))}` : '';
  };
  return vm.entries.filter((e) => e.area === area).map((e) => ({ path: e.path, size: e.bytes > 0 ? formatBytes(e.bytes) : '', note: noteOf(e) }));
}

// All that the list adds up to, ticked or not; '' if no size is known.
export function cleanFound(vm) {
  const { bytes } = cleanBytes(vm, new Set(vm.groups.map((g) => g.area)));
  return bytes > 0 ? `${formatBytes(bytes)}${vm.groups.some((g) => g.lower) ? '+' : ''}` : '';
}

export function cleanTicks(vm) {
  return new Set(vm.groups.filter((g) => g.ticked).map((g) => g.area));
}

// The sections the command leaves out: every one that is not ticked, also
// where the scan found nothing, so nothing goes that was not on the list.
export function cleanSkips(vm, ticks, expected = []) {
  const all = new Set([...arr(expected).map(str), ...vm.visited, ...(vm.system ? [SYSTEM] : [])].filter(Boolean));
  return [...all].filter((n) => !ticks.has(n) && !(Object.hasOwn(CLEAN_AREAS, n) && CLEAN_AREAS[n].lists));
}

// The password for system caches counts for the whole run, and with it these
// areas remove more (SYSTEM_CLEAN in the engine). The scan, without it, says
// nothing about that.
const WITH_PASSWORD = {
  'Developer tools': 'Xcode\u2019s system caches',
  'App leftovers': 'background services of removed apps',
};

// "Also removes ..." for ticked system caches, or ''.
export function cleanUnlisted(vm, ticks) {
  const { chosen, system } = cleanSelection(vm, ticks);
  const more = system ? chosen.map((g) => WITH_PASSWORD[g.area]).filter(Boolean).sort() : [];
  return more.length ? `With your password, ${listed(more)} are removed too. They are not in this list.` : '';
}

// What is ticked now: the headline and the line under it.
export function cleanSelection(vm, ticks) {
  const chosen = vm.groups.filter((g) => ticks.has(g.area));
  const system = vm.system && ticks.has(SYSTEM);
  const count = chosen.length + (system ? 1 : 0);
  const areas = vm.groups.length + (vm.system ? 1 : 0);
  const { bytes, less } = cleanBytes(vm, ticks);
  const lower = system || chosen.some((g) => g.lower);
  // The engine does not say which swept folders belong to an area that is
  // left out, so what it frees can be less than the list says.
  const upper = chosen.some((g) => SWEEPS.has(g.area)) && OWNERS.some((n) => vm.known.has(n) && !ticks.has(n));
  const size = bytes > 0 ? formatBytes(bytes) : '';
  const amount = !size ? '' : upper && lower ? `about ${size}` : upper ? `up to ${size}` : lower ? `${size} or more` : size;
  let headline = !size ? `${plural(count, 'area')} selected` : `${upper ? sentence(amount).slice(0, -1) : size + (lower ? '+' : '')} selected`;
  let line = `${formatCount(count)} of ${plural(areas, 'area')}. Nothing has been removed yet.`;
  if (!vm.groups.length && !count) {
    headline = 'Nothing found to remove';
    line = 'System caches were not scanned. You can still include them.';
  } else if (!count) {
    headline = 'Nothing selected';
    line = 'Tick the areas you want to remove.';
  } else if (!size) line = `The size is not known. ${line}`;
  return { chosen, system, count, bytes, less, lower, upper, size, amount, headline, line };
}

// Why the total is not the sum of the sizes, and what goes that stands under
// an area without a tick; or ''.
export function cleanTotalNote(vm, ticks) {
  const { chosen, less, upper, size } = cleanSelection(vm, ticks);
  if (!size) return '';
  const sharing = chosen.filter((g) => g.shared && g.before.some((n) => !ticks.has(n) && vm.entries.some((e) => e.area === n))).map((g) => g.name);
  return [
    sharing.length > 0 && `Some folders of ${listed(sharing)} are listed under another area. They are removed too, even if that area is not ticked.`,
    less > 0 && 'Folders that two areas list are counted once in the total.',
    upper && 'A folder that belongs to an area that is left out stays, so less may be removed.',
  ].filter(Boolean).join(' ');
}

// The last question before Terminal, written from what is really ticked.
export function cleanQuestion(vm, ticks) {
  const { chosen, system, less, upper, amount } = cleanSelection(vm, ticks);
  const items = chosen.flatMap((g) => g.items).sort((a, b) => b.bytes - a.bytes);
  const top = items.filter((i) => i.bytes > 0).slice(0, items.length > 4 ? 3 : 4);
  const rest = items.filter((i) => !top.includes(i));
  const restBytes = rest.reduce((t, i) => t + i.bytes, 0);
  const again = chosen.some((g) => g.again);
  const finals = listed([...new Set(chosen.flatMap((g) => g.finals))]);
  const later = listed([...new Set(chosen.flatMap((g) => g.later))]);
  const trash = chosen.some((g) => g.trash);
  const others = chosen.some((g) => g.keptHere);
  const rows = top.map((i) => ({ name: i.name, size: i.size }));
  if (rest.length) {
    rows.push({
      name: plural(rest.length, top.length ? 'more item' : 'item'), rest: true,
      size: restBytes > 0 ? `${formatBytes(restBytes)}${rest.some((i) => i.lower) ? '+' : ''}` : 'Size not known',
    });
  }
  if (less > 0) rows.push({ name: 'Counted twice, or kept for another area', rest: true, size: `\u2212${formatBytes(less)}` });
  return {
    title: amount ? `Permanently remove ${amount}?` : system && !chosen.length ? 'Permanently remove system caches?' : 'Permanently remove what you ticked?',
    lines: [
      'Vole does this in Terminal, which opens and starts at once. Nothing goes to the Trash.',
      again ? 'Apps make caches again when they need them.' : '',
      upper ? 'A folder that belongs to an area that is left out stays.' : '',
      [finals && `Gone for good: ${finals}.`, later && `Slow to download again: ${later}.`].filter(Boolean).join(' '),
      trash ? 'Files in the Trash cannot be restored, nor any you add before it is emptied.' : '',
      cleanUnlisted(vm, ticks),
    ].filter(Boolean),
    items: rows,
    notes: [
      system ? { icon: 'lock', text: 'Terminal first asks about system caches: press Enter, then type your password.' } : null,
      chosen.length && vm.busy.length ? `${listed(vm.busy)} ${vm.busy.length === 1 ? 'was' : 'were'} open during the scan. If closed by then, their caches may be removed too${others ? ', and so may other items listed under Left alone' : ''}.`
        : others ? 'Vole looks again as it removes. Something listed under Left alone because an app was open may be removed too, if that app is closed by then.' : null,
    ].filter(Boolean),
    confirmLabel: 'Remove in Terminal',
  };
}

// Before a scan: every area with what it holds. System goes last, because
// the scan does not cover it.
export function cleanAreas() {
  return Object.entries(CLEAN_AREAS).map(([area, a]) => ({ area, name: areaName(area), detail: a.holds }));
}

// The startup disk from GET /api/status, or null. Read the way the Status page
// reads it, so both give the same figure and warn at the same point.
export function startupDisk(status) {
  const d = statusViewModel(status).disks.find((x) => x.startup);
  return d ? { headline: `${formatBytes(d.free)} free of ${formatBytes(d.total)}`, low: d.low } : null;
}

// "Last cleaned 19 Dec, 10:15, 7.90 GB removed" from GET /api/history, or ''.
export function lastClean(history) {
  const run = arr(history?.sessions).find((s) => s?.command === 'clean' && s.ended_at && num(s.actions?.removed) > 0);
  if (!run) return '';
  const size = sizeBytes(run.size) > 0 ? ` (${spaceSize(run.size)} removed)` : '';
  return `Last cleaned ${formatWhen(run.started_at).replace(/^Today/, 'today at')}${size}`;
}
