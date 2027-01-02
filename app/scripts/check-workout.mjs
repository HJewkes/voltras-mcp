#!/usr/bin/env node
// Does a whole workout in the browser build on practice units, at iPhone and iPad size: from an empty
// store over a new block and every set to the summary, and again after a restart. Each step is
// photographed into photos/workout/. Run `npm run bundle` first.
//
// PLAYWRIGHT_CHANNEL=chrome uses an installed Chrome in place of Playwright's own browser.

import { createReadStream, existsSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright-core';

const APP_DIR = path.resolve(import.meta.dirname, '..');
const WEB_DIR = path.join(APP_DIR, 'dist');
const PHOTOS_DIR = path.join(APP_DIR, 'photos/workout');
const SIZES = {
  iphone: { viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true },
  'ipad-sideways': { viewport: { width: 1194, height: 834 } },
  'ipad-upright': { viewport: { width: 834, height: 1194 } },
};
/** The page's clock runs this much faster, so that the sets take seconds. */
const SPEED = 8;
/** A Monday, so that the new block's first workout is today's. */
const STARTS_AT = new Date(2027, 0, 4, 9).getTime();
/** The restart is this much later than the first start. */
const AFTER_MS = 2 * 60 * 60_000;
/** So that the workout is short. */
const LEFT_OUT = [
  'Press overhead',
  'Pull down',
  'Hinge',
  'Bend the elbow',
  'Straighten the elbow',
  'Raise to the side',
  'Twist',
  'Bend the trunk',
  'Arms across the chest',
  'Raise to the front',
  'Pull apart',
  'Sweep down with straight arms',
  'Kick back',
  'Leg out or in',
  'Bend the knee',
  'Straighten the knee',
  'Calf raise',
  'Bend the wrist',
];
const ANSWERS = [
  '3',
  'Two units',
  'No free weights',
  'Handle',
  'Straight bar',
  'Rope',
  ...LEFT_OUT,
];
/** In this set the right side begins late: still one set, and the app must count it once. */
const LATE_SET = 3;
const LATE_BY_MS = 7_000;
/** What the lifter says and picks for each lift in turn. */
const WEIGHTS = [
  { joined: 'One bar, lb total', steps: 3, load: '(20 each)', short: '40 lb' },
  { joined: 'One each side, lb each', steps: 4, load: 'lb each', short: '25 lb each' },
];
const GUARD_MS = 200;
const STEP_MS = 12_000;
const CONTENT_TYPES = {
  '.css': 'text/css',
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
};

function serve(request, response) {
  const { pathname } = new URL(request.url, 'http://localhost');
  const file = path.join(WEB_DIR, pathname === '/' ? 'index.html' : decodeURIComponent(pathname));
  if (!file.startsWith(WEB_DIR + path.sep) || !existsSync(file)) {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, {
    'content-type': CONTENT_TYPES[path.extname(file)] ?? 'application/octet-stream',
    // expo-sqlite's synchronous calls need shared memory, which browsers allow only with these.
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-embedder-policy': 'require-corp',
  });
  createReadStream(file).pipe(response);
}

/** Runs in the page before the app does: a clock that starts at `startsAt` and runs faster. */
function hurry({ speed, startsAt }) {
  const RealDate = Date;
  const openedAt = RealDate.now();
  const now = () => startsAt + (RealDate.now() - openedAt) * speed;
  globalThis.Date = class extends RealDate {
    constructor(...parts) {
      super(...(parts.length === 0 ? [now()] : parts));
    }
    static now() {
      return now();
    }
  };
  const { performance } = globalThis;
  const sinceStart = performance.now.bind(performance);
  performance.now = () => sinceStart() * speed;
  for (const name of ['setTimeout', 'setInterval']) {
    const real = globalThis[name].bind(globalThis);
    globalThis[name] = (run, ms = 0, ...rest) => real(run, ms / speed, ...rest);
  }
}

/** One lifter at one screen size, with storage of their own. */
class Lifter {
  errors = [];
  photos = 0;

  constructor(context, url, size) {
    Object.assign(this, { context, url, size });
  }

  async open(startsAt) {
    this.page = await this.context.newPage();
    this.page.setDefaultTimeout(STEP_MS);
    await this.page.addInitScript(hurry, { speed: SPEED, startsAt });
    this.page.on('pageerror', (error) => this.errors.push(error.message));
    this.page.on('console', (message) => {
      if (message.type() === 'error') this.errors.push(message.text());
    });
    await this.page.goto(this.url);
    await this.heading('Today');
  }

  button = (name) => this.page.getByRole('button', { name, exact: true }).filter({ visible: true });
  says = (text) => this.page.getByText(text).filter({ visible: true }).first().waitFor();
  heading = (name) => this.page.getByRole('heading', { name }).first().waitFor();
  place = (name) => this.page.getByRole('button', { name, exact: true }).first().click();

  words = async () => (await this.page.innerText('body')).replaceAll('\n', ' | ');

  async tap(name) {
    await this.unlock(name);
    await this.button(name).first().click();
  }

  /** A phone asks for a hold of one second before a button may change the workout. */
  async unlock(name) {
    const isPhone = this.size === 'iphone';
    const wanted = this.button(name).first();
    // The last one is on top: the workout's list covers the card behind it.
    const lock = this.page
      .getByRole('button', { name: /^Unlock/ })
      .filter({ visible: true })
      .last();
    if (isPhone) await wanted.or(lock).last().waitFor();
    if (isPhone && !(await wanted.isVisible())) await this.hold(lock);
    await wanted.waitFor();
  }

  /** The app takes no answer within a moment of its question, as that is a double tap. */
  async answer(yes) {
    await this.button(yes).first().waitFor();
    await this.page.waitForTimeout(GUARD_MS);
    await this.tap(yes);
    await this.button(yes).waitFor({ state: 'hidden' });
  }

  async hold(button) {
    const { x, y, width, height } = await button.boundingBox();
    await this.page.mouse.move(x + width / 2, y + height / 2);
    await this.page.mouse.down();
    await button.waitFor({ state: 'hidden' });
    await this.page.mouse.up();
  }

  async photograph(name) {
    this.photos += 1;
    const number = String(this.photos).padStart(2, '0');
    await this.page.screenshot({
      path: path.join(PHOTOS_DIR, `${this.size}-${number}-${name}.png`),
    });
  }
}

async function buildBlock(lifter) {
  await lifter.says('No block covers today');
  await lifter.photograph('empty');
  await lifter.tap('Build a block');
  await lifter.heading('Build a block');
  for (const answer of ANSWERS) {
    await lifter.page.getByText(answer, { exact: true }).first().click();
  }
  await lifter.photograph('questions');
  await lifter.tap('Make the weeks');
  await lifter.says('Whole body 1');
  await lifter.photograph('draft');
  await lifter.tap('Use this block');
  await lifter.says('Today, Jan 4');
  await lifter.photograph('program');
}

async function connect(lifter) {
  await lifter.tap('Connect');
  await lifter.tap('Left');
  await lifter.tap('Connect right');
  await lifter.tap('Right');
  await lifter.button('Start workout').waitFor();
}

/** A button under the workout's list, which an iPhone has behind the line at the top. */
async function tapInList(lifter, name) {
  if (lifter.size === 'iphone') await lifter.page.getByTestId('session-strip').click();
  await lifter.tap(name);
}

async function start(lifter) {
  await lifter.place('Today');
  await lifter.says('Whole body 1');
  await lifter.photograph('today');
  await lifter.tap('Start workout');
  await lifter.says('Practice units');
  await lifter.photograph('not-connected');
  const [, lifts, sets] = /(\d+) exercises, (\d+) sets/.exec(await lifter.words());
  await connect(lifter);
  await lifter.photograph('connected');
  await lifter.tap('Start workout');
  await lifter.answer('Start');
  return { lifts: Number(lifts), sets: Number(sets) };
}

async function doSet(lifter, done, sets, photo) {
  await lifter.page.evaluate(
    (lateMs) => {
      globalThis.practicePair.right.lateMs = lateMs;
    },
    done === LATE_SET ? LATE_BY_MS : 0,
  );
  await lifter.page.getByRole('button', { name: /^Do a set of/ }).click();
  await lifter.says("Stop: use the unit's controls");
  await lifter.says('Practice units');
  if (photo) await lifter.page.waitForTimeout(1_500);
  if (photo) await lifter.photograph('set');
  await lifter.says(new RegExp(`^${done}( of |/)${sets} sets$`));
  await lifter.page.getByRole('button', { name: /^Do a set of/ }).waitFor();
  if (photo) await lifter.photograph('rest');
}

/** A plan with no history has no weight: say how the units are joined, then pick one and apply it. */
async function pickWeight(lifter, lift) {
  const { joined, steps, load, short } = WEIGHTS[lift % WEIGHTS.length];
  const isPhone = lifter.size === 'iphone';
  await lifter.says('How are the two units joined for this lift?');
  // A phone that rests has no line for the lift above the card.
  if (!isPhone || lift === 0) await lifter.says('weight to find');
  if (isPhone) await lifter.photograph(`joined-locked-${lift + 1}`);
  await lifter.unlock(joined);
  await lifter.photograph(`joined-${lift + 1}`);
  await lifter.tap(joined);
  await lifter.says('First weight');
  const before = await heldLbs(lifter);
  for (let step = 0; step < steps; step += 1) await lifter.tap('First weight +5');
  await lifter.says(load);
  await lifter.photograph(`first-weight-${lift + 1}`);
  const after = await heldLbs(lifter);
  if (after !== before) throw new Error(`The units went from ${before} to ${after} with no Apply`);
  await lifter.tap('Apply');
  if (isPhone) await lifter.answer(`Set ${short}`);
  await lifter.says('Set and confirmed');
  const held = await heldLbs(lifter);
  const wanted = String(5 + steps * 5);
  if (held !== `${wanted},${wanted}`) throw new Error(`The units hold ${held}, not ${wanted} each`);
  await lifter.page.getByText('weight to find').filter({ visible: true }).waitFor(GONE);
  await lifter.photograph(`applied-${lift + 1}`);
}

const GONE = { state: 'detached' };

/** What each practice unit is set to, as the unit itself has it. */
const heldLbs = (lifter) =>
  lifter.page.evaluate(() =>
    globalThis.practicePair.units.map(({ link }) => link.holds.weightLbs).join(','),
  );

async function doWorkout(lifter, { lifts, sets }) {
  const setsOfLift = sets / lifts;
  await pickWeight(lifter, 0);
  for (let done = 1; done <= sets; done += 1) {
    await doSet(lifter, done, sets, done === 1 || done === sets);
    if (done === sets) break;
    if (done % setsOfLift !== 0) {
      await lifter.tap('Skip');
      continue;
    }
    await tapInList(lifter, 'Next exercise');
    await lifter.answer('Move');
    if (lifter.size === 'iphone') await lifter.button('Close').first().click();
    if (done === setsOfLift) await lifter.photograph('next-lift');
    await pickWeight(lifter, done / setsOfLift);
  }
}

async function finish(lifter) {
  await tapInList(lifter, 'End workout');
  await lifter.answer('End');
  await lifter.says('Session complete');
  await lifter.photograph('ended');
  await lifter.page.getByRole('link', { name: 'View session summary' }).click();
  await summary(lifter);
  await lifter.photograph('summary');
}

/** What the practice pair did: a set on both units is one set, and both units' weight is lifted. */
const whatWasDone = (lifter) =>
  lifter.page.evaluate(() => {
    const [left, right] = globalThis.practicePair.units.map(({ did }) => did);
    const lbs = [...left, ...right].reduce((sum, one) => sum + one.reps * one.weightLbs, 0);
    const reps = left.reduce((sum, one, i) => sum + Math.max(one.reps, right[i].reps), 0);
    return { sets: left.length, reps, lbs: lbs.toLocaleString('en-US') };
  });

/** The summary's totals are what was done, no set split, doubled or left out. */
async function summary(lifter) {
  await lifter.says(/Cable Squat|Cable Row/);
  await lifter.says('lifted');
  const { sets, reps, lbs } = lifter.did;
  const words = await lifter.words();
  for (const total of [`${sets} | sets`, `${reps} | reps`, `${lbs} lb | lifted`]) {
    if (!words.includes(`| ${total} |`)) throw new Error(`Not "${total}" on the summary: ${words}`);
  }
}

/** What was lifted is the weight of the next workout, in the plan that had none. */
async function nextPlan(lifter) {
  await lifter.says('Next: Whole body 2');
  const words = await lifter.words();
  for (const line of ['Cable Squat | 2 × 5–10, 40 lb total', 'Cable Row | 2 × 5–10, 25 lb']) {
    if (!words.includes(line)) throw new Error(`Not "${line}" in the next workout: ${words}`);
  }
}

/** Only an iPad has the last workouts beside the calendar. */
async function lastWorkouts(lifter) {
  if (lifter.size === 'iphone') return;
  await lifter.says('Last workouts');
  await lifter.says(new RegExp(`${lifter.did.sets} sets, \\d+ min`));
}

async function findInProgress(lifter, name) {
  await lifter.place('Progress');
  await lifter.heading('Progress');
  await lastWorkouts(lifter);
  await lifter.photograph(`${name}-progress`);
  await lifter.page
    .getByRole('button', { name: /Whole body 1|January 4|Jan 4/ })
    .first()
    .click();
  await summary(lifter);
  await lifter.photograph(`${name}-past-workout`);
}

async function wholeWorkout(browser, url, [size, screen]) {
  const context = await browser.newContext({ ...screen, deviceScaleFactor: 2 });
  const lifter = new Lifter(context, url, size);
  try {
    await lifter.open(STARTS_AT);
    await buildBlock(lifter);
    await doWorkout(lifter, await start(lifter));
    lifter.did = await whatWasDone(lifter);
    await finish(lifter);
    await findInProgress(lifter, 'same-run');
    await lifter.page.close();
    await lifter.open(STARTS_AT + AFTER_MS);
    await lifter.says('Whole body 1 is done');
    await nextPlan(lifter);
    await lifter.photograph('restart-today');
    await findInProgress(lifter, 'restart');
  } catch (error) {
    await lifter.photograph('failed');
    lifter.errors.push(`${error.message}\n${await lifter.words()}`);
  }
  await context.close();
  return lifter.errors.map((error) => `${size}: ${error}`);
}

mkdirSync(PHOTOS_DIR, { recursive: true });
const server = createServer(serve);
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL });
const runs = Object.entries(SIZES).map((size) => wholeWorkout(browser, url, size));
const errors = (await Promise.all(runs)).flat();
await browser.close();
server.close();

for (const error of errors) console.error(error);
if (errors.length > 0) process.exit(1);
console.log(`A whole workout, its summary and a restart at ${runs.length} sizes.`);
