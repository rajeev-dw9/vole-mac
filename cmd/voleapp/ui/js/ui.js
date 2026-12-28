// The parts every page is made of (design/DESIGN.md, "Skeleton" and
// "Components"). cmd/voleapp/README.md lists them with their options.
import {
  h, clear, icon, name as isolated, visibleName, announce, toast,
} from './dom.js';
import { formatPercent } from './format.js';

// Sentences can quote the engine, and with it a name from the disk.
const said = (text) => (typeof text === 'string' ? visibleName(text) : text);
const append = (el, content) => { el.append(...[content].flat(Infinity).filter((x) => x !== null && x !== undefined && x !== false && x !== '')); return el; };

export function button(label, { primary = false, small = false, onClick, disabled = false, title, refresh = false } = {}) {
  return h('button', {
    type: 'button',
    class: `btn${primary ? ' primary' : ''}${small ? ' small' : ''}`,
    disabled, title, onclick: onClick,
    'data-refresh': refresh, // the button Option-R presses
  }, label);
}

// A headline that travels with a page's content. setBody() lifts it into the
// band, so a view can bring its own headline: [head({...}), table.el].
class Head {
  constructor(parts) { this.parts = parts; this.listener = null; }

  set(parts) { this.parts = { ...this.parts, ...parts }; this.listener?.(this.parts); }
}
export function head(parts) { return new Head(parts); }

// The page frame: title bar, band, tool row, content, status line.
// Returns the setters a page fills it with. `lede` stands in the band until
// the page sets a headline.
export function pageShell(main, { title, lede = '' } = {}) {
  clear(main);
  const headIcon = h('span', { class: 'head-icon' });
  const headText = h('span', {});
  const headline = h('h2', { class: 'headline', tabindex: '-1' }, headIcon, headText);
  const line = h('p', { class: 'line' });
  const buttons = h('div', { class: 'band-buttons' });
  const tools = h('div', { class: 'tools', hidden: true });
  const body = h('div', { class: 'column' });
  const left = h('span', { class: 'left' });
  const right = h('span', { class: 'right' });
  const top = h('div', { class: 'top' },
    h('header', { class: 'titlebar' }, h('h1', { id: 'page-title' }, title)),
    h('div', { class: 'band' }, h('div', { class: 'band-text' }, headline, line), buttons),
    tools);
  const scroller = h('div', { class: 'scroller' }, top, body);
  const page = h('section', { class: 'page', 'aria-labelledby': 'page-title' }, scroller,
    h('footer', { class: 'statusline' }, left, right));
  main.append(page);
  document.title = `${title} - Vole`;

  // The column headers stick right under the band, whatever its height.
  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(() => scroller.style.setProperty('--top', `${top.offsetHeight}px`)).observe(top);
  }
  scroller.addEventListener('scroll', () => page.classList.toggle('scrolled', scroller.scrollTop > 0), { passive: true });

  // Swap content without leaving the keyboard on nothing: if the focused
  // control goes away, the headline (what the page now says) takes over.
  function keepingFocus(change) {
    const inside = page.contains(document.activeElement);
    change();
    if (inside && !page.contains(document.activeElement)) headline.focus({ preventScroll: true });
  }

  let current = null;
  function setHead(parts = {}) {
    if (current) current.listener = null;
    current = null;
    paintHead(parts);
  }
  function paintHead({ headline: words = title, line: more = lede, tone = '' }) {
    clear(headIcon);
    headIcon.hidden = !tone;
    headIcon.className = `head-icon ${tone}`;
    if (tone) headIcon.append(icon(tone === 'failed' ? 'cross' : 'alert'));
    if (words instanceof Node || Array.isArray(words)) append(clear(headText), words);
    else if (headText.textContent !== said(words)) headText.textContent = said(words);
    if (more instanceof Node || Array.isArray(more)) append(clear(line), more);
    else if (line.textContent !== said(more)) line.textContent = said(more);
    line.hidden = !line.firstChild;
  }
  function setButtons(...list) {
    const next = list.flat().filter(Boolean);
    if (next.length === buttons.children.length && next.every((b, i) => b === buttons.children[i])) return;
    keepingFocus(() => buttons.replaceChildren(...next));
  }
  function setStatus(leftText = '', rightText = '') {
    append(clear(left), said(leftText));
    append(clear(right), said(rightText));
  }
  paintHead({});

  return {
    body,
    scroller,
    setHead,
    setButtons,
    setStatus,
    // One row under the band for search, switches and breadcrumbs; it stays
    // in place while the table scrolls.
    setTools(...nodes) {
      const next = nodes.flat().filter(Boolean);
      keepingFocus(() => tools.replaceChildren(...next));
      tools.hidden = !next.length;
    },
    setBody(...nodes) {
      const all = nodes.flat(Infinity).filter(Boolean);
      const lifted = all.find((n) => n instanceof Head);
      setHead(lifted?.parts);
      if (lifted) { current = lifted; lifted.listener = paintHead; }
      keepingFocus(() => body.replaceChildren(...all.filter((n) => !(n instanceof Head))));
      scroller.scrollTop = 0;
    },
    // Say the headline and the line aloud, once, when a result arrives.
    announceHead() { announce([headText.textContent, line.textContent].filter(Boolean).join('. ').replace(/\.\. /g, '. ')); },
  };
}

