// Every page and state (states.mjs) in a normal window, in the smallest one
// and at 200% in the smallest one. One file per part, so they run side by side.
import assert from 'node:assert/strict';
import { browserTests } from './harness.mjs';
import { lookOver } from './checks.mjs';
import { STATES, openState } from '../states.mjs';

export const SIZES = [[1100, 760], [760, 600], [700, 500], [350, 250, 2]];

export function layoutTests(part) {
  browserTests(Object.fromEntries(STATES[part].map((state) => [state.name, async (tab, open, app) => {
    await openState(tab, app, state);
    for (const size of SIZES) {
      await tab.size(...size);
      assert.deepEqual(await tab.evaluate(lookOver), [], `at ${size[0]} by ${size[1]}`);
    }
  }])));
}
