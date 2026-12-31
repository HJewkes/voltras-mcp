#!/usr/bin/env node
// load-memory-captures: the banner for a load last seen before a restart, and for a server that is
// stopping, at phone and iPad size (VW-1281).
//
// Usage:
//   npm run build && npm run build:dashboard
//   npm run captures:load-memory -- --out <dir>
//
// The server and the page are real, over a scratch store. The loads are canned in the snapshot
// the page polls; `server-lifecycle.test.ts` proves the real ones. Exits 1 when a line does not
// show its words, is cut off, or is there when it should not be.

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { chromium } from 'playwright-core';

import { getJson, startScenario } from './lib/dashboard-launch.mjs';

const TOUCH = { isMobile: true, hasTouch: true };
const SIZES = {
  iphone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, ...TOUCH },
  'ipad-landscape': { viewport: { width: 1180, height: 820 }, deviceScaleFactor: 2, ...TOUCH },
  'ipad-portrait': { viewport: { width: 820, height: 1180 }, deviceScaleFactor: 2, ...TOUCH },
};
const MINUTE = 60_000;
const load = (side, weightLbs, ageMs) => ({ side, weightLbs, ageMs });
const PAIR = [load('left', 40, 2 * MINUTE), load('right', 40, 2 * MINUTE)];
const SEEN = 'Last seen 2 minutes ago. Check the unit, then reconnect.';
const STATES = {
  'r2-1-both-units': {
    canned: { rememberedLoads: PAIR },
    words: ['May still be loaded: 40 lb each', SEEN],
  },
  'r2-2-one-side': {
    canned: { rememberedLoads: [load('left', 40, 2 * MINUTE)] },
    words: ['Left may still be loaded: 40 lb', SEEN],
  },
  'r2-3-different-weights': {
    canned: { rememberedLoads: [load('left', 40, 2 * MINUTE), load('right', 50, 2 * MINUTE)] },
    words: ['May still be loaded: 40 lb left, 50 lb right', SEEN],
  },
  'r2-4-not-readable': {
    canned: { rememberedLoads: [load('left', null, null), load('right', null, null)] },
    words: ['The units may still be loaded', 'Check the unit, then reconnect.'],
  },
  'r2-5-stopping': {
    canned: { rememberedLoads: PAIR, isStopping: true },
    words: ['Voltras is stopping. The weight may still be on.'],
  },
  // No picture: the page is as it was.
  'nothing-remembered': { canned: { rememberedLoads: [], mayBeLoaded: false }, words: [] },
};
const RUN_TIMEOUT_MS = 90_000;

const at = process.argv.indexOf('--out');
if (at === -1 || process.argv[at + 1] === undefined) throw new Error('--out <dir> is required');
const out = path.resolve(process.argv[at + 1]);

async function openPage(browser, port, size, canned) {
  const context = await browser.newContext(SIZES[size]);
  const page = await context.newPage();
  const served = await getJson(port, '/api/snapshot');
  await page.route('**/api/stream*', (route) => route.abort());
  await page.route('**/api/snapshot', (route) =>
    route.fulfill({ json: { ...served, mayBeLoaded: true, ...canned } }),
  );
  await page.goto(`http://127.0.0.1:${port}/app`);
  await page.locator('[aria-label="Goals"]').first().waitFor();
  await page.evaluate(() => document.fonts.ready);
  return page;
}

/** The text of any line in the banner that is cut off, off the screen or on a third line. */
function faults(banner) {
  const lines = [...banner.querySelectorAll('*')].filter(
    (el) => el.childElementCount === 0 && el.textContent !== '',
  );
  return lines.flatMap((el) => {
    const { left, right, top, bottom, height } = el.getBoundingClientRect();
    const isOut = left < 0 || top < 0 || right > innerWidth || bottom > innerHeight;
    const isLong = height > 2.1 * parseFloat(getComputedStyle(el).lineHeight);
    return isOut || isLong || el.scrollWidth > el.clientWidth + 1 ? [el.textContent] : [];
  });
}

async function shoot(browser, port, size, name) {
  const { canned, words } = STATES[name];
  const page = await openPage(browser, port, size, canned);
  const banner = page.getByTestId('load-banner');
  for (const line of words) await banner.getByText(line, { exact: true }).waitFor();
  if (words.length === 0 && (await banner.count()) !== 0) {
    throw new Error(`${size} ${name}: the banner shows`);
  }
  if ((await page.getByTestId('release-load').count()) !== 0) {
    throw new Error(`${size} ${name}: "Release load" shows with no unit connected`);
  }
  if (words.length > 0) {
    const cut = await banner.evaluate(faults);
    if (cut.length > 0) throw new Error(`${size} ${name}: cut off or too long: ${cut}`);
    await page.screenshot({ path: path.join(out, `${name}-${size}.png`) });
  }
  await page.context().close();
  console.log(`ok ${size} ${name}`);
}

async function main() {
  fs.mkdirSync(out, { recursive: true });
  const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vmcp-load-memory-'));
  const browser = await chromium.launch();
  const env = { VMCP_DASHBOARD_CONTROL: 'workout', HOME: dbDir };
  const scene = await startScenario({ name: 'idle', driver: null }, dbDir, { env });
  try {
    await Promise.all(
      Object.keys(SIZES).map(async (size) => {
        for (const name of Object.keys(STATES)) await shoot(browser, scene.port, size, name);
      }),
    );
  } finally {
    scene.stop();
    await browser.close();
    fs.rmSync(dbDir, { recursive: true, force: true });
  }
}

setTimeout(() => {
  console.error('[load-memory] FAIL: timed out');
  process.exit(1);
}, RUN_TIMEOUT_MS).unref();

main().catch((err) => {
  console.error('[load-memory] FAIL:', err.message);
  process.exit(1);
});
