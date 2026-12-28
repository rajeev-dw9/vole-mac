// Drives a headless Chromium-family browser over the DevTools protocol, for
// screenshots.mjs and browser/*.test.mjs (Node 22 has WebSocket built in, so
// there is nothing to install). The browser gets a throwaway profile that is deleted
// afterwards; your own profile is never touched. Set VOLE_SHOT_BROWSER to use
// something other than brave-browser; Firefox is driven by firefox.mjs.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { firefox } from './firefox.mjs';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// A readiness test: JS evaluated in the page.
export const has = (sel) => `!!document.querySelector(${JSON.stringify(sel)})`;

// What must never happen on any page: an error, a complaint in the console, a
// file that is missing, a request to another host. An error status from the
// API is an answer the page deals with.
function problemIn(method, p) {
  if (method === 'Runtime.exceptionThrown') return `exception: ${p.exceptionDetails.exception?.description || p.exceptionDetails.text}`;
  if (method === 'Runtime.consoleAPICalled' && ['error', 'warning', 'assert'].includes(p.type)) return `console.${p.type}: ${p.args.map((a) => a.value ?? a.description).join(' ')}`;
  if (method === 'Log.entryAdded' && ['error', 'warning'].includes(p.entry.level) && !(p.entry.source === 'network' && /\/api\//.test(p.entry.url))) return `${p.entry.source}: ${p.entry.text} ${p.entry.url || ''}`;
  if (method === 'Network.requestWillBeSent' && /^(https?|wss?):/.test(p.request.url) && new URL(p.request.url).hostname !== '127.0.0.1') return `outside request: ${p.request.url}`;
  return '';
}

// Runs work({ newTab }) and always stops the browser.
export async function withBrowser(work) {
  const browser = await openBrowser();
  try {
    return await work(browser);
  } finally {
    await browser.close();
  }
}

const PROGRAM = process.env.VOLE_SHOT_BROWSER || 'brave-browser';
const chromium = {
  args: (profile) => [
    // The browser's own sandbox cannot start inside tools/sandbox.sh.
    ...(process.env.VOLE_SANDBOX ? ['--no-sandbox'] : []),
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--use-mock-keychain', // on a Mac: do not ask for the person's keychain
    '--hide-scrollbars', `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank',
  ],
  listening: /DevTools listening on (ws:\/\/\S+)/,
  quit: 'Browser.close',
  tabs: async (send, listen) => () => newTab(send, listen),
};

// Returns { newTab, close }.
export async function openBrowser() {
  const kind = /firefox/i.test(basename(PROGRAM)) ? firefox : chromium;
  const profile = mkdtempSync(join(tmpdir(), 'vole-shots-'));
  // Its own process group, so all of it can be stopped.
  const browser = spawn(PROGRAM, kind.args(profile), { stdio: ['ignore', 'ignore', 'pipe'], detached: true });
  let ws;
  async function close() {
    if (ws?.readyState === 1) {
      ws.send(JSON.stringify({ id: 0, method: kind.quit, params: {} }));
      ws.close();
    }
    // `brave-browser` is a wrapper script: signalling only it would leave the
    // real browser running. Signal the whole group this script started.
    await sleep(500);
    try { process.kill(-browser.pid, 'SIGTERM'); } catch { /* already gone */ }
    await sleep(1200);
    try { process.kill(-browser.pid, 'SIGKILL'); } catch { /* already gone */ }
    try { rmSync(profile, { recursive: true, force: true }); } catch { /* the browser may still be closing */ }
  }
  try {
    const wsUrl = await new Promise((resolve, reject) => {
      let buf = '';
      const timer = setTimeout(() => reject(new Error('the browser did not start')), 30000);
      browser.stderr.on('data', (chunk) => {
        buf += chunk;
        const m = kind.listening.exec(buf);
        if (m) { clearTimeout(timer); resolve(m[1]); }
      });
      browser.on('error', reject);
      browser.on('exit', () => reject(new Error(`the browser exited early: ${buf.trim().slice(0, 400)}`)));
    });
    ws = new WebSocket(wsUrl + (kind.path || ''));
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('no connection to the browser')); });
    let nextId = 1;
    const pending = new Map();
    const heard = [];
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || `${msg.error}: ${msg.message}`)); else resolve(msg.result);
      } else if (msg.method) for (const hear of heard) hear(msg);
    };
    const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
    return { newTab: await kind.tabs(send, (hear) => heard.push(hear)), close };
  } catch (err) {
    await close();
    throw err;
  }
}

// What a tab can do, over what its browser can do: evaluate, navigate,
// viewport(width, height, scale), key(name, code, alt), and the rest as is.
export function tabOf({ evaluate, navigate, viewport, key, ...rest }) {
  return {
    evaluate,
    ...rest,
    goto: navigate,
    // The window; without arguments its own size again. scale 2 with half
    // the width and height is the page at 200%.
    async size(width, height, scale = 1) {
      await viewport(width, height, scale);
      // Until the page has been drawn at that size.
      await evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
    },
    async waitFor(expression, what, ms = 15000) {
      for (const end = Date.now() + ms; Date.now() < end; await sleep(30)) {
        if (await evaluate(expression).catch(() => false)) return;
      }
      const seen = await evaluate(`location.hash + ' ' + document.body.innerText.slice(0, 300)`).catch(() => '');
      throw new Error(`timed out waiting for ${what || expression}\n  the page: ${seen.replace(/\s+/g, ' ')}`);
    },
    async press(name, { code = name, alt = false } = {}) {
      await key(name, code, alt);
      await sleep(60);
    },
  };
}

async function newTab(send, listen) {
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const cdp = (method, params) => send(method, params, sessionId);
  const problems = [];
  listen((msg) => {
    const p = msg.sessionId === sessionId && problemIn(msg.method, msg.params);
    if (p) problems.push(p);
  });
  for (const domain of ['Page', 'Runtime', 'Log', 'Network']) await cdp(`${domain}.enable`);
  return tabOf({
    problems, // everything the browser complained about since the last look
    async evaluate(expression) {
      const out = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (out.exceptionDetails) throw new Error(out.exceptionDetails.exception?.description || out.exceptionDetails.text);
      return out.result?.value;
    },
    navigate: (url) => cdp('Page.navigate', { url }),
    close: () => send('Target.closeTarget', { targetId }),
    viewport: (width, height, scale) => (width
      ? cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false })
      : cdp('Emulation.clearDeviceMetricsOverride')),
    async key(key, code, alt) {
      const text = key === 'Enter' ? '\r' : key.length === 1 && !alt ? key : undefined;
      const vk = { Enter: 13, Tab: 9, Escape: 27, ' ': 32, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39 }[key] ?? key.toUpperCase().charCodeAt(0);
      const common = { key, code: key === ' ' ? 'Space' : code, modifiers: alt ? 1 : 0, windowsVirtualKeyCode: vk };
      await cdp('Input.dispatchKeyEvent', { type: 'keyDown', text, ...common });
      await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...common });
    },
    timezone: (id) => cdp('Emulation.setTimezoneOverride', { timezoneId: id }), // '' is the system's
    scheme: (value) => cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] }),
    screenshot: async () => (await cdp('Page.captureScreenshot', { format: 'png' })).data,
  });
}
