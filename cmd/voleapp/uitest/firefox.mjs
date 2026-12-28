// Firefox for browser.mjs, over WebDriver BiDi, so that the same tests run
// there: VOLE_SHOT_BROWSER=/path/to/firefox node --test uitest/browser/*.test.mjs
import { tabOf } from './browser.mjs';

// BiDi describes values; back to the values.
function plain(v) {
  if (v.type === 'array') return v.value.map(plain);
  if (v.type === 'object') return Object.fromEntries(v.value.map(([k, x]) => [k, plain(x)]));
  if (v.type === 'number') return Number(v.value);
  return v.type === 'null' ? null : v.value;
}
const KEYS = { Enter: '\uE007', Tab: '\uE004', Escape: '\uE00C', ArrowLeft: '\uE012', ArrowUp: '\uE013', ArrowRight: '\uE014', ArrowDown: '\uE015' };
const ALT = '\uE00A';

function problemIn(method, p) {
  if (method === 'log.entryAdded' && ['error', 'warn'].includes(p.level)) return `${p.type}: ${p.text}`;
  if (method === 'network.beforeRequestSent' && /^(https?|wss?):/.test(p.request.url) && new URL(p.request.url).hostname !== '127.0.0.1') return `outside request: ${p.request.url}`;
  return '';
}

export const firefox = {
  args: (profile) => ['--headless', '--no-remote', '--profile', profile, '--remote-debugging-port=0', 'about:blank'],
  listening: /WebDriver BiDi listening on (ws:\/\/\S+)/,
  path: '/session',
  quit: 'browser.close',
  async tabs(send, listen) {
    await send('session.new', { capabilities: {} });
    await send('session.subscribe', { events: ['log.entryAdded', 'network.beforeRequestSent'] });
    return async () => {
      const { context } = await send('browsingContext.create', { type: 'tab' });
      const problems = [];
      listen(({ method, params }) => {
        const p = (params.context ?? params.source?.context) === context && problemIn(method, params);
        if (p) problems.push(p);
      });
      return tabOf({
        problems,
        async evaluate(expression) {
          const out = await send('script.evaluate', { expression, target: { context }, awaitPromise: true, userActivation: true });
          if (out.type === 'exception') throw new Error(out.exceptionDetails.text);
          return plain(out.result);
        },
        navigate: (url) => send('browsingContext.navigate', { context, url, wait: url === 'about:blank' ? 'complete' : 'none' }),
        close: () => send('browsingContext.close', { context }),
        viewport: (width, height, scale) => send('browsingContext.setViewport', { context, viewport: width ? { width, height } : null, devicePixelRatio: width ? scale : null }),
        key(key, code, alt) {
          const value = KEYS[key] || key;
          const keys = alt ? [['keyDown', ALT], ['keyDown', value], ['keyUp', value], ['keyUp', ALT]] : [['keyDown', value], ['keyUp', value]];
          return send('input.performActions', { context, actions: [{ type: 'key', id: 'keys', actions: keys.map(([type, v]) => ({ type, value: v })) }] });
        },
        timezone: (id) => send('emulation.setTimezoneOverride', { contexts: [context], timezone: id || null }),
        screenshot: async () => (await send('browsingContext.captureScreenshot', { context })).data,
      });
    };
  },
};
