// The mark beside Status in the sidebar: the one problem that is still there
// after the page is left. Every page that reads /api/status hands its reading
// in, so the sidebar never contradicts the page beside it.
import { h, icon, visibleName } from './dom.js';
import { lastingProblem } from './model.js';
import { setNavFigure } from './ui.js';

let shown = null;

export function markStatus(vm) {
  const before = shown?.title;
  shown = lastingProblem(vm, shown);
  // Drawn only when it changes: Status hands in a reading every two seconds.
  if (shown?.title === before) return;
  const title = visibleName(shown?.title);
  setNavFigure('status', shown && h('span', {}, icon('alert'), h('span', { class: 'visually-hidden' }, title)), title);
}
