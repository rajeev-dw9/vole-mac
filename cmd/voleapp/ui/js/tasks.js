// The engine's maintenance tasks in plain words. `id` and `engine` are the
// action and the name in lib/optimize/catalog.sh, in the same order
// (uitest/tasks.test.mjs compares them). A task the engine has and this list
// does not is shown under the engine's own name.
//   what:   what the task does, as an instruction
//   why:    when that helps, or what to expect
//   clears: what is gone for good afterwards, for the confirmation
export const TASKS = [
  { id: 'cache_refresh', engine: 'Finder Cache Refresh', title: 'Finder previews and icons',
    what: 'Builds file previews and icons anew', why: 'Helps when they look wrong or blank' },
  { id: 'saved_state_cleanup', engine: 'App State Cleanup', title: 'Old saved windows',
    what: 'Removes window states older than 30 days', why: 'Those windows do not open again',
    clears: 'saved window states older than 30 days' },
  { id: 'fix_broken_configs', engine: 'Broken Config Repair', title: 'Broken preferences',
    what: 'Removes settings files that cannot be read', why: 'The app starts with standard settings',
    clears: 'settings files that cannot be read' },
  { id: 'network_optimization', engine: 'Network Cache Refresh', title: 'Network names',
    what: 'Clears remembered website addresses', why: 'Helps when a site that moved fails' },
  { id: 'sqlite_vacuum', engine: 'Database Optimization', title: 'App databases',
    what: 'Compacts those of Mail, Safari, Messages', why: 'No message or bookmark is removed' },
  { id: 'prevent_network_dsstore', engine: 'Prevent Finder .DS_Store', title: 'Finder files on other disks',
    what: 'Stops .DS_Store files on shared disks', why: 'For network and USB disks, from now on' },
  { id: 'legacy_overrides_audit', engine: 'Legacy Overrides', title: 'Leftovers of tweak tools',
    what: 'Restores App Nap and disk image checks', why: 'Old tweak tools turned them off' },
  { id: 'network_stack_optimize', engine: 'Network Stack Refresh', title: 'Network connection',
    what: 'Resets routes if the network fails', why: 'Helps when connected but nothing loads' },
  { id: 'disk_permissions_repair', engine: 'Permission Repair', title: 'Home folder permissions',
    what: 'Repairs wrong permissions', why: 'They can stop apps from saving' },
  { id: 'spotlight_index_optimize', engine: 'Spotlight Optimization', title: 'Spotlight index',
    what: 'Rebuilds the index if search is slow', why: 'Search is incomplete until it is ready' },
  { id: 'spotlight_orphan_rules_cleanup', engine: 'Spotlight Orphan Rules', title: 'Spotlight rules',
    what: 'Removes search rules of removed apps', why: 'They no longer have any effect' },
  { id: 'periodic_maintenance', engine: 'Periodic Maintenance', title: 'macOS maintenance scripts',
    what: 'Runs the regular scripts if overdue', why: 'Newer macOS versions have none' },
  { id: 'shared_file_list_repair', engine: 'Shared File Lists', title: 'Finder lists',
    what: 'Removes sidebar lists that cannot be read', why: 'Finder starts them again, empty',
    clears: 'Finder lists that cannot be read' },
  { id: 'disk_verify', engine: 'Disk Health', title: 'Disk structure',
    what: 'Checks the file system for errors', why: 'Off, because it can freeze some Macs' },
  { id: 'login_items_audit', engine: 'Login Items', title: 'Login items',
    what: 'Looks for login items whose app is gone', why: 'Vole only reports them' },
  { id: 'quarantine_cleanup', engine: 'Quarantine Database Cleanup', title: 'Download history',
    what: 'Clears the list of downloaded files', why: 'The files themselves stay',
    clears: 'the list of downloaded files' },
  { id: 'launch_agents_cleanup', engine: 'Launch Agents Cleanup', title: 'Background programs',
    what: 'Looks for entries whose program is gone', why: 'Vole only reports them' },
  { id: 'notification_cleanup', engine: 'Notifications', title: 'Old notifications',
    what: 'Removes those older than 30 days', why: 'Only when their database is very large',
    clears: 'notifications older than 30 days' },
  { id: 'coreduet_cleanup', engine: 'Usage Data', title: 'App usage records',
    what: 'Removes those older than 90 days', why: 'Only when their database is very large',
    clears: 'app usage records older than 90 days' },
];

const byEngine = new Map(TASKS.map((t) => [t.engine, t]));
const byId = new Map(TASKS.map((t) => [t.id, t]));

export const taskByName = (name) => byEngine.get(name);
export const taskById = (id) => byId.get(id);
const taskTitle = (name) => byEngine.get(name)?.title ?? name;

// The server's sentence about a run that stopped early names the engine's task.
export const plainProblem = (text) => String(text ?? '')
  .replace(/^The scan did not finish: /, '')
  .replace(/^The scan\b/, 'The check')
  .replace(/\u201C([^\u201D]+)\u201D/g, (_, name) => `\u201C${taskTitle(name)}\u201D`);

// A job's status with the engine's task names in plain words, for the ledger.
export function plainStatus(status) {
  const s = status && typeof status === 'object' ? status : {};
  const list = (v) => (Array.isArray(v) ? v : []);
  return {
    ...s,
    activity: taskTitle(s.activity),
    sections: list(s.sections).map(taskTitle),
    parsed: { ...s.parsed, tasks: list(s.parsed?.tasks).map((t) => ({ ...t, name: taskTitle(t?.name) })) },
  };
}
