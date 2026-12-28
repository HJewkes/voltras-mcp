// Nothing that acts during a set may read reported reps in reserve (VW-499): the pinned
// profile, the voice tone gate's signals and the dashboard's effort are the same with and
// without reports in the store. Every value is synthetic.

import { describe, expect, it } from 'vitest';
import type { Phase, Rep } from '@voltras/workout-analytics';

import { effortForSet } from '../../analytics/effort-for-set.js';
import { isTrustedRirModel, type RirVelocityModel } from '../../analytics/rir-velocity.js';
import { openSqliteTestStore } from '../../store/__tests__/open-test-store.js';
import { LOCAL_USER_ID, type SessionStore, type StoredSet } from '../../store/types.js';
import { signalsOf } from '../../voice/cue-delivery/set-lookups.js';
import { pinEffortContext } from '../effort-pin.js';
import { LiveState, type DeviceSnapshot } from '../live-state.js';
import type { ServerState } from '../server-state.js';

const DEVICE: DeviceSnapshot = { connected: true, weightLbs: 150, trainingMode: 'Weight Training' };
const TO_FAILURE = [0.45, 0.42, 0.38, 0.34, 0.3, 0.26];
const STOPPED_EARLY = [0.62, 0.6, 0.57, 0.55, 0.52, 0.5];

function rep(index: number, velocity: number): Rep {
  const phase = {
    samples: [],
    startTime: 0,
    endTime: 0,
    startPosition: 0,
    endPosition: 0.5,
    _totalVelocity: velocity,
    _movementSampleCount: 1,
    _totalForce: 0,
    _totalLoad: 0,
    _totalHoldDuration: 0,
    _peakVelocityTime: 0,
    _lastMovementVelocity: velocity,
    peakVelocity: velocity,
    peakForce: 0,
    peakLoad: 0,
  } as Phase;
  return { repNumber: index + 1, concentric: phase, eccentric: { ...phase, endPosition: 0 } };
}

function storedSet(id: string, daysAgo: number, velocities: readonly number[]): StoredSet {
  const at = new Date(Date.now() - daysAgo * 86_400_000).toISOString();
  return {
    id,
    sessionId: `sess-${id}`,
    userId: LOCAL_USER_ID,
    exerciseId: 'row',
    startedAt: at,
    endedAt: at,
    partial: false,
    trainingMode: 'Weight Training',
    weightLbs: 150,
    setPurpose: 'working',
    reps: velocities.map((v, index) => ({
      ...rep(index, v),
      id: `${id}-${index}`,
      setId: id,
      index,
    })),
  };
}

async function addSets(
  store: SessionStore,
  prefix: string,
  velocities: readonly number[],
  rir?: number,
): Promise<void> {
  for (const day of [12, 9, 6, 3]) {
    const set = storedSet(`${prefix}-${day}`, rir === undefined ? day : day - 1, velocities);
    await store.putSession({ id: set.sessionId, startedAt: set.startedAt, kind: 'training' });
    await store.putSet(set);
    await store.harvestFailureAnchor(set, rir);
  }
}

/** Refit, open a live set on the exercise, and read everything that acts during it. */
async function liveReadings(store: SessionStore) {
  const { model } = await store.refitRirVelocityModel(LOCAL_USER_ID, 'row');
  const live = new LiveState();
  live.applySettings(DEVICE);
  const startedAt = new Date().toISOString();
  live.startSession({ sessionId: 'now', startedAt, setIds: [], status: 'active' });
  live.startSet({
    setId: 'live',
    sessionId: 'now',
    startedAt,
    reps: TO_FAILURE.map((v, i) => rep(i, v)),
    status: 'active',
    exerciseId: 'row',
  });
  const state = {
    store,
    setStartDeviceSnapshots: new Map([['live', DEVICE]]),
  } as unknown as ServerState;
  await pinEffortContext(state, live, 'live');
  const context = live.set?.effortContext as { profile: unknown; profileWithheld: unknown };
  return {
    model,
    context,
    signals: signalsOf(live, 'live'),
    effort: effortForSet(live.set!, DEVICE),
  };
}

describe('live effort and reported reps in reserve (VW-499)', () => {
  it('reads the same pin, voice signals and effort once reports bend the stored curve', async () => {
    const store = openSqliteTestStore();
    try {
      await addSets(store, 'failure', TO_FAILURE);
      const before = await liveReadings(store);
      await addSets(store, 'reported', STOPPED_EARLY, 3);
      const after = await liveReadings(store);

      expect(before.context.profile).not.toBeNull();
      expect(before.effort.basis).toBe('profile');
      expect(after.model?.slopeMpsPerRir).not.toBe(before.model?.slopeMpsPerRir);
      expect(after.context).toEqual(before.context);
      expect(after.signals).toEqual(before.signals);
      expect(after.effort).toEqual(before.effort);
    } finally {
      await store.close();
    }
  });

  it('pins nothing and trusts nothing when every set behind the curve was reported', async () => {
    const store = openSqliteTestStore();
    try {
      await addSets(store, 'reported', STOPPED_EARLY, 3);
      const { model, context } = await liveReadings(store);

      expect(model).not.toBeNull();
      expect(isTrustedRirModel(model as RirVelocityModel)).toBe(false);
      expect(context).toMatchObject({ profile: null, profileWithheld: 'no_model' });
    } finally {
      await store.close();
    }
  });
});
