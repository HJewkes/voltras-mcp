#!/usr/bin/env node
// release-load-captures: "Release load" on the real pages, at phone, iPad and laptop size
// (VW-848).
//
// Usage:
//   npm run build && npm run build:dashboard
//   npm run captures:release-load -- --out <dir>
//
// The server, the tools and the page are real, over the mock device and a scratch store. The
// answers to the button are canned here, so one run can show each of them; a third server gets
// one release through the real route. Exits 1 when a state does not show its words, or when the band
// is clipped or off the screen.

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { chromium } from 'playwright-core';

import { getJson, sleep, startScenario } from './lib/dashboard-launch.mjs';

const PHONE = { isMobile: true, hasTouch: true, deviceScaleFactor: 3 };
const IPAD = { isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
const SIZES = {
  iphone: { viewport: { width: 390, height: 844 }, ...PHONE },
  'ipad-landscape': { viewport: { width: 1180, height: 820 }, ...IPAD },
  'ipad-portrait': { viewport: { width: 820, height: 1180 }, ...IPAD },
  laptop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 },
};
/** Long enough to take every picture of one parked state, on a busy machine. */
const PARK_MS = 16_000;
const HOLD_MS = 1000;
const TIMEOUT_MS = 45_000;
const RUN_TIMEOUT_MS = 90_000;
const PORTS = ['--port={port}', '--control-port={controlPort}'];
const PARK = [`--settle-ms=${PARK_MS}`, `--rest-ms=${PARK_MS}`];
const PLANNED = {
  name: 'planned',
  driver: 'scripts/dashboard-plan-drive.mjs',
  args: [...PORTS, ...PARK, '--sets=2', '--pinned-reps=5'],
};
const TWO_UNITS = {
  name: 'two-units',
  driver: 'scripts/dashboard-mock-drive.mjs',
  args: [...PORTS, ...PARK, '--dual', '--sets=1', '--pinned', '--reps=left:6,right:4'],
};
const CONFIRMED = { ok: true, sides: [{ slot: 'primary', verdict: 'confirmed' }] };
const RIGHT_OPEN = {
  ok: false,
  sides: [
    { slot: 'right', verdict: 'offline' },
    { slot: 'left', verdict: 'confirmed' },
  ],
};
const NOT_CONFIRMED = "Not confirmed. Use the unit's controls.";

const at = process.argv.indexOf('--out');
if (at === -1 || process.argv[at + 1] === undefined) throw new Error('--out <dir> is required');
const out = path.resolve(process.argv[at + 1]);

const setsOf = (snapshot) => snapshot.devices.map((unit) => unit.sets?.active ?? null);

async function until(port, what, isTrue) {
  const deadline = Date.now() + TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (isTrue(await getJson(port, '/api/snapshot'))) return;
    await sleep(100);
  }
  throw new Error(`never reached: ${what}`);
}

async function open(browser, port, size, answer) {
  const context = await browser.newContext(SIZES[size]);
  const page = await context.newPage();
  page.setDefaultTimeout(TIMEOUT_MS);
  if (answer !== null) {
    await page.route('**/api/control/release-load', (route) => route.fulfill({ json: answer }));
  }
  await page.goto(`http://127.0.0.1:${port}/app`);
  await page.getByTestId('release-load').waitFor();
  await page.evaluate(() => document.fonts.ready);
  return page;
}

/** Anything in the band that is cut off, off the screen, or too small to read at arm's length. */
function bandFaults(page) {
  return page.getByTestId('release-load').evaluate((band) => {
    const texts = [...band.querySelectorAll('*')].filter(
      (el) => el.childElementCount === 0 && el.textContent.trim() !== '',
    );
    return [...texts, band.querySelector('[aria-label^="Release load"]')].flatMap((el) => {
      const { left, right, top, bottom } = el.getBoundingClientRect();
      const isOut = left < 0 || top < 0 || right > innerWidth || bottom > innerHeight;
      const isCut = el.scrollWidth > el.clientWidth + 1;
      const isTiny = parseFloat(getComputedStyle(el).fontSize) < 15 && el.textContent !== '';
      return isOut || isCut || (isTiny && texts.includes(el)) ? [el.textContent] : [];
    });
  });
}

async function shoot(page, name) {
  await page.screenshot({ path: path.join(out, `${name}.png`) });
  if ((await page.getByTestId('release-load').count()) === 0) return;
  const faults = await bandFaults(page);
  if (faults.length > 0) throw new Error(`${name}: clipped, off screen or tiny: ${faults}`);
  console.log(`ok ${name}`);
}

