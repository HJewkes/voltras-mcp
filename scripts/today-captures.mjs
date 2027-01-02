#!/usr/bin/env node
// today-captures: today's list on the start screen, and what the rest screen says comes next, at
// phone and iPad size.
//
// Usage:
//   npm run build && npm run build:dashboard
//   node scripts/today-captures.mjs --out <dir> [--only <scene>]
//
// The server, the plan, the history and the page are real, over the mock device and scratch
// stores. One thing is left out of the start screen's snapshot: the empty set the mock logs as it
// connects, which reads as a session that just ended. The `topbar-` scenes also change what the
// units say they hold, because the mock's never load on their own. Exits 1 when a scene does not
// show its words, or shows one it must not. Every picture is written before it is checked.

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { chromium } from 'playwright-core';

import { getJson, sleep, startScenario } from './lib/dashboard-launch.mjs';
import { createClient, unwrap } from './lib/mcp-stdio-client.mjs';
import {
  armBursts,
  burstDurationMs,
  pinnedConnectProfile,
  releaseBurst,
} from './lib/mock-burst.mjs';
import { rep } from '../dist/docs/personas/rep.js';
import { setupRowId } from '../dist/store/exercise-setups.js';
import { SqliteSessionStore } from '../dist/store/sqlite-store.js';

