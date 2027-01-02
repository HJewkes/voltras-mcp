// Unit tests for the channel-payload builders.
//
// These helpers are the single source of truth for what PT Claude sees on
// each channel event, so the assertions here pin every load-bearing field
// in `meta` (XML attributes) and `content` (JSON body) for the three
// lifecycle events: rep_finalized, set_started, set_ended.
//
// The SDK is not pulled in — channel-payloads.ts depends only on
// `@voltras/workout-analytics` types and our own ActiveSet/StoredSet/
// DeviceSnapshot shapes, so tests run fast and don't need any vi.mock.

import { describe, expect, it } from 'vitest';
import type { Rep } from '@voltras/workout-analytics';

import {
  buildConnectionChangedPayload,
  buildDeterministicStopTriggeredPayload,
  buildDeterministicStopUnavailablePayload,
  buildGuidedLoadStatePayload,
  buildIdleTimeoutPayload,
  buildIsometricPhasePayload,
  buildRepFinalizedPayload,
  buildRestStatusPayload,
  buildSetEndedPayload,
  buildSetStartedPayload,
  buildSettingCoercedPayload,
  buildSetTargetReachedPayload,
  buildVelocityLossExceededPayload,
  guidedLoadPhaseToOutcome,
  meanConcentricPeakVelocity,
  summarizePreviousSet,
  summarizeSetForTrigger,
  triggerDedupeKey,
} from '../channel-payloads.js';
import type { PendingCoercionCheck } from '../coercion-watch.js';
import { NO_VELOCITY_LOSS_EXCLUSION } from '../rep-eligibility.js';
import type { ResolvedVelocityLossSpec } from '../../schemas/set.js';
import type { ActiveSet, DeviceSnapshot } from '../live-state.js';
import type { StoredSet } from '../../store/types.js';
import { mmsToMps } from '../live-signal.js';

// Note on units: the velocity overrides here are stated in DEVICE-NATIVE mm/s
// (the readings as they come off the wire) and `makePhase` applies the same
// single mm/s→m/s conversion `event-bridge.ts` applies when it builds a
// `WorkoutSample` (VW-160), so the phases carry what production carries and the
// payload builders only round. `startPos`/`endPos`, per WA 2.0.0, are cable
// extension in **metres** (converted at the producer's bridge before WA ever
// sees a sample) — `getPhaseRangeOfMotion` returns that value verbatim. Tests
// below pass values like `850` (= 0.85 m/s) and `0.6` (= 0.6 m ROM)
// accordingly.
function makePhase(
  overrides: Partial<{
    samples: number;
    peakVelocity: number;
    totalVelocity: number;
    movementSampleCount: number;
    startTime: number;
    endTime: number;
    holdMs: number;
    startPos: number;
    endPos: number;
    totalForce: number;
    peakVelocityTime: number;
    lastMovementVelocity: number;
    peakForce: number;
  }>,
): Rep['concentric'] {
  const samples = overrides.samples ?? 0;
  const sampleArr: Rep['concentric']['samples'] = [];
  for (let i = 0; i < samples; i++) {
    sampleArr.push({
      sequence: i,
      timestamp: (overrides.startTime ?? 0) + i * 50,
      phase: 1 as Rep['concentric']['samples'][number]['phase'],
      position: 0,
      velocity: 0,
      force: 0,
    });
  }
  return {
    samples: sampleArr,
    startTime: overrides.startTime ?? 0,
    endTime: overrides.endTime ?? 0,
    startPosition: overrides.startPos ?? 0,
    endPosition: overrides.endPos ?? 0,
    _totalVelocity: mmsToMps(overrides.totalVelocity ?? 0),
    _totalForce: overrides.totalForce ?? 0,
    _totalLoad: 0,
    _movementSampleCount: overrides.movementSampleCount ?? 0,
    _totalHoldDuration: overrides.holdMs ?? 0,
    _peakVelocityTime: overrides.peakVelocityTime ?? 0,
    _lastMovementVelocity: mmsToMps(overrides.lastMovementVelocity ?? 0),
    peakVelocity: mmsToMps(overrides.peakVelocity ?? 0),
    peakForce: overrides.peakForce ?? 0,
    peakLoad: 0,
  };
}

// `concPeak` and `eccPeak` are device-native mm/s, converted by `makePhase`.
// Positions are in metres (WA 2.0.0) — 0.6 here is a 0.6 m ROM, read straight
// through with no payload-boundary conversion.
function makeRep(repNumber: number, concPeak: number, eccPeak: number): Rep {
  return {
    repNumber,
    concentric: makePhase({
      samples: 4,
      peakVelocity: concPeak,
      totalVelocity: concPeak * 4,
      movementSampleCount: 4,
      startTime: 1000,
      endTime: 1400,
      startPos: 0,
      endPos: 0.6,
    }),
    eccentric: makePhase({
      samples: 4,
      peakVelocity: eccPeak,
      totalVelocity: eccPeak * 4,
      movementSampleCount: 4,
      startTime: 1400,
      endTime: 1900,
      startPos: 0.6,
      endPos: 0,
    }),
  };
}

describe('buildRepFinalizedPayload', () => {
  const set: ActiveSet = {
    setId: 'set-abc',
    sessionId: 'sess-1',
    startedAt: '2025-01-01T00:00:00.000Z',
    reps: [],
    status: 'active',
  };
  const device: DeviceSnapshot = {
    connected: true,
    weightLbs: 135,
    trainingMode: 'WeightTraining',
  };

  it('emits meta with source/event_type/set_id/rep_count + scalar peak velocities and weight', () => {
    // makeRep peakVelocity is in WA's native mm/s; the payload converts at
    // the boundary so meta surfaces m/s (`850 mm/s` → `'0.850'`).
    const rep = makeRep(1, 850, 620);
    const { meta } = buildRepFinalizedPayload(rep, 0, set, device, 2);
    expect(meta).toMatchObject({
      source: 'voltras',
      event_type: 'rep_finalized',
      set_id: 'set-abc',
      rep_count: '1',
      peak_concentric_velocity: '0.850',
      peak_eccentric_velocity: '0.620',
      weight_lbs: '135',
    });
  });

  it('omits peak velocity meta keys when the underlying values are zero', () => {
    const rep = makeRep(1, 0, 0);
    const { meta } = buildRepFinalizedPayload(rep, 0, set, device, 2);
    expect(meta.peak_concentric_velocity).toBeUndefined();
    expect(meta.peak_eccentric_velocity).toBeUndefined();
  });

  it('omits weight_lbs meta when the device has no recorded weight', () => {
    const rep = makeRep(1, 500, 400);
    const noWeight: DeviceSnapshot = { connected: true };
    const { meta } = buildRepFinalizedPayload(rep, 0, set, noWeight, 2);
    expect(meta.weight_lbs).toBeUndefined();
  });

  it('F6 (VMCP-01.21): peak_force reads phase.peakForce, not the never-populated peakLoad', () => {
    // Hardware capture 2026-05-11: 5 reps at 20 lb of pull, every
    // `rep_finalized.rep.peak_force === 0`. Root cause: bridge built
    // WorkoutSample with `force` populated but no `load`, then read the
    // payload via getRepPeakLoad (zero) instead of getRepPeakForce
    // (populated). This regression test asserts the field now reads
    // `peakForce` so the bug stays fixed.
    const rep: Rep = {
      repNumber: 1,
      concentric: { ...makePhase({ samples: 2, peakVelocity: 600 }), peakForce: 22.5 },
      eccentric: { ...makePhase({ samples: 2, peakVelocity: 500 }), peakForce: 18 },
    };
    const { content } = buildRepFinalizedPayload(rep, 0, set, device, 1);
    const parsed = JSON.parse(content);
    expect(parsed.rep.peak_force).toBe(22.5);
  });

  it('emits content as JSON with summary first + rep phase data + set_context', () => {
    // 710 mm/s peak conc → 0.71 m/s after boundary conversion.
    const rep = makeRep(2, 710, 550);
    const { content } = buildRepFinalizedPayload(rep, 1, set, device, 3);
    const parsed = JSON.parse(content);
    expect(parsed.summary).toBe('Rep 2: 0.71 m/s peak conc, 135 lbs');
    expect(parsed.rep.rep_number).toBe(2);
    expect(parsed.rep.concentric).toMatchObject({
      peak_velocity: 0.71,
      mean_velocity: 0.71,
      duration_ms: 400,
    });
    expect(parsed.rep.eccentric).toMatchObject({
      peak_velocity: 0.55,
      mean_velocity: 0.55,
      duration_ms: 500,
    });
    expect(parsed.rep.peak_force).toBe(0);
    expect(parsed.rep.rom_m).toBeCloseTo(0.6, 3);
    expect(parsed.set_context).toEqual({
      weight_lbs: 135,
      // VMCP-02.70: active_mode keys on the cmd=0x10 echo, so it equals
      // requested_mode (the fixture's trainingMode); training_mode = alias.
      requested_mode: 'WeightTraining',
      active_mode: 'WeightTraining',
      training_mode: 'WeightTraining',
      rep_count_so_far: 2,
    });
  });

  // VMCP-02.09 — when the applied (cmd=0x07) byte is present and diverges from
  // the requested mode, set_context surfaces both distinctly.
  it('surfaces active_mode from the cmd=0x10 echo (= requested_mode), ignoring raw[0] (VMCP-02.70)', () => {
    const diverged: DeviceSnapshot = {
      connected: true,
      weightLbs: 135,
      trainingMode: 'Isokinetic', // cmd=0x10 echo — the reliable current mode
      trainingModeRaw: 1, // cmd=0x07 raw[0] engagement byte — cannot represent Iso (reads 1)
    };
    const rep = makeRep(1, 500, 400);
    const { content } = buildRepFinalizedPayload(rep, 0, set, diverged, 2);
    const parsed = JSON.parse(content);
    expect(parsed.set_context.requested_mode).toBe('Isokinetic');
    expect(parsed.set_context.active_mode).toBe('Isokinetic'); // keys on echo, not raw[0]=1
    expect(parsed.set_context.training_mode).toBe('Isokinetic'); // deprecated alias = requested
  });

  it('surfaces telemetry enrichment fields on each phase + rep level', () => {
    // Hand-built rep with known internals so the boundary conversions are
    // checkable. Concentric phase: 4 movement samples, peakVelocity 800 mm/s
    // captured 200ms into the phase, _totalPower = 800 * 100 * 4 = 320_000
    // (peakForce 100, uniform), trailing movement velocity 600 mm/s.
    const rep: Rep = {
      repNumber: 3,
      concentric: makePhase({
        samples: 4,
        peakVelocity: 800,
        totalVelocity: 2800,
        totalForce: 400,
        movementSampleCount: 4,
        peakVelocityTime: 1200,
        lastMovementVelocity: 600,
        peakForce: 100,
        startTime: 1000,
        endTime: 1400,
        startPos: 0,
        endPos: 0.6,
      }),
      eccentric: makePhase({
        samples: 4,
        peakVelocity: 500,
        totalVelocity: 1600,
        totalForce: 320,
        movementSampleCount: 4,
        peakVelocityTime: 1600,
        lastMovementVelocity: 200,
        peakForce: 80,
        startTime: 1500,
        endTime: 1900,
        startPos: 0.6,
        endPos: 0,
      }),
    };
    const { content } = buildRepFinalizedPayload(rep, 2, set, device, 3);
    const parsed = JSON.parse(content);
    const conc = parsed.rep.concentric;
    expect(conc.time_to_peak_velocity_ms).toBe(200); // 1200 - 1000
    // velocity_drop: (peak 800 - last 600) / peak × 100 = 25%
    expect(conc.velocity_drop_pct).toBeCloseTo(25.0, 1);
    // velocity_envelope is 4-pt array; values land in m/s (synthetic phase
    // has zero-velocity samples, so envelope is [0, 0, 0, 0]).
    expect(conc.velocity_envelope_mps).toEqual([0, 0, 0, 0]);
    // Eccentric mirrors the same shape.
    expect(parsed.rep.eccentric.velocity_drop_pct).toBeCloseTo(60.0, 1);
    expect(parsed.rep.eccentric.time_to_peak_velocity_ms).toBe(100);
    // Rep-level: tempo_ratio = ecc.movementDuration / conc.movementDuration
    // = 0.4 / 0.4 = 1.0 (no hold in either phase).
    expect(parsed.rep.tempo_ratio).toBeCloseTo(1.0, 2);
    // hold_top_ms = eccentric.startTime - concentric.endTime = 1500 - 1400 = 100
    expect(parsed.rep.hold_top_ms).toBe(100);
  });

  // The bridge converts frame force tenths→lb and frame position mm→m when it
  // builds the WorkoutSample, so `WorkoutSample.force`/`.position` are already
  // pounds/metres here. Neither impulse nor mean-power needs any further unit
  // correction in the payload builder (WA 2.0.0).
  it('emits impulse_lb_s + mean_power_lb_mps in fitness units (lb·s / lb·m/s)', () => {
    // Concentric: 3 samples, force held at 50 lb (post-bridge units), position
    // 0 → 0.1 → 0.2 m (post-bridge units) across 1000 → 1200 ms (0.2 s of
    // movement, no hold).
    //   impulse = ∫F dt = 50 lb × 0.2 s = 10.0 lb·s
    //   work    = ∫F dx = 50 lb × 0.2 m = 10.0 lb·m
    //   power   = work / 0.2 s          = 50.0 lb·m/s
    const concentric = {
      ...makePhase({ samples: 0, startTime: 1000, endTime: 1200, movementSampleCount: 3 }),
      samples: [
        { sequence: 0, timestamp: 1000, phase: 1, position: 0, velocity: 0, force: 50 },
        { sequence: 1, timestamp: 1100, phase: 1, position: 0.1, velocity: 0, force: 50 },
        { sequence: 2, timestamp: 1200, phase: 1, position: 0.2, velocity: 0, force: 50 },
      ] as Rep['concentric']['samples'],
    };
    const rep: Rep = {
      repNumber: 1,
      concentric,
      eccentric: makePhase({ samples: 2, startTime: 1200, endTime: 1600 }),
    };
    const { content } = buildRepFinalizedPayload(rep, 0, set, device, 1);
    const parsed = JSON.parse(content);
    expect(parsed.rep.impulse_lb_s).toBeCloseTo(10.0, 3);
    expect(parsed.rep.mean_power_lb_mps).toBeCloseTo(50.0, 3);
  });

  it('emits null impulse_lb_s + mean_power_lb_mps when the concentric phase has no samples', () => {
    const rep: Rep = {
      repNumber: 1,
      concentric: makePhase({ samples: 0, startTime: 1000, endTime: 1000 }),
      eccentric: makePhase({ samples: 0 }),
    };
    const { content } = buildRepFinalizedPayload(rep, 0, set, device, 1);
    const parsed = JSON.parse(content);
    expect(parsed.rep.impulse_lb_s).toBeNull();
    expect(parsed.rep.mean_power_lb_mps).toBeNull();
  });

  it('uses a weight-less summary when device weight is unknown', () => {
    const rep = makeRep(1, 500, 400);
    const noWeight: DeviceSnapshot = { connected: true };
    const { content } = buildRepFinalizedPayload(rep, 0, set, noWeight, 2);
    const parsed = JSON.parse(content);
    expect(parsed.summary).toBe('Rep 1: 0.50 m/s peak conc');
    expect(parsed.set_context.weight_lbs).toBeNull();
    expect(parsed.set_context.training_mode).toBeNull();
  });
});

