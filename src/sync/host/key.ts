// What a paired device keeps (VW-1304). Each host has its own place for it, and none is the training
// database: a copied database must carry no key. It names the server it is for, so that a mistyped
// address is never sent the key.

import { type DeviceCredential } from '../device-auth.js';

export interface SyncKey extends DeviceCredential {
  /** The server's address, as `readServerAddress` gives it. */
  readonly server: string;
}

/** What the server hands out. Anything else could not travel in a header either. */
const KEY_TEXT = /^[\w-]+$/;

/** Reads a stored key, or gives `null` for anything else. Never throws, as an error may quote it. */
export function parseKey(text: string): SyncKey | null {
  try {
    const key = JSON.parse(text) as Partial<SyncKey> | null;
    if (!isCredential(key) || typeof key.server !== 'string') return null;
    return { server: key.server, deviceId: key.deviceId, deviceKey: key.deviceKey };
  } catch {
    return null;
  }
}

export function isCredential<Value extends object>(
  value: Value | null,
): value is Value & DeviceCredential {
  const { deviceId, deviceKey } = (value ?? {}) as Partial<DeviceCredential>;
  return isKeyText(deviceId) && isKeyText(deviceKey);
}

const isKeyText = (value: unknown): value is string =>
  typeof value === 'string' && KEY_TEXT.test(value);