const TOUCH = { isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
const SIZES = {
  phone: { viewport: { width: 390, height: 844 }, ...TOUCH },
  'ipad-landscape': { viewport: { width: 1180, height: 820 }, ...TOUCH },
  'ipad-portrait': { viewport: { width: 820, height: 1180 }, ...TOUCH },
};
const DAY_MS = 86_400_000;
const REPS = 3;
/** What a one-line banner over the page takes. */
const BANNER_PX = 60;
const TIMEOUT_MS = 40_000;
const RUN_TIMEOUT_MS = 150_000;
const PRELOADS = ['mock-settings-echo-preload', 'mock-two-slot-preload'];
const UNITS = { left: 'mock-voltra-left', right: 'mock-voltra-right' };

const ONE = { anchor: 'mid', units: 1, unitSlot: 'left' };
const BAR = { anchor: 'low', units: 2, coupling: 'rigid' };
/** `last` is one unit's load last time. */
const PRESS = {
  id: 'cable-chest-press',
  card: ONE,
  sets: 3,
  low: 8,
  high: 10,
  lbs: 140,
  last: 135,
};
const INCLINE = { id: 'cable-incline-chest-press', card: ONE, sets: 3, low: 10, lbs: 95, last: 95 };
const FLY = { id: 'cable-chest-fly', card: ONE, sets: 2, low: 12, high: 15, lbs: 45, last: 50 };
const SQUAT = { id: 'cable-squat', card: BAR, sets: 3, low: 8, lbs: 80, last: 35 };
const ROW = { id: 'cable-row', card: ONE, sets: 3, low: 12, lbs: 100, last: 95 };
const FACE_PULL = { id: 'cable-face-pull', card: ONE, sets: 3, low: 15, lbs: 30, last: 30 };
const HIGH_FLY = { id: 'cable-high-to-low-fly', card: ONE, sets: 4, low: 12, lbs: 40, last: 40 };
const LOW_FLY = { ...HIGH_FLY, id: 'cable-low-to-high-fly', sets: 3 };
const NORMAL = [PRESS, INCLINE, FLY];
/** The first lift's heaviest set in each earlier week, oldest first. */
const EARLIER_LBS = [110, 115, 115, 120, 125, 130];

const START = ["Today's workout", 'Push A · Hypertrophy'];
/** The words the main area has on an iPad only: a phone says them in its list. */
const CHANGES = { 'ipad-landscape': ['What changed'], 'ipad-portrait': ['What changed'] };
const START_SCENES = {
  'normal-day': {
    plan: NORMAL,
    units: ['left'],
    words: [
      ...START,
      'up 5 lb from last time',
      'same as last time',
      'down 5 lb from last time',
      'This workout last time',
    ],
    only: CHANGES,
    absent: ['Turn on your units, then tap Connect.'],
  },
  kg: {
    plan: NORMAL,
    units: ['left'],
    displayUnit: 'kg',
    words: START,
    only: {
      // A phone's list gives its loads in pounds, whatever the switch says.
      phone: ['up 5 lb from last time'],
      'ipad-landscape': ['up 3 kg from last time', 'down 3 kg from last time'],
      'ipad-portrait': ['up 3 kg from last time', 'down 3 kg from last time'],
    },
  },
  'carousel-lift-2': {
    plan: [SQUAT, PRESS, INCLINE, FLY, ROW, FACE_PULL],
    units: ['left', 'right'],
    isNextLift: true,
    words: ['2 of 6'],
  },
  'six-lifts': {
    plan: [SQUAT, PRESS, INCLINE, FLY, ROW, FACE_PULL],
    units: ['left', 'right'],
    words: [...START, '6 exercises, 17 sets', '1 of 6'],
  },
  'shared-bar': {
    plan: [SQUAT, PRESS, FLY],
    units: ['left', 'right'],
    words: [...START, 'up 10 lb from last time'],
    only: {
      phone: [/lb total \(40 each\)/],
      'ipad-landscape': [/lbs? total \(40 each\)/],
      'ipad-portrait': [/lbs? total \(40 each\)/],
    },
  },
  'no-history': {
    plan: [
      { ...PRESS, last: undefined },
      { ...INCLINE, last: undefined },
      { ...FLY, lbs: undefined, last: undefined },
    ],
    hasHistory: false,
    units: ['left'],
    words: [
      ...START,
      'No planned load',
      'Not done before in this plan.',
      'No sets on record in the last 12 weeks.',
    ],
    absent: ['same as last time'],
  },
  'old-plan': { plan: NORMAL, ageDays: 75, units: ['left'], words: [...START, /^Plan made /] },
  // The server reports these loads itself, from its stored records (VW-1281).
  'remembered-load': {
    plan: [SQUAT, PRESS, FLY],
    units: ['left'],
    remembered: { right: 40 },
    words: [...START, 'Right may still be loaded: 40 lb'],
    labels: ['Left unit connected, not loaded', 'Right unit not connected, may be loaded'],
  },
  'remembered-pair': {
    plan: [SQUAT, PRESS, FLY],
    units: [],
    remembered: { left: 40, right: 40 },
    words: [...START, 'May still be loaded: 40 lb each', 'Turn on your units, then tap Connect.'],
    labels: ['Left unit not connected, may be loaded', 'Right unit not connected, may be loaded'],
    absent: ['Start workout'],
  },
  'no-unit': {
    plan: NORMAL,
    units: [],
    words: [...START, 'up 5 lb from last time', 'Turn on your units, then tap Connect.'],
    absent: ['Start workout'],
  },
};

const PAIR = { plan: [SQUAT, PRESS, FLY], units: ['left', 'right'] };
/** `lbs` is one unit's own load; `top` is what the server says of the whole. */
const loaded = (lbs) => ({ loadState: 'loaded', lbs });
const HELD = { mayBeLoaded: true };
const FREE = { loadState: 'unloaded' };
const BAR_SCENES = {
  'topbar-both-loaded': {
    ...PAIR,
    patch: { left: loaded(140), right: loaded(135) },
    top: HELD,
    labels: ['Left unit connected, 140 lb loaded', 'Right unit connected, 135 lb loaded'],
  },
  'topbar-both-unloaded': {
    ...PAIR,
    patch: { left: FREE, right: FREE },
    labels: ['Left unit connected, not loaded', 'Right unit connected, not loaded'],
  },
  'topbar-one-of-each': {
    ...PAIR,
    patch: { left: loaded(40), right: FREE },
    top: HELD,
    labels: ['Left unit connected, 40 lb loaded', 'Right unit connected, not loaded'],
  },
  'topbar-one-not-known': {
    ...PAIR,
    patch: { left: loaded(40), right: { loadState: 'unknown' } },
    top: HELD,
    labels: ['Left unit connected, 40 lb loaded', 'Right unit connected, may be loaded'],
  },
  'topbar-one-missing': {
    ...PAIR,
    patch: { left: FREE, right: { isGone: true, loadState: 'unloaded' } },
    labels: ['Left unit connected, not loaded', 'Right unit not connected'],
  },
  'topbar-one-missing-may-be-loaded': {
    ...PAIR,
    patch: { left: FREE, right: { isGone: true, loadState: 'unknown' } },
    top: { mayBeLoaded: true },
    labels: ['Left unit connected, not loaded', 'Right unit not connected, may be loaded'],
  },
  'topbar-one-remembered': {
    plan: [SQUAT, PRESS, FLY],
    units: ['left'],
    remembered: { right: 40 },
    patch: { left: loaded(40) },
    labels: ['Left unit connected, 40 lb loaded', 'Right unit not connected, may be loaded'],
  },
  'topbar-one-unit': {
    plan: NORMAL,
    units: ['left'],
    patch: { left: loaded(140) },
    top: HELD,
    labels: ['Left unit connected, 140 lb loaded'],
  },
  'topbar-during-rest': {
    plan: [PRESS, SQUAT],
    units: ['left', 'right'],
    rest: true,
    patch: { left: loaded(140), right: loaded(135) },
    top: HELD,
    labels: ['Left unit connected, 140 lb loaded', 'Right unit connected, 135 lb loaded'],
  },
  'topbar-none': {
    plan: NORMAL,
    units: [],
    top: { mayBeLoaded: false },
    labels: ['No unit connected'],
  },
  'topbar-none-may-be-loaded': {
    plan: NORMAL,
    units: [],
    top: { mayBeLoaded: true },
    labels: ['No unit connected, may be loaded'],
  },
};

const SCENES = {
  ...Object.fromEntries(
    Object.entries(START_SCENES).map(([name, scene]) => [
      `start-${name}`,
      { ...scene, isStart: true },
    ]),
  ),
  ...BAR_SCENES,
  'no-plan': { plan: null, units: ['left'], words: [], absent: ["Today's workout"] },
  'just-after-start': {
    plan: NORMAL,
    units: ['left'],
    isOpened: true,
    words: ['IDLE', 'Planned', 'On the unit now', /last 12 weeks$/, /, last time$/],
    absent: ['Start workout', 'VELOCITY · this set', 'FATIGUE', 'TEMPO'],
  },
  'just-after-start-no-history': {
    plan: START_SCENES['no-history'].plan,
    hasHistory: false,
    units: ['left'],
    isOpened: true,
    words: ['No sets on record in the last 12 weeks.', 'No sets on record.'],
    absent: ['VELOCITY · this set', 'FATIGUE', 'TEMPO'],
  },
  'first-set-running': {
    plan: NORMAL,
    units: ['left'],
    rest: true,
    isOpen: true,
    words: ["Stop: use the unit's controls"],
    absent: [/last 12 weeks$/],
  },
  'rest-same-lift': {
    plan: [PRESS, SQUAT],
    units: ['left'],
    rest: true,
    words: ['Next: Cable Chest Press, set 2 of 3', 'Planned', '140'],
    absent: ['No planned load'],
  },
  'rest-next-lift': {
    plan: [{ ...PRESS, sets: 1 }, SQUAT],
    units: ['left'],
    rest: true,
    words: ['Next: Cable Squat, set 1 of 3', /lb total \(40 each\)/],
    only: {
      phone: ['Hold 1 second for Next exercise'],
      'ipad-landscape': ['Tap Next exercise to set its weight.'],
      'ipad-portrait': ['Tap Next exercise to set its weight.'],
    },
    absent: ['Planned', 'On the unit now', '+5'],
  },
};

function option(name) {
  const at = process.argv.indexOf(`--${name}`);
  return at === -1 ? undefined : process.argv[at + 1];
}

const BLOCK = { id: 'block', programId: 'program', orderIndex: 0, name: 'Block 1' };

/** This week's Push A, after an earlier week's that was done, and one more workout this week. */
async function seed(dbPath, { plan, ageDays = 10, hasHistory = true, remembered = {} }) {
  const store = SqliteSessionStore.open(dbPath);
  const ago = (days) => new Date(Date.now() - days * DAY_MS).toISOString();
  try {
    for (const [slotId, weightLbs] of Object.entries(remembered))
      await store.putLoadRecord({
        deviceId: UNITS[slotId],
        slotId,
        weightLbs,
        at: ago(2 / 24),
        isPractice: true,
      });
    if (plan === null) return;
    const createdAt = ago(ageDays);
    await store.putTrainingProgram({ id: 'program', name: 'Synthetic plan', createdAt });
    await store.putTrainingBlock({ ...BLOCK, focus: 'Hypertrophy', weeksCount: 2 });
    for (const [orderIndex, id] of ['week-1', 'week-2'].entries())
      await store.putTrainingWeek({ id, blockId: 'block', orderIndex, isDeload: false });
    await store.putWorkoutTemplate({
      id: 'push-a',
      weekId: 'week-2',
      name: 'Push A',
      orderIndex: 1,
    });
    for (const [index, lift] of plan.entries()) await seedLift(store, lift, index, createdAt);
    if (!hasHistory) return;
    const lastAt = ageDays > 30 ? ageDays - 1 : 7;
    await seedDone(store, 'push-a-last', 'week-1', 'Push A', plan, ago(lastAt));
    await seedDone(store, 'chest', 'week-2', 'Chest', [HIGH_FLY], ago(ageDays > 30 ? 60 : 1));
    await store.putWorkoutTemplate({
      id: 'push-b',
      weekId: 'week-2',
      name: 'Push B',
      orderIndex: 2,
    });
    await seedPlanned(store, LOW_FLY, 0, 'push-b');
    for (const [index, lbs] of EARLIER_LBS.entries()) {
      const at = ago(lastAt + 7 * (EARLIER_LBS.length - index));
      // The first two lifts, so the next chart has a line too.
      for (const lift of plan.slice(0, 2))
        await seedSession(store, { ...lift, last: lift.card === BAR ? lbs / 4 : lbs }, at);
    }
  } finally {
    await store.close();
  }
}

async function seedDone(store, id, weekId, name, plan, at) {
  await store.putWorkoutTemplate({ id, weekId, name, orderIndex: 0 });
  for (const [index, lift] of plan.entries()) {
    await seedPlanned(store, lift, index, id);
    for (const sessionId of await seedSession(store, lift, at))
      await store.putProgramAssignment({
        id: `link-${sessionId}`,
        sessionId,
        workoutTemplateId: id,
        assignedAt: at,
      });
  }
}

async function seedPlanned(store, lift, index, workoutTemplateId) {
  await store.putPlannedExercise({
    id: `${workoutTemplateId}-${index}`,
    workoutTemplateId,
    exerciseId: lift.id,
    orderIndex: index,
    targetSets: lift.sets,
    targetRepsLow: lift.low,
    ...(lift.high === undefined ? {} : { targetRepsHigh: lift.high }),
    ...(lift.lbs === undefined
      ? {}
      : {
          targetWeightLbs: lift.lbs,
          targetWeightScale: lift.card === BAR ? 'bar_total' : 'each_unit',
        }),
    restSec: 240,
  });
}

async function seedLift(store, lift, index, at) {
  await store.putExerciseSetup({
    // Any other id is retired when the first set closes.
    id: setupRowId({ userId: 'local', exerciseId: lift.id }, 0),
    userId: 'local',
    exerciseId: lift.id,
    confirmedAt: at,
    card: lift.card,
  });
  await seedPlanned(store, lift, index, 'push-a');
}

/** One session per unit, with every planned set done. Returns the session ids. */
async function seedSession(store, lift, at) {
  if (lift.last === undefined) return [];
  const isBar = lift.card === BAR;
  const key = `${lift.id}-${at.slice(0, 10)}`;
  const ids = [];
  for (const side of isBar ? ['left', 'right'] : ['left']) {
    const sessionId = `${key}-${side}`;
    const session = { startedAt: at, endedAt: at, exerciseId: lift.id, kind: 'training' };
    await store.putSession({ id: sessionId, ...session });
    for (let n = 0; n < lift.sets; n += 1) {
      const id = `${sessionId}-set-${n}`;
      await store.putSet({
        id,
        sessionId,
        userId: 'local',
        exerciseId: lift.id,
        startedAt: at,
        endedAt: at,
        partial: false,
        slot: side,
        setPurpose: 'working',
        weightLbs: lift.last,
        ...(isBar ? { side, coupling: 'rigid', bilateralGroupId: `pair-${key}-${n}` } : {}),
        reps: Array.from({ length: lift.low }, (_, i) => rep(id, i, 0.6)),
      });
    }
    ids.push(sessionId);
  }
  return ids;
}

async function until(port, what, isTrue) {
  const deadline = Date.now() + TIMEOUT_MS;
  while (Date.now() < deadline) {
    const snapshot = await getJson(port, '/api/snapshot');
    if (isTrue(snapshot)) return snapshot;
    await sleep(200);
  }
  throw new Error(`never reached: ${what}`);
}

/** Connect the scene's units and, for a rest, do one set of the first lift. */
async function drive(scene, port, controlPort, call) {
  if (scene.units.length > 0) await call('device.scan', {});
  for (const slot of scene.units) await call('device.connect', { deviceId: UNITS[slot], slot });
  if (scene.units.length > 0) await sleep(burstDurationMs(1) + 1500);
  if (scene.isOpened === true) await openWorkout(port);
  if (scene.rest !== true) return;
  const [lift] = scene.plan;
  await armBursts(controlPort, UNITS.left, REPS);
  await call('device.set_mode', { slot: 'left', mode: 'WeightTraining' });
  await call('device.set_weight', { slot: 'left', lbs: lift.lbs });
  const { sessionId } = await call('session.start', { slot: 'left', exerciseId: lift.id });
  await call('plan.attach_to_session', { sessionId, workoutTemplateId: 'push-a' });
  await call('set.start', { slot: 'left' });
  await releaseBurst(controlPort, UNITS.left, REPS);
  await until(port, 'the reps', (s) => s.sets.active?.reps.length === REPS);
  if (scene.isOpen === true) return;
  await call('set.end', { slot: 'left' });
  await until(port, 'the rest', (s) => s.sets.active === null && s.rest !== null);
}

/** Start as a tap does, and wait for the plan. */
async function openWorkout(port) {
  const { token } = await getJson(port, '/api/bootstrap');
  const { workoutOffer, freshness } = await until(port, 'an offer', (s) => s.workoutOffer !== null);
  const answer = await fetch(`http://127.0.0.1:${port}/api/control/start-workout`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-vmcp-dashboard-token': token,
      origin: `http://127.0.0.1:${port}`,
    },
    body: JSON.stringify({ actionId: 'start-1', workoutId: workoutOffer.id, freshness }),
  });
  const text = await answer.text();
  if (!text.includes('"ok"')) throw new Error(`start-workout: ${text}`);
}

