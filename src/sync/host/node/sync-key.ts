// This device's key for the sync server (VW-1304): a file only its owner can read, never in the
// training database, so that a copied database carries no key. It holds the server's answer to a
// pairing request, as it came.

import { statSync } from 'node:fs';

import { readTextFile } from '../../../host/text-file.js';
import { type DeviceCredential } from '../../device-auth.js';

export type KeyProblem = 'missing' | 'readable_by_others' | 'not_a_key';

const OTHERS_MAY_READ = 0o077;
/** What the server hands out. Anything else could not travel in a header either. */
const KEY_TEXT = /^[\w-]+$/;

export function readSyncKey(path: string): DeviceCredential | KeyProblem {
  try {
    const text = readTextFile(path);
    if (text === undefined) return 'missing';
    if ((statSync(path).mode & OTHERS_MAY_READ) !== 0) return 'readable_by_others';
    const { deviceId, deviceKey } = JSON.parse(text) as Partial<DeviceCredential>;
    return isKeyText(deviceId) && isKeyText(deviceKey) ? { deviceId, deviceKey } : 'not_a_key';
  } catch {
    // The parser's message quotes the file, so it is dropped.
    return 'not_a_key';
  }
}

const isKeyText = (value: unknown): value is string =>
  typeof value === 'string' && KEY_TEXT.test(value);
