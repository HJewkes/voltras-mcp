// Derived live-signal schema + fan-out for the dashboard realtime transport
// (VMCP-01.59, Phase 0). This is the ONE place the derived per-sample signal
// shape is defined; the SSE endpoint (`GET /api/stream`) and the SPA client
// consume these exact types, and VMCP-02.58's Tier-1 in-process cue matcher is
// intended to consume the SAME derivation off the SAME `event-bridge.ts`
// `onFrame` tap — same fields, derived once. Keep this module free of SDK /
// node imports so the browser SPA can `import type` the schema without pulling
// server code into the bundle.
//
// ── Confidentiality boundary (NF-07) ──────────────────────────────────────
//
// Everything here is expressed in fitness units only: velocity in m/s, force
// in lbs, position as the normalized 0-600 cable extension, and a semantic
// movement phase (`idle` / `con` / `hold` / `ecc`). No protocol bytes, frame
// buffers, or command codes ever appear on this signal — the derivation
// upstream converts at the boundary before handing values here.

/** Semantic movement phase, fitness-facing (never a protocol byte). */
export type LivePhase = 'idle' | 'con' | 'hold' | 'ecc';

/**
 * Map the workout-analytics / SDK numeric movement-phase index onto the
 * fitness-facing {@link LivePhase} label. These indices are semantic phase
 * identities (idle / concentric / hold / eccentric), not raw protocol bytes.
 * Anything unrecognised (including the `-1` UNKNOWN sentinel, which the bridge
 * already drops upstream) collapses to `idle`.
 */
export function mapPhase(code: number): LivePhase {
  switch (code) {
    case 1:
      return 'con';
    case 2:
      return 'hold';
    case 3:
      return 'ecc';
    default:
      return 'idle';
  }
}

/**
 * Convert a device-native mm/s velocity into the m/s workout-analytics'
 * `WorkoutSample.velocity` contract requires.
 *
 * ONE CALLER BY DESIGN (VW-160): the `WorkoutSample` construction in
 * `event-bridge.ts`, alongside the single `mmToM` position conversion and the
 * single tenths→lb force conversion. Everything downstream of that bridge is
 * already m/s and must NOT call this — a second application scales by 1e-6.
 * Emit sites that only need display rounding use {@link roundMps}.
 */
export function mmsToMps(mms: number): number {
  return Number((mms / 1000).toFixed(3));
}

/**
 * Round an already-m/s velocity to the 3 decimal places the wire payloads use.
 * A ROUNDER, NOT A CONVERSION — replaced the `mmsToMps` calls that used to sit
 * at every emit site before the bridge became the single conversion point.
 */
export function roundMps(mps: number): number {
  return Number(mps.toFixed(3));
}

/** Convert a millimetre range-of-motion into metres for the wire. */
export function mmToM(mm: number): number {
  return Number((mm / 1000).toFixed(3));
}

/**
 * Raw cable-force units per pound. The device reports cable force in tenths of
 * a pound; workout-analytics' `WorkoutSample.force` contract is pounds. Divide
 * raw frame force by this once, at the point a `WorkoutSample` is built, so
 * every force-derived analytics output (peak force, impulse, mean power) is in
 * pounds and no downstream emit site has to re-correct. Single source of truth
 * for the tenths→lb factor.
 */
export const FRAME_FORCE_TENTHS_PER_LB = 10;

/**
 * A single derived per-sample live signal, emitted at the native frame cadence
 * (~11 Hz, safety-capped at ~20 Hz). `phaseElapsedMs` is the wall-clock time
 * spent in the current phase so far (monotonic within a phase, reset to 0 on a
 * phase flip) — the load-bearing input a live tempo bar interpolates against.
 */
export interface LivePhaseSignal {
  /**
   * Originating Voltra slot (`'primary'` for single-Voltra/bench, `'left'` /
   * `'right'` for bilateral). VW-48: carried on the payload itself so it
   * survives serialization verbatim and a dual-aware client can demux without
   * a separate envelope type. See {@link LiveSignalEmitter}.
   */
  slot: string;
  /** Frame timestamp, ms since epoch. */
  t: number;
  phase: LivePhase;
  /** Elapsed time in the current phase, ms. Resets to 0 on each phase flip. */
  phaseElapsedMs: number;
  /** Normalized cable extension, 0 (rest) – 600 (full pull). */
  position: number;
  /** Instantaneous movement velocity, m/s. */
  velocity: number;
  /** Instantaneous force, lbs. */
  force: number;
  /** 1-based index of the rep currently in progress, or null when no set is armed. */
  repInProgress: number | null;
}

