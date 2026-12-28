// Small DOM helpers. Everything is built with createElement and textContent:
// no HTML strings, so engine text can never become markup.
const SVG_NS = 'http://www.w3.org/2000/svg';
const SVG_TAGS = new Set(['svg', 'path', 'circle', 'rect', 'polyline', 'polygon', 'line', 'g']);

// Elements that carry their own listeners; patch() replaces these whole.
const live = new WeakSet();

export function h(tag, attrs = {}, ...children) {
  const el = SVG_TAGS.has(tag) ? document.createElementNS(SVG_NS, tag) : document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === false || value === null || value === undefined) continue;
    if (key === 'class') el.setAttribute('class', value);
    else if (key === 'text') el.textContent = value;
    else if (key.startsWith('on') && typeof value === 'function') { el.addEventListener(key.slice(2), value); live.add(el); }
    else if (key === 'style' && typeof value === 'object') {
      for (const [prop, v] of Object.entries(value)) el.style.setProperty(prop, v);
    } else if (value === true) el.setAttribute(key, '');
    else el.setAttribute(key, String(value));
  }
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

// Text that came from the disk (file, app and volume names). It is isolated,
// so a right-to-left name cannot reorder the words around it, and invisible
// direction controls are shown, so "report\u202Egpj.exe" cannot pose as
// "reportexe.jpg".
export function visibleName(text) {
  return String(text ?? '').replace(/[\u0000-\u001F\u007F\u200E\u200F\u202A-\u202E\u2066-\u2069]/g,
    (c) => `[U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}]`);
}
export function name(text) {
  return h('bdi', {}, visibleName(text));
}

const keyOf = (node) => node?.dataset?.key || '';

// Make `from` look like `to` while keeping the elements that did not change,
// so focus, scrolling and a screen reader's place survive a redraw. Children
// with data-key are matched by key, others by position.
export function patch(from, to) {
  if (from === to) return from;
  if (from.nodeType === 3 && to.nodeType === 3) {
    if (from.data !== to.data) from.data = to.data;
    return from;
  }
  if (from.nodeName !== to.nodeName || keyOf(from) !== keyOf(to) || live.has(from) || live.has(to)) {
    from.replaceWith(to);
    return to;
  }
  for (const { name: attr } of [...from.attributes]) if (attr !== 'style' && !to.hasAttribute(attr)) from.removeAttribute(attr);
  for (const { name: attr, value } of [...to.attributes]) if (attr !== 'style' && from.getAttribute(attr) !== value) from.setAttribute(attr, value);
  // The page's Content-Security-Policy ignores a style set as an attribute;
  // set through the style object it counts.
  if (from.style.cssText !== to.style.cssText) from.style.cssText = to.style.cssText;
  if (from.nodeName === 'INPUT') {
    from.checked = to.checked;
    from.indeterminate = to.indeterminate;
  }
  patchChildren(from, [...to.childNodes]);
  return from;
}

export function patchChildren(parent, wanted) {
  const keys = new Set(wanted.map(keyOf).filter(Boolean));
  const have = new Map();
  for (const child of [...parent.childNodes]) {
    const key = keyOf(child);
    if (key && !keys.has(key)) child.remove();
    else if (key) have.set(key, child);
  }
  let cursor = parent.firstChild;
  for (const want of wanted) {
    const key = keyOf(want);
    const old = key ? have.get(key) : cursor && !keyOf(cursor) ? cursor : null;
    if (!old) { parent.insertBefore(want, cursor); continue; }
    if (old === cursor) cursor = cursor.nextSibling;
    else parent.insertBefore(old, cursor);
    patch(old, want);
  }
  while (cursor) { const next = cursor.nextSibling; cursor.remove(); cursor = next; }
}

