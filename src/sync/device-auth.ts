// How a paired device shows who it is (VW-1304). Every request but pairing carries this header.

import { type PairReply } from './protocol.js';

/** What a device stores after pairing: outside the training database, in secure storage. */
export type DeviceCredential = PairReply;

/** Never log it. */
export const DEVICE_AUTH_HEADER = 'authorization';

const SCHEME = 'Bearer ';

/** The header's value. */
export function writeDeviceAuth({ deviceId, deviceKey }: DeviceCredential): string {
  return `${SCHEME}${deviceId}.${deviceKey}`;
}

/** The credential a header claims, or `null` when it has another form. */
export function readDeviceAuth(header: string | undefined): DeviceCredential | null {
  if (header === undefined || !header.startsWith(SCHEME)) return null;
  const [deviceId, deviceKey, ...rest] = header.slice(SCHEME.length).split('.');
  if (!deviceId || !deviceKey || rest.length > 0) return null;
  return { deviceId, deviceKey };
}