describe('meanConcentricPeakVelocity', () => {
  it('averages concentric peak velocity across reps with concentric samples', () => {
    // Native mm/s in, m/s out: mean of 600/700/800 mm/s = 700 mm/s = 0.7 m/s.
    const reps = [makeRep(1, 600, 400), makeRep(2, 700, 500), makeRep(3, 800, 600)];
    expect(meanConcentricPeakVelocity(reps)).toBeCloseTo(0.7, 3);
  });

  it('returns null when no rep has any concentric movement', () => {
    const phaseless: Rep = {
      repNumber: 1,
      concentric: makePhase({}),
      eccentric: makePhase({}),
    };
    expect(meanConcentricPeakVelocity([phaseless])).toBeNull();
  });

  it('returns null for empty rep array', () => {
    expect(meanConcentricPeakVelocity([])).toBeNull();
  });
});

describe('summarizePreviousSet', () => {
  it('extracts setId, rep_count, weight, mean concentric velocity', () => {
    const stored: StoredSet = {
      id: 'prev-1',
      sessionId: 'sess-1',
      startedAt: '2025-01-01T00:00:00.000Z',
      endedAt: '2025-01-01T00:01:00.000Z',
      partial: false,
      trainingMode: 'WeightTraining',
      weightLbs: 100,
      reps: [
        { ...makeRep(1, 800, 500), id: 'r1', setId: 'prev-1', index: 0 },
        { ...makeRep(2, 600, 400), id: 'r2', setId: 'prev-1', index: 1 },
      ],
    };
    expect(summarizePreviousSet(stored)).toEqual({
      set_id: 'prev-1',
      rep_count: 2,
      weight_lbs: 100,
      mean_concentric_velocity: 0.7,
    });
  });
});

describe('buildSetStartedPayload', () => {
  const set: ActiveSet = {
    setId: 'set-2',
    sessionId: 'sess-1',
    startedAt: '2025-01-01T00:05:00.000Z',
    reps: [],
    status: 'active',
  };
  const device: DeviceSnapshot = {
    connected: true,
    weightLbs: 135,
    trainingMode: 'WeightTraining',
  };

  it('emits meta with weight_lbs and requested/training_mode when set on the device', () => {
    const { meta } = buildSetStartedPayload(set, device, 2, null);
    expect(meta).toEqual({
      source: 'voltras',
      event_type: 'set_started',
      set_id: 'set-2',
      session_id: 'sess-1',
      weight_lbs: '135',
      // VMCP-02.70: active_mode keys on the cmd=0x10 echo (== requested_mode);
      // training_mode kept as alias.
      requested_mode: 'WeightTraining',
      active_mode: 'WeightTraining',
      training_mode: 'WeightTraining',
      // VMCP-02.84: the purpose, plus the deprecated boolean alias.
      set_purpose: 'working',
      is_warmup: 'false',
      // VMCP-02.63: unknown — this fixture carries no exercise pointer.
      movement_class: 'unknown',
    });
  });

  it('content has summary + set + previous_set_summary (null when first set)', () => {
    const { content } = buildSetStartedPayload(set, device, 1, null);
    const parsed = JSON.parse(content);
    expect(parsed.summary).toContain('135 lbs');
    expect(parsed.summary).toContain('WeightTraining');
    expect(parsed.summary).toContain('(set 1 of session)');
    expect(parsed.set).toEqual({
      set_id: 'set-2',
      session_id: 'sess-1',
      weight_lbs: 135,
      requested_mode: 'WeightTraining',
      active_mode: 'WeightTraining', // VMCP-02.70: = echo (== requested)
      training_mode: 'WeightTraining',
      started_at: '2025-01-01T00:05:00.000Z',
      auto_armed: false,
      set_purpose: 'working',
      is_warmup: false,
      movement_class: 'unknown',
      // VW-169: null is the owner, which is who every unlabelled set is.
      lifter: null,
    });
    expect(parsed.previous_set_summary).toBeNull();
  });

  // VW-164 — the server can open a set itself on the lifter's first rep.
  it('marks an auto-armed set on meta and content', () => {
    const { meta, content } = buildSetStartedPayload(set, device, 1, null, { autoArmed: true });
    expect(meta.auto_armed).toBe('true');
    const parsed = JSON.parse(content);
    expect(parsed.set.auto_armed).toBe(true);
    expect(parsed.summary).toContain('auto-armed');
  });

  it('omits the auto_armed meta key for an explicit set.start', () => {
    const { meta } = buildSetStartedPayload(set, device, 1, null);
    expect(meta.auto_armed).toBeUndefined();
  });

  // VMCP-02.09 — applied (cmd=0x07) mode surfaced on both meta and content.
  it('surfaces active_mode from the cmd=0x10 echo on meta and content (VMCP-02.70)', () => {
    const diverged: DeviceSnapshot = {
      connected: true,
      weightLbs: 135,
      trainingMode: 'Isokinetic',
      trainingModeRaw: 1, // raw[0] engagement byte — ignored for active_mode
    };
    const { meta, content } = buildSetStartedPayload(set, diverged, 1, null);
    expect(meta.requested_mode).toBe('Isokinetic');
    expect(meta.active_mode).toBe('Isokinetic');
    const parsed = JSON.parse(content);
    expect(parsed.set.requested_mode).toBe('Isokinetic');
    expect(parsed.set.active_mode).toBe('Isokinetic');
    expect(parsed.set.training_mode).toBe('Isokinetic');
  });

  it('content surfaces previous_set_summary when one is provided', () => {
    const prev = {
      set_id: 'prev-1',
      rep_count: 5,
      weight_lbs: 135,
      mean_concentric_velocity: 0.78,
    };
    const { content } = buildSetStartedPayload(set, device, 2, prev);
    expect(JSON.parse(content).previous_set_summary).toEqual(prev);
  });
});

