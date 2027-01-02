// Input schemas for `set.*` tools.
//
// All set operations target the currently active set (or the live device for
// `set.start`). *Device-derived* set metadata (training mode, weight, chains,
// eccentric) is auto-populated from `state.live.snapshotDevice()` at handler
// time — accepting those as input would duplicate live device state and create
// drift between the snapshot and the stored set. The one exception is
// `set.start`'s `setPurpose`: why a set is being performed is caller *intent*
// the device can't report, so it must ride on the input.

import { z } from 'zod';

import { SlotIdSchema } from './common.js';
import { LifterLabel } from './session.js';
import { LOAD_BASES } from '../store/types.js';

/**
 * Why a set is being trained, as an input to the velocity-loss stop (VW-266).
 *
 * The literature keys the useful velocity-loss threshold to the training goal,
 * not to one constant: `strength` and `power` stop early and cheap, while
 * `hypertrophy` tolerates a much larger drop. The numbers live with the
 * resolver in `state/velocity-loss-intent.ts`; this is only the vocabulary.
 *
 * DISTINCT FROM `setPurpose`. `setPurpose` says whether a set is scored at all
 * (working / warmup / probe / technique); `intent` says what a scored set is
 * trying to buy. A warm-up and a working set can share one intent.
 */
export const TrainingIntent = z.enum(['strength', 'hypertrophy', 'power']);
export type TrainingIntent = z.infer<typeof TrainingIntent>;

/**
 * Trigger DSL — server-evaluated conditions a coach can register at
 * `set.start` time. Each spec is a discriminated union by `type` so Zod
 * errors stay clean and the bridge's evaluator can narrow on the tag without
 * extra checks.
 *
 * As of the F14/F15 rewrite, triggers are **advisory cues only**. They
 * publish a channel event (`set_target_reached`, `velocity_loss_exceeded`)
 * when the condition matches; the bridge never writes `Workout.STOP` from a
 * rep-evaluation path. The model voice-coaches the user, the user finishes
 * naturally, and the device's own disengage signal becomes the canonical
 * set close. Force-stopping mid-rep on a rep-count match ripped the cable
 * mid-eccentric on hardware (2026-05-11 capture); the user explicitly chose
 * to drop the force-stop semantics rather than refine the bandaid.
 *
 * Two trigger types:
 *   * `rep_count_reached` — fires when the Nth rep is finalized (intrinsic
 *     ECC->CONC delay applies; rep N is "done" only once rep N+1 begins).
 *   * `velocity_loss_exceeded` — fires when the just-finalized rep's peak
 *     concentric velocity drops `pct`% below the highest peak seen so far in
 *     the set. Range 1..95 — below 1% is sample noise; above 95% almost
 *     always means the lifter has stopped exercising rather than slowed.
 *     `pct` and `intent` are both optional and `set.start` resolves one
 *     threshold from them (see {@link TrainingIntent}); a spec carrying
 *     neither leans on the planned exercise's intent.
 *
 * The legacy `idle_timeout_ms` trigger has been lifted to a dedicated field
 * (`WatchConfig.inactivityTimeoutMs`) since it's the only force-close path
 * and there's only ever one per set.
 */
export const TriggerSpec = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('rep_count_reached'),
    value: z.number().int().min(1).max(100),
  }),
  z.object({
    type: z.literal('velocity_loss_exceeded'),
    pct: z.number().min(1).max(95).optional(),
    intent: TrainingIntent.optional(),
  }),
]);
export type TriggerSpec = z.infer<typeof TriggerSpec>;

/**
 * Watch config attached to a set at start time. Triggers in `notifyOn` are
 * **advisory cues only** — when they match, the bridge publishes a channel
 * event so the model can voice-coach the user, but it does **not** finalize
 * the set. The user finishes their cycle naturally; the device's own per-set
 * disengage signal becomes the canonical close in every strength mode.
 *
 * `inactivityTimeoutMs` is the only force-close path retained from the old
 * trigger DSL. When no SDK activity (`onInProgress` / `onSetSummary` /
 * rep boundary) lands for this many milliseconds, the bridge's per-set
 * watchdog finalizes the set as `partial` / `inactivity_timeout`. This is
 * a safety net for truly abandoned sets — the user has walked away and the
 * server must free the slot.
 *
 * Triggers in `notifyOn` dedupe by `(type, value-or-pct)` — registering
 * `rep_count_reached:8` twice fires once. The bridge tracks fired triggers
 * on the active set itself.
 *
 * Migration note: pre-rewrite callers passing `stopOn` get a silent no-op
 * (Zod strips unknown keys by default), which matches the new "advisory"
 * semantics. They will continue to receive `set_target_reached` cues
 * because the trigger fires on whichever array carries it; coaches that
 * relied on the auto-stop behavior must now react to the cue themselves
 * or rely on the natural device-signal close.
 */
