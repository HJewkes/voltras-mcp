// The engine's contract with everything real: SQLite stores, the HTTP client and the server with its
// own SQLite file (VW-1304). A run is stopped at every step (P4), and an edit comes in the middle of
// a push (P6).

import { afterEach, describe } from 'vitest';

import { engineContract } from '../../../../src/sync/engine/__tests__/engine-contract.js';
import { closeRealDevices, makeServer, makeStore } from './real-devices.js';

afterEach(closeRealDevices);

describe('the engine contract with a real server', { timeout: 60_000 }, () => {
  engineContract({ makeStore, makeServer, canUpdate: false });
});
