// Unit tests for the Phase 1 SPA snapshot→props adapter (VMCP-01.45).
//
// Focus: the client-side completed-set accumulator (reduceSnapshot) that mirrors
// the legacy dashboard-html.ts updateSetLog/updateRestState state machine, plus
// the unit-conversion formatters. Pure logic, node environment — no DOM.

import { describe, expect, it } from 'vitest';
import type { Rep } from '@voltras/workout-analytics';

import {
  buildConnectionStatus,
  buildCurrentSet,
  buildSessionState,
  buildTopBarDevices,
  fmtElapsed,
  fmtMode,
  fmtVelocity,
  fmtWeight,
  initialAccumulatorState,
  pickRepresentativeDevice,
  reduceSnapshot,
  roundMps,
  type Snapshot,
  type SnapshotActiveSet,
  type SnapshotCompletedSet,
  type SnapshotDevice,
} from '../spa/adapter.js';
import { mmsToMps } from '../../state/live-signal.js';

/**
 * Build a Rep whose concentric peak velocity is `peakMms` DEVICE-NATIVE mm/s,
 * converted the way the server's bridge converts it (VW-160) so the rep carries
 * the m/s a snapshot actually delivers.
 */
function rep(repNumber: number, peakMms: number): Rep {
  return {
    repNumber,
    concentric: { peakVelocity: mmsToMps(peakMms) },
    eccentric: {},
  } as unknown as Rep;
}

/**
 * Build a Rep carrying the concentric movement-sample aggregates WA needs for
 * mean-velocity (`_totalVelocity / _movementSampleCount`). One sample so mean
 * equals `meanMms`, letting velocity-loss come out deterministically.
 */
function repWithMean(repNumber: number, peakMms: number, meanMms: number): Rep {
  return {
    repNumber,
    concentric: {
      peakVelocity: mmsToMps(peakMms),
      _totalVelocity: mmsToMps(meanMms),
      _movementSampleCount: 1,
    },
    eccentric: {},
  } as unknown as Rep;
}

/**
 * Build a Rep carrying a concentric peak force (lbs) and a larger ECCENTRIC peak,
 * so the fold proves it reads `concentric.peakForce` (VW-61) and never WA's
 * `getRepPeakForce` (which maxes concentric with eccentric).
 */
function repWithForce(repNumber: number, conForceLbs: number, eccForceLbs = 0): Rep {
  return {
    repNumber,
    concentric: { peakVelocity: mmsToMps(700), peakForce: conForceLbs },
    eccentric: { peakForce: eccForceLbs },
  } as unknown as Rep;
}

function snapshot(opts: {
  sessionId?: string | null;
  exerciseName?: string;
  device?: SnapshotDevice;
  activeSet?: SnapshotActiveSet | null;
  completed?: SnapshotCompletedSet[];
}): Snapshot {
  const { sessionId, exerciseName, device, activeSet, completed } = opts;
  return {
    session: sessionId == null ? null : { sessionId, exerciseName },
    devices: device ? [{ slotId: 'primary', device }] : [],
    sets: { active: activeSet ?? null, ...(completed !== undefined ? { completed } : {}) },
  };
}

describe('formatters (legacy parity)', () => {
  it('fmtVelocity formats m/s with 2 decimals', () => {
    expect(fmtVelocity(0.741)).toBe('0.74 m/s');
    expect(fmtVelocity(1)).toBe('1.00 m/s');
    expect(fmtVelocity(null)).toBe('—');
    expect(fmtVelocity(undefined)).toBe('—');
  });

  it('roundMps rounds an m/s number to 2dp', () => {
    expect(roundMps(0.741)).toBe(0.74);
    expect(roundMps(null)).toBeNull();
  });

  it('fmtWeight formats lbs with 1 decimal', () => {
    expect(fmtWeight(135)).toBe('135.0 lbs');
    expect(fmtWeight(null)).toBe('—');
  });

  it('fmtWeight converts to kg when the display unit is kg (VW-63)', () => {
    // 100 lb × 0.45359237 = 45.359237 → "45.4 kg".
    expect(fmtWeight(100, 'kg')).toBe('45.4 kg');
    expect(fmtWeight(135, 'lbs')).toBe('135.0 lbs');
    expect(fmtWeight(null, 'kg')).toBe('—');
  });

  it('fmtMode spaces camelCase modes', () => {
    expect(fmtMode('weightTraining')).toBe('weight Training');
    expect(fmtMode(null)).toBe('—');
  });

  it('fmtElapsed renders M:SS', () => {
    expect(fmtElapsed(0)).toBe('0:00');
    expect(fmtElapsed(65_000)).toBe('1:05');
    expect(fmtElapsed(600_000)).toBe('10:00');
  });
});

