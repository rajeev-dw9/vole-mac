// Vole's page: sidebar, menu, routes, and the connection to the local server.
import { api, onConnectionLost, startPresence } from './api.js';
import { h, clear, icon, announce } from './dom.js';
import { job } from './jobs.js';
import { cleanFound, cleanViewModel } from './clean-model.js';
import { foundSize } from './model.js';
import { closeDialog, infoDialog, setNavFigure } from './ui.js';

const GROUPS = [
  ['Free up space', [
    { id: 'clean', label: 'Clean', icon: 'clean', load: () => import('./pages/clean.js'), job: 'clean' },
    { id: 'apps', label: 'Apps', icon: 'apps', load: () => import('./pages/apps.js') },
    { id: 'purge', label: 'Build output', icon: 'purge', load: () => import('./pages/purge.js'), job: 'purge' },
    { id: 'installers', label: 'Installers', icon: 'installer', load: () => import('./pages/installers.js'), job: 'installer', feature: 'installer' },
  ]],
  ['Inspect', [
    { id: 'status', label: 'Status', icon: 'status', load: () => import('./pages/status.js') },
    { id: 'analyze', label: 'Analyze', icon: 'analyze', load: () => import('./pages/analyze.js') },
    { id: 'optimize', label: 'Optimize', icon: 'optimize', load: () => import('./pages/optimize.js'), job: 'optimize' },
  ]],
  ['Records', [
    { id: 'history', label: 'History', icon: 'history', load: () => import('./pages/history.js') },
  ]],
];
// Not in the sidebar: a sheet of every component, for checking the drawing
// against the design.
const COMPONENTS = { id: 'components', label: 'Components', load: () => import('./pages/components.js') };
const ROUTES = [...GROUPS.flatMap(([, routes]) => routes), COMPONENTS];

const params = new URLSearchParams(location.search);
// ?theme=dark|light forces a theme (used for screenshots); otherwise the
// system setting decides.
const theme = params.get('theme');
if (theme === 'dark' || theme === 'light') document.documentElement.dataset.theme = theme;

// The Option key is called Alt everywhere but on a Mac.
const OPTION = /Mac/.test(navigator.platform) ? 'Option' : 'Alt';

const main = document.getElementById('main');
let about = { name: 'Vole', version: '', home: '', features: {} };
let unmount = null;
let dead = false;
let presence = null;
const links = new Map();

function plainMessage(title, text) {
  dead = true;
  unmount?.();
  unmount = null;
  closeDialog();
  closeMenu();
  presence?.stop();
  const app = document.getElementById('app');
  clear(app);
  app.classList.remove('app');
  const heading = h('h1', { tabindex: '-1' }, title);
  app.append(h('main', { class: 'plain-message' }, h('img', { src: '/vole-mark.svg', width: 40, height: 40, alt: '' }), heading, h('p', {}, text)));
  document.title = `${title} - Vole`;
  heading.focus();
  announce(`${title}. ${text}`);
}

onConnectionLost((kind) => {
  if (dead) return;
  if (kind === 'signed-out') plainMessage('This page is no longer connected', 'Open Vole again to continue. You can close this tab.');
  else plainMessage('Vole has stopped', 'Open Vole again to continue. You can close this tab.');
});

