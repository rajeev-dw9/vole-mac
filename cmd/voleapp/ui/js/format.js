// Formatters. Pure functions, tested with `node --test`.

// The space before a unit never breaks.
const NB = '\u00A0';
const UNKNOWN = 'Not known';

const isNumber = (v) => v !== null && v !== '' && typeof v !== 'boolean' && Number.isFinite(Number(v));

// Three significant figures: 1.64, 26.4, 457.
function three(v) {
  return v.toFixed(v < 9.995 ? 2 : v < 99.95 ? 1 : 0);
}

// Storage, base 1000: three significant figures for GB and TB, whole MB and
// KB. A value that would round up to 1000 moves to the next unit.
export function formatBytes(bytes) {
  const n = Number(bytes);
  if (!isNumber(bytes) || n < 0) return UNKNOWN;
  if (n >= 999.5e9) return `${three(n / 1e12)}${NB}TB`;
  if (n >= 999.5e6) return `${three(n / 1e9)}${NB}GB`;
  if (n >= 999.5e3) return `${Math.round(n / 1e6)}${NB}MB`;
  if (n >= 999.5) return `${Math.round(n / 1e3)}${NB}KB`;
  return `${Math.round(n)}${NB}B`;
}

// Memory, base 1024, as it is sold and as the engine prints it: a 16 GB Mac
// has 16.0 GB, not 17.2.
export function formatMemory(bytes) {
  const n = Number(bytes);
  if (!isNumber(bytes) || n < 0) return UNKNOWN;
  const gb = n / 2 ** 30;
  if (gb >= 0.9995) return `${three(gb)}${NB}GB`;
  if (n >= 2 ** 20) return `${Math.round(n / 2 ** 20)}${NB}MB`;
  return `${Math.round(n / 1024)}${NB}KB`;
}

// "7.90GB+" -> { value: "7.90", unit: "GB", plus: true }; null if it is not a size.
export function splitSize(text) {
  const m = /^\s*(\d+(?:\.\d+)?)\s?(TB|GB|MB|KB|B|T|G|M|K)(\+?)\s*$/.exec(String(text ?? ''));
  if (!m) return null;
  return { value: m[1], unit: m[2], plus: m[3] === '+' };
}

const UNIT_BYTES = { T: 1e12, G: 1e9, M: 1e6, K: 1e3, B: 1 };
// The engine's size text in bytes; null if it is not a size.
export function sizeBytes(text) {
  const s = splitSize(text);
  return s ? Number(s.value) * UNIT_BYTES[s.unit[0]] : null;
}

// The engine's size text, written the page's way: "12.60GB+" -> "12.6 GB+".
// Text that is not a size is returned unchanged.
export function spaceSize(text) {
  const s = splitSize(text);
  return s ? `${formatBytes(sizeBytes(text))}${s.plus ? '+' : ''}` : String(text ?? '');
}

// A size taken apart by numeral() (model.js), in one piece: "15.6 GB+". The
// plus says the engine gave a lower limit.
export function joinSize({ value, unit = '', plus = false }) {
  return [value, unit].filter(Boolean).join(NB) + (plus ? '+' : '');
}

export function plural(n, one, many = `${one}s`) {
  return `${formatCount(n)} ${Number(n) === 1 ? one : many}`;
}

export function formatCount(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return '0';
  return Math.round(v).toLocaleString('en-US');
}

export function formatPercent(value, digits = 0) {
  const v = Number(value);
  if (!isNumber(value)) return UNKNOWN;
  return `${Math.max(0, v).toFixed(digits)}%`;
}

// Megabytes per second, as the status JSON gives them.
export function formatRate(mbs) {
  const v = Number(mbs);
  if (!isNumber(mbs) || v < 0) return UNKNOWN;
  if (v >= 0.9995) return `${v >= 99.95 ? Math.round(v) : v.toFixed(1)}${NB}MB/s`;
  return `${Math.round(v * 1000)}${NB}KB/s`;
}

export function formatDuration(ms) {
  const s = Math.max(0, Math.round(Number(ms) / 1000));
  if (!Number.isFinite(s)) return '';
  if (s < 60) return `${s}${NB}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}${NB}min ${s % 60}${NB}s`;
  return `${Math.floor(m / 60)}${NB}h ${m % 60}${NB}min`;
}

export function formatTemp(celsius) {
  const v = Number(celsius);
  if (!Number.isFinite(v) || v <= 0) return UNKNOWN;
  return `${Math.round(v)}${NB}°C`;
}

// Replace the home folder with "~" for display.
export function tildePath(path, home) {
  const p = String(path ?? '');
  if (home && (p === home || p.startsWith(`${home}/`))) return `~${p.slice(home.length)}`;
  return p;
}

// The history JSON carries timestamps in two shapes: "2026-05-24 10:00:01"
// (local time) and "2026-05-24T10:00:03+0000". Returns a Date or null.
export function parseEngineTime(text) {
  const t = String(text ?? '').trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/.exec(t);
  if (m) {
    const d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})([+-])(\d{2}):?(\d{2})$/.exec(t);
  if (m) {
    const d = new Date(`${m[1]}T${m[2]}${m[3]}${m[4]}:${m[5]}`);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(t);
  return t && !Number.isNaN(d.getTime()) ? d : null;
}

export function formatWhen(text, now = new Date()) {
  const d = parseEngineTime(text);
  if (!d) return String(text ?? '');
  const sameDay = d.toDateString() === now.toDateString();
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  if (sameDay) return `Today ${time}`;
  const date = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
  return `${date}, ${time}`;
}

// An error or a note of the engine, written as a sentence.
export function sentence(text) {
  const t = String(text ?? '').trim();
  return t && `${t.charAt(0).toUpperCase()}${t.slice(1)}${/[.!?…]$/.test(t) ? '' : '.'}`;
}

// "Scanned just now", "Scanned 4 minutes ago" (for the status line).
export function formatAgo(ms) {
  const min = Math.floor(Number(ms) / 60000);
  if (!Number.isFinite(min) || min < 1) return 'just now';
  if (min < 60) return `${plural(min, 'minute')} ago`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `${plural(hours, 'hour')} ago`;
  return `${plural(Math.floor(hours / 24), 'day')} ago`;
}

export function clamp(v, lo, hi) {
  const n = Number(v);
  if (!Number.isFinite(n)) return lo;
  return Math.min(hi, Math.max(lo, n));
}
