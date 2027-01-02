// Whether this computer syncs, and why not (VW-1304). The server and the command line both ask here.

import { type Config } from '../../../config.js';
import { type DeviceCredential } from '../../device-auth.js';
import { readServerAddress } from './http-sync-server.js';
import { readSyncKey, type KeyProblem } from './sync-key.js';

export type OffReason = 'no_address' | 'practice' | 'bad_address' | KeyProblem;

export interface SyncSetup {
  readonly origin: string;
  readonly credential: DeviceCredential;
}

/** What a person reads after "sync is off: ". */
export const OFF_REASONS: Readonly<Record<OffReason, string>> = {
  no_address: 'VMCP_SYNC_SERVER is not set',
  practice: 'practice units are in use',
  bad_address: 'VMCP_SYNC_SERVER is not an https address',
  missing: 'there is no key file; pair this computer first',
  readable_by_others: 'other users can read the key file; make it readable by you only',
  not_a_key: 'the key file does not hold a key',
  other_server: 'the key is for another server; pair this computer with this one',
};

export function readSyncSetup(
  { syncServer, syncKeyPath, adapter }: Config,
  practiceToo = false,
): SyncSetup | OffReason {
  if (syncServer === undefined) return 'no_address';
  if (adapter === 'mock' && !practiceToo) return 'practice';
  const origin = readServerAddress(syncServer);
  if (origin === null) return 'bad_address';
  const credential = readSyncKey(syncKeyPath, origin);
  return typeof credential === 'string' ? credential : { origin, credential };
}
