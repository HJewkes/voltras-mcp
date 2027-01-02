#!/usr/bin/env node
// connect-captures: Connect and Continue on the start screen, and Connect on a day with no plan, in
// each state, at phone and iPad size (VW-1303, VW-1305, VW-1282).
//
// Usage:
//   npm run build && npm run build:dashboard
//   npm run captures:connect -- --out <dir> [--only <scene>]
//
// The server, the command and the page are real, over two simulated units and scratch stores, and
// every state is reached by tapping the page. Two scenes have a canned answer: a unit that never
// answers takes a minute, and a busy coach needs a second client. The empty set the simulated unit
// logs as it connects is left out of the snapshot. Exits 1 when a scene does not show its words or
// buttons, or when the bar is cut off or off the screen.

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { chromium } from 'playwright-core';

import { sleep, startScenario } from './lib/dashboard-launch.mjs';
import { pinnedConnectProfile } from './lib/mock-burst.mjs';
import { rep } from '../dist/docs/personas/rep.js';
import { SlotBindingsStore } from '../dist/state/slot-bindings.js';
import { setupRowId } from '../dist/store/exercise-setups.js';
import { SqliteSessionStore } from '../dist/store/sqlite-store.js';

const TOUCH = { isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
const SIZES = {
  iphone: { viewport: { width: 390, height: 844 }, ...TOUCH },
  'ipad-landscape': { viewport: { width: 1180, height: 820 }, ...TOUCH },
  'ipad-portrait': { viewport: { width: 820, height: 1180 }, ...TOUCH },
};
const UNITS = { left: 'mock-voltra-left', right: 'mock-voltra-right' };
const BOTH = Object.values(UNITS);
const PRELOADS = ['mock-two-slot-preload', 'mock-connect-preload'];
const MINUTE_MS = 60_000;
const HOLD_MS = 1200;
const WAIT_MS = 25_000;
const AT_ONCE = 6;
const RUN_TIMEOUT_MS = 220_000;

const LOST = 'The right unit was not found. Turn it on, then try again.';
const TURN_ON = 'Turn on your units, then tap Connect.';
const START = 'Start workout';
/** `on` and `saved` default to both units. `taps` are the buttons tapped, in order. */
const SCENES = {
  '01-nothing-connected': {
    taps: [],
    words: ['Turn on your units, then tap Connect.'],
    buttons: ['Connect'],
  },
  '02-looking': { meets: { scan: 'hold' }, words: ['Looking for your units…'], buttons: [] },
  '03-waiting-left': {
    meets: { units: { [UNITS.left]: 'hold' } },
    words: ['Connecting the left unit…', 'If it asks, accept on the unit.'],
    buttons: [],
  },
  '04-left-here-waiting-right': {
    meets: { units: { [UNITS.right]: 'hold' } },
    words: ['Connecting the right unit…'],
    labels: ['Left unit connected, may be loaded'],
    buttons: [],
    hasRelease: true,
  },
  '05-both-connected': {
    isUnloaded: true,
    words: [],
    labels: ['Left unit connected, not loaded', 'Right unit connected, not loaded'],
    buttons: [START],
  },
  '06-both-connected-load-not-reported': {
    words: [],
    labels: ['Left unit connected, may be loaded', 'Right unit connected, may be loaded'],
    buttons: [START],
    hasRelease: true,
  },
  '07-one-connected': {
    isUnloaded: true,
    meets: { on: [UNITS.left] },
    words: [LOST],
    buttons: [START, 'Connect right'],
  },
  '08-only-one-saved': {
    isUnloaded: true,
    saved: ['left'],
    meets: { on: [UNITS.left] },
    words: [],
    buttons: [START, 'Connect right'],
  },
  '09-none-found': {
    meets: { on: [] },
    words: ['No unit was found. Turn on your units, then tap Connect.'],
    buttons: ['Connect'],
  },
  '10-not-accepted': {
    isUnloaded: true,
    meets: { units: { [UNITS.left]: 'CONNECTION_REFUSED' } },
    words: ['Accept on the left unit, then try again.'],
    buttons: [START, 'Connect left'],
  },
  '11-sides-not-known': {
    saved: [],
    words: ['Which unit is left, and which is right? Turn on only one, then tap its side.'],
    buttons: ['Left', 'Right'],
  },
  '12-other-side-not-known': {
    isUnloaded: true,
    saved: ['left'],
    words: ['If the other unit that is on is your right one, tap Right.'],
    buttons: [START, 'Right'],
  },
  '13-named-the-wrong-side': {
    saved: [],
    meets: { on: BOTH },
    taps: ['Connect', 'Left'],
    words: ['More than one unit is on. Turn on only the left unit, then tap Left.'],
    buttons: ['Connect', 'Left'],
  },
  '14-bluetooth-off': {
    meets: { scan: 'BLUETOOTH_UNAVAILABLE' },
    words: [/^Bluetooth is not ready on the computer/],
    buttons: ['Connect'],
  },
  '15-units-in-use': {
    meets: { scan: 'UNITS_IN_USE' },
    words: [/^Another Voltras server on this computer/],
    buttons: ['Connect'],
  },
  '16-no-answer-from-a-unit': {
    answer: {
      outcome: 'failed',
      error: 'connect_incomplete',
      result: {
        unknownUnits: 0,
        sides: ['left', 'right'].map((side) => ({
          side,
          result: 'failed',
          mayBeLoaded: true,
          message: `The ${side} unit did not connect. It has not answered. Turn the unit off and on, then try again.`,
        })),
      },
    },
    words: [/^The left unit did not connect/, /^The right unit did not connect/],
    buttons: ['Connect'],
  },
  '17-coach-busy': {
    answer: { outcome: 'refused', error: 'command_in_flight' },
    words: ['The coach or another screen is changing something. Try again soon.'],
    buttons: ['Connect'],
  },
  '18-may-still-be-loaded': {
    remembered: { left: 40, right: 40 },
    taps: [],
    words: ['May still be loaded: 40 lb each', 'Turn on your units, then tap Connect.'],
    buttons: ['Connect'],
  },
  '19-may-still-be-loaded-left-here': {
    remembered: { left: 40, right: 40 },
    meets: { on: [UNITS.left] },
    words: ['Right may still be loaded: 40 lb', LOST],
    buttons: [START, 'Connect right'],
    hasRelease: true,
  },
  '20-phone-locked': {
    taps: [],
    isLocked: true,
    sizes: ['iphone'],
    words: ['Hold 1 second to connect'],
    buttons: ['Unlock. Hold 1 second to connect'],
  },
  ...Object.fromEntries(
    Object.entries({
      '21-no-plan-nothing-connected': {
        taps: [],
        words: ['Turn on your units, then tap Connect.'],
        buttons: ['Connect'],
      },
      '22-no-plan-looking': {
        meets: { scan: 'hold' },
        words: ['Looking for your units…'],
        buttons: [],
      },
      '23-no-plan-waiting-left': {
        meets: { units: { [UNITS.left]: 'hold' } },
        words: ['Connecting the left unit…', 'If it asks, accept on the unit.'],
        buttons: [],
      },
      '24-no-plan-one-connected': {
        isUnloaded: true,
        meets: { on: [UNITS.left] },
        words: [LOST],
        buttons: ['Connect right'],
      },
      '25-no-plan-only-one-saved': {
        isUnloaded: true,
        saved: ['left'],
        meets: { on: [UNITS.left] },
        words: [],
        buttons: ['Connect right'],
      },
      '26-no-plan-both-connected': {
        isUnloaded: true,
        words: [],
        labels: ['Left unit connected, not loaded', 'Right unit connected, not loaded'],
        buttons: [],
        isBarGone: true,
      },
      '27-no-plan-none-found': {
        meets: { on: [] },
        words: ['No unit was found. Turn on your units, then tap Connect.'],
        buttons: ['Connect'],
      },
      '28-no-plan-sides-not-known': {
        saved: [],
        words: ['Which unit is left, and which is right? Turn on only one, then tap its side.'],
        buttons: ['Left', 'Right'],
      },
      '29-no-plan-phone-locked': {
        taps: [],
        isLocked: true,
        sizes: ['iphone'],
        words: ['Hold 1 second to connect'],
        buttons: ['Unlock. Hold 1 second to connect'],
      },
    }).map(([name, scene]) => [name, { ...scene, hasPlan: false }]),
  ),
};

const CONTINUE = 'Continue';
const END = 'End workout';
const OPEN = 'This workout is not finished.';
const NO_LOAD = 'Continuing does not change the load.';
/** A workout a restart cut off on two units, after three sets of its first lift and one of the next. */
Object.assign(SCENES, {
  '21-continue-no-unit': {
    cutOff: {},
    taps: [],
    words: [OPEN, 'Connect every unit it used, then continue.', TURN_ON],
    buttons: [CONTINUE, 'Connect', END],
  },
  '22-continue': {
    cutOff: {},
    isUnloaded: true,
    words: [OPEN, '4 sets done.', NO_LOAD],
    buttons: [CONTINUE, END],
  },
  '23-continue-one-missing': {
    cutOff: {},
    isUnloaded: true,
    meets: { on: [UNITS.left] },
    words: [OPEN, LOST],
    buttons: [CONTINUE, 'Connect right', END],
  },
  '24-continue-set-may-be-lost': {
    cutOff: {},
    remembered: { left: 40, right: 40 },
    words: [OPEN, 'If a set was open when Voltras stopped, it was not saved.', NO_LOAD],
    buttons: [CONTINUE, END],
    hasRelease: true,
  },
  '25-continue-end-asked': {
    cutOff: {},
    isUnloaded: true,
    taps: ['Connect', END],
    words: ['End the workout?', '4 sets done.'],
    buttons: ['Cancel', 'End'],
  },
  '26-continue-guest': {
    cutOff: { lifter: 'Guest' },
    isUnloaded: true,
    words: ["A guest's workout is not finished.", NO_LOAD],
    buttons: [CONTINUE, END],
    bar: 'workout-card',
  },
  '27-continue-unplanned': {
    cutOff: { isUnplanned: true },
    taps: [],
    words: ['Cable Incline Chest Press is not finished.', TURN_ON],
    buttons: [CONTINUE, 'Connect', END],
    bar: 'workout-card',
  },
  '28-continue-stopped-hours-ago': {
    cutOff: { idleMs: 6 * 3_600_000 - 15_000 },
    isUnloaded: true,
    words: ['An earlier workout was never ended.'],
    buttons: [START, 'End earlier one'],
  },
  '29-continue-stopped-hours-ago-one-unit': {
    cutOff: { idleMs: 6 * 3_600_000 - 15_000 },
    isUnloaded: true,
    meets: { on: [UNITS.left] },
    words: ['An earlier workout was never ended.'],
    buttons: [START, 'Connect right', 'End earlier one'],
  },
  '30-continue-phone-locked': {
    cutOff: {},
    taps: [],
    isLocked: true,
    sizes: ['iphone'],
    words: [OPEN],
    buttons: ['Unlock. Hold 1 second'],
  },
  '31-continued': {
    cutOff: {},
    isUnloaded: true,
    taps: ['Connect', CONTINUE],
    words: ['Next: Cable Incline Chest Press, set 2 of 3'],
    isOver: true,
  },
});

const LIFTS = [
  ['cable-chest-press', 3, 8, 140],
  ['cable-incline-chest-press', 3, 10, 95],
  ['cable-chest-fly', 2, 12, 45],
];

function option(name) {
  const at = process.argv.indexOf(`--${name}`);
  return at === -1 ? undefined : process.argv[at + 1];
}

/** One planned workout, unless the scene has none, and the loads the server last saw. */
async function seed(dbPath, { remembered = {}, hasPlan = true, cutOff }) {
  const store = SqliteSessionStore.open(dbPath);
  const at = new Date(Date.now() - 2 * 3_600_000).toISOString();
  const seenAt = cutOff === undefined ? at : new Date(Date.now() - MINUTE_MS).toISOString();
  try {
    for (const [slotId, weightLbs] of Object.entries(remembered))
      await store.putLoadRecord({
        deviceId: UNITS[slotId],
        slotId,
        weightLbs,
        at: seenAt,
        isPractice: true,
      });
    if (!hasPlan) return;
    await store.putTrainingProgram({ id: 'program', name: 'Synthetic plan', createdAt: at });
    await store.putTrainingBlock({
      id: 'block',
      programId: 'program',
      orderIndex: 0,
      name: 'Block 1',
      focus: 'Hypertrophy',
      weeksCount: 1,
    });
    await store.putTrainingWeek({ id: 'week', blockId: 'block', orderIndex: 0, isDeload: false });
    await seedWorkout(store, 'push', 'Push A', 0);
    if (cutOff === undefined) return;
    await seedWorkout(store, 'push-b', 'Push B', 1);
    await seedCutOff(store, cutOff);
  } finally {
    await store.close();
  }
}

async function seedWorkout(store, id, name, order) {
  const confirmedAt = new Date(Date.now() - 2 * 3_600_000).toISOString();
  await store.putWorkoutTemplate({ id, weekId: 'week', name, orderIndex: order });
  for (const [orderIndex, [exerciseId, targetSets, reps, lbs]] of LIFTS.entries()) {
    await store.putExerciseSetup({
      id: setupRowId({ userId: 'local', exerciseId }, 0),
      userId: 'local',
      exerciseId,
      confirmedAt,
      card: { anchor: 'mid', units: 1, unitSlot: 'left' },
    });
    await store.putPlannedExercise({
      id: `${id}-${orderIndex}`,
      workoutTemplateId: id,
      exerciseId,
      orderIndex,
      targetSets,
      targetRepsLow: reps,
      targetWeightLbs: lbs,
      targetWeightScale: 'each_unit',
      restSec: 180,
    });
  }
}

/** Open sessions on both units, with their finished sets, as a killed server leaves them. */
async function seedCutOff(store, { idleMs = 3 * MINUTE_MS, lifter, isUnplanned = false }) {
  const lastRepMs = Date.now() - idleMs;
  const minutesBefore = (minutes) => new Date(lastRepMs - minutes * MINUTE_MS).toISOString();
  const lifts = [LIFTS[0], LIFTS[0], LIFTS[0], LIFTS[1]];
  const exerciseId = LIFTS[1][0];
  for (const [side, deviceId] of Object.entries(UNITS)) {
    const sessionId = `cut-off-${side}`;
    const guest = lifter === undefined ? {} : { lifter };
    await store.putSession({ id: sessionId, startedAt: minutesBefore(16), exerciseId, ...guest });
    for (const [index, [lift, , reps, weightLbs]] of lifts.entries()) {
      const id = `${sessionId}-${index}`;
      const endsBefore = (lifts.length - 1 - index) * 4;
      await store.putSet({
        ...{ id, sessionId, exerciseId: lift, slot: side, side, deviceId, weightLbs, ...guest },
        ...{ startedAt: minutesBefore(endsBefore + 1), endedAt: minutesBefore(endsBefore) },
        ...{ bilateralGroupId: `pair-${index}`, groupSource: 'live', partial: false },
        ...{ userId: 'local', firmwareRepCount: reps, purposeStated: true },
        reps: Array.from({ length: reps }, (_, n) => rep(id, n, 0.5)),
      });
    }
    if (isUnplanned || lifter !== undefined) continue;
    await store.putProgramAssignment({
      id: `link-${side}`,
      sessionId,
      workoutTemplateId: 'push',
      assignedAt: minutesBefore(16),
    });
  }
}

async function routePage(page, { answer, isOver = false }) {
  await page.route('**/api/stream*', (route) => route.abort());
  await page.route('**/api/snapshot', async (route) => {
    const response = await route.fetch().catch(() => null);
    // The server was stopped under the page, once its picture was taken.
    if (response === null) return route.abort().catch(() => {});
    const snapshot = await response.json();
    if (isOver) return route.fulfill({ json: snapshot });
    const sets = { active: null, completed: [] };
    const devices = snapshot.devices.map((unit) => ({ ...unit, sets }));
    await route.fulfill({ json: { ...snapshot, sets, devices } });
  });
  if (answer === undefined) return;
  await page.route('**/api/control/connect', (route) =>
    route.fulfill({ status: answer.outcome === 'refused' ? 409 : 200, json: answer }),
  );
}

/** A phone is unlocked the way a finger does it. */
async function unlock(page) {
  const box = await page.getByLabel(/^Unlock/).boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await sleep(HOLD_MS);
  await page.mouse.up();
}

const buttonsIn = (bar) =>
  bar
    .locator('[role="button"], button')
    .evaluateAll((all) => all.map((one) => one.getAttribute('aria-label')));

/** The bar holds what it should, and nothing in it is cut off. */
async function findings(page, scene) {
  const found = [];
  const bar = page.getByTestId(scene.bar ?? 'start-bar');
  for (const word of scene.words) {
    const line = page.getByText(word).first();
    await line.waitFor({ timeout: WAIT_MS }).catch(() => found.push(`does not say "${word}"`));
  }
  for (const label of scene.labels ?? []) {
    const logo = page.getByLabel(label, { exact: true });
    await logo.waitFor({ timeout: WAIT_MS }).catch(() => found.push(`no logo "${label}"`));
  }
  if (scene.isOver === true) {
    await bar
      .waitFor({ state: 'detached' })
      .catch(() => found.push('is still on the start screen'));
    return found;
  }
  for (const end = Date.now() + WAIT_MS; ; await sleep(200)) {
    const said = await buttonsIn(bar);
    if (said.join() === scene.buttons.join()) break;
    if (Date.now() < end) continue;
    found.push(`has buttons "${said.join()}"`);
    break;
  }
  if ((await page.getByTestId('release-load').count()) === 0 && scene.hasRelease === true)
    found.push('has no Release load');
  if (scene.hasPlan === false && (await page.getByText(START).count()) > 0)
    found.push('offers a workout');
  if (scene.isBarGone === true) {
    if ((await bar.count()) > 0) found.push('still has the bar');
    return found;
  }
  const { width, height } = page.viewportSize();
  const box = await bar.boundingBox();
  if (box.y + box.height > height || box.x + box.width > width) found.push('bar off the screen');
  const cut = await bar.evaluate((node) =>
    [...node.querySelectorAll('*')]
      .filter((one) => one.scrollWidth > one.clientWidth + 1 && one.clientWidth > 0)
      .map((one) => one.textContent),
  );
  if (cut.length > 0) found.push(`cut off: ${cut[0]}`);
  return found;
}

async function shoot(browser, port, file, size, scene) {
  const context = await browser.newContext(SIZES[size]);
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(WAIT_MS);
    await routePage(page, scene);
    await page.goto(`http://127.0.0.1:${port}/app`);
    await page.evaluate(() => document.fonts.ready);
    const bar = page.getByTestId(scene.bar ?? 'start-bar');
    await bar.waitFor();
    if (size === 'iphone' && scene.isLocked !== true) await unlock(page);
    for (const label of scene.taps ?? ['Connect'])
      await bar.getByLabel(label, { exact: true }).click();
    const found = await findings(page, scene);
    await page.screenshot({ path: file });
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    return found;
  } finally {
    await context.close();
  }
}