async function changeSnapshot(page, { patch = {}, top = {}, rest = false }) {
  await page.route('**/api/stream*', (route) => route.abort());
  await page.route('**/api/snapshot', async (route) => {
    const snapshot = await (await route.fetch()).json();
    const none = { active: null, completed: [] };
    const devices = snapshot.devices.map((unit) => ({
      ...unit,
      ...patched(unit, patch),
      ...(rest ? {} : { sets: none }),
    }));
    await route.fulfill({
      json: { ...snapshot, ...top, ...(rest ? {} : { sets: none }), devices },
    });
  });
}

/** What a scene says the unit holds: the mock never loads on its own. */
function patched({ slotId, device, loadState }, patch) {
  const { lbs, isGone, ...over } = patch[slotId] ?? {};
  const weight = lbs === undefined ? {} : { weightLbs: lbs };
  return {
    loadState: over.loadState ?? loadState,
    device: { ...device, ...weight, ...(isGone ? { connected: false } : {}) },
  };
}

/** The chart has to be on an iPad's first screen, whole, and with `spare` pixels under it. */
async function chartFindings(page, spare) {
  const chart = await page.getByTestId('start-trends').boundingBox();
  const bar = await page.getByTestId('start-bar').boundingBox();
  const room = Math.round(bar.y - chart.y - chart.height);
  return room >= spare ? [] : [`only ${room} px under the chart`];
}

