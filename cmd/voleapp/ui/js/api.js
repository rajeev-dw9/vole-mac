// The only place that talks to the server. Every request carries the X-Vole
// header; the session cookie is HttpOnly and travels by itself.
class ApiError extends Error {
  constructor(message, status, body) {
    super(message);
    this.status = status;
    this.body = body || {};
  }
}

const listeners = new Set();
// Called with "signed-out" (401) or "stopped" (the server is gone).
export function onConnectionLost(fn) { listeners.add(fn); }
function lost(kind) { for (const fn of listeners) fn(kind); }

// The launch link ends in "#t=<token>": a second secret besides the cookie,
// because a cookie is also sent to every other server on 127.0.0.1. It is
// kept for this tab only and taken out of the address at once.
const TOKEN_KEY = 'vole-token';
function takeToken() {
  if (typeof location === 'undefined') return '1';
  const found = /^#t=([A-Za-z0-9_-]+)/.exec(location.hash);
  try {
    if (found) sessionStorage.setItem(TOKEN_KEY, found[1]);
  } catch { /* storage is blocked: the token lives as long as the page */ }
  if (found) {
    history.replaceState(null, '', `${location.pathname}${location.search}`);
    return found[1];
  }
  try { return sessionStorage.getItem(TOKEN_KEY) || '1'; } catch { return '1'; }
}
const TOKEN = takeToken();

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function postHeartbeat(signal) {
  return fetch('/api/heartbeat', {
    method: 'POST', headers: { 'X-Vole': TOKEN, 'Content-Type': 'application/json' }, body: '{}',
    cache: 'no-store', credentials: 'same-origin', signal,
  });
}

// One request can fail because the computer woke up or the network changed.
// Only a server that stays silent for several tries has really stopped.
export const probe = { tries: 4, pauseMs: 1000, timeoutMs: 2000 };
let probing = null;
function alive() {
  probing ??= (async () => {
    for (let i = 0; i < probe.tries; i++) {
      if (i > 0) await wait(probe.pauseMs);
      try {
        await postHeartbeat(AbortSignal.timeout(probe.timeoutMs));
        return true;
      } catch { /* try again */ }
    }
    return false;
  })().finally(() => { probing = null; });
  return probing;
}

// ApiError.status: the HTTP status; 0 when Vole has stopped; -1 when this one
// request was lost but Vole is still there, so it can simply be tried again.
async function request(method, path, body, { signal, keepalive } = {}) {
  const headers = { 'X-Vole': TOKEN };
  const init = { method, headers, signal, keepalive, cache: 'no-store', credentials: 'same-origin' };
  if (method === 'POST') {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body ?? {});
  }
  let res;
  for (let attempt = 0; !res; attempt++) {
    try {
      res = await fetch(path, init);
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      if (!(await alive())) {
        lost('stopped');
        throw new ApiError('Vole is not running any more.', 0);
      }
      // A POST may have arrived although its answer was lost, so it is never
      // repeated: it could open Terminal twice.
      if (method !== 'GET' || attempt > 0) throw new ApiError('The connection was interrupted. Try again.', -1);
    }
  }
  let data = null;
  try {
    data = await res.json();
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    // Never pass an unreadable answer on as an empty result.
    if (res.ok && res.status !== 204) throw new ApiError('The answer could not be read. Try again.', -1);
  }
  if (res.status === 401) {
    lost('signed-out');
    throw new ApiError(data?.error || 'Not signed in.', 401, data);
  }
  // A slow answer has sent its status 200 before it knew better (reply.go);
  // the real one is then in the body.
  if (res.ok && typeof data?.error === 'string' && data.status >= 400) throw new ApiError(data.error, data.status, data);
  if (!res.ok) throw new ApiError(data?.error || `The request failed (${res.status}).`, res.status, data);
  return data;
}

export const api = {
  get: (path, opts) => request('GET', path, undefined, opts),
  post: (path, body, opts) => request('POST', path, body, opts),
};

// Keeps the server alive while a page is open: a plain heartbeat from every
// tab, plus one streaming request held open per browser (the server notices
// the moment it closes, and it is not slowed down in background tabs). Only
// one tab holds the stream: browsers allow about six connections per host, so
// one stream per tab would leave none for the sixth tab. When the holding tab
// closes, the lock passes to a waiting one.
// stream: false leaves out the held-open request (headless screenshots
// cannot finish while a request is pending).
export function startPresence({ stream: useStream = true } = {}) {
  let stopped = false;
  let failures = 0;
  const controller = new AbortController();

  async function stream() {
    while (!stopped) {
      let pause = 1000;
      try {
        const res = await fetch('/api/presence', {
          headers: { 'X-Vole': TOKEN }, cache: 'no-store', credentials: 'same-origin', signal: controller.signal,
        });
        if (res.status === 401) { lost('signed-out'); return; }
        // 204: enough streams are open already (only without Web Locks).
        if (res.status === 204) pause = 5000;
        else if (res.ok && res.body) {
          const reader = res.body.getReader();
          for (;;) {
            const { done } = await reader.read();
            if (done) break;
          }
        }
      } catch {
        if (stopped) return;
      }
      await wait(pause);
    }
  }

  async function beat() {
    if (stopped) return;
    try {
      const res = await postHeartbeat();
      if (res.status === 401) { lost('signed-out'); stop(); return; }
      failures = 0;
    } catch {
      failures += 1;
      if (failures >= 3) { lost('stopped'); stop(); }
    }
  }

  function stop() {
    stopped = true;
    clearInterval(timer);
    controller.abort();
  }

  const timer = setInterval(beat, 3000);
  beat();
  if (useStream) {
    if (globalThis.navigator?.locks) {
      navigator.locks.request('vole-presence', { signal: controller.signal }, stream).catch(() => { /* this page is closing */ });
    } else stream();
  }
  return { stop };
}