function routeFromHash() {
  const id = location.hash.replace(/^#\/?/, '').split(/[/?]/)[0];
  return ROUTES.find((r) => r.id === id && available(r)) || ROUTES[0];
}

function available(route) {
  return !route.feature || about.features?.[route.feature] !== false;
}

// ---------------------------------------------------------------- sidebar

function buildNav() {
  const nav = clear(document.getElementById('nav'));
  GROUPS.forEach(([title, routes], i) => {
    const id = `nav-group-${i}`;
    nav.append(h('h2', { id }, title), h('ul', { 'aria-labelledby': id }, routes.filter(available).map((route) => {
      const a = h('a', { href: `#/${route.id}` }, icon(route.icon), h('span', { class: 'label' }, route.label),
        h('span', { class: 'figure', 'data-nav-figure': route.id }));
      links.set(route.id, a);
      for (const type of ['mouseenter', 'focus']) a.addEventListener(type, () => showTip(a, route.label));
      for (const type of ['mouseleave', 'blur']) a.addEventListener(type, hideTip);
      return h('li', {}, a);
    })));
    for (const route of routes) {
      if (!route.job || !available(route)) continue;
      const store = job(route.job);
      store.subscribe(() => paintFigure(route));
      store.refresh();
    }
  });
}

// What a sidebar row knows: how far a scan on another page has come, or how
// much the last one found.
function paintFigure(route) {
  const { status, handed } = job(route.job);
  if (status.state === 'running') {
    // The area being checked now is counted by the engine but not done yet.
    const done = Math.max(0, (status.seen || 0) - 1);
    if (routeFromHash().id === route.id) setNavFigure(route.id);
    else setNavFigure(route.id, status.total > 0 ? `${done} of ${status.total}` : 'Scanning', `${route.label} is being scanned`);
    return;
  }
  const parsed = status.state === 'done' && !handed && status.result?.complete !== false ? status.result?.parsed : null;
  // The same sum as on the page: the engine's own total can count otherwise.
  const size = route.id === 'clean' ? cleanFound(cleanViewModel(parsed)) : foundSize(parsed);
  setNavFigure(route.id, size, size ? 'Found by the last scan' : '');
}

// Names beside the icons when the sidebar is only a rail. The title attribute
// would not show for the keyboard.
const rail = matchMedia('(max-width: 759px)');
let tip = null;
function showTip(a, label) {
  hideTip();
  if (!rail.matches) return;
  const box = a.getBoundingClientRect();
  tip = h('div', { class: 'tip', 'aria-hidden': 'true', style: { left: `${box.right + 8}px`, top: `${box.top + box.height / 2}px` } }, label);
  document.body.append(tip);
}
function hideTip() { tip?.remove(); tip = null; }

// ---------------------------------------------------------------- menu

const menuButton = document.getElementById('menu-button');
let menu = null;

function closeMenu(refocus = false) {
  if (!menu) return;
  menu.remove();
  menu = null;
  menuButton.setAttribute('aria-expanded', 'false');
  if (refocus) menuButton.focus();
}

function openMenu() {
  const item = (label, run) => h('button', {
    type: 'button', role: 'menuitem', tabindex: '-1', onclick: () => { closeMenu(true); run(); },
  }, label);
  menu = h('div', { class: 'menu', role: 'menu', 'aria-labelledby': 'menu-button' },
    item('Keyboard shortcuts', showShortcuts),
    item('About Vole', showAbout),
    h('hr', { role: 'separator' }),
    item('Quit Vole', quit));
  menu.addEventListener('keydown', (e) => {
    const items = [...menu.querySelectorAll('[role=menuitem]')];
    const at = items.indexOf(document.activeElement);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 }[e.key];
    if (to !== undefined) items[(to + items.length) % items.length].focus();
    else if (e.key === 'Escape' || e.key === 'Tab') closeMenu(true);
    else return;
    e.preventDefault();
  });
  menuButton.after(menu);
  menuButton.setAttribute('aria-expanded', 'true');
  menu.querySelector('[role=menuitem]').focus();
}

const pages = () => ROUTES.filter((r) => r !== COMPONENTS && available(r));

function shortcuts() {
  return [
    [`${OPTION}-1 to ${OPTION}-${pages().length}`, 'Open a page, in the order of the sidebar'],
    [`${OPTION}-R`, 'Scan or read again'],
    [`${OPTION}-F`, 'Search on this page'],
    ['Up, Down', 'Move between rows of a table'],
    ['Left, Right', 'Close or open a row'],
    ['Escape', 'Close a dialog without doing anything'],
  ];
}

function showShortcuts() {
  infoDialog({
    title: 'Keyboard shortcuts',
    content: h('dl', { class: 'shortcuts' }, shortcuts().map(([keys, what]) => [h('dt', {}, what), h('dd', {}, keys)])),
  });
}