/** The banner is over the page, and Start, or why there is none, is still on the screen. */
async function bannerFindings(page) {
  const banner = await page.getByTestId('load-banner').boundingBox();
  const screen = await page.getByTestId('start-screen').boundingBox();
  const bar = await page.getByTestId('start-bar').boundingBox();
  const { height } = page.viewportSize();
  return [
    ...(banner.y + banner.height > screen.y ? ['the banner covers the page'] : []),
    ...(bar.y < banner.y + banner.height ? ['the banner covers Start'] : []),
    ...(bar.y + bar.height > height ? ['Start is off the screen'] : []),
  ];
}

/** A phone starts with the top of the screen; the blocks are below it. */
async function shootBelow(page, file) {
  await page.getByTestId('start-screen').evaluate((node) => {
    const scroller = node.firstElementChild;
    scroller.scrollTop = scroller.scrollHeight;
  });
  await sleep(300);
  await page.screenshot({ path: file });
}

/** The logos say what they should, and nothing in the bar is cut off or on top of its neighbour. */
async function barFindings(page, labels) {
  const status = page.getByTestId('unit-status');
  await status.waitFor({ timeout: 8000 });
  await sleep(1200);
  const said = await status
    .locator('[role="img"]')
    .evaluateAll((logos) => logos.map((logo) => logo.getAttribute('aria-label')));
  const units = await status.boundingBox();
  const pill = await page.getByTestId('session-state-pill').boundingBox();
  // The name on the left may wrap or be squeezed, so its letters are measured, not its box.
  const nameEnd = await page.evaluate(() => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      if (!/^volt/i.test(node.data)) continue;
      range.selectNodeContents(node.parentElement);
      return range.getBoundingClientRect().right;
    }
    return null;
  });
  return [
    ...(said.join() === labels.join() ? [] : [`says "${said.join()}"`]),
    ...(units.x + units.width > page.viewportSize().width ? ['units run off the screen'] : []),
    ...(pill.x + pill.width > units.x ? ['the units cover the state'] : []),
    ...(nameEnd === null ? ['no name in the bar'] : []),
    ...(nameEnd > pill.x ? ['the state covers the name'] : []),
  ];
}

