#!/usr/bin/env node
// load-card-captures: the load card before the first set and in a rest, and what it says after a
// tap, at phone, iPad and wall size (VW-1143).
//
// Usage:
//   npm run build && npm run build:dashboard
//   npm run captures:load-card -- --out <dir>
//
// The page is real. Its snapshots and the server's answers are canned, so no unit is asked for
// anything. Every state writes its PNG before it is checked. Exits 1 when a state does not show its
// words, or when a text or button on the card is cut off, off the screen or tiny.

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { chromium } from 'playwright-core';

import { BAR_LOAD_STATES, WAITING_PLAN, WAITING_STATES } from './lib/bar-load-states.mjs';
import { sleep, startScenario } from './lib/dashboard-launch.mjs';

const TOUCH = { isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
const SIZES = {
  phone: { viewport: { width: 390, height: 844 }, ...TOUCH },
  'ipad-landscape': { viewport: { width: 1180, height: 820 }, ...TOUCH },
  'ipad-portrait': { viewport: { width: 820, height: 1180 }, ...TOUCH },
  wall: { viewport: { width: 1920, height: 1080 } },
};
const HOLD_MS = 1200;
/** Past the wait that keeps a double tap from answering a question. */
const GUARD_MS = 500;
const TIMEOUT_MS = 15_000;
const PLANNED_LBS = 45;

const FAILED = { outcome: 'failed', error: 'settings_not_confirmed', message: 'x' };
const REFUSED = { outcome: 'refused', error: 'load_changed', message: 'x' };
const OK = { outcome: 'ok', result: {} };

/** `stop` is how far a tap on Apply goes. `phoneOnly` is a step no other screen has. */
const STEPS = [
  { name: 'card', at: ['ready', 'rest'], words: ['Planned', 'Apply'] },
  { name: 'locked', at: ['ready', 'rest'], words: ['Unlock'], stop: 'locked', phoneOnly: true },
  { name: 'question', at: ['rest'], words: ['Cancel'], stop: 'question', phoneOnly: true },
  { name: 'confirmed', at: ['rest'], words: ['Set and confirmed'], answer: OK },
  { name: 'refused', at: ['rest'], words: ['Not changed.'], answer: REFUSED, status: 409 },
  {
    name: 'not-confirmed',
    at: ['ready', 'rest'],
    words: ['Not confirmed. Do not lift.'],
    answer: FAILED,
  },
];
const RIGS = { one: ['one-unit', 'ordinary-lift'], bar: ['two-units', 'unweighed-bar'] };

function outDir(argv) {
  const at = argv.indexOf('--out');
  if (at === -1 || argv[at + 1] === undefined) throw new Error('--out <dir> is required');
  return path.resolve(argv[at + 1]);
}

function snapshotOf(rig, moment) {
  const [waiting, resting] = RIGS[rig];
  const base =
    moment === 'ready'
      ? WAITING_STATES.find(({ name }) => name === waiting).snapshot
      : BAR_LOAD_STATES.find(({ name }) => name === resting).snapshot;
  const last = base.sets.completed.at(-1)?.set.setId;
  const totals = rig === 'bar' ? { totalLbs: PLANNED_LBS * 2 } : {};
  return {
    ...base,
    control: 'load',
    mayBeLoaded: false,
    freshness: { bootId: 'b', sessionId: 'capture', exercise: 'x', lastSetId: null, serverTime: 0 },
    offeredLoad: {
      kind: 'offer',
      id: 'offer',
      perUnitLbs: PLANNED_LBS,
      basis: 'planned',
      slots: base.devices.map(({ slotId }) => slotId),
      ...totals,
    },
    ...(moment === 'rest' ? { rest: restOf(last) } : {}),
  };
}

/** The plan behind the offer: a bar's weight counts both cables. */
function planOf(rig) {
  const isBar = rig === 'bar';
  const weightLbs = isBar ? PLANNED_LBS * 2 : PLANNED_LBS;
  const weightReading = isBar ? { counts: 'total', eachLbs: PLANNED_LBS } : undefined;
  const exercises = WAITING_PLAN.exercises.map((row) => ({ ...row, weightLbs, weightReading }));
  return { ...WAITING_PLAN, weightLbs, exercises };
}

const restOf = (restId) => ({
  seconds: 120,
  source: 'explicit_plan',
  intent: null,
  prevRepsToThreshold: null,
  currRepsToThreshold: null,
  extensionSeconds: 0,
  restId,
  elapsedMs: 20_000,
  addedSeconds: 0,
  skipped: false,
});

async function openPage(browser, port, { rig, moment, size, step }) {
  const context = await browser.newContext(SIZES[size]);
  const page = await context.newPage();
  page.setDefaultTimeout(TIMEOUT_MS);
  let rev = 0;
  const json = (body, status = 200) => ({ status, json: body });
  await page.route('**/api/snapshot', (route) =>
    route.fulfill(json({ ...snapshotOf(rig, moment), rev: ++rev })),
  );
  await page.route('**/api/session-plan', (route) => route.fulfill(json({ plan: planOf(rig) })));
  await page.route('**/api/control/**', (route) =>
    route.fulfill(json(step.answer ?? FAILED, step.status)),
  );
  await page.route('**/api/stream*', (route) => route.abort());
  await page.goto(`http://127.0.0.1:${port}/app`);
  await page.getByTestId('load-card').waitFor();
  await page.evaluate(() => document.fonts.ready);
  return page;
}

async function hold(page) {
  const box = await page.locator('[data-testid="load-card"] [aria-label^="Unlock"]').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await sleep(HOLD_MS);
  await page.mouse.up();
}

async function takeStep(page, step, isPhone) {
  if (isPhone && step.stop !== 'locked') await hold(page);
  if (step.answer === undefined && step.stop !== 'question') return;
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
  if (!isPhone || step.stop === 'question') return;
  await sleep(GUARD_MS);
  await page.getByTestId('load-question').getByRole('button', { name: /^Set / }).click();
}

/** Texts on the card that are cut off, off the screen, or tiny. */
function faults(page) {
  return page.getByTestId('load-card').evaluate((card) =>
    [...card.querySelectorAll('*')]
      .filter((el) => el.childElementCount === 0 && el.textContent.trim() !== '')
      .filter((el) => {
        const { left, right, top, bottom } = el.getBoundingClientRect();
        const isOut = left < 0 || top < 0 || right > innerWidth || bottom > innerHeight;
        const isCut = el.scrollWidth > el.clientWidth + 1;
        return isOut || isCut || parseFloat(getComputedStyle(el).fontSize) < 14;
      })
      .map((el) => `cut off, off screen or tiny: "${el.textContent}"`),
  );
}

async function findingsFor(page, { words }) {
  const card = page.getByTestId('load-card');
  const missing = [];
  for (const word of words) {
    const isThere = card.getByText(word, { exact: true }).first();
    await isThere.waitFor().catch(() => missing.push(`does not say "${word}"`));
  }
  return [...missing, ...(await faults(page))];
}

async function capture(browser, port, out, shot) {
  const { rig, moment, size, step } = shot;
  const name = `${moment}-${step.name}-${rig}-${size}`;
  const page = await openPage(browser, port, shot);
  let findings;
  try {
    await takeStep(page, step, size === 'phone');
    findings = await findingsFor(page, step);
    // A tapped button fades.
    await sleep(400);
    await page.screenshot({ path: path.join(out, `${name}.png`) });
  } catch (err) {
    findings = [err.message.split('\n')[0]];
  }
  await page.context().close();
  console.log(findings.length === 0 ? `ok ${name}` : `FAIL ${name}`);
  for (const finding of findings) console.log(`  ${finding}`);
  return findings.length;
}

const SHOTS = Object.keys(SIZES).flatMap((size) =>
  STEPS.filter(({ phoneOnly }) => !phoneOnly || size === 'phone').flatMap((step) =>
    step.at.flatMap((moment) => Object.keys(RIGS).map((rig) => ({ rig, moment, size, step }))),
  ),
);

async function main() {
  const out = outDir(process.argv.slice(2));
  fs.mkdirSync(out, { recursive: true });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vmcp-load-card-'));
  const scene = await startScenario({ name: 'load-card', driver: null, args: [] }, dir);
  const browser = await chromium.launch();
  let failed = 0;
  try {
    for (const shot of SHOTS) failed += await capture(browser, scene.port, out, shot);
  } finally {
    await browser.close();
    scene.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  process.exitCode = failed === 0 ? 0 : 1;
}

main().catch((err) => {
  console.error('[load-card] FAIL:', err.message);
  process.exit(1);
});
