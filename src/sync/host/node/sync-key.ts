// This computer's key for the sync server (VW-1304): a file that only its owner can read.

import { randomUUID } from 'node:crypto';
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';

import { readTextFile } from '../../../host/text-file.js';
import { type DeviceCredential } from '../../device-auth.js';
import { parseKey, type SyncKey } from '../key.js';

export type KeyProblem = 'missing' | 'readable_by_others' | 'not_a_key' | 'other_server';

const OWNER_ONLY = 0o600;
const OTHERS_MAY_READ = 0o077;

/** The key to use with the server at `origin`. */
export function readSyncKey(path: string, origin: string): DeviceCredential | KeyProblem {
  const key = readKeyFile(path);
  if (typeof key === 'string') return key;
  if ((statSync(path).mode & OTHERS_MAY_READ) !== 0) return 'readable_by_others';
  if (key.server !== origin) return 'other_server';
  return { deviceId: key.deviceId, deviceKey: key.deviceKey };
}

/** What the file holds, whoever may read it and whichever server it is for. */
export function readKeyFile(path: string): SyncKey | 'missing' | 'not_a_key' {
  try {
    const text = readTextFile(path);
    if (text === undefined) return 'missing';
    return parseKey(text) ?? 'not_a_key';
  } catch {
    return 'not_a_key';
  }
}

export interface KeyFileDraft {
  save(key: SyncKey): void;
  /** Call it in any case. After `save` it does nothing. */
  discard(): void;
}

/**
 * Makes the new file before a code is used up, so that a folder that cannot be written to costs
 * nothing. The file at `path` stays as it is until `save`.
 *
 * @throws when the file cannot be made.
 */
export function draftKeyFile(path: string): KeyFileDraft {
  mkdirSync(dirname(path), { recursive: true });
  const draft = `${path}.${randomUUID()}.tmp`;
  const file = openSync(draft, 'wx', OWNER_ONLY);
  return {
    save: (key) => {
      writeFileSync(file, `${JSON.stringify(key)}\n`);
      fsyncSync(file);
      renameSync(draft, path);
    },
    discard: () => {
      closeSync(file);
      rmSync(draft, { force: true });
    },
  };
}