describe('buildSetEndedPayload', () => {
  function buildStored(reps: Rep[], partial?: { reason: string }): StoredSet {
    return {
      id: 'set-end',
      sessionId: 'sess-1',
      startedAt: '2025-01-01T00:00:00.000Z',
      endedAt: '2025-01-01T00:01:30.000Z',
      partial: partial !== undefined,
      ...(partial !== undefined ? { partialReason: partial.reason } : {}),
      trainingMode: 'WeightTraining',
      weightLbs: 100,
      reps: reps.map((r, i) => ({ ...r, id: `r${i}`, setId: 'set-end', index: i })),
    };
  }

  it('meta includes rep_count, duration_ms, partial_reason when applicable', () => {
    const reps = [makeRep(1, 850, 500), makeRep(2, 700, 500)];
    const stored = buildStored(reps);
    const { meta } = buildSetEndedPayload(stored);
    expect(meta).toMatchObject({
      source: 'voltras',
      event_type: 'set_ended',
      set_id: 'set-end',
      rep_count: '2',
      duration_ms: '90000',
    });
    expect(meta.partial_reason).toBeUndefined();

    const partial = buildStored(reps, { reason: 'disconnect' });
    expect(buildSetEndedPayload(partial).meta.partial_reason).toBe('disconnect');
  });

  it('content has summary + set + reps array + vbt_summary', () => {
    const reps = [makeRep(1, 850, 500), makeRep(2, 500, 400)];
    const stored = buildStored(reps);
    const { content } = buildSetEndedPayload(stored);
    const parsed = JSON.parse(content);
    expect(parsed.summary).toContain('2 reps');
    expect(parsed.summary).toContain('90s');
    expect(parsed.summary).toContain('velocity loss (peak-to-last)');
    expect(parsed.set).toMatchObject({
      set_id: 'set-end',
      session_id: 'sess-1',
      weight_lbs: 100,
      // VMCP-02.09: requested mode from the StoredSet; active_mode is always
      // null on set_ended (StoredSet does not persist the cmd=0x07 byte).
      requested_mode: 'WeightTraining',
      active_mode: null,
      training_mode: 'WeightTraining',
      partial_reason: null,
    });
    expect(parsed.reps).toHaveLength(2);
    expect(parsed.reps[0]).toMatchObject({
      rep_number: 1,
      concentric: { peak_velocity: 0.85, mean_velocity: 0.85 },
      eccentric: { peak_velocity: 0.5, mean_velocity: 0.5 },
    });
    expect(parsed.reps[0].rom_m).toBeCloseTo(0.6, 3);
    // VMCP-02.46: serialized reps carry impulse + mean-power too. makeRep's
    // samples have zero force/position, so both compute to 0 (present, not
    // null — the concentric phase does have samples).
    expect(parsed.reps[0].impulse_lb_s).toBe(0);
    expect(parsed.reps[0].mean_power_lb_mps).toBe(0);
    expect(parsed.vbt_summary).toEqual({
      first_rep_v: 0.85,
      // rep 1 (850) is the set's fastest, so it's the peak baseline
      peak_rep_v: 0.85,
      peak_rep_number: 1,
      last_rep_v: 0.5,
      // (peak 850 - last 500) / 850 * 100 = 41.176... => 41.2 (unit-invariant)
      velocity_loss_pct: 41.2,
      mean_velocity: 0.675,
    });
  });

  it('vbt_summary.velocity_loss_pct is null when fewer than 2 reps', () => {
    const reps = [makeRep(1, 600, 400)];
    const { content } = buildSetEndedPayload(buildStored(reps));
    const parsed = JSON.parse(content);
    expect(parsed.vbt_summary.velocity_loss_pct).toBeNull();
    expect(parsed.vbt_summary.first_rep_v).toBe(0.6);
    expect(parsed.vbt_summary.peak_rep_v).toBe(0.6);
    expect(parsed.vbt_summary.peak_rep_number).toBe(1);
    expect(parsed.vbt_summary.last_rep_v).toBe(0.6);
  });

  it('vbt_summary fields are all null for an empty rep set (partial-disconnect with zero reps)', () => {
    const stored = buildStored([], { reason: 'disconnect' });
    const { content } = buildSetEndedPayload(stored);
    const parsed = JSON.parse(content);
    expect(parsed.reps).toEqual([]);
    expect(parsed.vbt_summary).toEqual({
      first_rep_v: null,
      peak_rep_v: null,
      peak_rep_number: null,
      last_rep_v: null,
      velocity_loss_pct: null,
      mean_velocity: null,
    });
  });

  it('F14 (VMCP-01.28): vbt_summary uses last complete rep when partial trailing rep is dropped pre-payload', () => {
    // Hardware capture 2026-05-11: 5 complete reps then the inactivity
    // watchdog (or a disconnect) force-closed mid-rep-6. Pre-fix, a
    // single-sample concentric-only rep 6 was persisted (peakVelocity=982
    // mm/s) and last_rep_v reflected that bogus value, polluting the
    // peak baseline and velocity loss. Post-fix, the inactivity-timeout
    // finalize path drops the trailing in-progress rep before persistence,
    // so the StoredSet that reaches `buildSetEndedPayload` contains only 5
    // reps and last_rep_v correctly reflects rep 5's concentric peak.
    const reps = [
      makeRep(1, 700, 500), // first
      makeRep(2, 720, 520),
      makeRep(3, 760, 510),
      makeRep(4, 800, 530),
      makeRep(5, 850, 540), // last complete rep — real "last_rep_v"
    ];
    const stored = buildStored(reps, { reason: 'inactivity_timeout' });
    const { content } = buildSetEndedPayload(stored, 'tool');
    const parsed = JSON.parse(content);
    expect(parsed.reps).toHaveLength(5);
    // Rep 5's peak concentric velocity (850 mm/s → 0.85 m/s) is the
    // last_rep_v — NOT some bogus value from a never-completed rep 6.
    expect(parsed.vbt_summary.last_rep_v).toBe(0.85);
    expect(parsed.vbt_summary.first_rep_v).toBe(0.7);
    // The set was accelerating monotonically — rep 5 (850) is both the last
    // rep AND the peak baseline, so peak-to-last velocity loss is exactly 0.
    // The bogus rep-6 value would have raised the peak and pushed last_rep_v
    // below it, fabricating a loss that never happened.
    expect(parsed.vbt_summary.peak_rep_number).toBe(5);
    expect(parsed.vbt_summary.peak_rep_v).toBe(0.85);
    expect(parsed.vbt_summary.velocity_loss_pct).toBe(0);
  });

  describe('cause = "device_signal" → unified set_ended with closed_by="device"', () => {
    // F14/F15 rewrite: the formerly-distinct `set_ended_by_device` event
    // type has been folded into a single `set_ended`. The
    // `meta.closed_by` discriminator carries which path closed the set.
    // Device-signal close is no longer "partial" — it's the canonical
    // natural close.
    it('emits meta.event_type=set_ended with closed_by=device', () => {
      const reps = [makeRep(1, 850, 500), makeRep(2, 500, 400)];
      const stored = buildStored(reps); // not partial
      const { meta } = buildSetEndedPayload(stored, 'device_signal');
      expect(meta).toMatchObject({
        source: 'voltras',
        event_type: 'set_ended',
        set_id: 'set-end',
        session_id: 'sess-1',
        rep_count: '2',
        duration_ms: '90000',
        closed_by: 'device',
      });
      expect(meta.partial_reason).toBeUndefined();
    });

    it('summary text headlines "Set ended by device" and tails the user-pressed-Stop note', () => {
      const reps = [makeRep(1, 850, 500), makeRep(2, 500, 400)];
      const stored = buildStored(reps);
      const { content } = buildSetEndedPayload(stored, 'device_signal');
      const parsed = JSON.parse(content);
      expect(parsed.summary).toContain('Set ended by device');
      expect(parsed.summary).toContain('2 reps');
      expect(parsed.summary).toContain('90s');
      expect(parsed.summary).toContain('set ended automatically');
    });

    it('content payload is structurally identical to tool-driven set_ended (reps + vbt_summary + set)', () => {
      const reps = [makeRep(1, 850, 500), makeRep(2, 500, 400)];
      const stored = buildStored(reps);
      const toolPayload = JSON.parse(buildSetEndedPayload(stored, 'tool').content);
      const devicePayload = JSON.parse(buildSetEndedPayload(stored, 'device_signal').content);
      // Same shape — the same model can parse either with one schema.
      expect(Object.keys(devicePayload).sort()).toEqual(Object.keys(toolPayload).sort());
      expect(devicePayload.reps).toEqual(toolPayload.reps);
      expect(devicePayload.vbt_summary).toEqual(toolPayload.vbt_summary);
      expect(devicePayload.set.closed_by).toBe('device');
      expect(toolPayload.set.closed_by).toBe('tool');
    });

    it('summary still surfaces the velocity loss when the set has at least 2 reps', () => {
      const reps = [makeRep(1, 850, 500), makeRep(2, 500, 400)];
      const stored = buildStored(reps);
      const { content } = buildSetEndedPayload(stored, 'device_signal');
      const parsed = JSON.parse(content);
      // velocity_loss_pct is computed identically to the tool path.
      expect(parsed.vbt_summary.velocity_loss_pct).toBeCloseTo(41.2, 1);
      expect(parsed.summary).toContain('41.2% velocity loss (peak-to-last)');
    });
  });
});

