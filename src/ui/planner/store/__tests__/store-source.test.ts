// The store-backed source against what every planner source must do (VW-1298).

import { afterAll, beforeAll } from 'vitest';

import type { SessionStore } from '../../../../store/types.js';
import { describePlannerReads } from '../../__tests__/planner-source-contract.js';
import { createStoreSource } from '../source.js';
import { exercises, madeUpStore, nowOn, TODAY } from './made-up-store.js';

let store: SessionStore;
beforeAll(async () => {
  store = await madeUpStore();
});
afterAll(() => store.close());

describePlannerReads('the store', {
  workoutDay: () => createStoreSource({ store, exercises, now: nowOn(TODAY) }),
});
