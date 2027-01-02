// The store-backed source against what every planner source must do (VW-1298).

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { afterAll, afterEach, beforeAll } from 'vitest';

import { describePlannerSource } from '../../__tests__/planner-source-contract.js';
import {
  blockEnd,
  closeAll,
  openOn,
  reopen,
  reviewDay,
  workoutDay,
  type Scenario,
} from './scenarios.js';

const dir = mkdtempSync(`${tmpdir()}/planner-source-`);
let days: Readonly<Record<'workout' | 'review' | 'end', Scenario>>;
const SLOW_DISK_MS = 60_000;
beforeAll(async () => {
  const [workout, review, end] = await Promise.all([
    workoutDay(dir),
    reviewDay(dir),
    blockEnd(dir),
  ]);
  days = { workout, review, end };
}, SLOW_DISK_MS);
afterEach(closeAll);
afterAll(() => rmSync(dir, { recursive: true }));

describePlannerSource('the store', {
  workoutDay: () => openOn(days.workout),
  reviewDay: () => openOn(days.review),
  blockEnd: () => openOn(days.end),
  missedDay: () => openOn(days.workout),
  reopen,
});