describe('buildConnectionChangedPayload', () => {
  it('awaitingAcceptance: tells the coach the device is waiting to accept', () => {
    const { meta, content } = buildConnectionChangedPayload(
      'awaitingAcceptance',
      { connected: false },
      null,
    );
    expect(meta.state).toBe('awaitingAcceptance');
    expect((JSON.parse(content) as { summary: string }).summary).toMatch(/accept/);
  });

  it('connected: meta carries state + summary, content carries device snapshot', () => {
    const device: DeviceSnapshot = {
      connected: true,
      batteryPercent: 85,
      weightLbs: 100,
      trainingMode: 'WeightTraining',
      damperLevel: 3,
    };
    const { meta, content } = buildConnectionChangedPayload('connected', device, null);
    expect(meta).toMatchObject({
      source: 'voltras',
      event_type: 'connection_changed',
      state: 'connected',
    });
    // Connection without prior staleness still carries the refreshed flag —
    // any 'connected' transition with non-stale LiveState reflects fresh
    // data per the soft-reset contract.
    expect(meta.refreshed).toBe('true');
    const parsed = JSON.parse(content);
    expect(parsed.summary).toBe('Voltra connected.');
    expect(parsed.device).toEqual({
      connected: true,
      battery_percent: 85,
      weight_lbs: 100,
      // VMCP-02.70: active_mode keys on the cmd=0x10 echo (== requested_mode);
      // training_mode retained as alias.
      requested_mode: 'WeightTraining',
      active_mode: 'WeightTraining',
      training_mode: 'WeightTraining',
      damper_level: 3,
      stale_since_disconnect: null,
    });
    expect(parsed.active_set_at_disconnect).toBeNull();
  });

  it('connected with stale snapshot: omits the refreshed meta tag', () => {
    const device: DeviceSnapshot = {
      connected: true,
      isStale: true,
      staleSinceDisconnect: '2025-05-01T11:59:00.000Z',
    };
    const { meta, content } = buildConnectionChangedPayload('connected', device, null);
    expect(meta.refreshed).toBeUndefined();
    expect(JSON.parse(content).device.stale_since_disconnect).toBe('2025-05-01T11:59:00.000Z');
  });

  it('disconnected with no active set: omits mid_set meta and reports null active set', () => {
    const device: DeviceSnapshot = {
      connected: false,
      disconnectedAt: '2025-05-01T12:00:00.000Z',
    };
    const { meta, content } = buildConnectionChangedPayload('disconnected', device, null);
    expect(meta.mid_set).toBeUndefined();
    expect(meta.disconnected_at).toBe('2025-05-01T12:00:00.000Z');
    const parsed = JSON.parse(content);
    expect(parsed.summary).toBe('Voltra disconnected.');
    expect(parsed.active_set_at_disconnect).toBeNull();
  });

  it('disconnected mid-set: emits mid_set=true and renders the summary with rep + set id prefix', () => {
    const device: DeviceSnapshot = {
      connected: false,
      disconnectedAt: '2025-05-01T12:00:00.000Z',
      weightLbs: 135,
      trainingMode: 'WeightTraining',
    };
    const activeSet = {
      set_id: 'set-abcd1234efgh5678',
      rep_count_so_far: 4,
      weight_lbs: 135,
      training_mode: 'WeightTraining',
    };
    const { meta, content } = buildConnectionChangedPayload('disconnected', device, activeSet);
    expect(meta).toMatchObject({
      event_type: 'connection_changed',
      state: 'disconnected',
      mid_set: 'true',
      disconnected_at: '2025-05-01T12:00:00.000Z',
    });
    const parsed = JSON.parse(content);
    // set_id_short is set_id.slice(0, 8).
    expect(parsed.summary).toBe('Voltra disconnected mid-set (rep 4 of set set-abcd, 135 lbs).');
    expect(parsed.active_set_at_disconnect).toEqual(activeSet);
  });

  it("intermediate 'connecting' state renders 'Voltra connecting.' summary", () => {
    const device: DeviceSnapshot = { connected: false };
    const { meta, content } = buildConnectionChangedPayload('connecting', device, null);
    expect(meta.state).toBe('connecting');
    // No mid_set / disconnected_at attrs on intermediate states.
    expect(meta.mid_set).toBeUndefined();
    expect(meta.disconnected_at).toBeUndefined();
    expect(JSON.parse(content).summary).toBe('Voltra connecting.');
  });

  it("intermediate 'authenticating' state renders 'Voltra authenticating.' summary", () => {
    const device: DeviceSnapshot = { connected: false };
    const { content } = buildConnectionChangedPayload('authenticating', device, null);
    expect(JSON.parse(content).summary).toBe('Voltra authenticating.');
  });
});

describe('triggerDedupeKey', () => {
  it('uses (type, value) for rep_count_reached', () => {
    expect(triggerDedupeKey({ type: 'rep_count_reached', value: 8 })).toBe('rep_count_reached:8');
  });

  it('uses (type, pct) for velocity_loss_exceeded', () => {
    expect(triggerDedupeKey({ type: 'velocity_loss_exceeded', pct: 25 })).toBe(
      'velocity_loss_exceeded:25',
    );
  });

  // F14/F15 rewrite removed the `idle_timeout_ms` trigger spec — inactivity
  // is now governed by `WatchConfig.inactivityTimeoutMs` and has no trigger
  // dedupe key. Test deleted.
});

describe('summarizeSetForTrigger', () => {
  const device: DeviceSnapshot = {
    connected: true,
    weightLbs: 135,
    trainingMode: 'WeightTraining',
  };

  it('mirrors the set_ended payload shape (set + reps + vbt_summary)', () => {
    const set: ActiveSet = {
      setId: 'set-1',
      sessionId: 'sess-1',
      startedAt: '2025-01-01T00:00:00.000Z',
      reps: [makeRep(1, 850, 500), makeRep(2, 700, 450)],
      status: 'active',
    };
    const summary = summarizeSetForTrigger(set, device);
    expect(summary.set).toEqual({
      set_id: 'set-1',
      session_id: 'sess-1',
      weight_lbs: 135,
      // VMCP-02.70: active_mode keys on the cmd=0x10 echo (== requested_mode);
      // training_mode retained as alias.
      requested_mode: 'WeightTraining',
      active_mode: 'WeightTraining',
      training_mode: 'WeightTraining',
      started_at: '2025-01-01T00:00:00.000Z',
    });
    expect(summary.reps).toHaveLength(2);
    expect(summary.reps[0]).toMatchObject({
      rep_number: 1,
      concentric: { peak_velocity: 0.85 },
    });
    expect(summary.vbt_summary.first_rep_v).toBe(0.85);
    expect(summary.vbt_summary.last_rep_v).toBe(0.7);
  });

  // VMCP-02.70 — active_mode keys on the cmd=0x10 echo (= requested_mode) on the
  // trigger set_so_far block; the raw[0] engagement byte is ignored.
  it('surfaces active_mode from the cmd=0x10 echo (= requested_mode) on set_so_far', () => {
    const set: ActiveSet = {
      setId: 'set-1',
      sessionId: 'sess-1',
      startedAt: '2025-01-01T00:00:00.000Z',
      reps: [],
      status: 'active',
    };
    const diverged: DeviceSnapshot = {
      connected: true,
      weightLbs: 135,
      trainingMode: 'Isokinetic',
      trainingModeRaw: 1, // raw[0] engagement byte — ignored for active_mode
    };
    const summary = summarizeSetForTrigger(set, diverged);
    expect(summary.set.requested_mode).toBe('Isokinetic');
    expect(summary.set.active_mode).toBe('Isokinetic');
    expect(summary.set.training_mode).toBe('Isokinetic');
  });

  it('reports null weight/mode when device has none', () => {
    const set: ActiveSet = {
      setId: 'set-1',
      sessionId: 'sess-1',
      startedAt: '2025-01-01T00:00:00.000Z',
      reps: [],
      status: 'active',
    };
    const noDevice: DeviceSnapshot = { connected: true };
    const summary = summarizeSetForTrigger(set, noDevice);
    expect(summary.set.weight_lbs).toBeNull();
    expect(summary.set.training_mode).toBeNull();
    expect(summary.reps).toEqual([]);
  });
});

describe('buildSetTargetReachedPayload', () => {
  const device: DeviceSnapshot = {
    connected: true,
    weightLbs: 135,
    trainingMode: 'WeightTraining',
  };
  function activeSet(reps: Rep[]): ActiveSet {
    return {
      setId: 'set-target-12345678',
      sessionId: 'sess-1',
      startedAt: '2025-01-01T00:00:00.000Z',
      reps,
      status: 'active',
    };
  }

  it('emits advisory cue meta + content with set_so_far block', () => {
    const set = activeSet([makeRep(1, 850, 500), makeRep(2, 700, 450)]);
    const { meta, content } = buildSetTargetReachedPayload(set, device, 8, 2, 'device');
    expect(meta).toMatchObject({
      source: 'voltras',
      event_type: 'set_target_reached',
      set_id: 'set-target-12345678',
      session_id: 'sess-1',
      target_rep_count: '8',
      actual_rep_count: '2',
      rep_count_source: 'device',
    });
    expect(meta.auto_stopped).toBeUndefined();
    const parsed = JSON.parse(content);
    expect(parsed.summary).toBe('Target reached: 2/8 reps on set set-targ.');
    expect(parsed.trigger).toEqual({
      type: 'rep_count_reached',
      target: 8,
      actual: 2,
    });
    expect(parsed.set_so_far.set.set_id).toBe('set-target-12345678');
    expect(parsed.set_so_far.reps).toHaveLength(2);
  });
});

