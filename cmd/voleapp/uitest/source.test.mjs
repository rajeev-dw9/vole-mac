// Rules for the interface's own files that are quicker to read off the source
// than to see in a browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const UI = new URL('../ui/', import.meta.url);
const read = (path) => readFileSync(new URL(path, UI), 'utf8');
const scripts = readdirSync(new URL('js/', UI), { recursive: true }).map(String).filter((f) => f.endsWith('.js'));
const js = Object.fromEntries(scripts.map((f) => [f, read(`js/${f}`)]));
const css = read('app.css').replace(/\/\*[^]*?\*\//g, '');
const html = read('index.html');
const everything = `${Object.values(js).join('\n')}\n${html}`;
const code = Object.fromEntries(Object.entries(js).map(([f, s]) => [f, s.replace(/^\s*\/\/.*$/gm, '')]));
const tests = readdirSync(new URL('.', import.meta.url), { recursive: true }).map(String).filter((f) => f.endsWith('.mjs') && !f.startsWith('source'))
  .map((f) => readFileSync(new URL(f, import.meta.url), 'utf8')).join('\n');
const word = (w) => new RegExp(`(?<![\\w$-])${w.replace(/[$-]/g, '\\$&')}(?![\\w$-])`, 'g');
const uses = (text, w) => (text.match(word(w)) ?? []).length;

test('every file in ui/ is used', () => {
  for (const file of readdirSync(UI, { recursive: true }).map(String).filter((f) => /\.\w+$/.test(f) && f !== 'index.html')) {
    const name = file.split('/').at(-1);
    assert.ok(everything.includes(name), file);
  }
});

test('nothing is exported, imported or drawn for nobody', () => {
  const left = [];
  for (const [file, text] of Object.entries(code)) {
    const others = Object.entries(code).filter(([f]) => f !== file).map(([, t]) => t).join('\n');
    for (const [, name] of text.matchAll(/^export (?:async )?(?:function|const|class|let) (\w+)/gm)) {
      // Used here only: then it is exported for a test, or by mistake.
      if (!uses(others, name) && (uses(text, name) < 2 || !uses(tests, name))) left.push(`${file}: ${name}`);
    }
    for (const [, names] of text.matchAll(/^import \{([^}]+)\}/gm)) {
      for (const name of names.split(',').map((n) => n.trim().split(' as ').at(-1)).filter(Boolean)) if (uses(text, name) < 2) left.push(`${file}: import ${name}`);
    }
  }
  const icons = /const ICONS = \{([^]*?)\n\};/.exec(js['dom.js'])[1];
  for (const [, name] of icons.matchAll(/^ {2}(\w+):/gm)) if (!new RegExp(`['"]${name}['"]`).test(everything)) left.push(`icon ${name}`);
  for (const [, name] of css.matchAll(/\.([a-zA-Z][\w-]*)/g)) if (!new RegExp(`(?<![\\w-])${name}(?![\\w-])`).test(everything)) left.push(`class ${name}`);
  const defined = new Set([...css.matchAll(/(--[\w-]+)\s*:/g)].map(([, v]) => v));
  for (const v of defined) if (!`${css}${everything}`.includes(`var(${v}`)) left.push(`never used ${v}`);
  for (const [, v] of css.matchAll(/var\((--[\w-]+)(?=\))/g)) if (!defined.has(v) && !everything.includes(`'${v}'`)) left.push(`not defined ${v}`);
  assert.deepEqual([...new Set(left)], []);
});

