// Pictures of every page in every state (states.mjs), light and dark, in the
// default window and in the smallest one, with the fake engine.
//
//   node uitest/screenshots.mjs <out-dir> [name-filter] [part]
//
// Writes <out-dir>/light/<name>.png, <out-dir>/dark/<name>.png and the same
// with "-small". name-filter is a regular expression on the name; part is one
// of clean, free and rest, to take them side by side.
// The browser gets a throwaway profile; your own profile is never touched.
// Set VOLE_SHOT_BROWSER to use something other than brave-browser.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { has, sleep, withBrowser } from './browser.mjs';
import { startApp } from './browser/harness.mjs';
import { STATES, openState } from './states.mjs';

const [outDir, filter = '', part = ''] = process.argv.slice(2);
if (!outDir) {
  console.error('usage: node screenshots.mjs <out-dir> [name-filter] [part]');
  process.exit(2);
}
for (const scheme of ['light', 'dark']) mkdirSync(join(outDir, scheme), { recursive: true });

const app = await startApp();
try {
  await withBrowser(async ({ newTab }) => {
    const tab = await newTab();
    await tab.goto(app.url);
    await tab.waitFor(has('.headline'), 'the app to start');
    for (const state of (part ? STATES[part] : Object.values(STATES).flat())) {
      if (!new RegExp(filter).test(state.name)) continue;
      try {
        await tab.size(1100, 760);
        await openState(tab, app, state);
        for (const [suffix, width, height] of [['', 1100, 760], ['-small', 700, 500]]) {
          await tab.size(width, height);
          for (const scheme of ['light', 'dark']) {
            await tab.scheme(scheme);
            await sleep(200); // fills ease over 150 ms
            const data = await tab.screenshot();
            writeFileSync(join(outDir, scheme, `${state.name}${suffix}.png`), Buffer.from(data, 'base64'));
          }
        }
        console.log(`wrote ${state.name}`);
      } catch (err) {
        process.exitCode = 1;
        console.error(`FAILED ${state.name}: ${err.message}`);
      }
    }
  });
} finally {
  await app.stop();
}