describe('buildVelocityLossExceededPayload', () => {
  const device: DeviceSnapshot = {
    connected: true,
    weightLbs: 135,
    trainingMode: 'WeightTraining',
  };
  function activeSet(reps: Rep[]): ActiveSet {
    return {
      setId: 'set-vel-1',
      sessionId: 'sess-1',
      startedAt: '2025-01-01T00:00:00.000Z',
      reps,
      status: 'active',
    };
  }

  it('exposes scalar velocity context in meta and trigger details in content', () => {
    // baseline/current arrive in m/s (converted once at the bridge); the
    // builder only rounds for the payload labels. Pre-computed `pct` is
    // unit-invariant and passes through unchanged.
    const set = activeSet([makeRep(1, 850, 500), makeRep(2, 800, 500), makeRep(3, 550, 400)]);
    const { meta, content } = buildVelocityLossExceededPayload(
      set,
      device,
      { type: 'velocity_loss_exceeded', pct: 25, thresholdSource: 'explicit' },
      35.3,
      0.85,
      0.55,
      1,
      3,
      NO_VELOCITY_LOSS_EXCLUSION,
    );
    expect(meta).toMatchObject({
      event_type: 'velocity_loss_exceeded',
      set_id: 'set-vel-1',
      velocity_loss_pct: '35.3',
      threshold_pct: '25',
      baseline_velocity: '0.850',
      current_velocity: '0.550',
      rep_count_at_threshold: '3',
      excluded_lead_in_reps: '0',
    });
    expect(meta.exclusion_reason).toBeUndefined();
    expect(meta.auto_stopped).toBeUndefined();
    const parsed = JSON.parse(content);
    expect(parsed.summary).toContain('35.3%');
    expect(parsed.summary).toContain('rep 3');
    expect(parsed.summary).not.toContain('auto-stopping');
    expect(parsed.trigger).toMatchObject({
      type: 'velocity_loss_exceeded',
      threshold_pct: 25,
      actual_pct: 35.3,
      baseline_velocity: 0.85,
      current_velocity: 0.55,
      baseline_rep_number: 1,
    });
    expect(parsed.set_so_far.reps).toHaveLength(3);
  });

  it('VW-268: states the eccentric-overload exclusion in meta, trigger and summary', () => {
    const set = activeSet([makeRep(1, 850, 500), makeRep(2, 800, 500), makeRep(3, 550, 400)]);
    const { meta, content } = buildVelocityLossExceededPayload(
      set,
      device,
      { type: 'velocity_loss_exceeded', pct: 25, thresholdSource: 'explicit' },
      35.3,
      0.85,
      0.55,
      3,
      5,
      {
        leadInReps: 2,
        reason: 'eccentric_overload',
      },
    );
    expect(meta).toMatchObject({
      excluded_lead_in_reps: '2',
      exclusion_reason: 'eccentric_overload',
    });
    const parsed = JSON.parse(content);
    expect(parsed.trigger).toMatchObject({
      excluded_lead_in_reps: 2,
      exclusion_reason: 'eccentric_overload',
    });
    // A consumer reading only the prose must still learn which reps are out.
    expect(parsed.summary).toContain('exclude the first 2 reps');
    expect(parsed.summary).toContain('eccentric loaded above the concentric');
  });

  /** The resolved spec every VW-266 case below varies one field of. */
  function spec(over: Partial<ResolvedVelocityLossSpec>): ResolvedVelocityLossSpec {
    return { type: 'velocity_loss_exceeded', pct: 25, thresholdSource: 'explicit', ...over };
  }

  function build(resolved: ResolvedVelocityLossSpec): {
    meta: Record<string, string>;
    content: string;
  } {
    const set = activeSet([makeRep(1, 850, 500), makeRep(2, 550, 400)]);
    return buildVelocityLossExceededPayload(
      set,
      device,
      resolved,
      35.3,
      0.85,
      0.55,
      1,
      2,
      NO_VELOCITY_LOSS_EXCLUSION,
    );
  }

  it('VW-266: reports an intent-derived threshold with the volume-dial band', () => {
    const { meta, content } = build(
      spec({ pct: 30, intent: 'hypertrophy', thresholdSource: 'set_intent' }),
    );
    expect(meta).toMatchObject({
      threshold_pct: '30',
      threshold_source: 'set_intent',
      training_intent: 'hypertrophy',
    });
    const parsed = JSON.parse(content);
    expect(parsed.trigger).toMatchObject({
      threshold_source: 'set_intent',
      training_intent: 'hypertrophy',
    });
    expect(parsed.summary).toContain('the stated hypertrophy intent');
    // Velocity loss is a volume dial. Copy that states a goal-keyed threshold
    // must carry the band, or a reader converts it into reps in reserve.
    expect(parsed.summary).toContain('not a reps-in-reserve estimate');
    expect(parsed.summary).toContain('+/-5');
  });

  it('VW-266: a plan-derived threshold names the plan as the source', () => {
    const { meta, content } = build(
      spec({ pct: 20, intent: 'strength', thresholdSource: 'plan_intent' }),
    );
    expect(meta.threshold_source).toBe('plan_intent');
    expect(JSON.parse(content).summary).toContain("the plan's strength intent");
  });

  it('VW-719: an assumed default threshold carries default provenance and says so', () => {
    const { meta, content } = build(spec({ pct: 30, thresholdSource: 'default' }));
    expect(meta).toMatchObject({ threshold_pct: '30', threshold_source: 'default' });
    expect(meta.training_intent).toBeUndefined();
    const parsed = JSON.parse(content);
    expect(parsed.trigger).toMatchObject({ threshold_source: 'default', training_intent: null });
    expect(parsed.summary).toContain('Threshold: 30% (an assumed default');
    expect(parsed.summary).not.toContain('intent');
  });

  // The pre-VW-266 summary, verbatim. An EXACT match, not `toContain`: this is
  // the sentence every existing consumer already reads, and the fact that the
  // threshold was not goal-derived rides in `meta.threshold_source` rather than
  // in prose, so the common path is byte-identical to before the change.
  const LEGACY_SUMMARY = 'Velocity dropped 35.3% (0.85 -> 0.55 m/s) on rep 2. Threshold: 25%.';

  it('VW-266: a bare explicit pct leaves the summary exactly as it was', () => {
    const { meta, content } = build(spec({}));
    expect(meta.threshold_source).toBe('explicit');
    expect(meta.training_intent).toBeUndefined();
    expect(JSON.parse(content).summary).toBe(LEGACY_SUMMARY);
  });

  it('VW-266: an explicit pct alongside an intent is still the caller’s number', () => {
    const { meta, content } = build(spec({ intent: 'hypertrophy' }));
    expect(meta).toMatchObject({ threshold_pct: '25', threshold_source: 'explicit' });
    // The intent is reported, but it did not supply the number, so the prose
    // must not credit it — and the volume-dial band belongs to goal-derived
    // copy, which this is not.
    expect(meta.training_intent).toBe('hypertrophy');
    expect(JSON.parse(content).summary).toBe(LEGACY_SUMMARY);
  });
});

describe('buildIdleTimeoutPayload', () => {
  const device: DeviceSnapshot = { connected: true, weightLbs: 100 };
  function activeSet(reps: Rep[]): ActiveSet {
    return {
      setId: 'set-idle-12345678',
      sessionId: 'sess-1',
      startedAt: '2025-01-01T00:00:00.000Z',
      reps,
      status: 'active',
    };
  }

  it('emits the standard meta scalars with idle/threshold ms', () => {
    const set = activeSet([makeRep(1, 600, 400), makeRep(2, 500, 400)]);
    const { meta, content } = buildIdleTimeoutPayload(
      set,
      device,
      30_000,
      31_500,
      '2025-01-01T00:00:30.000Z',
    );
    expect(meta).toMatchObject({
      event_type: 'idle_timeout',
      set_id: 'set-idle-12345678',
      session_id: 'sess-1',
      idle_ms: '31500',
      threshold_ms: '30000',
      last_rep_count: '2',
    });
    expect(meta.auto_stopped).toBeUndefined();
    const parsed = JSON.parse(content);
    expect(parsed.summary).toContain('No reps for 32s');
    expect(parsed.summary).toContain('threshold 30s');
    // Inactivity watchdog is the only force-close path; summary tails it.
    expect(parsed.summary).toContain('auto-stopping');
    expect(parsed.trigger).toEqual({
      type: 'idle_timeout_ms',
      threshold_ms: 30_000,
      actual_idle_ms: 31_500,
      last_rep_at: '2025-01-01T00:00:30.000Z',
      last_rep_count: 2,
    });
    expect(parsed.set_so_far.reps).toHaveLength(2);
  });

  it('reports set_so_far=null when no reps have finalized yet', () => {
    const set = activeSet([]);
    const { meta, content } = buildIdleTimeoutPayload(
      set,
      device,
      45_000,
      45_000,
      '2025-01-01T00:00:00.000Z',
    );
    expect(meta.last_rep_count).toBe('0');
    const parsed = JSON.parse(content);
    expect(parsed.set_so_far).toBeNull();
  });
});

describe('buildSetEndedPayload — closed_by discriminator', () => {
  // F14/F15 rewrite: `auto_stop_cause` is gone (watch triggers no longer
  // force-close). The unified payload uses `meta.closed_by` to discriminate
  // close paths.
  function buildStored(reps: Rep[], partialReason?: string): StoredSet {
    return {
      id: 'set-auto',
      sessionId: 'sess-1',
      startedAt: '2025-01-01T00:00:00.000Z',
      endedAt: '2025-01-01T00:01:30.000Z',
      partial: partialReason !== undefined,
      ...(partialReason !== undefined ? { partialReason } : {}),
      trainingMode: 'WeightTraining',
      weightLbs: 100,
      reps: reps.map((r, i) => ({ ...r, id: `r${i}`, setId: 'set-auto', index: i })),
    };
  }

  it('closed_by="inactivity_timeout" when stored.partialReason is inactivity_timeout', () => {
    const stored = buildStored([makeRep(1, 800, 500)], 'inactivity_timeout');
    const { meta, content } = buildSetEndedPayload(stored, 'tool');
    expect(meta.closed_by).toBe('inactivity_timeout');
    expect(meta.partial_reason).toBe('inactivity_timeout');
    const parsed = JSON.parse(content) as { set: { closed_by: string } };
    expect(parsed.set.closed_by).toBe('inactivity_timeout');
  });

  it('closed_by="disconnect" when partialReason is disconnect', () => {
    const stored = buildStored([makeRep(1, 800, 500)], 'disconnect');
    const { meta } = buildSetEndedPayload(stored, 'tool');
    expect(meta.closed_by).toBe('disconnect');
  });

  it('closed_by="session_end" when partialReason is session_end', () => {
    const stored = buildStored([makeRep(1, 800, 500)], 'session_end');
    const { meta } = buildSetEndedPayload(stored, 'tool');
    expect(meta.closed_by).toBe('session_end');
  });

  it('closed_by="guided_load_exited" when partialReason is guided_load_exited', () => {
    const stored = buildStored([makeRep(1, 800, 500)], 'guided_load_exited');
    const { meta } = buildSetEndedPayload(stored, 'tool');
    expect(meta.closed_by).toBe('guided_load_exited');
  });

  it.each(['app_left', 'unit_set_aside'])('closed_by="%s" when that is the reason', (reason) => {
    const stored = buildStored([makeRep(1, 800, 500)], reason);
    const { meta } = buildSetEndedPayload(stored, 'tool');
    expect(meta.closed_by).toBe(reason);
  });

  it('closed_by="tool" for graceful set.end (no partial reason)', () => {
    const stored = buildStored([makeRep(1, 800, 500)]);
    const { meta, content } = buildSetEndedPayload(stored, 'tool');
    expect(meta.closed_by).toBe('tool');
    expect(meta.partial_reason).toBeUndefined();
    const parsed = JSON.parse(content) as { set: { closed_by: string } };
    expect(parsed.set.closed_by).toBe('tool');
  });

  it('closed_by="device" for device-signal close even when partialReason is unset', () => {
    const stored = buildStored([makeRep(1, 800, 500)]);
    const { meta } = buildSetEndedPayload(stored, 'device_signal');
    expect(meta.closed_by).toBe('device');
  });

  it('content payload never carries an auto_stop_cause field', () => {
    const stored = buildStored([makeRep(1, 800, 500)]);
    const { meta, content } = buildSetEndedPayload(stored, 'tool');
    expect(meta.auto_stop_cause).toBeUndefined();
    const parsed = JSON.parse(content) as { set: Record<string, unknown> };
    expect(parsed.set.auto_stop_cause).toBeUndefined();
  });
});

