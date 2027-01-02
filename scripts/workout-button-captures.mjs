#!/usr/bin/env node
// workout-button-captures: Start workout, Next exercise, End workout and the phone lock on the
// real live page, at phone, iPad and wall size (VW-1143).
//
// Usage:
//   npm run build && npm run build:dashboard
//   npm run captures:workout-buttons -- --out <dir>
//
// The server, the tools and the page are real, over the mock device and a scratch store, and the
// first run starts, moves on and ends a workout from the page alone. The mock never reports a
// release, so its preload says that every unit is unloaded. One refusal and one failure are canned.
// Exits 1 when a state does not show its words, or when a button is clipped, off the screen, or
// there when it should not be.

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { chromium } from 'playwright-core';

import { getJson, sleep, startScenario } from './lib/dashboard-launch.mjs';

const TOUCH = { isMobile: true, hasTouch: true };
const SIZES = {
  iphone: { viewport: { width: 390, height: 844 }, ...TOUCH, deviceScaleFactor: 2 },
  'ipad-landscape': { viewport: { width: 1180, height: 820 }, ...TOUCH, deviceScaleFactor: 2 },
  'ipad-portrait': { viewport: { width: 820, height: 1180 }, ...TOUCH, deviceScaleFactor: 2 },
  wall: { viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 },
};
const PARK_MS = 30_000;
const HOLD_MS = 1000;
/** Past the wait that keeps a double tap from answering a question. */
const GUARD_MS = 500;
const TIMEOUT_MS = 45_000;
const RUN_TIMEOUT_MS = 170_000;
const DRIVER = 'scripts/dashboard-plan-drive.mjs';
const PORTS = ['--port={port}', '--control-port={controlPort}', '--pinned-reps=5'];
const REFUSED = {
  command: 'control.next_exercise',
  outcome: 'refused',
  error: 'command_in_flight',
};
const STILL_DONE = { command: 'control.end_workout', outcome: 'failed', error: 'still_done' };

const at = process.argv.indexOf('--out');
if (at === -1 || process.argv[at + 1] === undefined) throw new Error('--out <dir> is required');
const out = path.resolve(process.argv[at + 1]);

async function until(port, what, isTrue) {
  const deadline = Date.now() + TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (isTrue(await getJson(port, '/api/snapshot'))) return;
    await sleep(100);
  }
  throw new Error(`never reached: ${what}`);
}

async function open(browser, port, size) {
  const context = await browser.newContext(SIZES[size]);
  const page = await context.newPage();
  page.setDefaultTimeout(TIMEOUT_MS);
  await page.goto(`http://127.0.0.1:${port}/app`);
  await page.evaluate(() => document.fonts.ready);
  return page;
}

const button = (page, name) => page.getByRole('button', { name, exact: true });
const isPhone = (size) => size === 'iphone';

/** Anything on a workout button or its card that is cut off, off the screen, or tiny. */
function faults(page) {
  return page.evaluate(() => {
    const roots = [...document.querySelectorAll('[data-testid^="workout-"]')];
    const texts = roots.flatMap((root) =>
      [...root.querySelectorAll('*')].filter(
        (el) => el.childElementCount === 0 && el.textContent.trim() !== '',
      ),
    );
    if (texts.length === 0) return ['nothing drawn'];
    return texts.flatMap((el) => {
      const { left, right, top, bottom } = el.getBoundingClientRect();
      const isOut = left < 0 || top < 0 || right > innerWidth || bottom > innerHeight;
      const isCut = el.scrollWidth > el.clientWidth + 1;
      const isTiny = parseFloat(getComputedStyle(el).fontSize) < 14;
      return isOut || isCut || isTiny ? [el.textContent] : [];
    });
  });
}

async function shoot(page, name) {
  // The sheet and a tapped button both fade.
  await sleep(400);
  // A message in the phone's list makes the list taller than its sheet, which scrolls.
  const list = page.getByTestId('workout-buttons');
  if ((await list.count()) > 0) await list.evaluate((el) => el.scrollIntoView({ block: 'end' }));
  await page.screenshot({ path: path.join(out, `${name}.png`) });
  const found = await faults(page);
  if (found.length > 0) throw new Error(`${name}: clipped, off screen or tiny: ${found}`);
  console.log(`ok ${name}`);
}