test('words on the page have curly apostrophes', () => {
  for (const [file, text] of Object.entries(code)) assert.doesNotMatch(text, /[a-z]\\'[a-z]|"[^"\n]*[a-z]'(?:s|t|re|ll) [^"\n]*"|`[^`\n]*[a-z]'(?:s|t|re|ll) [^`\n]*`/, file);
});

test('no markup from strings, no other host, no storage beside the page token', () => {
  for (const [file, text] of Object.entries(code)) {
    assert.doesNotMatch(text, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function|javascript:|DOMParser/, file);
    assert.doesNotMatch(text.replaceAll('http://www.w3.org/2000/svg', ''), /https?:\/\/|wss?:\/\//, file);
    assert.doesNotMatch(text, /localStorage|indexedDB|document\.cookie|sendBeacon/, file);
  }
  assert.doesNotMatch(css + html, /https?:|@import|url\(/);
});

// The oldest Safari that is supported. Firefox and Chromium of that age know
// all of this too.
test('nothing newer than Safari 16.4', () => {
  const later = {
    'Object.groupBy (17.4)': /Object\.groupBy|Map\.groupBy/, 'Promise.withResolvers (17.4)': /withResolvers/, 'popover (17)': /popover|showPopover/,
    'Set methods (17)': /\.(isSubsetOf|isSupersetOf|symmetricDifference|isDisjointFrom)\(/, 'AbortSignal.any (17.4)': /AbortSignal\.any/, 'Array.fromAsync': /fromAsync/,
    'iterator helpers (18.4)': /\.(values|keys|entries)\(\)\.(map|filter|take|drop|reduce|some|every|toArray|flatMap)\(/, 'Promise.try': /Promise\.try/,
    'checkVisibility (17.4)': /checkVisibility/, 'URL.canParse (17)': /canParse/, 'requestIdleCallback': /requestIdleCallback/, 'view transitions (18)': /startViewTransition/,
  };
  for (const [what, pattern] of Object.entries(later)) assert.doesNotMatch(Object.values(code).join('\n'), pattern, what);
  assert.doesNotMatch(css, /light-dark\(|@starting-style|@scope|@layer|field-sizing|interpolate-size|anchor\(|:popover-open|\bfrom var\(/);
  // Nested rules came with 16.5.
  let depth = 0;
  for (const line of css.split('\n')) {
    for (const c of line) { if (c === '{') depth += 1; else if (c === '}') depth -= 1; }
    assert.doesNotMatch(line, /^\s*&/);
    assert.ok(depth <= 2, line);
  }
});

test('the colours of both themes can be read', () => {
  const block = (start) => { const at = css.indexOf(start); return Object.fromEntries([...css.slice(at, css.indexOf('}', at)).matchAll(/--([\w]+): (#[0-9A-F]{6})/g)].map(([, k, v]) => [k, v])); };
  const light = block(':root {'), system = block(':root:not([data-theme="light"])'), dark = block(':root[data-theme="dark"]');
  assert.deepEqual(system, dark, 'the forced dark theme is the system\'s');
  assert.deepEqual(Object.keys(dark).sort(), Object.keys(light).sort());
  const lum = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((t, c, i) => t + c * [0.2126, 0.7152, 0.0722][i], 0);
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  for (const [name, t] of Object.entries({ light, dark })) {
    const text = [['t1', 'bg side hover sel rowsel btn warnbg'], ['t2', 'bg side hover sel rowsel btn warnbg'], ['t3', 'bg side hover rowsel btn'], ['acc', 'bg'], ['onacc', 'acc'], ['warn', 'bg rowsel warnbg'], ['redtx', 'bg rowsel btn'], ['onred', 'red']];
    for (const [fore, backs] of text) for (const back of backs.split(' ')) assert.ok(ratio(t[fore], t[back]) >= 4.5, `${name}: ${fore} on ${back} is ${ratio(t[fore], t[back]).toFixed(2)}`);
    for (const [fore, back] of [['ctl', 'bg'], ['bar', 'track'], ['acc', 'track'], ['acc', 'side'], ['warnfill', 'track']]) assert.ok(ratio(t[fore], t[back]) >= 3, `${name}: ${fore} on ${back} is ${ratio(t[fore], t[back]).toFixed(2)}`);
  }
});

test('the only thing called Mole is what Vole is a fork of', () => {
  for (const [file, text] of [...Object.entries(js), ['app.css', css], ['index.html', html]]) assert.doesNotMatch(text.replace(/^\s*\/\/.*$/gm, '').replace(/\bMOLE_\w+/g, ''), /\bMole\b/, file);
});