describe('buildSetEndedPayload — device_summary', () => {
  function buildStored(reps: Rep[]): StoredSet {
    return {
      id: 'set-ds',
      sessionId: 'sess-1',
      startedAt: '2025-01-01T00:00:00.000Z',
      endedAt: '2025-01-01T00:01:30.000Z',
      partial: false,
      trainingMode: 'WeightTraining',
      weightLbs: 100,
      reps: reps.map((r, i) => ({ ...r, id: `r${i}`, setId: 'set-ds', index: i })),
    };
  }

  it('flows deviceSummary into meta keys + content.device_summary block when supplied', () => {
    const stored = buildStored([makeRep(1, 800, 500), makeRep(2, 600, 400)]);
    const { meta, content } = buildSetEndedPayload(stored, 'tool', {
      repCount: 2,
      schemaVersion: 1,
    });
    expect(meta.device_rep_count).toBe('2');
    expect(meta.device_schema_version).toBe('1');
    const parsed = JSON.parse(content) as {
      device_summary?: { rep_count: number; schema_version: number };
    };
    expect(parsed.device_summary).toEqual({ rep_count: 2, schema_version: 1 });
  });

  it('omits device_summary keys + block when deviceSummary is undefined', () => {
    const stored = buildStored([makeRep(1, 800, 500)]);
    const { meta, content } = buildSetEndedPayload(stored);
    expect(meta.device_rep_count).toBeUndefined();
    expect(meta.device_schema_version).toBeUndefined();
    const parsed = JSON.parse(content) as { device_summary?: unknown };
    expect(parsed.device_summary).toBeUndefined();
  });

  it('attaches device_summary to device-signal close (cause-agnostic)', () => {
    const stored = buildStored([makeRep(1, 800, 500)]);
    const { meta, content } = buildSetEndedPayload(stored, 'device_signal', {
      repCount: 1,
      schemaVersion: 3,
    });
    // F14/F15 rewrite: event_type is unified `set_ended`; meta.closed_by
    // carries the cause.
    expect(meta.event_type).toBe('set_ended');
    expect(meta.closed_by).toBe('device');
    expect(meta.device_rep_count).toBe('1');
    expect(meta.device_schema_version).toBe('3');
    const parsed = JSON.parse(content) as {
      device_summary: { rep_count: number; schema_version: number };
    };
    expect(parsed.device_summary).toEqual({ rep_count: 1, schema_version: 3 });
  });

  it('does not break parse for pre-rewrite consumers reading only set + reps + vbt_summary', () => {
    // Backwards-compatibility shape check: the original keys must still be
    // present and structurally identical regardless of whether the new
    // device_summary block was included.
    const stored = buildStored([makeRep(1, 800, 500), makeRep(2, 600, 400)]);
    const withSummary = JSON.parse(
      buildSetEndedPayload(stored, 'tool', { repCount: 2, schemaVersion: 1 }).content,
    );
    const withoutSummary = JSON.parse(buildSetEndedPayload(stored, 'tool').content);
    expect(withSummary.summary).toBe(withoutSummary.summary);
    expect(withSummary.set).toEqual(withoutSummary.set);
    expect(withSummary.reps).toEqual(withoutSummary.reps);
    expect(withSummary.vbt_summary).toEqual(withoutSummary.vbt_summary);
  });

  it('prefers firmwareReconciledTotal over the raw set-close count for device_rep_count (bench 2026-07-01)', () => {
    const stored = buildStored([
      makeRep(1, 800, 500),
      makeRep(2, 600, 400),
      makeRep(3, 700, 450),
      makeRep(4, 650, 420),
      makeRep(5, 640, 410),
    ]);
    // Set auto-ended on rep 5: the device set-close frame reports 4 (the
    // terminal rep never fired its own 'return'); the firmware-parity pipeline
    // reconstructed the true total of 5.
    const { meta, content } = buildSetEndedPayload(
      stored,
      'device_signal',
      undefined,
      { repCount: 4, totalPullMovingTimeMs: 5765, targetWeightTenths: 200, schemaVersion: 1 },
      5,
    );
    // meta carries the reconciled total, not the stale frame value.
    expect(meta.device_rep_count).toBe('5');
    // The raw frame count is still echoed verbatim in content for diagnostics.
    const parsed = JSON.parse(content) as { device_set_summary: { rep_count: number } };
    expect(parsed.device_set_summary.rep_count).toBe(4);
  });

  it('falls back to the raw set-close count when no firmware total is reconstructed', () => {
    const stored = buildStored([makeRep(1, 800, 500), makeRep(2, 600, 400)]);
    const { meta } = buildSetEndedPayload(stored, 'device_signal', undefined, {
      repCount: 2,
      totalPullMovingTimeMs: 1000,
      targetWeightTenths: 200,
      schemaVersion: 1,
    });
    expect(meta.device_rep_count).toBe('2');
  });

  it('publishes the firmware peaks as lb and as a raw, unit-unverified figure', () => {
    const stored = buildStored([makeRep(1, 800, 500)]);
    const { content } = buildSetEndedPayload(stored, 'device_signal', undefined, {
      repCount: 1,
      totalPullMovingTimeMs: 1000,
      targetWeightTenths: 1700,
      schemaVersion: 1,
      peakForceTenths: 886,
      peakPowerRaw: 412,
    });
    const parsed = JSON.parse(content) as {
      device_set_summary: { peak_force_lbs: number; peak_power_raw: number };
    };
    expect(parsed.device_set_summary.peak_force_lbs).toBe(88.6);
    // Raw and unconverted: the unit is unverified, so no scaling is applied.
    expect(parsed.device_set_summary.peak_power_raw).toBe(412);
  });

  it('omits the peak keys when the frame carried none', () => {
    const stored = buildStored([makeRep(1, 800, 500)]);
    const { content } = buildSetEndedPayload(stored, 'device_signal', undefined, {
      repCount: 1,
      totalPullMovingTimeMs: 1000,
      targetWeightTenths: 1700,
      schemaVersion: 1,
    });
    const parsed = JSON.parse(content) as { device_set_summary: Record<string, unknown> };
    expect(parsed.device_set_summary).not.toHaveProperty('peak_force_lbs');
    expect(parsed.device_set_summary).not.toHaveProperty('peak_power_raw');
  });
});

describe('buildSetEndedPayload — rep_count_disagreement (VMCP-02.59)', () => {
  function buildStored(repCount: number, firmwareRepCount?: number): StoredSet {
    const reps = Array.from({ length: repCount }, (_, i) => makeRep(i + 1, 800, 500));
    return {
      id: 'set-rc',
      sessionId: 'sess-1',
      startedAt: '2025-01-01T00:00:00.000Z',
      endedAt: '2025-01-01T00:01:30.000Z',
      partial: false,
      trainingMode: 'WeightTraining',
      weightLbs: 100,
      ...(firmwareRepCount !== undefined ? { firmwareRepCount } : {}),
      reps: reps.map((r, i) => ({ ...r, id: `r${i}`, setId: 'set-rc', index: i })),
    };
  }

  interface Block {
    counts: Array<{ source: string; count: number; provenance: string }>;
    deltas: Array<{ between: [string, string]; difference: number }>;
    verdict: null;
  }

  function parseBlock(content: string): Block | undefined {
    return (JSON.parse(content) as { rep_count_disagreement?: Block }).rep_count_disagreement;
  }

  it('reports all four counts when the set produced four (the ticket set)', () => {
    const { content } = buildSetEndedPayload(
      buildStored(13, 14),
      'device_signal',
      { repCount: 12, schemaVersion: 1 },
      { repCount: 12, totalPullMovingTimeMs: 5765, targetWeightTenths: 200, schemaVersion: 1 },
      14,
    );
    const block = parseBlock(content);
    expect(block?.counts.map((c) => [c.source, c.count])).toEqual([
      ['analytics_reps', 13],
      ['device_total', 14],
      ['device_set_summary', 12],
      ['device_summary', 12],
    ]);
    expect(block?.verdict).toBeNull();
  });

  it('leaves the counts the payload already publishes untouched', () => {
    // The report describes the other keys; it never rewrites one of them.
    const { meta, content } = buildSetEndedPayload(
      buildStored(13, 14),
      'device_signal',
      undefined,
      { repCount: 12, totalPullMovingTimeMs: 5765, targetWeightTenths: 200, schemaVersion: 1 },
      14,
    );
    // VW-1084: `rep_count` heads with the device's stored count; the server's stays beside it.
    expect(meta.rep_count).toBe('14');
    expect(meta.server_rep_count).toBe('13');
    expect(meta.device_rep_count).toBe('14');
    const parsed = JSON.parse(content) as {
      reps: unknown[];
      device_set_summary: { rep_count: number };
    };
    expect(parsed.reps).toHaveLength(13);
    expect(parsed.device_set_summary.rep_count).toBe(12);
  });

  it('omits the block entirely when every count agrees', () => {
    const { content } = buildSetEndedPayload(
      buildStored(2, 2),
      'device_signal',
      undefined,
      { repCount: 2, totalPullMovingTimeMs: 1000, targetWeightTenths: 200, schemaVersion: 1 },
      2,
    );
    expect(parseBlock(content)).toBeUndefined();
  });

  it('omits the block when the derived array is the only count there is', () => {
    expect(parseBlock(buildSetEndedPayload(buildStored(3)).content)).toBeUndefined();
  });

  it('never enters a count of zero for a source that sent nothing', () => {
    const { content } = buildSetEndedPayload(buildStored(13, 14));
    const block = parseBlock(content);
    expect(block?.counts.map((c) => c.source)).toEqual(['analytics_reps', 'device_total']);
    expect(block?.deltas).toEqual([{ between: ['analytics_reps', 'device_total'], difference: 1 }]);
  });

  it('reports a 12-entry device list against 14 server reps when no total arrived', () => {
    const stored = {
      ...buildStored(14),
      firmwareRepsJson: JSON.stringify(Array.from({ length: 12 }, () => ({}))),
    };
    const block = parseBlock(buildSetEndedPayload(stored).content);
    expect(block?.counts.map((c) => [c.source, c.count])).toEqual([
      ['analytics_reps', 14],
      ['device_rep_list', 12],
    ]);
  });

  it('omits the block when the device list matches and is unreadable-safe', () => {
    const matching = {
      ...buildStored(12),
      firmwareRepsJson: JSON.stringify(Array.from({ length: 12 }, () => ({}))),
    };
    expect(parseBlock(buildSetEndedPayload(matching).content)).toBeUndefined();
    const malformed = { ...buildStored(14), firmwareRepsJson: '{broken' };
    expect(parseBlock(buildSetEndedPayload(malformed).content)).toBeUndefined();
  });

  it('reads device_total off the stored row, not off the reconciled argument', () => {
    // Same field `set.get` reads, so the two surfaces cannot report different
    // numbers for the same set.
    const { content } = buildSetEndedPayload(buildStored(13, 14), 'device_signal', undefined, {
      repCount: 12,
      totalPullMovingTimeMs: 5765,
      targetWeightTenths: 200,
      schemaVersion: 1,
    });
    const block = parseBlock(content);
    expect(block?.counts.find((c) => c.source === 'device_total')?.count).toBe(14);
  });
});

