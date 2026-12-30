#!/usr/bin/env node
// loaded-weight-captures: the load on the units before the first set, at every size the wall is
// used at (VW-1176). It is a safety readout, so nothing may cut it off or cover it.
//
// Usage:
//   npm run build && npm run build:dashboard
//   npm run captures:loaded-weight -- --out <dir>
//
// Boots the real server on a scratch store and answers the page's snapshot and plan from
// `scripts/lib/bar-load-states.mjs`. Each size also runs with one text line less height, so the
// heading can gain a line without covering the load. Every state writes its PNG before it is
// checked, so a failing run still leaves the pictures. Exits 1 when any state is wrong.

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { chromium } from 'playwright-core';

import { WAITING_PLAN, WAITING_STATES } from './lib/bar-load-states.mjs';
import { sleep, startScenario } from './lib/dashboard-launch.mjs';

const SIZES = [
  { name: 'ipad-landscape', width: 1180, height: 820 },
  { name: 'ipad-portrait', width: 820, height: 1180 },
  // Safari's own bars take this much off the same iPad and phone.
  { name: 'ipad-landscape-browser', width: 1180, height: 730 },
  { name: 'phone', width: 390, height: 844 },
  { name: 'phone-browser', width: 390, height: 664 },
  { name: 'wall', width: 1920, height: 1080 },
];
const SPARE_LINE_PX = 24;
const SETTLE_MS = 300;
const RENDER_TIMEOUT_MS = 15_000;

function outDir(argv) {
  const at = argv.indexOf('--out');
  if (at === -1 || argv[at + 1] === undefined) throw new Error('--out <dir> is required');
  return path.resolve(argv[at + 1]);
}

/** Wait out the frames before the stage has measured itself, whose layout nobody sees. */
async function settled(page) {
  const layout = () =>
    page.getByTestId('empty-live-stage').evaluate((stage) =>
      [...stage.querySelectorAll('*')]
        .map((el) => {
          const { left, top, width, height } = el.getBoundingClientRect();
          return [left, top, width, height].map(Math.round).join();
        })
        .join(' '),
    );
  const deadline = Date.now() + RENDER_TIMEOUT_MS;
  let last = await layout();
  while (Date.now() < deadline) {
    await sleep(SETTLE_MS);
    const now = await layout();
    if (now === last) return;
    last = now;
  }
  throw new Error('the stage never settled');
}

/** A disconnected page has no load and no heading to wait for, so it has its own title. */
async function stageShown(page, state) {
  if (state.load === null) {
    await page.getByText('No Voltra connected').waitFor({ timeout: RENDER_TIMEOUT_MS });
    return;
  }
  await page.getByText('Loaded', { exact: true }).waitFor({ timeout: RENDER_TIMEOUT_MS });
  await page.getByTestId('exercise-header').getByText('8', { exact: true }).waitFor();
}

async function openState(browser, port, state, { width, height }) {
  const page = await browser.newPage({ viewport: { width, height } });
  await page.route('**/api/snapshot', (route) => route.fulfill({ json: state.snapshot }));
  await page.route('**/api/session-plan', (route) =>
    route.fulfill({ json: { plan: WAITING_PLAN } }),
  );
  // The live stream would push the server's own empty snapshot over the state's.
  await page.route('**/api/stream', (route) => route.abort());
  await page.goto(`http://127.0.0.1:${port}/app`);
  await stageShown(page, state);
  await page.evaluate(() => document.fonts.ready);
  await settled(page);
  return page;
}

/** The stage's texts that are off the screen, cut by a parent, or under something else. */
function hiddenTexts(page) {
  return page.getByTestId('empty-live-stage').evaluate((stage) => {
    const isCut = (el, box) => {
      for (let up = el.parentElement; up !== null; up = up.parentElement) {
        if (getComputedStyle(up).overflow === 'visible') continue;
        const edge = up.getBoundingClientRect();
        if (box.top < edge.top - 1 || box.bottom > edge.bottom + 1) return true;
        if (box.left < edge.left - 1 || box.right > edge.right + 1) return true;
      }
      return box.top < 0 || box.left < 0 || box.bottom > innerHeight || box.right > innerWidth;
    };
    const isCovered = (el, box) =>
      [0.1, 0.5, 0.9].some((x) =>
        [0.15, 0.5, 0.85].some((y) => {
          const top = document.elementFromPoint(box.left + box.width * x, box.top + box.height * y);
          return top !== el && !el.contains(top) && !top?.contains(el);
        }),
      );
    return [...stage.querySelectorAll('*')]
      .filter((el) => el.childElementCount === 0 && el.textContent.trim() !== '')
      .filter((el) => {
        const box = el.getBoundingClientRect();
        return isCut(el, box) || isCovered(el, box);
      })
      .map((el) => el.textContent);
  });
}

/**
 * The value above "Loaded" and the caption under it, each null when not shown. Read from the
 * readout itself: the stage's other words hold a dash too.
 */
function loadShown(page) {
  return page.getByTestId('empty-live-stage').evaluate((stage) => {
    const leaves = (root) =>
      [...root.querySelectorAll('*')].filter(
        (el) => el.childElementCount === 0 && el.textContent.trim() !== '',
      );
    const label = leaves(stage).find((el) => el.textContent === 'Loaded');
    return {
      load: label === undefined ? null : leaves(label.parentElement)[0].textContent,
      caption: stage.querySelector('[data-testid="bar-load-caption"]')?.textContent ?? null,
    };
  });
}

async function findingsFor(page, state) {
  const shown = await loadShown(page);
  return [
    ...['load', 'caption']
      .filter((part) => shown[part] !== state[part])
      .map((part) => `${part} reads ${shown[part]}, not ${state[part]}`),
    ...(await hiddenTexts(page)).map((s) => `cut off or covered: "${s}"`),
  ];
}

async function main() {
  const out = outDir(process.argv.slice(2));
  fs.mkdirSync(out, { recursive: true });
  const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vmcp-loaded-weight-'));
  const scene = await startScenario({ name: 'loaded-weight', driver: null, args: [] }, dbDir);
  const browser = await chromium.launch();
  let failed = 0;
  const sizes = SIZES.flatMap((size) => [
    size,
    { ...size, name: `${size.name}-one-line-less`, height: size.height - SPARE_LINE_PX },
  ]);
  try {
    for (const size of sizes) {
      for (const state of WAITING_STATES) {
        const page = await openState(browser, scene.port, state, size);
        const name = `${state.name}-${size.name}`;
        await page.screenshot({ path: path.join(out, `${name}.png`) });
        const findings = await findingsFor(page, state);
        await page.close();
        failed += findings.length;
        console.log(findings.length === 0 ? `ok ${name}` : `FAIL ${name}`);
        for (const finding of findings) console.log(`  ${finding}`);
      }
    }
  } finally {
    await browser.close();
    scene.stop();
    fs.rmSync(dbDir, { recursive: true, force: true });
  }
  process.exitCode = failed === 0 ? 0 : 1;
}

main().catch((err) => {
  console.error('[loaded-weight] FAIL:', err.message);
  process.exit(1);
});
