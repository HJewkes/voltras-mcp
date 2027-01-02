import { BLE, VoltraManager } from '@voltras/node-sdk';

import { UnitHost } from './unit-host';

/**
 * The SDK's manager on the app's own host. Without `host` the SDK would use its phone adapter,
 * which connects again by itself when the app returns to the front.
 */
export function createUnitManager(): VoltraManager {
  const host = new UnitHost({
    serviceUUID: BLE.SERVICE_UUID,
    notifyCharUUID: BLE.NOTIFY_CHAR_UUID,
    writeCharUUID: BLE.WRITE_CHAR_UUID,
  });
  return new VoltraManager({ host, clientOptions: { autoReconnect: false } });
}