describe('buildCurrentSet', () => {
  it('reports inactive when no active set', () => {
    const view = buildCurrentSet(snapshot({ sessionId: 's1' }));
    expect(view.active).toBe(false);
    expect(view.reps).toBe(0);
    expect(view.velocitiesMps).toEqual([]);
  });

  it('maps weight/mode/reps/latest-peak, bars use MEAN concentric', () => {
    // Reps with DISTINCT peak vs mean, so the bar series (mean) and the
    // latest-peak readout (peak) can be told apart (VW-58).
    const view = buildCurrentSet(
      snapshot({
        sessionId: 's1',
        device: { connected: true, weightLbs: 135, trainingMode: 'isokinetic' },
        activeSet: {
          reps: [repWithMean(1, 900, 800), repWithMean(2, 800, 700), repWithMean(3, 750, 650)],
        },
      }),
    );
    expect(view.active).toBe(true);
    expect(view.weight).toBe('135.0 lbs');
    expect(view.mode).toBe('isokinetic');
    expect(view.reps).toBe(3);
    // latestPeakVelocity stays PEAK (latest rep peak 750 mm/s → 0.75 m/s).
    expect(view.latestPeakVelocity).toBe('0.75 m/s');
    // VelocityStrip bars are MEAN concentric (mm/s→m/s), NOT the peaks above.
    expect(view.velocitiesMps).toEqual([0.8, 0.7, 0.65]);
  });

  it('keeps a rep still in its concentric off the velocity bars but in the rep count', () => {
    // No eccentric samples yet: the rep's mean is a partial that changes every poll.
    const midRep = { ...repWithMean(3, 400, 300), eccentric: { samples: [] } } as unknown as Rep;
    const view = buildCurrentSet(
      snapshot({
        sessionId: 's1',
        device: { connected: true, weightLbs: 135 },
        activeSet: { reps: [repWithMean(1, 900, 800), repWithMean(2, 800, 700), midRep] },
      }),
    );
    expect(view.velocitiesMps).toEqual([0.8, 0.7]);
    expect(view.reps).toBe(3);
  });

  it('reads the live velocity loss off settled reps, never a rep still in its concentric (VW-922)', () => {
    const settled = [repWithMean(1, 900, 800), repWithMean(2, 800, 700)];
    const midRep = { ...repWithMean(3, 200, 100), eccentric: { samples: [] } } as unknown as Rep;
    const at = (reps: Rep[]) =>
      buildCurrentSet(
        snapshot({
          sessionId: 's1',
          device: { connected: true, weightLbs: 135 },
          activeSet: { reps },
        }),
      );
    const settledView = at(settled);
    const midRepView = at([...settled, midRep]);
    expect(settledView.velocityLossPct).not.toBeNull();
    expect(midRepView.velocityLossPct).toBe(settledView.velocityLossPct);
    expect(midRepView.velocityLoss).toBe(settledView.velocityLoss);
  });

  it('converts weight to kg when the display unit is kg (VW-63)', () => {
    const view = buildCurrentSet(
      snapshot({
        sessionId: 's1',
        device: { connected: true, weightLbs: 100, trainingMode: 'weight' },
        activeSet: { reps: [] },
      }),
      'kg',
    );
    expect(view.weight).toBe('45.4 kg');
  });

  // SDK 0.15.0: the heartbeat's old "target weight" is a per-set accumulator, not a weight.
  it('shows no weight rather than a heartbeat value when device weight is absent', () => {
    const view = buildCurrentSet(
      snapshot({
        sessionId: 's1',
        activeSet: {
          reps: [],
          latestInProgress: { pullVolumeRawTenths: 3000 },
        } as SnapshotActiveSet,
      }),
    );
    expect(view.weight).toBe('—');
  });

  it('renders "N of M reps" from the watch rep_count_reached target', () => {
    const view = buildCurrentSet(
      snapshot({
        sessionId: 's1',
        activeSet: {
          reps: [rep(1, 800), rep(2, 700), rep(3, 650)],
          watch: { notifyOn: [{ type: 'rep_count_reached', value: 8 }] },
        },
      }),
    );
    expect(view.repTarget).toBe(8);
    expect(view.repsLabel).toBe('3 of 8 reps');
  });

  it('renders a bare rep count with no configured target', () => {
    const view = buildCurrentSet(snapshot({ sessionId: 's1', activeSet: { reps: [rep(1, 800)] } }));
    expect(view.repTarget).toBeNull();
    expect(view.repsLabel).toBe('1 rep');
  });

  it('computes velocity-loss % via WA across the set', () => {
    const view = buildCurrentSet(
      snapshot({
        sessionId: 's1',
        activeSet: { reps: [repWithMean(1, 800, 800), repWithMean(2, 600, 600)] },
      }),
    );
    // (800 - 600) / 800 × 100 = 25%.
    expect(view.velocityLoss).toBe('25%');
  });

  it('shows the em-dash for velocity-loss under two reps', () => {
    const view = buildCurrentSet(
      snapshot({ sessionId: 's1', activeSet: { reps: [repWithMean(1, 800, 800)] } }),
    );
    expect(view.velocityLoss).toBe('—');
  });

  it('bars and velocity-loss % are the SAME metric — bar drop matches loss (VW-58)', () => {
    // Peaks fall only slightly (900→850) while means fall hard (800→600). If the
    // bars used peak, the visible drop (~6%) would contradict the stated 25%
    // loss. On mean, the first→last bar drop equals the loss the verdict uses.
    const view = buildCurrentSet(
      snapshot({
        sessionId: 's1',
        activeSet: { reps: [repWithMean(1, 900, 800), repWithMean(2, 850, 600)] },
      }),
    );
    expect(view.velocitiesMps).toEqual([0.8, 0.6]);
    const [first, last] = view.velocitiesMps;
    const barDropPct = Math.round(((first - last) / first) * 100);
    expect(view.velocityLoss).toBe(`${barDropPct}%`);
    expect(view.velocityLoss).toBe('25%');
  });
});