/**
 * Emitted the instant the phase flips, ahead of the next `phase` frame, so
 * a client can snap its tempo bar and reset its phase clock without waiting up
 * to ~90 ms for the next sample.
 */
export interface LivePhaseFlip {
  /** Originating Voltra slot — see {@link LivePhaseSignal.slot}. */
  slot: string;
  t: number;
  from: LivePhase;
  to: LivePhase;
  repIndex: number | null;
}

/** Echo of a finalized rep (mirrors the channel `rep_finalized`, lean shape). */
export interface LiveRepSignal {
  /** Originating Voltra slot — see {@link LivePhaseSignal.slot}. */
  slot: string;
  /** 1-based rep number. */
  repIndex: number;
  /** Mean concentric velocity, m/s. */
  vCon: number;
  /** Concentric range of motion, m. */
  rom: number;
  /** Peak concentric velocity, m/s. */
  peakVelocity: number;
  /** Peak CONCENTRIC force observed in the set so far (through this rep), lbs. */
  peakForceSoFar: number;
}

/** Set lifecycle echo so a client can reset / clear its live tempo bar. */
export interface LiveSetSignal {
  /** Originating Voltra slot — see {@link LivePhaseSignal.slot}. */
  slot: string;
  kind: 'started' | 'ended';
  setId: string;
  sessionId: string;
  /** Prescribed rep target when known (absent today — reserved for plan wiring). */
  targetReps?: number;
  /** Prescribed tempo string (e.g. "3-1-2") when known (absent today). */
  tempo?: string;
}

/** Discrete phase of an isometric hold, mirroring the channel `isometric_phase` event. */
export type LiveIsometricPhase = 'ready' | 'go' | 'hold' | 'stop';

/**
 * Live echo of an `isometric_phase` channel event (VW-198/VW-154 second half), so the
 * dashboard can walk the athlete through a hold without polling. Unlike the frame-cadence
 * signals above, this is discrete — one event per phase transition (four per trial) — so
 * there is no clock/anchor to derive; the SSE endpoint forwards the tee's payload verbatim.
 */
export interface LiveIsometricSignal {
  /** Originating Voltra slot — see {@link LivePhaseSignal.slot}. */
  slot: string;
  phase: LiveIsometricPhase;
  /** 1-indexed hold number within the run. */
  trial: number;
  /** Prescribed hold duration, ms — the countdown target during `hold`. */
  holdMs: number;
  side: 'left' | 'right' | null;
}

/** One side of a {@link LiveIsometricResultSignal}. */
export interface LiveIsometricResultSide {
  side: 'left' | 'right' | null;
  slot: string;
  /** Mean of the side's best two valid trials, lbs; null under 2 valid trials. */
  peakForceLbs: number | null;
}

/**
 * Live echo of an `isometric_result` channel event (VW-264) — what the hold the
 * walkthrough just narrated actually measured.
 *
 * Carries no `slot` of its own: a bilateral assessment spans two slots and each side
 * names its own inside {@link sides}. The wall renders ONE verdict card per assessment,
 * so there is nothing to demux.
 */
export interface LiveIsometricResultSignal {
  /** The tool that produced this, e.g. `isometric.measure_imbalance`. */
  tool: string;
  sides: readonly LiveIsometricResultSide[];
  asymmetryPct: number | null;
  /** See the channel payload's `IsometricVerdict`; null means no verdict at all. */
  verdict: 'flagged' | 'meaningful' | null;
  reason: string;
  /** The setup-geometry gate's answer (VW-284), or null when none ran. */
  comparability: string | null;
  setupReason: string | null;
  /** When the assessment finished, ms since epoch. */
  occurredAt: number;
}

/**
 * Live echo of a `coach_line` channel event (VW-289) — the sentence the trainer just
 * spoke aloud, so the wall can caption it.
 *
 * Carries no `slot`: a spoken line is addressed to the person, not to a device.
 */
