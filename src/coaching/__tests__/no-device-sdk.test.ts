// The coaching rules run where there is no device SDK (VW-1300): loading it here is an error.

import { expect, it, vi } from 'vitest';

vi.mock('@voltras/node-sdk', () => {
  throw new Error('a coaching rule loaded the device SDK');
});

it.each([
  ['progression', () => import('../progression.js')],
  ['return-cap', () => import('../return-cap.js')],
  ['swap-check', () => import('../swap-check.js')],
  ['week-changes', () => import('../week-changes.js')],
  ['week-days', () => import('../week-days.js')],
  ['ramp-class', () => import('../../exercises/ramp-class.js')],
  ['lint-plan', () => import('../../plan/lint-plan.js')],
])('%s loads without the device SDK', async (_name, load) => {
  await expect(load()).resolves.toBeDefined();
});