describe('buildConnectionStatus — device-derived header state', () => {
  it('reports LIVE (success) when the device is connected and fresh', () => {
    const s = buildConnectionStatus(
      snapshot({ sessionId: 's1', device: { connected: true } }),
      'ok',
    );
    expect(s).toMatchObject({ tone: 'success', label: 'LIVE', showBanner: false });
  });

  it('asks for acceptance on the device while a connect waits for it, not OFFLINE', () => {
    const s = buildConnectionStatus(
      snapshot({ sessionId: null, device: { connected: false, awaitingAcceptance: true } }),
      'ok',
    );
    expect(s).toMatchObject({
      tone: 'warning',
      label: 'ACCEPT ON DEVICE',
      connected: false,
      showBanner: false,
    });
  });

  it('reports OFFLINE (error) + banner when the device is disconnected', () => {
    const s = buildConnectionStatus(
      snapshot({
        sessionId: 's1',
        device: { connected: false, disconnectedAt: '2026-07-03T10:00:00.000Z' },
      }),
      'ok',
    );
    expect(s).toMatchObject({
      tone: 'error',
      label: 'OFFLINE',
      showBanner: true,
      disconnectedAt: '2026-07-03T10:00:00.000Z',
    });
  });

  it('reports STALE (warning) when the snapshot is cached pre-disconnect data', () => {
    const s = buildConnectionStatus(
      snapshot({
        sessionId: 's1',
        device: { connected: true, staleSinceDisconnect: '2026-07-03T10:00:00.000Z' },
      }),
      'ok',
    );
    expect(s).toMatchObject({ tone: 'warning', label: 'STALE', showBanner: false });
  });

  it('reports NO SIGNAL (error) + banner when the sidecar poll fails', () => {
    const s = buildConnectionStatus(
      snapshot({ sessionId: 's1', device: { connected: true } }),
      'error',
    );
    expect(s).toMatchObject({ tone: 'error', label: 'NO SIGNAL', showBanner: true });
  });
});

/** A multi-slot snapshot — the shape a bilateral rig actually produces. */
function slotSnapshot(
  entries: Array<{ slotId: string; device: SnapshotDevice; activeSet?: SnapshotActiveSet }>,
): Snapshot {
  return {
    session: { sessionId: 's1' },
    devices: entries.map(({ slotId, device, activeSet }) => ({
      slotId,
      device,
      ...(activeSet !== undefined ? { sets: { active: activeSet } } : {}),
    })),
    sets: { active: null },
  };
}

