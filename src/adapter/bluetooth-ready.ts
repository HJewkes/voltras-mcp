// Say so when a scan could not start because Bluetooth is not ready (VW-1280).
//
// The SDK waits 1.5 seconds for it. That is too short for somebody who has to click Allow first,
// and what it throws then is a plain error with no code, which reads like any other failure.

import { BluetoothUnavailableError, type VoltraManager } from '@voltras/node-sdk';

/** What the Bluetooth library throws when that wait runs out. */
export const NOT_READY = 'Timeout waiting for Noble to be powered on';

export function nameBluetoothNotReady(manager: VoltraManager): VoltraManager {
  const { scan } = manager;
  manager.scan = async (options) => {
    try {
      return await scan.call(manager, options);
    } catch (err) {
      if (err instanceof Error && err.message === NOT_READY) {
        throw new BluetoothUnavailableError(NOT_READY);
      }
      throw err;
    }
  };
  return manager;
}
