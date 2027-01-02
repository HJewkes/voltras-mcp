#!/usr/bin/env node
// Photographs the browser build's made-up year at iPhone and iPad size, into photos/, and fails if a
// screen is blank, unstyled, in the wrong font or logs an error, or if a set of buttons takes more
// than one row on a phone (one-row.mjs). Run `npm run bundle` first.
//
// PLAYWRIGHT_CHANNEL=chrome uses an installed Chrome in place of Playwright's own browser.

import { createReadStream, existsSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { checkOneRow, PAGES, PHONE_WIDTHS } from './one-row.mjs';

const APP_DIR = path.resolve(import.meta.dirname, '..');
const WEB_DIR = path.join(APP_DIR, 'dist');
const PHOTOS_DIR = path.join(APP_DIR, 'photos');
const SIZES = {
  iphone: { width: 393, height: 852 },
  'ipad-sideways': { width: 1194, height: 834 },
  'ipad-upright': { width: 834, height: 1194 },
};
const SCREENS = [
  { path: 'today', title: 'Today' },
  { path: 'program', title: 'Program' },
  { path: 'progress', title: 'Progress' },
  { path: 'build', title: 'Build a block' },
  { path: 'review', title: 'Your week' },
  { path: 'progress', title: 'Progress', name: 'progress-incomplete', sync: 'waiting' },
  ...[
    { name: 'unpaired' },
    { name: 'code-refused', sync: 'unpaired', steps: fillInWrongCode },
    { name: 'paired' },
    { name: 'waiting' },
    { name: 'syncing' },
    { name: 'practice' },
    { name: 'unreachable' },
    { name: 'unauthorized' },
    { name: 'workout-open' },
    { name: 'no-key' },
    { name: 'no-key-pair-again', sync: 'no-key', steps: (page) => tap(page, 'Pair again') },
    { name: 'unpair-asks', sync: 'paired', steps: (page) => tap(page, 'Unpair') },
    { name: 'after-unpair', sync: 'paired', steps: unpair },
  ].map((shot) => ({
    ...{ sync: shot.name, ...shot },
    ...{ path: 'sync', title: 'Sync', name: `sync-${shot.name}` },
  })),
];
/** Pages open at once, so that a busy computer still draws them all. */
const AT_ONCE = 6;
const CONTENT_TYPES = {
  '.css': 'text/css',
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
};

const tap = (page, name) => page.getByRole('button', { name, exact: true }).click();

async function fillInWrongCode(page) {
  await page.getByLabel('Server address').fill('https://sync.example.ts.net');
  await page.getByLabel('One-time code').fill('WRONG');
  await tap(page, 'Pair');
  await page.getByText('That code did not work').waitFor();
}

async function unpair(page) {
  await tap(page, 'Unpair');
  await tap(page, 'Unpair');
  await page.getByText('Unpaired.').waitFor();
}

function serve(request, response) {
  const { pathname } = new URL(request.url, 'http://localhost');
  const file = path.join(WEB_DIR, pathname === '/' ? 'index.html' : decodeURIComponent(pathname));
  if (!file.startsWith(WEB_DIR) || !existsSync(file)) {
    response.writeHead(404).end();
    return;
  }
  const type = CONTENT_TYPES[path.extname(file)] ?? 'application/octet-stream';
  response.writeHead(200, { 'content-type': type });
  createReadStream(file).pipe(response);
}

/** What the heading looks like once drawn: its font and colour come from titan's theme. */
function readHeading(heading) {
  const { fontFamily, fontWeight, color } = getComputedStyle(heading);
  const isFontLoaded = [...document.fonts].some(
    (face) => face.status === 'loaded' && fontFamily.includes(face.family.replaceAll('"', '')),
  );
  // A browser draws sheets beside the app, straight under the body.
  const isThemeEverywhere =
    getComputedStyle(document.body).getPropertyValue('--color-text-primary') !== '';
  return { fontFamily, fontWeight, color, isFontLoaded, isThemeEverywhere };
}

/** Chromium sometimes refuses a capture on a busy computer, though the page is drawn. */
async function capture(page, file, attemptsLeft = 3) {
  try {
    await page.screenshot({ path: file });
  } catch (error) {
    const isBusy = error.message.includes('Unable to capture screenshot');
    if (!isBusy || attemptsLeft <= 1) throw error;
    await page.waitForTimeout(500);
    await capture(page, file, attemptsLeft - 1);
  }
}

/** `sync` is a name from MADE_UP_STATES in screens/sync/made-up-sync.ts. */
async function photograph(browser, url, shot, [size, viewport]) {
  const { path: screen, title, name: shotName = screen, sync, steps } = shot;
  const name = `${shotName}-${size}`;
  const page = await browser.newPage({ viewport, deviceScaleFactor: 2 });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`${message.text()} (${message.location().url})`);
  });
  if (sync !== undefined) {
    await page.addInitScript(
      (state) => globalThis.localStorage.setItem('made-up-sync', state),
      sync,
    );
  }
  await page.goto(`${url}?store=made-up#/${screen}`);
  const heading = page.getByRole('heading', { name: title });
  await heading.waitFor();
  const look = await heading.getByText(title).evaluate(readHeading);
  await steps?.(page);
  await capture(page, path.join(PHOTOS_DIR, `${name}.png`));
  await page.close();
  if (!look.isFontLoaded || !look.fontFamily.includes('Space Grotesk')) {
    errors.push(`the heading is not in titan's font: ${look.fontFamily}`);
  }
  if (!look.isThemeEverywhere) errors.push("a sheet would have none of titan's colours");
  if (look.color === 'rgb(0, 0, 0)') errors.push("the heading does not have titan's colour");
  return errors.map((error) => `${name}: ${error}`);
}

mkdirSync(PHOTOS_DIR, { recursive: true });
const server = createServer(serve);
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL });
const errors = [];
for (const size of Object.entries(SIZES)) {
  for (let from = 0; from < SCREENS.length; from += AT_ONCE) {
    const shots = SCREENS.slice(from, from + AT_ONCE);
    const found = await Promise.all(shots.map((shot) => photograph(browser, url, shot, size)));
    errors.push(...found.flat());
  }
}
errors.push(...(await checkOneRow(browser, url)));
await browser.close();
server.close();

for (const error of errors) console.error(error);
if (errors.length > 0) process.exit(1);
console.log(
  `Photographed ${SCREENS.length} screens at ${Object.keys(SIZES).length} sizes into app/photos/.`,
);
console.log(
  `Every set of buttons is one row on ${PAGES.length} pages at ${PHONE_WIDTHS.join(' and ')}.`,
);