describe('pickRepresentativeDevice — badge slot selection (VW-166)', () => {
  const LIVE: SnapshotDevice = { connected: true, deviceId: 'V-live' };
  const DEAD: SnapshotDevice = { connected: false, deviceId: 'V-dead' };

  const cases: Array<{
    name: string;
    snapshot: Snapshot;
    deviceId: string | undefined;
    label: string;
  }> = [
    {
      // The 2026-09-07 bench rig: `primary` is allocated but never connected,
      // so devices[0] read OFFLINE while both limbs were live.
      name: 'bilateral rig — primary disconnected, right + left connected',
      snapshot: slotSnapshot([
        { slotId: 'primary', device: DEAD },
        { slotId: 'right', device: { connected: true, deviceId: 'V-right' } },
        { slotId: 'left', device: { connected: true, deviceId: 'V-left' } },
      ]),
      deviceId: 'V-right',
      label: 'LIVE',
    },
    {
      name: 'single device, connected',
      snapshot: slotSnapshot([{ slotId: 'primary', device: LIVE }]),
      deviceId: 'V-live',
      label: 'LIVE',
    },
    {
      // No connected slot to promote: the lone dead device must keep its
      // OFFLINE badge rather than degrade to the softer WAITING.
      name: 'single device, disconnected',
      snapshot: slotSnapshot([{ slotId: 'primary', device: DEAD }]),
      deviceId: 'V-dead',
      label: 'OFFLINE',
    },
    {
      name: 'two connected, one with the active set',
      snapshot: slotSnapshot([
        { slotId: 'right', device: { connected: true, deviceId: 'V-right' } },
        {
          slotId: 'left',
          device: { connected: true, deviceId: 'V-left' },
          activeSet: { reps: [] },
        },
      ]),
      deviceId: 'V-left',
      label: 'LIVE',
    },
    {
      // A drop mid-set outranks a connected bystander: the wall must say OFFLINE
      // while the lifter is under load on the slot that dropped.
      name: 'active set on a slot that dropped, bystander still connected',
      snapshot: slotSnapshot([
        { slotId: 'right', device: { connected: true, deviceId: 'V-right' } },
        { slotId: 'left', device: DEAD, activeSet: { reps: [] } },
      ]),
      deviceId: 'V-dead',
      label: 'OFFLINE',
    },
    {
      name: 'no slots at all',
      snapshot: slotSnapshot([]),
      deviceId: undefined,
      label: 'WAITING',
    },
  ];

  for (const { name, snapshot: snap, deviceId, label } of cases) {
    it(`${name} → ${label}`, () => {
      expect(pickRepresentativeDevice(snap)?.deviceId).toBe(deviceId);
      expect(buildConnectionStatus(snap, 'ok').label).toBe(label);
    });
  }
});

