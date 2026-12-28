#!/usr/bin/env node
// pairing-captures: pair a phone and an iPad with the built server, take a picture of each step,
// then revoke and pair again (VW-854).
//
// Usage:
//   npm run build && npm run build:dashboard
//   npm run captures:pairing -- --out <dir>
//
// Everything is real except Tailscale: the browser opens the synthetic `https` name, and this
// script passes its requests to the remote port with the headers `tailscale serve` adds. HOME is
// a scratch directory, so no real pairing is read or written. Exits 1 when any step is wrong.

import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import jsqr from 'jsqr';
import { chromium } from 'playwright-core';

import { probeFreePort, startScenario } from './lib/dashboard-launch.mjs';

const HOST = 'mac.example.ts.net';
const APP_URL = `https://${HOST}/app`;
const SERVED = {
  host: HOST,
  'x-forwarded-host': HOST,
  'x-forwarded-proto': 'https',
  'x-forwarded-for': '100.64.0.1',
  'tailscale-user-login': 'owner@example.com',
};
const SIZES = {
  mac: { width: 1440, height: 900 },
  phone: { width: 390, height: 844 },
  // Roughly what Safari's own bars leave of the same phone.
  phoneSafari: { width: 390, height: 664 },
  ipad: { width: 1366, height: 1024 },
};
/** The server looks every 5 s; one more for a busy machine. */
const STREAM_CLOSE_MS = 6000;
const STEP_TIMEOUT_MS = 10_000;
const RUN_TIMEOUT_MS = 60_000;

const args = process.argv.slice(2);
const at = args.indexOf('--out');
if (at === -1 || args[at + 1] === undefined) throw new Error('--out <dir> is required');
const out = path.resolve(args[at + 1]);

function check(ok, what) {
  if (!ok) throw new Error(what);
  console.log(`ok ${what}`);
}

