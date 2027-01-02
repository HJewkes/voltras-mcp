// Workouts, rigs and plans synced from one file (VW-1304).

import { afterEach, describe } from 'vitest';

import { kindsContract } from '../../engine/__tests__/kinds-contract.js';
import { SqliteDeviceStore } from './sqlite-device-store.js';

const opened: SqliteDeviceStore[] = [];

afterEach(async () => {
  for (const store of opened.splice(0)) await store.close();
});

describe('several kinds on the real store', { timeout: 60_000 }, () => {
  kindsContract({
    makeStore: () => {
      const store = new SqliteDeviceStore();
      opened.push(store);
      return store;
    },
    makeRigs: (store) => (store as SqliteDeviceStore).rigs,
    makePlans: (store) => (store as SqliteDeviceStore).plans,
  });
});