describe('reduceSnapshot — completed-set accumulation', () => {
  it('logs a set only when active transitions non-null → null', () => {
    let state = initialAccumulatorState();
    const device: SnapshotDevice = { connected: true, weightLbs: 100, trainingMode: 'weight' };
    const activeSet: SnapshotActiveSet = { reps: [rep(1, 900), rep(2, 800)] };

    // Tick 1: set active — nothing logged yet.
    state = reduceSnapshot(state, snapshot({ sessionId: 's1', device, activeSet }), 1_000);
    expect(state.setLog).toHaveLength(0);
    expect(state.restStartMs).toBeNull();

    // Tick 2: still active — still nothing.
    state = reduceSnapshot(state, snapshot({ sessionId: 's1', device, activeSet }), 1_500);
    expect(state.setLog).toHaveLength(0);

    // Tick 3: set closed — one completed set logged.
    state = reduceSnapshot(state, snapshot({ sessionId: 's1', device }), 2_000);
    expect(state.setLog).toHaveLength(1);
    expect(state.setLog[0]).toEqual({
      weightLbs: 100,
      mode: 'weight',
      repCount: 2,
      // No exercise name in this snapshot → null tag (VW-50).
      exerciseName: null,
      bestPeakVelocityMps: 0.9,
      // These reps carry no concentric force (the `rep` helper sets only peak
      // velocity), so the peak-force fold is null — hidden, never faked (VW-61).
      peakForceLbs: null,
      // Full WA reps retained (source of truth) so the shared mappers can derive
      // RPE / per-rep velocity for the hero.
      reps: [rep(1, 900), rep(2, 800)],
      // No `setPurpose` on this snapshot's `activeSet` → defaults to 'working' (VW-260).
      setPurpose: 'working',
      // No `autoCreatedBy` on this snapshot's `activeSet` → defaults to null (VW-265).
      autoCreatedBy: null,
    });
  });

  it('tags each closed set with the exercise active when it closed (VW-50)', () => {
    let state = initialAccumulatorState();
    const device: SnapshotDevice = { connected: true, weightLbs: 100, trainingMode: 'weight' };
    const set: SnapshotActiveSet = { reps: [rep(1, 900)] };

    // Exercise A: one set opens then closes.
    state = reduceSnapshot(
      state,
      snapshot({ sessionId: 's1', exerciseName: 'Exercise A', device, activeSet: set }),
      0,
    );
    state = reduceSnapshot(
      state,
      snapshot({ sessionId: 's1', exerciseName: 'Exercise A', device }),
      500,
    );
    // Exercise B (same session): a second set opens then closes.
    state = reduceSnapshot(
      state,
      snapshot({ sessionId: 's1', exerciseName: 'Exercise B', device, activeSet: set }),
      1_000,
    );
    state = reduceSnapshot(
      state,
      snapshot({ sessionId: 's1', exerciseName: 'Exercise B', device }),
      1_500,
    );

    // Both sets are in one session log, each tagged with the exercise that owned it —
    // so a consumer can count per-exercise without the log bleeding across exercises.
    expect(state.setLog.map((s) => s.exerciseName)).toEqual(['Exercise A', 'Exercise B']);
  });

  it('captures weight/mode from the tick the set was still open', () => {
    let state = initialAccumulatorState();
    const openDevice: SnapshotDevice = { weightLbs: 185, trainingMode: 'weight' };
    const set: SnapshotActiveSet = { reps: [rep(1, 500)] };

    state = reduceSnapshot(
      state,
      snapshot({ sessionId: 's1', device: openDevice, activeSet: set }),
      100,
    );
    // Set closes; device now reports a *different* weight — must not be recorded.
    state = reduceSnapshot(
      state,
      snapshot({ sessionId: 's1', device: { weightLbs: 999, trainingMode: 'weight' } }),
      600,
    );
    expect(state.setLog[0].weightLbs).toBe(185);
  });

  it('clears the log when the session changes', () => {
    let state = initialAccumulatorState();
    const set: SnapshotActiveSet = { reps: [rep(1, 700)] };
    state = reduceSnapshot(state, snapshot({ sessionId: 's1', activeSet: set }), 0);
    state = reduceSnapshot(state, snapshot({ sessionId: 's1' }), 500);
    expect(state.setLog).toHaveLength(1);
    // New session id → log resets.
    state = reduceSnapshot(state, snapshot({ sessionId: 's2', activeSet: set }), 1_000);
    expect(state.setLog).toHaveLength(0);
  });
});

describe('reduceSnapshot — server-provided completed sets (VW-70)', () => {
  const device: SnapshotDevice = { connected: true, weightLbs: 20, trainingMode: 'weight' };
  const completed = (reps: Rep[]): SnapshotCompletedSet => ({
    set: { reps } as SnapshotActiveSet,
    device,
  });

  it('rebuilds the log from sets.completed on a SINGLE tick — no live transition needed', () => {
    // The reload / late-join case: a fresh accumulator (prevSetActive=false) that
    // never saw the set open still renders the rail because the server ships it.
    const state = reduceSnapshot(
      initialAccumulatorState(),
      snapshot({
        sessionId: 's1',
        exerciseName: 'Cable Chest Press',
        device,
        completed: [completed([rep(1, 700), rep(2, 680)])],
      }),
      1_000,
    );
    expect(state.setLog).toHaveLength(1);
    expect(state.setLog[0].repCount).toBe(2);
    expect(state.setLog[0].weightLbs).toBe(20);
    expect(state.setLog[0].exerciseName).toBe('Cable Chest Press');
  });

  it('is idempotent — re-polling the same completed list does not duplicate rows', () => {
    const snap = snapshot({
      sessionId: 's1',
      device,
      completed: [completed([rep(1, 700)]), completed([rep(1, 690)])],
    });
    let state = reduceSnapshot(initialAccumulatorState(), snap, 0);
    state = reduceSnapshot(state, snap, 500);
    state = reduceSnapshot(state, snap, 1_000);
    expect(state.setLog).toHaveLength(2);
  });

  it('does not double-count via the legacy active→null accrual when the server ships completed', () => {
    let state = initialAccumulatorState();
    const active: SnapshotActiveSet = { reps: [rep(1, 700)] };
    // Set active, server reports it not-yet-completed.
    state = reduceSnapshot(state, snapshot({ sessionId: 's1', device, activeSet: active }), 0);
    // Set closes: server now reports it in `completed` AND active is null. The
    // server list is authoritative — exactly one row, not two.
    state = reduceSnapshot(
      state,
      snapshot({ sessionId: 's1', device, completed: [completed([rep(1, 700)])] }),
      500,
    );
    expect(state.setLog).toHaveLength(1);
  });
});