/** A server of its own for each picture, because a tap changes it. */
async function runPicture(browser, root, out, [name, size]) {
  const scene = SCENES[name];
  const id = `${name}-${size}`;
  const dir = path.join(root, id);
  fs.mkdirSync(dir);
  await seed(path.join(dir, `${id}.sqlite`), scene);
  const bindings = path.join(dir, 'slot-bindings.json');
  const saved = SlotBindingsStore.open(bindings);
  for (const side of scene.saved ?? ['left', 'right']) saved.bind(UNITS[side], side);
  const devices = BOTH.map((deviceId, index) => ({
    deviceId,
    deviceName: `VTR-Mock${index + 1}`,
    ...pinnedConnectProfile(),
  }));
  const server = await startScenario({ name: id, driver: null, args: [] }, dir, {
    nodeArgs: PRELOADS.flatMap((file) => ['--import', path.resolve(`scripts/${file}.mjs`)]),
    env: {
      HOME: dir,
      VMCP_SLOT_BINDINGS_PATH: bindings,
      VMCP_DASHBOARD_CONTROL: 'load',
      VMCP_LOAD_LIMIT_LBS: '200',
      VMCP_AUTO_ARM: 'off',
      VMCP_MOCK_CONTROL_PORT: '0',
      VMCP_MOCK_DEVICES: JSON.stringify(devices),
      VMCP_MOCK_CONNECT: JSON.stringify({
        on: BOTH,
        motor: scene.isUnloaded === true ? 'unloaded' : 'unknown',
        ...scene.meets,
      }),
    },
  });
  let found;
  try {
    found = await shoot(browser, server.port, path.join(out, `${id}.png`), size, scene);
  } catch (err) {
    found = [`${err.message}\n${server.tail().slice(-400)}`];
  } finally {
    server.stop();
  }
  console.log(`${found.length === 0 ? 'ok' : 'FAIL'} ${id} ${found.join('; ')}`);
  return found.length;
}

async function main() {
  const out = option('out');
  if (out === undefined) throw new Error('--out <dir> is required');
  fs.mkdirSync(out, { recursive: true });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vmcp-connect-'));
  const browser = await chromium.launch();
  const pictures = Object.entries(SCENES)
    .filter(([name]) => name.includes(option('only') ?? ''))
    .flatMap(([name, { sizes }]) => (sizes ?? Object.keys(SIZES)).map((size) => [name, size]));
  let failed = 0;
  const work = async () => {
    for (let next = pictures.shift(); next !== undefined; next = pictures.shift())
      failed += await runPicture(browser, root, out, next);
  };
  try {
    await Promise.all(Array.from({ length: AT_ONCE }, work));
    process.exitCode = failed > 0 ? 1 : 0;
  } finally {
    await browser.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

setTimeout(() => {
  console.error('[connect] FAIL: timed out');
  process.exit(1);
}, RUN_TIMEOUT_MS).unref();

main().catch((err) => {
  console.error('[connect] FAIL:', err.message);
  process.exit(1);
});