describe('buildSettingCoercedPayload', () => {
  const baseCheck: PendingCoercionCheck = {
    setterName: 'device.set_eccentric',
    field: 'eccentricPercentTenths',
    requested: 0,
    setterReturnedAt: 1_000_000,
  };
  const device: DeviceSnapshot = {
    connected: true,
    weightLbs: 30,
    trainingMode: 'WeightTraining',
    assistMode: 2,
  };

  it('meta carries every load-bearing field as a string', () => {
    const { meta } = buildSettingCoercedPayload(baseCheck, 320, 1_000_240, device, {
      slotId: 'primary',
      setId: null,
      sessionId: null,
    });
    expect(meta).toMatchObject({
      source: 'voltras',
      event_type: 'setting_coerced',
      field: 'eccentricPercentTenths',
      requested_value: '0',
      device_value: '320',
      source_setter: 'device.set_eccentric',
      coercion_delta: '320',
      coercion_window_ms: '240',
      slot_id: 'primary',
    });
    expect(meta.set_id).toBeUndefined();
    expect(meta.session_id).toBeUndefined();
  });

  it('content surfaces field-specific eccentric summary', () => {
    // Original payload appended "assistMode=on enforces a non-zero ecc floor"
    // when device.assistMode === 2; that suffix was retracted 2026-05-11
    // after hardware re-validation disproved the hypothesis (vendor docs
    // describe assist as a mid-rep automated spotter, unrelated to ecc
    // setpoint — the original 320 reading was a transient mid-cascade
    // observation, not a sticky floor).
    const { content } = buildSettingCoercedPayload(baseCheck, 320, 1_000_240, device, {
      slotId: 'primary',
      setId: null,
      sessionId: null,
    });
    const parsed = JSON.parse(content);
    expect(parsed.summary).toBe('Device coerced ecc 0% -> 32% after device.set_eccentric.');
    expect(parsed).toMatchObject({
      field: 'eccentricPercentTenths',
      requested: 0,
      device: 320,
      delta: 320,
      source_setter: 'device.set_eccentric',
      coercion_window_ms: 240,
    });
    expect(parsed.set_context).toEqual({
      slot_id: 'primary',
      set_id: null,
      session_id: null,
      weight_lbs: 30,
      // VMCP-02.70: active_mode keys on the cmd=0x10 echo (== requested_mode);
      // training_mode retained as alias.
      requested_mode: 'WeightTraining',
      active_mode: 'WeightTraining',
      training_mode: 'WeightTraining',
    });
  });

  it('omits the assistMode-on tail when the device snapshot is assistMode off', () => {
    const offDevice: DeviceSnapshot = { ...device, assistMode: 0 };
    const { content } = buildSettingCoercedPayload(baseCheck, 320, 1_000_240, offDevice, {
      slotId: 'primary',
      setId: null,
      sessionId: null,
    });
    const parsed = JSON.parse(content);
    expect(parsed.summary).toBe('Device coerced ecc 0% -> 32% after device.set_eccentric.');
  });

  it('emits set_id + session_id meta when context is populated', () => {
    const { meta, content } = buildSettingCoercedPayload(baseCheck, 320, 1_000_240, device, {
      slotId: 'primary',
      setId: 'set-x',
      sessionId: 'sess-y',
    });
    expect(meta.set_id).toBe('set-x');
    expect(meta.session_id).toBe('sess-y');
    const parsed = JSON.parse(content);
    expect(parsed.set_context.set_id).toBe('set-x');
    expect(parsed.set_context.session_id).toBe('sess-y');
  });

  it('threads slotId into meta and set_context (VMCP-01.38)', () => {
    const { meta, content } = buildSettingCoercedPayload(baseCheck, 320, 1_000_240, device, {
      slotId: 'right',
      setId: 'set-r',
      sessionId: 'sess-r',
    });
    expect(meta.slot_id).toBe('right');
    const parsed = JSON.parse(content);
    expect(parsed.set_context.slot_id).toBe('right');
  });

  it('renders chains-specific summary in lbs', () => {
    const check: PendingCoercionCheck = {
      setterName: 'device.start_guided_load',
      field: 'chainTargetForceTenths',
      requested: 100, // 10 lbs
      setterReturnedAt: 1_000_000,
    };
    const { content } = buildSettingCoercedPayload(
      check,
      20, // 2 lbs
      1_000_500,
      device,
      { slotId: 'primary', setId: null, sessionId: null },
    );
    const parsed = JSON.parse(content);
    expect(parsed.summary).toBe(
      'Device coerced chains 10 -> 2 lbs after device.start_guided_load.',
    );
  });

  it('renders weight-specific summary in lbs', () => {
    const check: PendingCoercionCheck = {
      setterName: 'device.set_weight',
      field: 'weightLbsTenths',
      requested: 500,
      setterReturnedAt: 1_000_000,
    };
    const { content } = buildSettingCoercedPayload(check, 450, 1_000_300, device, {
      slotId: 'primary',
      setId: null,
      sessionId: null,
    });
    expect(JSON.parse(content).summary).toBe(
      'Device coerced weight 50 -> 45 lbs after device.set_weight.',
    );
  });

  it('falls back to generic phrasing for unknown fields', () => {
    const check: PendingCoercionCheck = {
      setterName: 'device.set_isokinetic_target_speed',
      field: 'isokineticTargetSpeed',
      requested: 1000,
      setterReturnedAt: 1_000_000,
    };
    const { content } = buildSettingCoercedPayload(check, 500, 1_000_300, device, {
      slotId: 'primary',
      setId: null,
      sessionId: null,
    });
    expect(JSON.parse(content).summary).toBe(
      'Device coerced isokineticTargetSpeed 1000 -> 500 after device.set_isokinetic_target_speed.',
    );
  });

  it('signed coercion_delta reports negative when device value is below requested', () => {
    const check: PendingCoercionCheck = {
      setterName: 'device.start_guided_load',
      field: 'chainTargetForceTenths',
      requested: 100,
      setterReturnedAt: 1_000_000,
    };
    const { meta } = buildSettingCoercedPayload(check, 20, 1_000_300, device, {
      slotId: 'primary',
      setId: null,
      sessionId: null,
    });
    expect(meta.coercion_delta).toBe('-80');
  });
});

describe('buildRestStatusPayload (VMCP-02.08)', () => {
  it('tags meta with the lifecycle attributes the channel filters on', () => {
    const { meta } = buildRestStatusPayload({
      slotId: 'primary',
      setId: 'set-abc',
      elapsedSeconds: 30,
      capSeconds: 300,
      final: false,
    });
    expect(meta).toMatchObject({
      source: 'voltras',
      event_type: 'rest_status',
      slot: 'primary',
      set_id: 'set-abc',
      elapsed_seconds: '30',
    });
    // Non-final emits omit the `final` attribute so meta filters can
    // target it explicitly.
    expect(meta.final).toBeUndefined();
  });

  it('flags meta.final on the terminal cap emit', () => {
    const { meta } = buildRestStatusPayload({
      slotId: 'primary',
      setId: 'set-abc',
      elapsedSeconds: 300,
      capSeconds: 300,
      final: true,
    });
    expect(meta.final).toBe('true');
  });

  it('renders the summary line + structured rest_status block in content', () => {
    const { content } = buildRestStatusPayload({
      slotId: 'right',
      setId: '12345678-aaaa-bbbb-cccc-dddddddddddd',
      elapsedSeconds: 45,
      capSeconds: 300,
      final: false,
    });
    const parsed = JSON.parse(content) as {
      summary: string;
      rest_status: {
        slot: string;
        set_id: string;
        elapsed_seconds: number;
        cap_seconds: number;
        final: boolean;
      };
    };
    // Summary mentions elapsed seconds and the truncated setId for
    // skimmability without dumping the whole UUID.
    expect(parsed.summary).toContain('45s');
    expect(parsed.summary).toContain('12345678');
    expect(parsed.rest_status).toEqual({
      slot: 'right',
      set_id: '12345678-aaaa-bbbb-cccc-dddddddddddd',
      elapsed_seconds: 45,
      cap_seconds: 300,
      final: false,
    });
  });

  it('summary on the final cap emit signals the cap was reached', () => {
    const { content } = buildRestStatusPayload({
      slotId: 'primary',
      setId: 'set-1',
      elapsedSeconds: 300,
      capSeconds: 300,
      final: true,
    });
    const parsed = JSON.parse(content) as { summary: string };
    expect(parsed.summary.toLowerCase()).toContain('cap');
  });
});

describe('guidedLoadPhaseToOutcome (VMCP-02.03)', () => {
  it('maps each phase to its branchable outcome', () => {
    expect(guidedLoadPhaseToOutcome('idle')).toBe('pending');
    expect(guidedLoadPhaseToOutcome('armed')).toBe('pending');
    expect(guidedLoadPhaseToOutcome('countdown')).toBe('pending');
    expect(guidedLoadPhaseToOutcome('engaging')).toBe('pending');
    expect(guidedLoadPhaseToOutcome('active')).toBe('engaged');
    expect(guidedLoadPhaseToOutcome('exited')).toBe('ended');
    expect(guidedLoadPhaseToOutcome('timeout')).toBe('unconfirmed');
  });
});

describe('buildGuidedLoadStatePayload (VMCP-02.03)', () => {
  it('armed: meta carries phase/outcome/requested_target_lbs; content summary mentions the target', () => {
    const { meta, content } = buildGuidedLoadStatePayload({
      phase: 'armed',
      countdownRemainingMs: null,
      requestedTargetLbs: 95,
    });
    expect(meta.source).toBe('voltras');
    expect(meta.event_type).toBe('guided_load_state');
    expect(meta.phase).toBe('armed');
    expect(meta.outcome).toBe('pending');
    expect(meta.requested_target_lbs).toBe('95');
    expect(meta.countdown_remaining_ms).toBeUndefined();
    const parsed = JSON.parse(content) as {
      summary: string;
      guided_load: { phase: string; outcome: string; requested_target_lbs: number | null };
      set_context: unknown;
    };
    expect(parsed.summary).toContain('95 lbs');
    expect(parsed.guided_load.outcome).toBe('pending');
    expect(parsed.guided_load.requested_target_lbs).toBe(95);
    expect(parsed.set_context).toBeNull();
  });

  it('countdown: surfaces countdown_remaining_ms in meta only on the countdown phase', () => {
    const { meta, content } = buildGuidedLoadStatePayload({
      phase: 'countdown',
      countdownRemainingMs: 2500,
      requestedTargetLbs: 95,
    });
    expect(meta.countdown_remaining_ms).toBe('2500');
    const parsed = JSON.parse(content) as {
      guided_load: { countdown_remaining_ms: number | null };
    };
    expect(parsed.guided_load.countdown_remaining_ms).toBe(2500);
  });

  it('active: outcome=engaged with set_context when a set is present', () => {
    const { meta, content } = buildGuidedLoadStatePayload({
      phase: 'active',
      countdownRemainingMs: null,
      requestedTargetLbs: 110,
      setId: 'set-9',
      sessionId: 'sess-9',
    });
    expect(meta.outcome).toBe('engaged');
    expect(meta.set_id).toBe('set-9');
    expect(meta.session_id).toBe('sess-9');
    const parsed = JSON.parse(content) as {
      summary: string;
      set_context: { set_id: string; session_id: string };
    };
    expect(parsed.summary).toContain('engaged');
    expect(parsed.set_context).toEqual({ set_id: 'set-9', session_id: 'sess-9' });
  });

  // VMCP-02.89: `timeout` is this server's poll window closing, not a failure
  // the device reported. The summary must not claim the device said anything.
  // VW-998: the unit can engage after the window, so the outcome must not read
  // as a safe failure, and the payload names the motor state it rests on.
  it('timeout: outcome=unconfirmed, the cable may be loaded, and the window is named as ours', () => {
    const { meta, content } = buildGuidedLoadStatePayload({
      phase: 'timeout',
      countdownRemainingMs: null,
      requestedTargetLbs: 95,
      motorState: 'unloaded',
    });
    expect(meta.outcome).toBe('unconfirmed');
    const parsed = JSON.parse(content) as {
      summary: string;
      guided_load: { load_state?: string; motor_state_read_back?: string };
    };
    expect(parsed.summary).toContain("this server's, not the device's");
    expect(parsed.summary).toContain('the cable may be loaded');
    expect(parsed.summary).toContain('Motor state read back: unloaded');
    expect(parsed.summary.toLowerCase()).toContain('device.unload');
    expect(parsed.guided_load.load_state).toBe('unknown');
    expect(parsed.guided_load.motor_state_read_back).toBe('unloaded');
  });

  it('non-timeout phases carry no load-state or motor read-back fields', () => {
    const { content } = buildGuidedLoadStatePayload({
      phase: 'active',
      countdownRemainingMs: null,
      motorState: 'engaged',
    });
    const parsed = JSON.parse(content) as { guided_load: Record<string, unknown> };
    expect(parsed.guided_load).not.toHaveProperty('load_state');
    expect(parsed.guided_load).not.toHaveProperty('motor_state_read_back');
  });

  it('omits requested_target_lbs + set context when unavailable (unit-direct guided load)', () => {
    const { meta, content } = buildGuidedLoadStatePayload({
      phase: 'exited',
      countdownRemainingMs: null,
    });
    expect(meta.outcome).toBe('ended');
    expect(meta.requested_target_lbs).toBeUndefined();
    expect(meta.set_id).toBeUndefined();
    const parsed = JSON.parse(content) as {
      guided_load: { requested_target_lbs: number | null };
      set_context: unknown;
    };
    expect(parsed.guided_load.requested_target_lbs).toBeNull();
    expect(parsed.set_context).toBeNull();
  });
});

