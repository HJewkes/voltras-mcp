// mock-connect-preload: let a capture decide what a tapped Connect meets (VW-1303).
//
// Loaded after `mock-two-slot-preload.mjs`, whose two simulated units it uses. It changes only what
// the manager's own `scan` and `connect` answer, so the command, its route and the page are real.
//
// Env: VMCP_MOCK_CONNECT, JSON:
//   on      the ids of the units that are on
//   scan    'hold' never ends; any other text is thrown as an error code
//   units   per id: 'hold' waits on the lifter for good; any other text is thrown as an error code
//   motor   what every unit reports of its cable; 'unknown' is a unit that has not reported

import { VoltraClient, VoltraManager } from '@voltras/node-sdk';

const { on = [], scan, units = {}, motor } = JSON.parse(process.env.VMCP_MOCK_CONNECT ?? '{}');

/** Waits for good, or fails with the code `how` names. */
async function meet(how) {
  if (how === undefined) return;
  if (how === 'hold') await new Promise(() => {});
  throw Object.assign(new Error(`simulated ${how}`), { code: how });
}

const realScan = VoltraManager.prototype.scan;
VoltraManager.prototype.scan = async function simulatedScan(options) {
  await meet(scan);
  return (await realScan.call(this, options)).filter(({ id }) => on.includes(id));
};

const realConnect = VoltraManager.prototype.connect;
VoltraManager.prototype.connect = async function simulatedConnect(device, ...rest) {
  await meet(units[device.id]);
  return realConnect.call(this, device, ...rest);
};

if (motor !== undefined) {
  Object.defineProperty(VoltraClient.prototype, 'motorState', { get: () => motor });
}