async function shoot(browser, port, out, name, size, scene) {
  const { absent = [], rest = false } = scene;
  const words = [...(scene.words ?? []), ...(scene.only?.[size] ?? [])];
  const context = await browser.newContext(SIZES[size]);
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  if (scene.displayUnit !== undefined)
    await page.addInitScript(
      (unit) => localStorage.setItem('voltras.live.displayUnit', unit),
      scene.displayUnit,
    );
  if (!rest || scene.patch !== undefined) await changeSnapshot(page, scene);
  await page.goto(`http://127.0.0.1:${port}/app${scene.query ?? ''}`);
  await page.evaluate(() => document.fonts.ready);
  const findings = [];
  if (scene.isNextLift === true) await page.getByLabel('Next slide').click();
  for (const word of words) {
    const text = page.getByText(word, { exact: true }).first();
    await text.waitFor({ timeout: 8000 }).catch(() => findings.push(`does not say "${word}"`));
  }
  if (scene.labels !== undefined) findings.push(...(await barFindings(page, scene.labels)));
  await sleep(1200);
  if (scene.isStart === true && size === 'ipad-landscape')
    findings.push(...(await chartFindings(page, scene.remembered ? 0 : BANNER_PX)));
  if (scene.isStart === true && scene.remembered !== undefined)
    findings.push(...(await bannerFindings(page)));
  const file = path.join(out, `r5-${name}-${size}`);
  await page.screenshot({ path: `${file}.png` });
  if (scene.isStart === true) await shootBelow(page, `${file}-below.png`);
  for (const word of absent) {
    if ((await page.getByText(word, { exact: true }).count()) > 0) findings.push(`says "${word}"`);
  }
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await context.close();
  console.log(`${findings.length === 0 ? 'ok' : 'FAIL'} ${name}-${size} ${findings.join('; ')}`);
  return findings.length;
}