function showAbout() {
  infoDialog({
    title: 'Vole',
    icon: h('img', { src: '/vole-mark.svg', width: 40, height: 40, alt: '' }),
    content: h('div', { class: 'about' },
      h('p', {}, `Version ${about.version || 'not known'}${about.codename ? ` (${about.codename})` : ''}`),
      about.engine_base ? h('p', {}, `Engine: based on ${about.engine_base.replace(/^(Engine: )?(based on )?/, '')}`) : null,
      h('p', {}, about.credit || ''),
      h('p', {}, `Free software under the ${about.license || 'GPL-3.0'} license. No warranty.`)),
  });
}

document.addEventListener('keydown', (e) => {
  if (dead || !e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || document.querySelector('dialog[open]')) return;
  const digit = /^Digit([1-9])$/.exec(e.code);
  if (digit) {
    const route = pages()[digit[1] - 1];
    if (!route) return;
    location.hash = `#/${route.id}`;
  } else if (e.code === 'KeyR') {
    main.querySelector('[data-refresh]:not(:disabled)')?.click();
  } else if (e.code === 'KeyF') {
    const search = main.querySelector('[data-search]');
    if (!search) return;
    search.focus();
    search.select();
  } else return;
  e.preventDefault();
});

// ---------------------------------------------------------------- pages

let navToken = 0;
async function navigate() {
  if (dead) return;
  const route = routeFromHash();
  const token = ++navToken;
  for (const [id, a] of links) {
    if (id === route.id) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  hideTip();
  closeDialog(); // a dialog belongs to the page that opened it
  unmount?.();
  unmount = null;
  let page;
  try {
    page = await route.load();
  } catch {
    // The page's own code could not be loaded: ask the server whether it is
    // still there (api.js draws the message if it is not).
    if (token !== navToken || dead) return;
    try {
      await api.get('/api/about');
      main.replaceChildren(h('div', { class: 'plain-message' }, h('h1', {}, 'This page could not be loaded'), h('p', {}, 'Reload the tab to try again.')));
    } catch { /* drawn already */ }
    return;
  }
  if (token !== navToken || dead) return;
  if (about.engine_ok === false && route !== COMPONENTS) {
    main.replaceChildren(h('div', { class: 'plain-message' },
      h('h1', {}, 'The Vole engine is missing'),
      h('p', {}, about.engine_error || 'The engine that does the work was not found.'),
      h('p', {}, 'Install Vole again to put it back together.')));
  } else {
    unmount = page.mount({ main, about, params });
  }
  for (const r of ROUTES) if (r.job && available(r)) paintFigure(r);
}

async function quit() {
  // Not before the answer: the message stops the heartbeat.
  try { await api.post('/api/quit'); } catch { /* it is stopping either way */ }
  plainMessage('Vole has quit', 'You can close this tab.');
}

async function boot() {
  try {
    about = await api.get('/api/about');
  } catch {
    // A stopped server or a lost sign-in has drawn its own message.
    if (!dead) plainMessage('Vole could not be reached', 'Reload this tab to try again.');
    return;
  }
  menuButton.append(icon('menu'));
  menuButton.addEventListener('click', () => { if (menu) closeMenu(true); else openMenu(); });
  document.addEventListener('pointerdown', (e) => {
    if (menu && !menu.contains(e.target) && !menuButton.contains(e.target)) closeMenu();
  });
  // #main in the address would be taken for a page.
  document.querySelector('.skip-link').addEventListener('click', (e) => { e.preventDefault(); main.focus(); });
  buildNav();
  // ?still=1 is a test switch for screenshots; see README.
  presence = startPresence({ stream: params.get('still') !== '1' });
  window.addEventListener('hashchange', navigate);
  if (!location.hash) history.replaceState(null, '', `${location.pathname}${location.search}#/${ROUTES[0].id}`);
  navigate();
}

boot();