async function unlock(page, shotName) {
  const locked = page.locator('[aria-label^="Unlock"]');
  await locked.scrollIntoViewIfNeeded();
  const box = await locked.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  if (shotName !== undefined) {
    await page.getByTestId('hold-progress').evaluate((bar, halfMs) => {
      const [fill] = bar.getAnimations();
      fill.pause();
      fill.currentTime = halfMs;
    }, HOLD_MS / 2);
    await page.screenshot({ path: path.join(out, `${shotName}.png`) });
  }
  await sleep(HOLD_MS + 200);
  await page.mouse.up();
  await locked.waitFor({ state: 'detached' });
}

async function answer(page, yes) {
  await sleep(GUARD_MS);
  await button(page, yes).click();
}

const openList = async (page, size) => {
  if (!isPhone(size)) return;
  await page.getByTestId('session-strip').click();
  await page.getByTestId('workout-buttons').scrollIntoViewIfNeeded();
};

/** Leaves out the empty set the mock logs as it connects, before any session is open. */
async function hideConnectSet(page) {
  await page.route('**/api/stream*', (route) => route.abort());
  await page.route('**/api/snapshot', async (route) => {
    const snapshot = await (await route.fetch()).json();
    const none = { active: null, completed: [] };
    const devices = snapshot.devices.map((unit) => ({ ...unit, sets: none }));
    await route.fulfill({ json: { ...snapshot, sets: none, devices } });
  });
  await page.reload();
}

/** Start, move on and end through the real routes, from the page alone. */
async function realRun(browser, port, size) {
  let ended;
  await until(port, 'a workout to start', (s) => s.workoutOffer !== null);
  const page = await open(browser, port, size);
  await hideConnectSet(page);
  await page.getByText("Today's workout").waitFor();
  if (isPhone(size)) {
    await shoot(page, `${size}-01-start-locked`);
    await unlock(page, `${size}-02-start-holding`);
  }
  await shoot(page, `${size}-03-start`);
  await button(page, 'Start workout').click();
  await shoot(page, `${size}-04-start-question`);
  await answer(page, 'Start');
  const question = page.getByTestId('workout-question');
  await question.waitFor({ state: 'detached' });
  await until(port, 'the first lift', (s) => s.session?.exerciseName === 'Cable Chest Press');
  await page.getByText('Push A · Hypertrophy').first().waitFor();
  await openList(page, size);
  await shoot(page, `${size}-05-started`);
  await button(page, 'Next exercise').click();
  await answer(page, 'Move');
  await until(port, 'the next lift', (s) => s.session.exerciseName === 'Cable Incline Chest Press');
  await question.waitFor({ state: 'detached' });
  await button(page, 'End workout').click();
  // The end is real. Only its answer is changed, to the one that needs a plan that will not save.
  await page.route('**/api/control/end-workout', async (route) => {
    const response = await route.fetch();
    ended = await response.json();
    await route.fulfill({ json: { ...ended, ...STILL_DONE } });
  });
  await answer(page, 'End');
  await until(port, 'the end', (s) => s.session === null);
  await question.waitFor({ state: 'detached' });
  await page.getByTestId('workout-notice').first().waitFor({ state: 'attached' });
  if (ended?.outcome !== 'ok') throw new Error(`${size}: the end answered ${ended?.outcome}`);
  // Nothing was recorded, so the plan offers the same workout again.
  await page.getByText("Today's workout").waitFor({ state: 'attached' });
  if (isPhone(size)) await page.getByRole('button', { name: 'Close' }).click();
  await shoot(page, `${size}-11-still-done`);
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await page.close();
  console.log(`ok ${size}: started, moved on and ended through the real routes`);
}