async function runScene(browser, dir, out, name) {
  const scene = SCENES[name];
  await seed(path.join(dir, `${name}.sqlite`), scene);
  const controlPort = 20_000 + Math.floor(Math.random() * 10_000);
  const devices = scene.units.map((slot) => ({
    deviceId: UNITS[slot],
    deviceName: `VTR-Mock-${slot}`,
    ...pinnedConnectProfile(),
  }));
  const server = await startScenario({ name, driver: null, args: [] }, dir, {
    nodeArgs: PRELOADS.flatMap((file) => ['--import', path.resolve(`scripts/${file}.mjs`)]),
    env: {
      HOME: dir,
      VMCP_DASHBOARD_CONTROL: scene.control ?? 'load',
      VMCP_LOAD_LIMIT_LBS: '200',
      VMCP_REST_TIMER: 'on',
      VMCP_MOCK_UNLOADED: '1',
      VMCP_MOCK_CONTROL_PORT: String(controlPort),
      ...(devices.length > 0 ? { VMCP_MOCK_DEVICES: JSON.stringify(devices) } : {}),
    },
  });
  const request = createClient(server.child);
  const call = async (tool, args) => {
    const result = unwrap(await request('tools/call', { name: tool, arguments: args }), tool);
    if (result.isError) throw new Error(`${tool}: ${result.content?.[0]?.text}`);
    return result.structuredContent ?? JSON.parse(result.content[0].text);
  };
  try {
    await drive(scene, server.port, controlPort, call);
    const sizes = scene.sizes ?? Object.keys(SIZES);
    const failed = await Promise.all(
      sizes.map((size) => shoot(browser, server.port, out, name, size, scene)),
    );
    return failed.reduce((a, b) => a + b, 0);
  } catch (err) {
    console.log(`FAIL ${name}: ${err.message}\n${server.tail().slice(-600)}`);
    return 1;
  } finally {
    server.stop();
  }
}

async function main() {
  const out = option('out');
  if (out === undefined) throw new Error('--out <dir> is required');
  fs.mkdirSync(out, { recursive: true });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vmcp-today-'));
  const browser = await chromium.launch();
  const names = Object.keys(SCENES).filter((name) => name.includes(option('only') ?? ''));
  try {
    let failed = 0;
    // A server and three pages each, so only a few at a time.
    const work = async () => {
      for (let name = names.shift(); name !== undefined; name = names.shift())
        failed += await runScene(browser, dir, out, name);
    };
    await Promise.all(Array.from({ length: 10 }, work));
    process.exitCode = failed > 0 ? 1 : 0;
  } finally {
    await browser.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

setTimeout(() => {
  console.error('[today] FAIL: timed out');
  process.exit(1);
}, RUN_TIMEOUT_MS).unref();

main().catch((err) => {
  console.error('[today] FAIL:', err.message);
  process.exit(1);
});
