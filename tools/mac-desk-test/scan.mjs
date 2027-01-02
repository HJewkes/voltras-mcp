// The Node half of the Mac desk test (VW-1283). It looks for units for ten seconds and prints how
// many it saw. It only listens for units nearby and has no code that opens a link to one.
//
// Each printed line is a whole message for the person at the window, which shows the last one.

import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SCAN_MS = 10_000;
const PERMISSION_MS = 120_000;
const POLL_MS = 250;

const WAITING = {
  unauthorized:
    'Bluetooth is not allowed for Voltras Test. If macOS is asking now, click Allow. If not, ' +
    'turn it on in System Settings, Privacy & Security, Bluetooth, then open this app again.',
  poweredOff: 'Bluetooth is off on this Mac. Turn it on.',
};
const NO_ANSWER =
  'macOS did not say whether Bluetooth may be used. Close this window and open the app again.';

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Waits until Bluetooth may be used. False when that never came, which it has then said. */
async function bluetoothReady(radio, say, sleep) {
  let shown;
  for (let waited = 0; waited < PERMISSION_MS; waited += POLL_MS) {
    const { state } = radio;
    if (state === 'poweredOn') return true;
    if (state === 'unsupported') {
      say('This Mac has no Bluetooth that can find the units.');
      return false;
    }
    const text = WAITING[state];
    if (text !== undefined && text !== shown) say(text);
    shown = text ?? shown;
    await sleep(POLL_MS);
  }
  if (shown === undefined) say(NO_ANSWER);
  return false;
}

function countText(count) {
  if (count === 0) return 'No units found. Check that both are on, near the Mac, and not in use.';
  return count === 1 ? '1 unit found.' : `${count} units found.`;
}

/** `makeManager` runs only once Bluetooth may be used. */
export async function look({ radio, makeManager, say, sleep = pause }) {
  if (!(await bluetoothReady(radio, say, sleep))) return;
  say('Looking for units. This takes ten seconds.');
  const units = await makeManager().scan({ timeout: SCAN_MS });
  say(countText(units.length));
}

export function plainError(err) {
  if (err?.code === 'ERR_MODULE_NOT_FOUND') {
    return 'The Voltras files are missing. Keep this app in the folder where build.sh made it.';
  }
  return `The scan did not work: ${err instanceof Error ? err.message : String(err)}`;
}

async function main() {
  const print = console.log;
  // The SDK may log. Only messages for the window belong on standard output.
  console.log = console.error;
  try {
    const { default: radio } = await import('@stoprocent/noble');
    const { VoltraManager } = await import('@voltras/node-sdk');
    await look({ radio, makeManager: () => VoltraManager.forNodeNoble(), say: print });
  } catch (err) {
    console.error(err);
    print(plainError(err));
  }
  // The Bluetooth library keeps the process alive.
  process.exit(0);
}

/** For build.sh: throws when a package is missing. Starts nothing. */
function checkPackages() {
  for (const name of ['@stoprocent/noble', '@voltras/node-sdk']) {
    realpathSync(fileURLToPath(import.meta.resolve(name)));
  }
}

const isRun =
  process.argv[1] !== undefined && import.meta.filename === realpathSync(process.argv[1]);
if (isRun && process.argv[2] === '--check') checkPackages();
else if (isRun) await main();