describe('reduceSnapshot — the rest clock comes from the server (VW-1128)', () => {
  const REST = {
    seconds: 90,
    source: 'explicit_plan',
    intent: null,
    prevRepsToThreshold: null,
    currRepsToThreshold: null,
    extensionSeconds: 0,
    restId: 'set-1',
    elapsedMs: 40_000,
    addedSeconds: 0,
    skipped: false,
  } as const;
  const resting = (over: object = {}) => ({
    ...snapshot({ sessionId: 's1' }),
    rest: { ...REST, ...over },
  });
  const lifting = snapshot({ sessionId: 's1', activeSet: { reps: [rep(1, 700)] } });

  it('dates a rest already running when the page opened from the elapsed time sent', () => {
    const state = reduceSnapshot(initialAccumulatorState(), resting(), 100_000);
    expect(state.restStartMs).toBe(60_000);
  });

  it('does not start a rest because it saw a set close', () => {
    let state = reduceSnapshot(initialAccumulatorState(), lifting, 0);
    state = reduceSnapshot(state, resting({ restId: null, elapsedMs: null }), 500);
    expect(state.restStartMs).toBeNull();
  });

  it('has no rest clock while a set is open', () => {
    let state = reduceSnapshot(initialAccumulatorState(), resting(), 100_000);
    state = reduceSnapshot(state, { ...lifting, rest: { ...REST, elapsedMs: null } }, 101_000);
    expect(state.restStartMs).toBeNull();
  });

  it('never steps the countdown back when a snapshot of the same rest arrives late', () => {
    let state = reduceSnapshot(initialAccumulatorState(), resting(), 100_000);
    state = reduceSnapshot(state, resting({ elapsedMs: 42_000 }), 102_300);
    expect(state.restStartMs).toBe(60_000);
  });

  it('follows the server when the same rest reads a second or more apart', () => {
    let state = reduceSnapshot(initialAccumulatorState(), resting(), 100_000);
    state = reduceSnapshot(state, resting({ elapsedMs: 42_000 }), 200_000);
    expect(state.restStartMs).toBe(158_000);
  });

  it('starts over for a new rest', () => {
    let state = reduceSnapshot(initialAccumulatorState(), resting({ elapsedMs: 500 }), 1_000);
    state = reduceSnapshot(state, resting({ restId: 'set-2', elapsedMs: 0 }), 1_200);
    expect(state.restStartMs).toBe(1_200);
  });

  it('keeps the clock when the session ends mid-rest, so the page can say it ended', () => {
    const ended = { ...snapshot({}), session: null, rest: null };
    let state = reduceSnapshot(initialAccumulatorState(), resting(), 100_000);
    state = reduceSnapshot(state, ended, 101_000);
    expect(state.restStartMs).toBe(60_000);
  });

  it('says a session ended when it closed with a set still open', () => {
    const ended = { ...snapshot({}), session: null, rest: null };
    let state = reduceSnapshot(initialAccumulatorState(), lifting, 0);
    state = reduceSnapshot(state, ended, 700);
    expect(state.restStartMs).toBe(700);
  });
});

