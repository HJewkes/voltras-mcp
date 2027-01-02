#!/usr/bin/env node
// bar-load-captures: the rest stage and the session rail in each state a shared bar's load can
// be in, at wall and phone width (VW-1114, VW-1111).
//
// Usage:
//   npm run build && npm run build:dashboard
//   npm run captures:bar-load -- --out <dir>
//
// Boots the real server on a scratch store and answers the page's `/api/snapshot` from
// `scripts/lib/bar-load-states.mjs`, since no mock driver runs a bar set on a weighed rig. It proves what the page draws from a snapshot, not how the server
// builds one; `server.test.ts` covers that. The CI captures check runs it.
//
// Every state writes its PNG before its text is checked, so a failing run still leaves the
// pictures. Exits 1 when any state is wrong.

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { chromium } from 'playwright-core';

import { BAR_LOAD_STATES } from './lib/bar-load-states.mjs';
import { startScenario } from './lib/dashboard-launch.mjs';

const SIZES = [
  { name: 'wall', width: 1920, height: 1080 },
  { name: 'phone', width: 390, height: 844 },
];
const RENDER_TIMEOUT_MS = 15_000;

function outDir(argv) {
  const at = argv.indexOf('--out');
  if (at === -1 || argv[at + 1] === undefined) throw new Error('--out <dir> is required');
  return path.resolve(argv[at + 1]);
}

async function openState(browser, port, state, size) {
  const page = await browser.newPage({ viewport: { width: size.width, height: size.height } });
  await page.route('**/api/snapshot', (route) => route.fulfill({ json: state.snapshot }));
  // The live stream would push the server's own empty snapshot over the state's.
  await page.route('**/api/stream', (route) => route.abort());
  await page.goto(`http://127.0.0.1:${port}/app`);
  await page.getByText('SET VERDICT').waitFor({ timeout: RENDER_TIMEOUT_MS });
  await page.evaluate(() => document.fonts.ready);
  return page;
}

/** Text drawn past the right edge of the rail's own column. */
function railOverflow(page) {
  return page.evaluate(() => {
    const column = document.querySelector('[data-testid="session-rail"]').parentElement;
    const { right } = column.getBoundingClientRect();
    return [...column.querySelectorAll('*')]
      .filter((el) => el.childElementCount === 0 && el.textContent.trim() !== '')
      .filter((el) => el.getBoundingClientRect().right > right + 1)
      .map((el) => el.textContent);
  });
}

async function pageText(page) {
  return (await page.locator('body').innerText()).replace(/\s+/g, ' ');
}

async function findingsFor(page, state, size) {
  const isPhone = size.name === 'phone';
  let text = await pageText(page);
  if (isPhone) {
    // The rail is behind the one-line strip on a phone (VW-1118).
    await page.getByTestId('session-strip').click();
    await page.getByTestId('phone-sheet').waitFor({ timeout: RENDER_TIMEOUT_MS });
    text = `${text} ${await pageText(page)}`;
  }
  const wanted = [...state.rail, ...(isPhone ? state.stage.slice(-1) : state.stage)];
  const overflow = await railOverflow(page);
  return [
    ...wanted.filter((s) => !text.includes(s)).map((s) => `missing "${s}"`),
    ...state.absent.filter((s) => text.includes(s)).map((s) => `shows "${s}"`),
    ...overflow.map((s) => `rail text runs past the rail: "${s}"`),
  ];
}

async function main() {
  const out = outDir(process.argv.slice(2));
  fs.mkdirSync(out, { recursive: true });
  const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vmcp-bar-load-'));
  const scene = await startScenario({ name: 'bar-load', driver: null, args: [] }, dbDir);
  const browser = await chromium.launch();
  let failed = 0;
  try {
    for (const size of SIZES) {
      for (const state of BAR_LOAD_STATES) {
        const page = await openState(browser, scene.port, state, size);
        const name = `${state.name}-${size.name}`;
        await page.screenshot({ path: path.join(out, `${name}.png`) });
        const findings = await findingsFor(page, state, size);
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
  console.error('[bar-load] FAIL:', err.message);
  process.exit(1);
});