export const WatchConfig = z.object({
  notifyOn: z.array(TriggerSpec).default([]),
  /**
   * Inactivity safety net, in milliseconds (1s..10min). When no SDK
   * activity has touched the active set for this long, the bridge's
   * watchdog finalizes the set with `partialReason='inactivity_timeout'`
   * and disengages the motor. Optional; absent ⇒ no inactivity force-close
   * (the bridge's default 90s safety net still applies via
   * `SET_INACTIVITY_TIMEOUT_MS`).
   */
  inactivityTimeoutMs: z.number().int().min(1000).max(600_000).optional(),
  /**
   * VMCP-02.63. Per-set override for the movement-class gate on the
   * `velocity_loss_exceeded` trigger. On a `pull` set the trigger is suppressed
   * by default — peak concentric velocity does not decay with fatigue on a
   * ballistic pull, so the loss figure is not a fatigue signal there — and one
   * `velocity_loss_watch_suppressed` event says so at set start.
   *
   * `force: true` re-enables the trigger for that set unchanged. It changes no
   * threshold: the configured `pct` still decides when it fires. Every other
   * movement class, and an unidentified exercise, are unaffected either way.
   */
  velocityLoss: z
    .object({
      force: z.boolean().default(false),
    })
    .optional(),
});
export type WatchConfig = z.infer<typeof WatchConfig>;

/** How a fired threshold's number was arrived at; `default` is the assumed stop on an auto-armed set nothing named a goal for. */
export type VelocityLossThresholdSource = 'explicit' | 'set_intent' | 'plan_intent' | 'default';

/**
 * A `velocity_loss_exceeded` spec after `set.start` has pinned its threshold.
 *
 * `pct` is a number here, not an optional: resolution happens once, at set
 * start, so the bridge never re-derives a threshold mid-set and the
 * suppression event can name the exact numbers it is suppressing. `intent` and
 * `thresholdSource` carry the provenance onto the fired event.
 */
export interface ResolvedVelocityLossSpec {
  type: 'velocity_loss_exceeded';
  pct: number;
  intent?: TrainingIntent;
  thresholdSource?: VelocityLossThresholdSource;
}

export type ResolvedTriggerSpec =
  | Extract<TriggerSpec, { type: 'rep_count_reached' }>
  | ResolvedVelocityLossSpec;

/** A {@link WatchConfig} as installed on an active set: thresholds pinned. */
export interface ResolvedWatchConfig extends Omit<WatchConfig, 'notifyOn'> {
  notifyOn: ResolvedTriggerSpec[];
}

/**
 * Input for `set.start`. Optional `watch` config registers server-evaluated
 * advisory triggers for the new set plus an optional inactivity timeout;
 * without it, the set has no notify semantics. Set metadata itself (training
 * mode, weight, chains, eccentric) still derives from the live device
 * snapshot at handler time.
 *
 * `setPurpose` is the one explicit set-level attribute a caller may state at
 * start time: why the set is being performed, which decides whether
 * progression scores it (see `StoredSet.setPurpose`). It's intent the device
 * snapshot can't recover — a warm-up, a probe and a working set look
 * identical to the hardware — so it rides on the input rather than the
 * snapshot. Omitted ⇒ a working set, the default path unchanged.
 *
 * `isWarmup` is the deprecated boolean it replaces. Still accepted, aliasing
 * `setPurpose: 'warmup'`; passing both with different meanings is refused as
 * `INVALID_INPUT` rather than silently resolved.
 */
export const SetPurposeSchema = z.enum(['working', 'warmup', 'probe', 'technique']);

/**
 * VW-1055. The arm or leg that does the set, for one-arm or one-leg work. It can
 * differ from the unit's side: both arms can work one unit in turn. `both` is one
 * set on one unit worked by both limbs together (a two-hand row).
 */
const LimbSchema = z.enum(['left', 'right', 'both']);

