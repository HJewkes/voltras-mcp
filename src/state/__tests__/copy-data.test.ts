import { expect, it } from 'vitest';

import { copyData } from '../copy-data.js';

const STATE = {
  goal: { kind: 'velocity_loss', stops: [0.2, { at: [1, [2, 3]] }], note: undefined },
  armedAt: new Date('2026-03-20T12:00:00.000Z'),
  ...{ rir: null, isLive: true, name: 'cable-row', none: undefined, empty: [], bare: {} },
};

it('copies plain data as structuredClone does', () => {
  expect(copyData(STATE)).toStrictEqual(structuredClone(STATE));
});

it('shares nothing with what it copied', () => {
  const copy = copyData(STATE);
  (copy.goal.stops[1] as { at: unknown[] }).at.push('changed');
  copy.armedAt.setFullYear(1999);

  expect((STATE.goal.stops[1] as { at: unknown[] }).at).toEqual([1, [2, 3]]);
  expect(STATE.armedAt.getFullYear()).toBe(2026);
});