export interface LiveCoachLineSignal {
  /** Exactly the sentence that was spoken. */
  text: string;
  /** The cue category that produced it, or `speak` for a `system.speak` call. */
  source: string;
  /** When it was spoken, ms since epoch — the caption's dwell clock. */
  occurredAt: number;
}

/**
 * The lifter changed the running rest from a dashboard (VW-1128). A nudge only: the
 * adjusted rest itself is in the snapshot the stream pushes with it.
 *
 * Carries no `slot`: a rest belongs to the session, not to a device.
 */
export interface LiveRestSignal {
  /** The set the rest follows. */
  restId: string;
  change: 'extended' | 'skipped';
}

/**
 * The phase payloads as {@link PhaseClock} derives them — before a slot is
 * known. The clock is pure phase math over one device's frames and has no
 * concept of slots; {@link LiveSignalEmitter} stamps its own `slot` on the way
 * out. Kept as `Omit`s so the wire types stay the single source of truth.
 */
export type LivePhaseSignalCore = Omit<LivePhaseSignal, 'slot'>;
export type LivePhaseFlipCore = Omit<LivePhaseFlip, 'slot'>;
export type LiveRepSignalCore = Omit<LiveRepSignal, 'slot'>;
export type LiveSetSignalCore = Omit<LiveSetSignal, 'slot'>;

/**
 * Discriminated union of everything the live-signal hub fans out.
 *
 * VW-48: the originating Voltra slot (`'primary'`, `'left'`, `'right'`) rides
 * on the PAYLOAD (see {@link LivePhaseSignal.slot}), not on this envelope, so a
 * single shared {@link LiveSignalHub} can carry a bilateral session's two
 * devices without conflating their telemetry — and so `serveStream` stays a
 * dumb verbatim forwarder rather than merging a field in per event type. The
 * hub itself is slot-agnostic (a flat fan-out); consumers demux on `data.slot`,
 * which is typed end-to-end including at the SPA client's `JSON.parse(...) as
 * LivePhaseSignal` boundary.
 *
 * `isometric` (VW-198) rides the same hub even though it has no frame-cadence origin —
 * it is teed in from the `isometric_phase` channel event by `isometric-live-signal-tee.ts`
 * rather than emitted by `LiveSignalEmitter`, but the verbatim-by-`type` forwarder needs
 * no per-type awareness of that, so it just works. `isometric_result` (VW-264) is teed in the
 * same way, from the event that closes the assessment rather than a phase of it.
 *
 * `coach_line` (VW-289) has no device origin at all — it is emitted alongside the channel
 * event by `publishCoachLine` when the trainer speaks. Same verbatim forwarding.
 */
export type LiveSignalEvent =
  | { type: 'phase'; data: LivePhaseSignal }
  | { type: 'phaseflip'; data: LivePhaseFlip }
  | { type: 'rep'; data: LiveRepSignal }
  | { type: 'set'; data: LiveSetSignal }
  | { type: 'isometric'; data: LiveIsometricSignal }
  | { type: 'isometric_result'; data: LiveIsometricResultSignal }
  | { type: 'coach_line'; data: LiveCoachLineSignal }
  | { type: 'rest'; data: LiveRestSignal }
  /** The server is about to end (VW-1281). A nudge only: the snapshot says the rest. */
  | { type: 'stopping'; data: Record<string, never> };

export type LiveSignalListener = (event: LiveSignalEvent) => void;

/**
 * Process-local publish/subscribe registry for derived live signals. The
 * bridge publishes; the SSE endpoint (and, later, 02.58's local matcher)
 * subscribe. Multi-subscriber-safe: a throwing listener is isolated so one bad
 * consumer can't starve the others or wedge the hot frame path.
 */
export class LiveSignalHub {
  private readonly listeners = new Set<LiveSignalListener>();

  subscribe(listener: LiveSignalListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emit(event: LiveSignalEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // A misbehaving subscriber must not break the frame path or its peers.
      }
    }
  }

  get subscriberCount(): number {
    return this.listeners.size;
  }
}