// 16px line icons, 1.4 stroke.
const ICONS = {
  clean: ['M8 1.6v4.6', 'M4.9 6.2h6.2a.7.7 0 0 1 .7.7v2.2H4.2V6.9a.7.7 0 0 1 .7-.7z', 'M4.2 9.1L3 14.3h10l-1.2-5.2', 'M6.4 14.3l.4-2.3', 'M9.6 14.3l-.4-2.3'],
  apps: ['M3 2h2.9a1 1 0 0 1 1 1v2.9a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1z', 'M10.1 2H13a1 1 0 0 1 1 1v2.9a1 1 0 0 1-1 1h-2.9a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1z', 'M3 9.1h2.9a1 1 0 0 1 1 1V13a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-2.9a1 1 0 0 1 1-1z', 'M10.1 9.1H13a1 1 0 0 1 1 1V13a1 1 0 0 1-1 1h-2.9a1 1 0 0 1-1-1v-2.9a1 1 0 0 1 1-1z'],
  purge: ['M8 1.7l5.7 3v6.6L8 14.3l-5.7-3V4.7z', 'M2.5 4.8L8 7.7l5.5-2.9', 'M8 7.7v6.4'],
  installer: ['M8 1.8v7.7', 'M4.9 6.6L8 9.7l3.1-3.1', 'M2.2 10.6v2.3a1 1 0 0 0 1 1h9.6a1 1 0 0 0 1-1v-2.3'],
  status: ['M1.5 8.5h2.7l2-5.5 3.5 10 2-4.5h2.8'],
  analyze: ['M2 3.5h12', 'M2 8h7.5', 'M2 12.5h4'],
  optimize: ['M1.9 4l1.2 1.2 2.2-2.4', 'M1.9 11l1.2 1.2 2.2-2.4', 'M8 4h6', 'M8 11.2h6'],
  history: ['M8 14.2A6.2 6.2 0 1 0 8 1.8a6.2 6.2 0 0 0 0 12.4z', 'M8 4.5V8l2.4 1.5'],
  menu: ['M2.5 4.5h11', 'M2.5 8h11', 'M2.5 11.5h11'],
  check: ['M3.2 8.3l3 3 6.6-6.7'],
  dash: ['M4 8h8'],
  cross: ['M4.2 4.2l7.6 7.6', 'M11.8 4.2l-7.6 7.6'],
  now: ['M8 12.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9z'],
  alert: ['M8 2l6.7 11.7H1.3z', 'M8 6.3v3.4', 'M8 11.7v.1'],
  right: ['M6 3.5L10.5 8 6 12.5'],
  down: ['M3.5 6L8 10.5 12.5 6'],
  up: ['M3.5 10L8 5.5 12.5 10'],
  search: ['M7 11.7a4.7 4.7 0 1 0 0-9.4 4.7 4.7 0 0 0 0 9.4z', 'M10.5 10.5L14 14'],
  lock: ['M4.2 7h7.6a1.2 1.2 0 0 1 1.2 1.2v4.6a1.2 1.2 0 0 1-1.2 1.2H4.2A1.2 1.2 0 0 1 3 12.8V8.2A1.2 1.2 0 0 1 4.2 7z', 'M5.2 7V4.7a2.8 2.8 0 0 1 5.6 0V7'],
  folder: ['M1.7 12.3V3.7a1 1 0 0 1 1-1h3.2l1.5 1.7h5.9a1 1 0 0 1 1 1v6.9a1 1 0 0 1-1 1H2.7a1 1 0 0 1-1-1z'],
  file: ['M3.5 1.7h5.7l3.3 3.3v9.3h-9z', 'M9 1.9v3.3h3.3'],
  reveal: ['M9.6 2.4h4v4', 'M13.4 2.6L7.6 8.4', 'M11.6 9.3v3.3a1 1 0 0 1-1 1H3.4a1 1 0 0 1-1-1V5.4a1 1 0 0 1 1-1h3.3'],
};

export function icon(name, cls = 'icon') {
  const paths = ICONS[name] || [];
  return h('svg', {
    class: cls, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor',
    'stroke-width': '1.4', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true',
  }, paths.map((d) => h('path', { d })));
}

// Say something to a screen reader without showing it. The region lives
// outside #app, so it outlasts every page.
export function announce(text) {
  const region = document.getElementById('announcer');
  if (!region) return;
  // The same sentence twice in a row would not be read again.
  region.textContent = region.textContent === text ? `${text}\u00A0` : text;
}

let toastTimer = null;
export function toast(message, { failed = false } = {}) {
  const region = document.getElementById('toasts');
  if (!region) return;
  clear(region);
  region.append(h('div', { class: `toast${failed ? ' failed' : ''}`, text: message }));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => clear(region), failed ? 8000 : 4000);
}