// A known figure or an icon at the right of a sidebar row; '' takes it away.
export function setNavFigure(id, content = '', label = '') {
  const slot = document.querySelector(`[data-nav-figure="${CSS.escape(id)}"]`);
  if (!slot) return;
  const same = !(content instanceof Node) && slot.childElementCount === 0 && slot.textContent === content;
  if (!same) append(clear(slot), content);
  slot.title = label;
}

// ---------------------------------------------------------------- pieces

// For two or more problems (one alone is the page's headline).
export function notice({ title, text, action = null }) {
  return h('div', { class: 'notice' },
    icon('alert'),
    h('p', {}, h('strong', {}, said(title)), ' ', said(text)),
    action);
}

export function searchField({ label = 'Search', value = '', onInput }) {
  const input = h('input', {
    type: 'search', placeholder: label, 'aria-label': label, value, 'data-search': true,
    spellcheck: 'false', autocomplete: 'off', oninput: (e) => onInput(e.target.value),
  });
  return h('div', { class: 'search' }, icon('search'), input);
}

export function textField({ label, value = '', placeholder = '', onEnter }) {
  return h('input', {
    class: 'field', type: 'text', 'aria-label': label, placeholder, value, spellcheck: 'false', autocomplete: 'off',
    onkeydown: (e) => { if (e.key === 'Enter' && e.target.value.trim()) onEnter(e.target.value.trim()); },
  });
}

// A choice between two or three views. options: [{id, label}].
export function segmented({ label, options, value, onChange }) {
  const buttons = options.map((o) => h('button', {
    type: 'button', 'aria-pressed': String(o.id === value),
    onclick: () => {
      buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(options[i].id === o.id)));
      onChange(o.id);
    },
  }, o.label));
  return h('div', { class: 'segmented', role: 'group', 'aria-label': label }, buttons);
}

// Breadcrumb for the tool row. parts: [{label, onClick, title}], the last is
// here; title is the full name where the label is short.
export function breadcrumb(parts, label = 'Folder') {
  return h('nav', { class: 'crumbs', 'aria-label': label }, h('ol', {}, parts.map((p, i) => h('li', {},
    i ? icon('right', 'icon tiny') : null,
    i === parts.length - 1
      ? h('span', { class: 'here', 'aria-current': 'location', title: visibleName(p.label) }, isolated(p.label))
      : h('button', { type: 'button', class: 'link', onclick: p.onClick, title: visibleName(p.title || p.label), 'aria-label': p.title ? visibleName(p.title) : null }, isolated(p.label))))));
}