/**
 * The ~90 ms native frame cadence renders fine, so this cap is a no-op safety
 * valve today; it only engages if a future firmware/SDK raises the frame rate
 * above ~20 Hz, keeping the wire (and the browser) from being flooded. Phase
 * flips are NEVER throttled — they always pass through instantly.
 */
export const MIN_PHASE_INTERVAL_MS = 50;

/** Pre-mapped, fitness-unit input to the phase clock (no protocol data). */
export interface LiveFrameInput {
  /** Frame timestamp, ms since epoch. */
  t: number;
  phase: LivePhase;
  /** Normalized cable extension, 0-600. */
  position: number;
  /** Instantaneous velocity, m/s. */
  velocity: number;
  /** Instantaneous force, lbs. */
  force: number;
  repInProgress: number | null;
}

/**
 * Live phase-clock: the ~10-line derivation at the heart of Phase 0. Tracks the
 * current phase and when it started so it can stamp `phaseElapsedMs` on every
 * sample and detect phase flips. Pure state machine — one instance per slot,
 * fed each classified frame in order.
 */
export class PhaseClock {
  private phase: LivePhase | null = null;
  private phaseStartedAtMs = 0;

  advance(input: LiveFrameInput): { phase: LivePhaseSignalCore; flip: LivePhaseFlipCore | null } {
    let flip: LivePhaseFlipCore | null = null;
    if (this.phase === null) {
      // First observed frame: seed the clock, no flip (nothing to flip from).
      this.phase = input.phase;
      this.phaseStartedAtMs = input.t;
    } else if (input.phase !== this.phase) {
      flip = { t: input.t, from: this.phase, to: input.phase, repIndex: input.repInProgress };
      this.phase = input.phase;
      this.phaseStartedAtMs = input.t;
    }
    const phaseElapsedMs = Math.max(0, input.t - this.phaseStartedAtMs);
    return {
      phase: {
        t: input.t,
        phase: input.phase,
        phaseElapsedMs,
        position: input.position,
        velocity: input.velocity,
        force: input.force,
        repInProgress: input.repInProgress,
      },
      flip,
    };
  }
}

/**
 * Per-slot emitter that wraps a {@link PhaseClock} + the ~20 Hz safety throttle
 * and fans derived signals into a {@link LiveSignalHub}. The bridge constructs
 * one per slot and calls `frame()` at the `onFrame` choke point; `rep()` /
 * `set()` are thin pass-throughs for the coarser lifecycle echoes.
 *
 * `slotId` (VW-48) is stamped as `slot` onto the PAYLOAD of every event this
 * instance emits, so a shared hub can carry two slots' telemetry (bilateral
 * sessions) without a consumer conflating them — the hub itself does no
 * slot-aware routing, it only fans out; demuxing on `data.slot` is the
 * consumer's job. Stamping here (rather than merging at the SSE boundary) is
 * what keeps `slot` typed all the way to the client.
 */
export class LiveSignalEmitter {
  private readonly clock = new PhaseClock();
  private lastPhaseEmitMs = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly hub: LiveSignalHub,
    private readonly slotId: string,
    private readonly minPhaseIntervalMs: number = MIN_PHASE_INTERVAL_MS,
  ) {}

  frame(input: LiveFrameInput): void {
    const { phase, flip } = this.clock.advance(input);
    // A flip always fires immediately — it's the crisp phase boundary the
    // client snaps to. Never throttled.
    // `slot` is stamped FIRST in every payload so the serialized key order is
    // identical across all emit paths (emitter-derived and the direct
    // `set-tools` lifecycle echoes). The Core types are `Omit<…, 'slot'>`, so
    // the spread can never clobber it.
    if (flip !== null) {
      this.hub.emit({ type: 'phaseflip', data: { slot: this.slotId, ...flip } });
    }
    if (input.t - this.lastPhaseEmitMs >= this.minPhaseIntervalMs) {
      this.lastPhaseEmitMs = input.t;
      this.hub.emit({ type: 'phase', data: { slot: this.slotId, ...phase } });
    }
  }

  rep(data: LiveRepSignalCore): void {
    this.hub.emit({ type: 'rep', data: { slot: this.slotId, ...data } });
  }

  set(data: LiveSetSignalCore): void {
    this.hub.emit({ type: 'set', data: { slot: this.slotId, ...data } });
  }
}