/** What `tailscale serve` does: pass a request on, with its own headers added. */
function serve(port, { url, method = 'GET', headers = {}, body }) {
  return new Promise((resolve, reject) => {
    const { pathname, search } = new URL(url);
    const target = { host: '127.0.0.1', port, path: pathname + search, method };
    const req = http.request({ ...target, headers: { ...headers, ...SERVED } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ res, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end(body ?? undefined);
  });
}

async function openDevice(browser, port, size, isApp) {
  const context = await browser.newContext({ viewport: SIZES[size], hasTouch: true });
  if (isApp) {
    await context.addInitScript(() =>
      Object.defineProperty(navigator, 'standalone', { value: true }),
    );
  }
  await context.route(`https://${HOST}/**`, async (route) => {
    const request = route.request();
    // A fulfilled response cannot stream; the stream is checked over plain HTTP below.
    if (request.url().endsWith('/api/stream')) return route.abort();
    const reply = await serve(port, {
      url: request.url(),
      method: request.method(),
      headers: await request.allHeaders(),
      body: request.postDataBuffer(),
    });
    const headers = Object.fromEntries(
      Object.entries(reply.res.headers).map(([name, value]) => [name, String(value)]),
    );
    return route.fulfill({ status: reply.res.statusCode, headers, body: reply.body });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(STEP_TIMEOUT_MS);
  await page.goto(APP_URL);
  return page;
}

const shoot = (page, name) => page.screenshot({ path: path.join(out, `${name}.png`) });

/** Read the QR code off the page's own pixels. */
async function scan(page) {
  const png = await page.getByTestId('qr').screenshot();
  const image = await page.evaluate(
    async (base64) => {
      const bitmap = await createImageBitmap(await (await fetch(base64)).blob());
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
      canvas.drawImage(bitmap, 0, 0);
      const { data, width, height } = canvas.getImageData(0, 0, bitmap.width, bitmap.height);
      return { data: [...data], width, height };
    },
    `data:image/png;base64,${png.toString('base64')}`,
  );
  return jsqr(Uint8ClampedArray.from(image.data), image.width, image.height)?.data;
}

async function shownCode(mac) {
  const code = mac.getByTestId('pairing-code');
  await code.waitFor();
  return code.innerText();
}

async function pair(device, code) {
  await device.getByLabel('Pairing code').fill(code);
  await device.getByRole('button', { name: 'Pair', exact: true }).click();
  await device.getByText('is paired').waitFor();
}

async function cookieOf(device) {
  const [cookie] = await device.context().cookies(APP_URL);
  return `${cookie.name}=${cookie.value}`;
}

function openStream(port, cookie) {
  return new Promise((resolve, reject) => {
    const target = { host: '127.0.0.1', port, path: '/api/stream' };
    const req = http.request({ ...target, headers: { ...SERVED, cookie } }, (res) => {
      const closed = new Promise((done) => res.once('close', () => done(Date.now())));
      res.on('error', () => undefined);
      res.once('data', () => resolve({ closed }));
    });
    req.on('error', reject);
    req.end();
  });
}

async function openMac(browser, port) {
  const page = await browser.newPage({ viewport: SIZES.mac });
  page.setDefaultTimeout(STEP_TIMEOUT_MS);
  await page.goto(`http://127.0.0.1:${port}/app#/devices`);
  await page.getByText('Phones and iPads', { exact: true }).waitFor();
  await page.evaluate(() => document.fonts.ready);
  return page;
}

async function pairingRun(browser, scene, remotePort) {
  const mac = await openMac(browser, scene.port);
  const first = await shownCode(mac);
  check((await scan(mac)) === APP_URL, 'the QR code reads back as the address alone');

  const safari = await openDevice(browser, remotePort, 'phoneSafari', false);
  check(!(await safari.getByLabel('Pairing code').isVisible()), 'Safari shows no code field');
  await shoot(safari, 'phone-safari');
  await safari.getByRole('button', { name: /Enter the code/ }).click();
  check(await safari.getByLabel('Pairing code').isVisible(), 'Safari can still reach it');

  const phone = await openDevice(browser, remotePort, 'phone', true);
  await shoot(phone, 'phone-app-code');
  await pair(phone, first);
  await shoot(phone, 'phone-paired');
  await phone.getByRole('button', { name: 'Open the workout' }).click();
  await phone.getByRole('button', { name: 'Live' }).waitFor();
  check(
    (await phone.getByRole('button', { name: 'Phones' }).count()) === 0,
    'no Phones on a phone',
  );
  await mac.getByText('no longer works').waitFor();
  await shoot(mac, 'mac-code-used');

  await mac.getByTestId('kind-ipad').click();
  await mac.getByText('Turn on Tailscale on the iPad').waitFor();
  const ipad = await openDevice(browser, remotePort, 'ipad', true);
  await shoot(ipad, 'ipad-app-code');
  await pair(ipad, await shownCode(mac));
  await mac.getByTestId('kind-phone').click();
  await shownCode(mac);
  await mac.getByRole('button', { name: 'Revoke iPad' }).waitFor();
  await shoot(mac, 'mac');

  const { closed } = await openStream(remotePort, await cookieOf(phone));
  const revokedAt = Date.now();
  await mac.getByRole('button', { name: 'Revoke Phone' }).click();
  await phone.getByText('Pair this phone').waitFor();
  check(true, 'the revoked phone goes back to the pairing page');
  const took = (await closed) - revokedAt;
  check(took < STREAM_CLOSE_MS, `its stream closed after ${took} ms`);
  await pair(phone, await shownCode(mac));
  check(true, 'the phone pairs again');
}

/** Run `use` against a server on a scratch store and a scratch HOME. */
async function withServer(name, env, use) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'vmcp-pairing-'));
  const scene = await startScenario({ name, driver: null, args: [] }, scratch, {
    env: { HOME: scratch, ...env },
  });
  try {
    await use(scene);
  } finally {
    scene.stop();
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

async function main() {
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch();
  const remotePort = await probeFreePort();
  try {
    await Promise.all([
      withServer(
        'pairing',
        { VMCP_REMOTE_HOST: HOST, VMCP_REMOTE_PORT: String(remotePort) },
        (scene) => pairingRun(browser, scene, remotePort),
      ),
      withServer('pairing-off', { VMCP_REMOTE_HOST: '' }, async (scene) => {
        const mac = await openMac(browser, scene.port);
        await mac.getByText('Remote access is off').waitFor();
        await shoot(mac, 'mac-off');
      }),
    ]);
  } finally {
    await browser.close();
  }
}

// A step waiting on plain HTTP has no timeout of its own.
setTimeout(() => {
  console.error('[pairing] FAIL: timed out');
  process.exit(1);
}, RUN_TIMEOUT_MS).unref();

main().catch((err) => {
  console.error('[pairing] FAIL:', err.message);
  process.exit(1);
});