// How full something is. mark: percent where Vole starts to warn.
export function meterBar({ percent, label, tone = '', mark = null }) {
  const p = Math.max(0, Math.min(100, Number(percent) || 0));
  return h('div', { class: `meter${tone ? ` ${tone}` : ''}`, role: 'img', 'aria-label': `${label}: ${formatPercent(p)}` },
    h('span', { style: { width: `${p}%` } }),
    mark === null ? null : h('i', { style: { left: `${mark}%` } }));
}

// Recent values, newest at the right, with a dot on the last one. max: the
// top of the scale; without it the largest value is the top. points: how many
// values the whole width stands for, so a line that has just begun grows in
// from the right instead of being stretched.
export function sparkline({ values, label, max = 0, points = 0 }) {
  const v = (Array.isArray(values) ? values : []).map(Number).filter(Number.isFinite);
  if (v.length < 2) return null;
  const top = Math.max(max, ...v, 1e-9);
  const x = (i) => 100 - ((v.length - 1 - i) / (Math.max(points, v.length) - 1)) * 100;
  const y = (n) => 22 - (Math.max(0, n) / top) * 20;
  return h('span', { class: 'spark', role: 'img', 'aria-label': label },
    h('svg', { viewBox: '0 0 100 24', preserveAspectRatio: 'none', 'aria-hidden': 'true' },
      h('polyline', { points: v.map((n, i) => `${x(i).toFixed(2)},${y(n).toFixed(2)}`).join(' ') })),
    h('i', { style: { top: `${(y(v.at(-1)) / 24) * 100}%` } }));
}

// The opened part of a row: what it is, what happens if it goes, its paths.
// facts: [[label, text]]; paths: [{path, size, note}]; more: how many are not shown.
export function detailView({ facts = [], paths = [], more = 0, actions = [] }) {
  const rows = facts.filter(([, v]) => v);
  return h('div', { class: 'detail-view' },
    rows.length ? h('dl', {}, rows.map(([k, v]) => [h('dt', {}, said(k)), h('dd', {}, said(v))])) : null,
    paths.length ? h('ul', { class: 'paths' }, paths.map((p) => h('li', {},
      h('span', { class: 'mono' }, isolated(p.path)),
      p.note ? h('span', { class: 'note' }, p.note) : null,
      p.size ? h('span', { class: 'num' }, p.size) : null)),
    more > 0 ? h('li', { class: 'more' }, `and ${more} more`) : null) : null,
    actions.length ? h('div', { class: 'detail-actions' }, actions) : null);
}

// One quiet sentence under a table, or where a table would be.
export function footnote(...content) { return h('p', { class: 'footnote' }, content); }

// The command the page asks the person to paste, with a Copy button.
export function commandBox(command) {
  // Each --option stays on one line; a break at its hyphens reads as two words.
  const words = command.split(' ').flatMap((w, i) => [i ? ' ' : null, w.startsWith('--') ? h('span', { class: 'option' }, w) : w]);
  const code = h('pre', { class: 'command mono', tabindex: '0' }, words);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      toast('Copied.');
    } catch {
      const range = document.createRange();
      range.selectNodeContents(code);
      const sel = getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      toast('Selected. Press Command-C to copy.');
    }
  };
  return h('div', { class: 'command-box' }, code, button('Copy', { small: true, onClick: copy }));
}

// The engine's own text, always available. It names files too, so what turns
// the reading direction is made visible, line by line.
export function disclosure(label, text) {
  return h('details', { class: 'disclosure' },
    h('summary', {}, icon('right', 'icon small'), label),
    h('pre', { class: 'report mono', tabindex: '0' }, String(text ?? '').split('\n').map(visibleName).join('\n')));
}

// ---------------------------------------------------------------- dialogs

let openDialog = null;
// Close whatever dialog is open, as if it had been cancelled. Leaving a page
// does this, so a confirmation never outlives the list it was about.
export function closeDialog() { openDialog?.close('cancel'); }