/** Between two sets of a planned workout, with the questions and one canned answer. */
async function restRun(browser, port, size) {
  const page = await open(browser, port, size);
  await button(page, 'Skip').waitFor();
  await openList(page, size);
  if (isPhone(size)) {
    await shoot(page, `${size}-06-list-locked`);
    await unlock(page);
  }
  await shoot(page, `${size}-07-list`);
  await button(page, 'Next exercise').click();
  await shoot(page, `${size}-08-next-question`);
  await page.route('**/api/control/next-exercise', (route) =>
    route.fulfill({ status: 409, json: { actionId: 'a', ...REFUSED } }),
  );
  await answer(page, 'Move');
  await page.getByText('Not changed.').first().waitFor();
  await shoot(page, `${size}-09-refused`);
  await button(page, 'End workout').click();
  await shoot(page, `${size}-10-end-question`);
}

/** After a workout with a set in it. The end and the next offer are canned in the snapshot. */
async function endedRun(browser, port, size) {
  const page = await open(browser, port, size);
  await page.route('**/api/stream*', (route) => route.abort());
  await page.route('**/api/snapshot', async (route) => {
    const snapshot = await (await route.fetch()).json();
    const workoutOffer = { id: 'next', name: 'Pull A · Hypertrophy', exercises: 3, sets: 9 };
    await route.fulfill({ json: { ...snapshot, session: null, workoutOffer, mayBeLoaded: false } });
  });
  await page.reload();
  await page.getByText('Next workout').waitFor();
  await page.getByText('Session complete').first().waitFor();
  if (isPhone(size)) await unlock(page);
  await shoot(page, `${size}-13-after-a-workout`);
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await page.close();
}

async function setRun(browser, port, size) {
  const page = await open(browser, port, size);
  await page.getByText('Stop: use the unit').first().waitFor();
  if (isPhone(size)) await page.getByTestId('session-strip').click();
  await sleep(400);
  await page.screenshot({ path: path.join(out, `${size}-12-during-set.png`) });
  const left = await page.locator('[data-testid^="workout-"]').count();
  if (left !== 0) throw new Error(`${size}: a workout button shows during a set`);
  console.log(`ok ${size}-12-during-set`);
}

async function withScene(name, args, dbDir, use) {
  const env = {
    VMCP_DASHBOARD_CONTROL: 'workout',
    VMCP_MOCK_UNLOADED: '1',
    HOME: dbDir,
  };
  const scenario = { name, driver: DRIVER, args: [...PORTS, ...args] };
  const scene = await startScenario(scenario, dbDir, { env });
  try {
    await use(scene.port);
  } catch (err) {
    console.error(scene.tail());
    throw err;
  } finally {
    scene.stop();
  }
}

async function main() {
  fs.mkdirSync(out, { recursive: true });
  const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vmcp-workout-buttons-'));
  const browser = await chromium.launch();
  const sizes = Object.keys(SIZES);
  const isResting = (s) => s.sets.active === null && s.sets.completed.length === 1;
  const isMidSet = (s) => s.sets.active?.reps.length === 5;
  try {
    await Promise.all(
      sizes.map((size) =>
        withScene(size, ['--plan-only'], dbDir, (port) => realRun(browser, port, size)),
      ),
    );
    const park = [`--settle-ms=${PARK_MS}`, `--rest-ms=${PARK_MS}`, '--sets=2'];
    await withScene('rest', park, dbDir, async (port) => {
      await until(port, 'five reps', isMidSet);
      await Promise.all(sizes.map((size) => setRun(browser, port, size)));
      await until(port, 'the rest', isResting);
      await Promise.all(
        sizes.flatMap((size) => [restRun(browser, port, size), endedRun(browser, port, size)]),
      );
    });
  } finally {
    await browser.close();
    fs.rmSync(dbDir, { recursive: true, force: true });
  }
}

setTimeout(() => {
  console.error('[workout-buttons] FAIL: timed out');
  process.exit(1);
}, RUN_TIMEOUT_MS).unref();

main().catch((err) => {
  console.error('[workout-buttons] FAIL:', err.message);
  process.exit(1);
});