describe('buildDeterministicStopTriggeredPayload (VMCP-02.78)', () => {
  it('meta carries event_type/matched_phrase/predicate_reason/unloaded/slot', () => {
    const { meta } = buildDeterministicStopTriggeredPayload({
      slot: 'left',
      setId: 'set-7',
      matchedPhrase: 'stop stop',
      predicateReason: 'active_set',
    });
    expect(meta.source).toBe('voltras');
    expect(meta.event_type).toBe('deterministic_stop_triggered');
    expect(meta.slot).toBe('left');
    expect(meta.matched_phrase).toBe('stop stop');
    expect(meta.predicate_reason).toBe('active_set');
    expect(meta.unloaded).toBe('true');
  });

  it('includes set_id in meta when setId is given', () => {
    const { meta } = buildDeterministicStopTriggeredPayload({
      slot: 'right',
      setId: 'set-7',
      matchedPhrase: 'stop',
      predicateReason: 'active_set',
    });
    expect(meta.set_id).toBe('set-7');
  });

  it('omits set_id from meta when setId is null', () => {
    const { meta } = buildDeterministicStopTriggeredPayload({
      slot: 'right',
      setId: null,
      matchedPhrase: 'stop',
      predicateReason: 'loaded',
    });
    expect(meta.set_id).toBeUndefined();
    expect(meta.predicate_reason).toBe('loaded');
  });

  it('content parses and carries the summary plus flat fields', () => {
    const { content } = buildDeterministicStopTriggeredPayload({
      slot: 'left',
      setId: null,
      matchedPhrase: 'stop the machine',
      predicateReason: 'loaded',
    });
    const parsed = JSON.parse(content) as {
      summary: string;
      slot: string;
      set_id: string | null;
      matched_phrase: string;
      predicate_reason: string;
      unloaded: boolean;
    };
    expect(parsed.summary).toContain('stop the machine');
    expect(parsed.summary).toContain('slot left');
    expect(parsed.slot).toBe('left');
    expect(parsed.set_id).toBeNull();
    expect(parsed.matched_phrase).toBe('stop the machine');
    expect(parsed.predicate_reason).toBe('loaded');
    expect(parsed.unloaded).toBe(true);
  });
});

describe('buildDeterministicStopTriggeredPayload — bilateral trigger (VMCP-02.86)', () => {
  it('defaults trigger to `warranted`', () => {
    const { meta } = buildDeterministicStopTriggeredPayload({
      slot: 'right',
      setId: 'set-9',
      matchedPhrase: 'stop',
      predicateReason: 'active_set',
    });
    expect(meta.trigger).toBe('warranted');
  });

  it('marks a swept side and says so in the summary', () => {
    const { meta, content } = buildDeterministicStopTriggeredPayload({
      slot: 'right',
      setId: null,
      matchedPhrase: 'stop',
      predicateReason: 'none',
      trigger: 'bilateral_sweep',
    });
    expect(meta.trigger).toBe('bilateral_sweep');
    expect(meta.unloaded).toBe('true');
    const parsed = JSON.parse(content) as { summary: string; trigger: string };
    expect(parsed.trigger).toBe('bilateral_sweep');
    expect(parsed.summary).toContain('warranted side');
  });
});

describe('buildDeterministicStopUnavailablePayload (VMCP-02.86)', () => {
  it('is a distinct event type carrying unloaded=false and the reason', () => {
    const { meta } = buildDeterministicStopUnavailablePayload({
      matchedPhrase: 'stop',
      transcript: 'Stop.',
      reason: 'not_warranted',
      slots: [{ slot: 'right', reason: 'none' }],
    });
    expect(meta.event_type).toBe('deterministic_stop_unavailable');
    expect(meta.source).toBe('voltras');
    expect(meta.reason).toBe('not_warranted');
    expect(meta.unloaded).toBe('false');
    expect(meta.matched_phrase).toBe('stop');
  });

  it('carries slot in meta only when exactly one slot was evaluated', () => {
    const one = buildDeterministicStopUnavailablePayload({
      matchedPhrase: 'stop',
      transcript: 'Stop.',
      reason: 'not_warranted',
      slots: [{ slot: 'left', reason: 'none' }],
    });
    const two = buildDeterministicStopUnavailablePayload({
      matchedPhrase: 'stop',
      transcript: 'Stop.',
      reason: 'not_warranted',
      slots: [
        { slot: 'left', reason: 'none' },
        { slot: 'right', reason: 'none' },
      ],
    });
    expect(one.meta.slot).toBe('left');
    expect(two.meta.slot).toBeUndefined();
  });

  it('content spells out that nothing was unloaded and points at device.unload', () => {
    const { content } = buildDeterministicStopUnavailablePayload({
      matchedPhrase: 'cut the weight',
      transcript: 'cut the weight',
      reason: 'no_connected_slot',
      slots: [],
    });
    const parsed = JSON.parse(content) as {
      summary: string;
      transcript: string;
      evaluated_slots: unknown[];
      unloaded: boolean;
    };
    expect(parsed.summary).toContain('NO cable was unloaded');
    expect(parsed.summary).toContain('no device is connected');
    expect(parsed.summary).toContain('device.unload');
    expect(parsed.transcript).toBe('cut the weight');
    expect(parsed.evaluated_slots).toEqual([]);
    expect(parsed.unloaded).toBe(false);
  });
});

describe('buildIsometricPhasePayload', () => {
  it('puts the filterable scalars on meta and leaves slot/at to the publisher', () => {
    const { meta } = buildIsometricPhasePayload({ phase: 'go', trial: 2, holdMs: 5000 });
    expect(meta).toEqual({
      source: 'voltras',
      event_type: 'isometric_phase',
      phase: 'go',
      trial: '2',
      hold_ms: '5000',
    });
    // `slot` and `at` are injected by the slot-scoped publisher; a builder that
    // set them itself would win the merge and pin a stale value.
    expect(meta.slot).toBeUndefined();
    expect(meta.at).toBeUndefined();
  });

  it('names the hold in the summary when the caller supplied a label', () => {
    const withLabel = buildIsometricPhasePayload({
      phase: 'stop',
      trial: 1,
      holdMs: 5000,
      side: 'right',
      label: 'right knee ext',
    });
    expect(withLabel.meta.side).toBe('right');
    const parsed = JSON.parse(withLabel.content) as {
      summary: string;
      isometric: Record<string, unknown>;
    };
    expect(parsed.summary).toBe('Isometric right knee ext, hold 1: stop and release.');
    expect(parsed.isometric).toEqual({
      phase: 'stop',
      trial: 1,
      hold_ms: 5000,
      side: 'right',
      label: 'right knee ext',
    });
  });

  it('falls back to the hold number when no label is supplied', () => {
    const { content } = buildIsometricPhasePayload({ phase: 'ready', trial: 3, holdMs: 5000 });
    const parsed = JSON.parse(content) as { summary: string };
    expect(parsed.summary).toBe('Isometric hold 3: get set.');
  });
});

describe('buildSetEndedPayload — load_drift (VW-300)', () => {
  function buildStored(): StoredSet {
    const reps = [makeRep(1, 800, 500)];
    return {
      id: 'set-ld',
      sessionId: 'sess-1',
      startedAt: '2025-01-01T00:00:00.000Z',
      endedAt: '2025-01-01T00:01:30.000Z',
      partial: false,
      trainingMode: 'WeightTraining',
      weightLbs: 186,
      reps: reps.map((r, i) => ({ ...r, id: `r${i}`, setId: 'set-ld', index: i })),
    };
  }

  const FLAG = {
    programmedPct: 80,
    impliedPct: 64,
    deltaPct: -16,
    reason:
      'Measured velocity implies 64% 1RM, 16 points below the 80% this load was programmed as.',
  };

  it('serializes the block when the caller supplies a flag', () => {
    const { content } = buildSetEndedPayload(
      buildStored(),
      'tool',
      undefined,
      undefined,
      undefined,
      FLAG,
    );
    const parsed = JSON.parse(content) as {
      load_drift?: {
        programmed_pct: number;
        implied_pct: number;
        delta_pct: number;
        reason: string;
      };
    };
    expect(parsed.load_drift).toEqual({
      programmed_pct: 80,
      implied_pct: 64,
      delta_pct: -16,
      reason: FLAG.reason,
    });
  });

  it('omits the block when no flag is supplied', () => {
    const { content } = buildSetEndedPayload(buildStored());
    expect(JSON.parse(content)).not.toHaveProperty('load_drift');
  });

  it('omits the block when the caller explicitly passes null (nothing to flag)', () => {
    const { content } = buildSetEndedPayload(
      buildStored(),
      'tool',
      undefined,
      undefined,
      undefined,
      null,
    );
    expect(JSON.parse(content)).not.toHaveProperty('load_drift');
  });
});