function showDialog(dialog, onClose) {
  closeDialog();
  openDialog = dialog;
  dialog.addEventListener('close', () => {
    if (openDialog === dialog) openDialog = null;
    dialog.remove();
    onClose?.(dialog.returnValue);
  });
  // A click on the dimmed page is a cancel.
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close('cancel'); });
  document.body.append(dialog);
  const more = () => dialog.classList.toggle('more', dialog.scrollHeight - dialog.clientHeight - dialog.scrollTop > 1);
  dialog.addEventListener('scroll', more, { passive: true });
  if (typeof ResizeObserver === 'function') new ResizeObserver(more).observe(dialog);
  dialog.showModal();
  more();
}

// Asks before a permanent action; resolves true only on the red button.
//   title: the question with the amount; lines: what happens, in sentences;
//   items: [{name, size}] the largest, plus a remainder row so it adds up;
//   notes: small print, a string or {icon, text}; confirmLabel: "Remove 7.56 GB".
//   danger: false draws the blue button, for actions that remove nothing.
// Cancel has the focus, Escape cancels, Enter never presses the red button.
export function confirmDialog({ title, lines = [], items = [], notes = [], confirmLabel, danger = true }) {
  return new Promise((resolve) => {
    const cancel = button('Cancel', { onClick: () => dialog.close('cancel') });
    const go = h('button', {
      type: 'button', class: `btn ${danger ? 'destructive' : 'primary'}`, onclick: () => dialog.close('confirm'),
      onkeydown: (e) => { if (danger && e.key === 'Enter') e.preventDefault(); },
    }, confirmLabel);
    const dialog = h('dialog', { class: 'dialog', role: 'alertdialog', 'aria-labelledby': 'dialog-title', 'aria-describedby': 'dialog-text' },
      h('div', { class: 'dialog-inner' },
        h('h2', { id: 'dialog-title' }, title),
        h('div', { id: 'dialog-text' },
          lines.filter(Boolean).map((t) => h('p', {}, said(t))),
          items.length ? h('ul', { class: 'dialog-items' }, items.map((it) => h('li', { class: it.rest ? 'rest' : null },
            h('span', {}, isolated(it.name)), h('span', { class: 'num' }, it.size)))) : null,
          notes.filter(Boolean).map((n) => h('p', { class: 'dialog-note' }, n.icon ? icon(n.icon) : null, h('span', {}, said(n.text ?? n))))),
        h('div', { class: 'dialog-buttons' }, cancel, go)));
    showDialog(dialog, (value) => resolve(value === 'confirm'));
    cancel.focus();
  });
}

// A dialog that only tells something. content: nodes.
export function infoDialog({ title, content, closeLabel = 'Close', icon: mark = null }) {
  const close = button(closeLabel, { onClick: () => dialog.close('cancel') });
  const dialog = h('dialog', { class: 'dialog', 'aria-labelledby': 'dialog-title' },
    h('div', { class: 'dialog-inner' },
      h('div', { class: 'dialog-head' }, mark, h('h2', { id: 'dialog-title' }, title)),
      content,
      h('div', { class: 'dialog-buttons' }, close)));
  showDialog(dialog);
  close.focus();
}

// ---------------------------------------------------------------- messages

// A page that only tells something: the first sentence stands in the band.
export function messageView(title, text, { failed = false, command = '', extra = null } = {}) {
  const [first = '', ...rest] = [text].flat().filter(Boolean);
  return [head({ headline: title, line: first, tone: failed ? 'failed' : '' }),
    rest.length || command || extra ? h('div', { class: 'prose' }, rest.map((t) => h('p', {}, said(t))), command ? commandBox(command) : null, extra) : null];
}

export function notesList(notes) {
  return notes?.length ? h('ul', { class: 'notes' }, notes.map((n) => h('li', {}, n))) : null;
}
