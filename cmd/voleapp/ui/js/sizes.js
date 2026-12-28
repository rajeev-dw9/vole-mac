// The sizes Analyze shows, kept while the app is open, by folder ('' is the
// overview). The engine keeps its own sizes for days, so this file also
// decides when to have it measure again.
import { api } from './api.js';

const results = new Map();
// Set once a command was handed to Terminal: from then on a size from before
// it counts for nothing. measured: the folders measured anew since then.
let changed = false;
let measured = new Set();
let round = 0;

function measuredSince(path) {
  // A folder's own subfolders are measured with it; the overview's are not.
  for (const done of measured) {
    if (path === done || (done && path.startsWith(done.endsWith('/') ? done : `${done}/`))) return true;
  }
  return false;
}

export const sizes = {
  get: (path) => results.get(path)?.result,
  // When a result on hand was measured, or null if the engine may have used
  // sizes it had kept.
  measuredAt: (path) => results.get(path)?.at ?? null,

  // fresh: "Measure again".
  async measure(path, { fresh = false, signal } = {}) {
    const mine = round;
    // The overview tells the engine nothing about the folders below it, so a
    // folder opened after a fresh overview is measured anew too.
    if (fresh && path === '') measured = new Set();
    const anew = fresh || ((changed || measured.has('')) && !measuredSince(path));
    const result = await api.post('/api/analyze', { path, fresh: anew }, { signal });
    if (mine !== round) return result; // out of date already: show, do not keep
    // After "Measure again" the other folders may hold the size this one had
    // before. Without it, all that is kept here is from the same round.
    if (fresh) results.clear();
    if (anew) measured.add(path);
    results.set(path, { result, at: anew ? Date.now() : null });
    return result;
  },

  // Terminal was asked to remove something.
  forget() {
    results.clear();
    measured = new Set();
    changed = true;
    round += 1;
  },
};