export const SetStartInput = z.object({
  watch: WatchConfig.optional(),
  slot: SlotIdSchema,
  setPurpose: SetPurposeSchema.optional(),
  isWarmup: z.boolean().optional(),
  /**
   * VW-169. Who is performing this set, overriding the session's lifter
   * default for this set only. Omitted ⇒ inherit the session default (which
   * is normally the owner).
   *
   * On the auto-arm upgrade path — a `set.start` landing on a set the server
   * already opened on the lifter's own reps — this REWRITES the in-flight
   * set's label. That call is the operator's chance to say "that was Jordan"
   * about reps that were already happening.
   */
  lifter: LifterLabel.optional(),
  /**
   * VW-1054. `2` arms both connected units with no slot named, whatever the
   * setup card says. Refused beside a `slot`.
   */
  units: z.literal(2).optional(),
  /** VW-1055. One-arm or one-leg work only; refused when two units are armed. */
  limb: LimbSchema.optional(),
});

/** Input for `set.end` — operates on the active set in the slot's `live.set`. */
export const SetEndInput = z.object({
  slot: SlotIdSchema,
});

/**
 * Input for `set.live_metrics` — returns rolling metrics for the active set
 * (rep count, last rep velocity, etc.). Operates on the slot's `live.set`.
 */
export const SetLiveMetricsInput = z.object({
  slot: SlotIdSchema,
});

/**
 * Input for `set.get` — fetches a completed set from the store. By default it
 * returns a summary: both rep counts and one row of plain numbers per rep
 * (VW-1022). `include: 'samples'` returns every persisted rep with its full
 * per-phase telemetry. Returns `SET_NOT_FOUND` when the id has no row in the
 * store. NOTE: read-only over the store, not slot-bound — sets are looked up
 * by `setId`.
 */
export const SetGetInput = z.object({
  setId: z.string().min(1),
  include: z.enum(['samples']).optional().describe("'samples' adds raw per-rep telemetry."),
});

/** The answer "four or more": a lower bound, never an exact 4 (VW-499). */
export const RIR_FOUR_OR_MORE = '4+';

/** Reps in reserve as a lifter reports them on a device set. */
export const ReportedRirSchema = z.union([
  z.number().int().min(0).max(10),
  z.literal(RIR_FOUR_OR_MORE),
]);

export type ReportedRir = z.infer<typeof ReportedRirSchema>;

/**
 * Input for `set.update` (VW-169, VW-1055, VW-1102, VW-499) — correct the intent on a STORED set:
 * the lifter who performed it, the limb that did it, or both, keep a note on it,
 * or record the reps in reserve the lifter reported for a closed working set. At
 * least one is required. Re-derives the owner's baseline for its exercise.
 *
 * The recovery path for a set that ran under the wrong label: a guest's set
 * recorded as the owner's (`lifter: 'Jordan'`), the owner's recorded as a
 * guest's (`lifter: null`), or a left-arm set stored on the right unit
 * (`limb: 'left'`). `limb: null` clears a stated limb. Only intent is editable —
 * a tool that could rewrite reps or weights would make stored history
 * unfalsifiable.
 */
export const SetUpdateInput = z.object({
  setId: z.string().min(1),
  lifter: LifterLabel.nullable().optional(),
  limb: LimbSchema.nullable().optional(),
  note: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .optional()
    .describe('A note kept with the set (VW-1102). Adds to earlier notes; never replaces one.'),
  rir: ReportedRirSchema.nullable().optional(),
});

/**
 * Input for `set.log` (VW-1039): a free-weight set the lifter reports, stored with no device.
 * `weightLbs` is what the lifter says; on a dumbbell lift it is the load in one hand.
 * `loadBasis` defaults from the lift's equipment. `lifter` absent follows the open session's
 * lifter, as a device set would; `null` is the owner.
 */
export const SetLogInput = z.object({
  exerciseId: z.string().min(1),
  weightLbs: z.number().positive().max(2000),
  reps: z.number().int().min(1).max(100),
  rir: z.number().int().min(0).max(10).optional(),
  loadBasis: z.enum(LOAD_BASES).optional(),
  setPurpose: SetPurposeSchema.optional(),
  lifter: LifterLabel.nullable().optional(),
});

/**
 * Input for `set.bar_disagreements` (VW-1102): bar sets whose two units counted differently,
 * over the last `days` (default 90), optionally for one exercise.
 */
export const SetBarDisagreementsInput = z.object({
  days: z.number().int().min(1).max(3650).optional(),
  exerciseId: z.string().min(1).optional(),
});

/** Input for `set.log_undo`: today's last logged set for that lifter, never a device set. */
export const SetLogUndoInput = z.object({
  lifter: LifterLabel.nullable().optional(),
});
