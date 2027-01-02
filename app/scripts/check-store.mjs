#!/usr/bin/env node
// Runs the store's driver contract, a full schema upgrade, whole workouts and sync on expo-sqlite,
// in a browser.
//
// PLAYWRIGHT_CHANNEL=chrome uses an installed Chrome in place of Playwright's own browser.

import { execFileSync } from 'node:child_process';
import { createReadStream, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright-core';

const APP_DIR = path.resolve(import.meta.dirname, '..');
const WEB_DIR = path.join(APP_DIR, 'dist/store-check');
/** The workout's sets take their real time. */
const LIMIT_MS = 120_000;
const PARTS = ['store', 'workout', 'sync'];
const CONTENT_TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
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

/** One part of test/store/browser-suite.ts, with storage of its own. */
async function runPart(browser, url) {
  const context = await browser.newContext();
  const page = await context.newPage();
  page.on('pageerror', (error) => console.error(`page error: ${error.message}`));
  await page.goto(url);
  await page.waitForFunction(() => globalThis.storeReport, null, { timeout: LIMIT_MS });
  return page.evaluate(() => globalThis.storeReport);
}

async function readReport(url) {
  const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL });
  try {
    const reports = await Promise.all(PARTS.map((part) => runPart(browser, `${url}#${part}`)));
    return {
      passed: reports.flatMap(({ passed }) => passed),
      failed: reports.flatMap(({ failed }) => failed),
    };
  } finally {
    await browser.close();
  }
}

execFileSync('npx', ['expo', 'export', '--platform', 'web', '--output-dir', WEB_DIR], {
  cwd: APP_DIR,
  env: { ...process.env, EXPO_OVERRIDE_METRO_CONFIG: 'test/store/metro.config.js' },
  stdio: ['ignore', 'ignore', 'inherit'],
});
const server = createServer(serve);
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const report = await readReport(`http://127.0.0.1:${server.address().port}/`);
server.close();

for (const failure of report.failed) console.error(`FAILED ${failure}\n`);
console.log(`${report.passed.length} passed, ${report.failed.length} failed on expo-sqlite.`);
if (report.failed.length > 0 || report.passed.length === 0) process.exit(1);