async function press(page, size) {
  const button = page.locator('[aria-label^="Release load"]');
  if (size !== 'iphone') return button.click();
  const box = await button.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await sleep(HOLD_MS + 200);
  await page.mouse.up();
}

async function shootHalfHold(page) {
  const box = await page.locator('[aria-label^="Release load"]').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.getByTestId('hold-progress').evaluate((bar, halfMs) => {
    const [fill] = bar.getAnimations();
    fill.pause();
    fill.currentTime = halfMs;
  }, HOLD_MS / 2);
  await shoot(page, 'iphone-2-hold');
  await page.mouse.up();
}

async function plannedRun(browser, port) {
  const isMidSet = (s) => setsOf(s).some((set) => set?.reps.length === 5);
  await until(port, 'five reps', isMidSet);
  await Promise.all(
    Object.keys(SIZES).map(async (size) => {
      const page = await open(browser, port, size, CONFIRMED);
      await page.getByText('0.61').first().waitFor();
      await shoot(page, `${size}-1-during-set`);
      if (size === 'iphone') await shootHalfHold(page);
      await press(page, size);
      await page.getByText('Released', { exact: true }).waitFor();
      await shoot(page, `${size}-3-released`);
      await page.evaluate(() => (location.hash = '#/plan'));
      await page.getByText('Push A').first().waitFor();
      await page.getByText('Released', { exact: true }).waitFor({ state: 'detached' });
      await shoot(page, `${size}-6-plan-page`);
      await page.evaluate(() => (location.hash = '#/'));
      await until(port, 'the rest', (s) => setsOf(s).every((set) => set === null));
      await page.getByRole('button', { name: 'Skip' }).waitFor();
      await shoot(page, `${size}-5-rest`);
    }),
  );
}

async function twoUnitRun(browser, port) {
  await until(port, 'both units mid-set', (s) => {
    const repsOf = (id) => s.devices.find((unit) => unit.slotId === id)?.sets?.active?.reps.length;
    return repsOf('left') === 6 && repsOf('right') === 4;
  });
  await Promise.all(
    Object.keys(SIZES).map(async (size) => {
      const page = await open(browser, port, size, RIGHT_OPEN);
      await page.getByText('0.59').first().waitFor();
      await press(page, size);
      await page.getByText(NOT_CONFIRMED).waitFor();
      await page.getByText('Right unit not confirmed').waitFor();
      await shoot(page, `${size}-4-not-confirmed`);
    }),
  );
}

/**
 * One release through the real route and the mock device, with nothing canned. The mock never
 * reports a release, so the page must give up, say so, and send nothing more.
 */
async function realRun(browser, port) {
  const page = await open(browser, port, 'laptop', null);
  let sent = 0;
  page.on('request', (request) => (sent += request.url().endsWith('/release-load') ? 1 : 0));
  await press(page, 'laptop');
  await page.getByText(NOT_CONFIRMED).waitFor();
  await sleep(2000);
  if (sent !== 1) throw new Error(`the real route got ${sent} requests, not 1`);
  console.log('ok a unit that stays silent reads as not confirmed, after one request');
}

async function withScene(scenario, dbDir, use) {
  const env = { VMCP_DASHBOARD_CONTROL: 'release', HOME: dbDir };
  const scene = await startScenario(scenario, dbDir, { env });
  try {
    await use(scene.port);
  } finally {
    scene.stop();
  }
}

async function main() {
  fs.mkdirSync(out, { recursive: true });
  const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vmcp-release-load-'));
  const browser = await chromium.launch();
  try {
    await Promise.all([
      withScene(PLANNED, dbDir, (port) => plannedRun(browser, port)),
      withScene(TWO_UNITS, dbDir, (port) => twoUnitRun(browser, port)),
      withScene({ ...TWO_UNITS, name: 'real' }, dbDir, (port) => realRun(browser, port)),
    ]);
  } finally {
    await browser.close();
    fs.rmSync(dbDir, { recursive: true, force: true });
  }
}

setTimeout(() => {
  console.error('[release-load] FAIL: timed out');
  process.exit(1);
}, RUN_TIMEOUT_MS).unref();

main().catch((err) => {
  console.error('[release-load] FAIL:', err.message);
  process.exit(1);
});