describe('reduceSnapshot — peak concentric force fold (VW-61)', () => {
  function closeSetWith(reps: Rep[]) {
    let state = initialAccumulatorState();
    const device: SnapshotDevice = { connected: true, weightLbs: 100, trainingMode: 'weight' };
    state = reduceSnapshot(state, snapshot({ sessionId: 's1', device, activeSet: { reps } }), 0);
    return reduceSnapshot(state, snapshot({ sessionId: 's1', device }), 500);
  }

  it('folds the MAX per-rep concentric force across the set', () => {
    const state = closeSetWith([repWithForce(1, 420), repWithForce(2, 511), repWithForce(3, 388)]);
    expect(state.setLog[0].peakForceLbs).toBe(511);
  });

  it('reads concentric force only — a bigger eccentric peak never counts', () => {
    // Eccentric peak (900) dwarfs every concentric peak; the fold must ignore it.
    const state = closeSetWith([repWithForce(1, 420, 900), repWithForce(2, 450, 880)]);
    expect(state.setLog[0].peakForceLbs).toBe(450);
  });

  it('is null when no rep logged concentric force (never faked)', () => {
    const state = closeSetWith([rep(1, 900), rep(2, 800)]);
    expect(state.setLog[0].peakForceLbs).toBeNull();
  });
});

describe('buildTopBarDevices (shell TopBar connection state)', () => {
  /** A snapshot carrying an explicit multi-device list. */
  function withDevices(devices: Snapshot['devices']): Snapshot {
    return { session: null, devices, sets: { active: null } };
  }

  it('maps left/right slots to titan sides, primary to no side', () => {
    const s = withDevices([
      { slotId: 'left', device: { connected: true, deviceId: 'V-001' } },
      { slotId: 'right', device: { connected: true, deviceId: 'V-002' } },
      { slotId: 'primary', device: { connected: true, deviceId: 'V-003' } },
    ]);
    expect(buildTopBarDevices(s, 'ok')).toEqual([
      { id: 'V-001', nickname: 'Left', slot: 'L', state: 'connected' },
      { id: 'V-002', nickname: 'Right', slot: 'R', state: 'connected' },
      { id: 'V-003', nickname: 'V-003', slot: null, state: 'connected' },
    ]);
  });

  it('falls back to the slot id when no BLE device id is known', () => {
    const s = withDevices([{ slotId: 'primary', device: { connected: true } }]);
    expect(buildTopBarDevices(s, 'ok')[0]).toMatchObject({ id: 'primary', nickname: 'Voltra' });
  });

  it('reflects the real connection flag: disconnected → lost', () => {
    const s = withDevices([{ slotId: 'left', device: { connected: false, deviceId: 'V-001' } }]);
    expect(buildTopBarDevices(s, 'ok')[0].state).toBe('lost');
  });

  it('surfaces a stale-since-disconnect snapshot as degraded', () => {
    const s = withDevices([
      { slotId: 'left', device: { connected: true, staleSinceDisconnect: '2026-07-16T00:00:00Z' } },
    ]);
    expect(buildTopBarDevices(s, 'ok')[0].state).toBe('degraded');
  });

  it('degrades a connected device when the poll is stale, and marks it lost on error', () => {
    const s = withDevices([{ slotId: 'left', device: { connected: true, deviceId: 'V-001' } }]);
    expect(buildTopBarDevices(s, 'stale')[0].state).toBe('degraded');
    // Sidecar unreachable — no signal to vouch for, never a false green.
    expect(buildTopBarDevices(s, 'error')[0].state).toBe('lost');
  });

  it('returns an empty list when the snapshot carries no devices', () => {
    expect(buildTopBarDevices(withDevices([]), 'ok')).toEqual([]);
  });
});

describe('buildSessionState (shell TopBar status pill)', () => {
  it('is idle with no session', () => {
    expect(buildSessionState(snapshot({ sessionId: null }))).toBe('idle');
  });

  it('is live with an active set', () => {
    expect(buildSessionState(snapshot({ sessionId: 's1', activeSet: { reps: [] } }))).toBe('live');
  });

  it('is rest between sets', () => {
    const between = snapshot({ sessionId: 's1', activeSet: null });
    const done = [{ set: { reps: [] }, device: null }] as unknown as SnapshotCompletedSet[];
    const none = { active: null, completed: [] };
    expect(buildSessionState({ ...between, sets: { active: null, completed: done } })).toBe('rest');
    // A set on the other unit only.
    const devices = [{ slotId: 'right', device: {}, sets: { active: null, completed: done } }];
    expect(buildSessionState({ ...between, sets: none, devices })).toBe('rest');
  });

  it('is idle in a session with no set yet', () => {
    const opened = snapshot({ sessionId: 's1', activeSet: null });
    const sets = { active: null, completed: [] };
    expect(buildSessionState({ ...opened, sets })).toBe('idle');
  });

  it('is rest when the server does not say which sets are done', () => {
    expect(buildSessionState(snapshot({ sessionId: 's1', activeSet: null }))).toBe('rest');
  });
});
