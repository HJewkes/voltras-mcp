#!/usr/bin/env node
// Photographs the browser build at iPhone and iPad size, into photos/, and fails if a screen is
// blank, unstyled, in the wrong font or logs an error. Run `npm run bundle` first.
//
// PLAYWRIGHT_CHANNEL=chrome uses an installed Chrome in place of Playwright's own browser.

import { createReadStream, existsSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright-core';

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
];
const CONTENT_TYPES = {
  '.css': 'text/css',
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.ttf': 'font/ttf',
};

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

async function photograph(browser, url, { path: screen, title }, [size, viewport]) {
  const name = `${screen}-${size}`;
  const page = await browser.newPage({ viewport, deviceScaleFactor: 2 });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`${message.text()} (${message.location().url})`);
  });
  await page.goto(`${url}#/${screen}`);
  const heading = page.getByRole('heading', { name: title });
  await heading.waitFor();
  const look = await heading.getByText(title).evaluate(readHeading);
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
  const shots = SCREENS.map((screen) => photograph(browser, url, screen, size));
  errors.push(...(await Promise.all(shots)).flat());
}
await browser.close();
server.close();

for (const error of errors) console.error(error);
if (errors.length > 0) process.exit(1);
console.log(
  `Photographed ${SCREENS.length} screens at ${Object.keys(SIZES).length} sizes into app/photos/.`,
);
