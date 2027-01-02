// Synthetic snapshots for the load card (VW-1143).

import type { Snapshot } from '../../../dashboard/spa/adapter.js';
import { readLoadView, type LoadView } from '../load-view.js';

export const FRESHNESS = {
  bootId: 'boot-1',
  sessionId: 'sess-1',
  exercise: 'cable-squat',
  lastSetId: null,
  serverTime: 1,
};
const NO_SETS = { active: null, completed: [] };
export const OFFER = {
  kind: 'offer',
  id: 'offer-1',
  perUnitLbs: 40,
  basis: 'planned',
  slots: ['left', 'right'],
} as const;
export const unit = (slotId: string, weightLbs?: number, connected = true) => ({
  slotId,
  device: { connected, ...(weightLbs === undefined ? {} : { weightLbs }) },
  sets: NO_SETS,
});
/** Two units on one bar, each set to 35, with 40 planned on each. */
export const rest = (over: Partial<Snapshot> = {}): Snapshot => ({
  session: { sessionId: 'sess-1', exerciseName: 'Cable Squat' },
  devices: [unit('left', 35), unit('right', 35)],
  sets: NO_SETS,
  control: 'load',
  unitCoupling: 'rigid',
  freshness: FRESHNESS,
  offeredLoad: { ...OFFER, slots: [...OFFER.slots], totalLbs: 80 },
  ...over,
});
export const SHARED = {
  units: 'bar',
  slots: ['left', 'right'],
  lift: JSON.stringify(['sess-1', 'cable-squat']),
} as const;
export const NO_OFFER: Pick<Snapshot, 'offeredLoad'> = {
  offeredLoad: {
    kind: 'none',
    reason: 'no_weight',
    message: 'Ask the coach.',
    slots: ['left', 'right'],
  },
};
export const MID_SET = rest({
  sets: { ...NO_SETS, active: { setId: 'set-1', reps: [], repCount: 0 } },
});
export const view = (over: Partial<Snapshot> = {}): LoadView => readLoadView(rest(over))!;
