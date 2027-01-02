// The shapes the three coaching rules share (VW-1300): draft a block, propose next week's changes
// one by one, and roll into the next block.
//
// The rules are plain functions: data in, data out. Nothing here has a clock, a random id or a
// store, so a caller passes today's date in and adds row ids when it stores a result.
//
// Two habits run through every type:
// - a load never travels without its scale, because 140 on a shared bar is 70 on each unit;
// - "not asked" and "not known" have their own value, never one that looks like an answer.
//
// Dates are local 'YYYY-MM-DD'. Week numbers count from 1, so "week 2" is `2`.

import type { DeloadLadderInput } from '../analytics/deload-ladder.js';
import type { FeelerStart } from '../analytics/feeler-ramp.js';
import type { ReEntryRead } from '../analytics/re-entry.js';
import type { SourceKind, SourcedValue } from '../coach-copy/fragments.js';
import type { TitanMuscleGroup } from '../exercises/muscle-map.js';
import type { PlacedBlock } from '../plan/block-placement.js';
import type { LiftUnits } from '../plan/lift-units.js';
import type { PlanWarning } from '../plan/lint-plan.js';
import type { StoredReturnClearance } from '../profile/return-clearance.js';
import type { Tier, TierConfidence, TierSource } from '../profile/tier.js';
import type { COMMITMENT_WEEKDAYS } from '../schemas/accountability.js';
import type { DietPhase } from '../store/diet-phase.js';
import type {
  PlannedWeightScale,
  StoredPriorityKind,
  StoredPriorityLevel,
  StoredSet,
} from '../store/types.js';
import type { CoachNumberKey } from './numbers.js';

// --- labels ---

/** How far a number can be trusted: a source states it, we read it out of one, or we picked it. */
export type Basis = 'sourced' | 'inferred' | 'our_choice';

/**
 * A number with its label. The pairing is closed: a number we picked cannot carry a citation, and
 * a sourced or inferred one cannot go without.
 */
export type CoachNumber<T> =
  | (SourcedValue<T> & {
      readonly basis: 'sourced' | 'inferred';
      readonly sourceKind: Exclude<SourceKind, 'engineering-default'>;
    })
  | (SourcedValue<T> & {
      readonly basis: 'our_choice';
      readonly sourceKind: 'engineering-default';
    });

export interface Reason {
  /** Stable and machine-read, e.g. `days_reliable_caps_wanted`. */
  readonly code: string;
  /** One line a person can read. */
  readonly text: string;
  /** Every number the text rests on, so a screen can show its label. */
  readonly numbers: readonly CoachNumberKey[];
  /** What the text was made from, when a plan row may keep it (`load-reasons.ts`). */
  readonly data?: Readonly<Record<string, unknown>>;
}

/** Something the rule needed and was not told. Never filled in with a default silently. */
export interface Unknown {
  /** The input field that is missing, e.g. `gear`. */
  readonly field: string;
  readonly text: string;
  /** The question to put to the lifter, when asking would settle it. */
  readonly ask?: string;
}

// --- loads ---

/** `bar_total` is both units together and always even; `each_unit` is one unit's setting. */
export type LoadScale = PlannedWeightScale | 'free_weight';

export interface ScaledLbs {
  readonly lbs: number;
  readonly scale: LoadScale;
}

export const LOAD_RULES = [
  'last_working_sets',
  'weekly_step',
  'return_window',
  'climb_back',
  'lift_gap',
  'last_block',
] as const;

/** The rule that set a load, and the lifted sets it came from. */
export interface LoadSource {
  readonly rule: (typeof LOAD_RULES)[number];
  /** The day those sets were done. */
  readonly on: string;
  /** What was lifted then, in the same scale as the load. Never a best or an estimated maximum. */
  readonly liftedLbs: number;
}

/** A load with lifted sets behind it. The only kind that may become a working load. */
export interface KnownLoad extends ScaledLbs {
  readonly kind: 'known';
  readonly from: LoadSource;
}

/** Weeks 2 and on: an estimate for the screen. It never reaches a unit. */
export interface ProjectedLoad extends ScaledLbs {
  readonly kind: 'projected';
}

/** No usable history: the lifter finds the weight in steps. `start` is a test set, not a load. */
export interface FindItLoad {
  readonly kind: 'find_it';
  readonly start: FeelerStart | null;
  readonly topSetRir: number;
}

/** Weeks 2 and on of a {@link FindItLoad} lift: no number until week 1 is done. */
export interface AfterWeekOneLoad {
  readonly kind: 'after_week_one';
}

export interface HeldLoad {
  readonly kind: 'held';
  readonly why: 'not_cleared' | 'setup_unreadable';
}

export type Load = KnownLoad | ProjectedLoad | FindItLoad | AfterWeekOneLoad | HeldLoad;

/** What a lift can open on: anything but an estimate. */
export type StartingLoad = KnownLoad | FindItLoad | HeldLoad;

// --- what every rule is told ---

export type Weekday = (typeof COMMITMENT_WEEKDAYS)[number];

/** What a lifter can ask to avoid. A movement only: never a diagnosis or a body part's history. */
export const MOVEMENTS = [
  'press_overhead',
  'press_flat',
  'pull_overhead',
  'row',
  'squat',
  'hinge',
  'elbow_bend',
  'elbow_straighten',
  'raise_side',
  'trunk_twist',
  'trunk_bend',
  /** Flies. */
  'arms_across',
  'raise_front',
  /** Rear-delt fly and face pull. */
  'pull_apart',
  /** Straight-arm pulldown. */
  'sweep_down',
  'kick_back',
  /** Leg out to the side, or in across the body. */
  'hip_side',
  /** Leg curl. */
  'knee_bend',
  /** Knee extension. */
  'knee_straighten',
  'calf_raise',
  /** Wrist curl. */
  'wrist_bend',
] as const;

export type Movement = (typeof MOVEMENTS)[number];

export type FreeWeight = 'barbell' | 'safety_squat_bar' | 'dumbbell' | 'machine';

/** A shared bar needs two units, so one unit with a bar cannot be written. */
export type Gear = { readonly freeWeights: readonly FreeWeight[] } & (
  | { readonly units: 0 | 1; readonly bar: false }
  | { readonly units: 2; readonly bar: boolean }
);

/** What a lift may need beside a unit, a bar or a free weight. */
export const ATTACHMENTS = [
  'ankle_strap',
  'belt',
  'bench',
  'handle',
  'low_block',
  'rope',
  'straight_bar',
  'thigh_strap',
  'v_bar',
] as const;

export type Attachment = (typeof ATTACHMENTS)[number];

/** A missing key: not answered, which is neither yes nor no. */
export type AttachmentAnswers = Readonly<Partial<Record<Attachment, boolean | undefined>>>;

/** Any one of these will do. */
export type AttachmentNeed = readonly Attachment[];

export interface CoachPriority {
  readonly kind: StoredPriorityKind;
  readonly ref: string;
  readonly level: StoredPriorityLevel;
  readonly blocksHeld: number;
}

/** One day's work on one lift. */
export interface LiftSession {
  readonly sessionId: string;
  readonly on: string;
  /** The heaviest working load. `null` when no load or no scale is on record. */
  readonly top: ScaledLbs | null;
  /** The lift's completed sets, as `computeProgressionDelta` takes them. Empty: started, none done. */
  readonly sets: readonly StoredSet[];
}

/** What `swapCheckOf` calls a lift's trend. Written out here: its file leads to the server's. */
export type SwapTrend = 'progressing' | 'flat' | 'declining' | 'too_little_history';

/** What was really lifted on one lift. */
export interface LiftHistory {
  readonly exerciseId: string;
  /** How the lift uses the units today. `unreadable` holds its load. */
  readonly units: LiftUnits;
  /** Oldest first. A day the lift was planned and not started has no entry. */
  readonly sessions: readonly LiftSession[];
  /** What `swapCheckOf` read from the top loads. `too_little_history` has no slope. */
  readonly trend: {
    readonly trend: SwapTrend;
    readonly slopeLbsPerWeek: number | null;
    readonly windowDays: number | null;
  };
}

/** An ended block in brief. */
export interface PastBlock {
  readonly blockId: string;
  readonly trainingDays: number;
  readonly hardWeeks: number;
  readonly hadEasyWeek: boolean;
  /** A light block: it does not count towards the next one. */
  readonly light: boolean;
  readonly plannedDays: number;
  readonly doneDays: number;
  readonly exerciseIds: readonly string[];
}

export interface CoachInput {
  readonly today: string;
  readonly tier: Tier;
  readonly tierConfidence: TierConfidence;
  readonly tierSource: TierSource;
  /** Days a week the lifter can definitely make, not the days they hope for. */
  readonly daysReliable?: number;
  /** Absent: the rule uses `sessionMinutes` in `numbers.ts`. */
  readonly sessionMinutes?: number;
  readonly weekdays?: readonly Weekday[];
  /** Seeds the advanced set count. Absent: an `Unknown`. */
  readonly reportedSetsPerMuscle?: number;
  readonly priorities: readonly CoachPriority[];
  /** `null`: not asked. */
  readonly gear: Gear | null;
  /** `null`: not asked. `[]`: nothing to avoid. */
  readonly avoid: readonly Movement[] | null;
  /** Absent: none answered. */
  readonly attachments?: AttachmentAnswers;
  readonly clearance?: StoredReturnClearance;
  readonly dietPhase?: DietPhase;
  /** The return window. `null`: no read was possible, which is not "no break". */
  readonly returning: ReEntryRead | null;
  /** Distinct local training days, oldest first. The climb-back after a window reads them. */
  readonly trainingDays: readonly string[];
  readonly lifts: readonly LiftHistory[];
  /** Ended blocks, oldest first. */
  readonly pastBlocks: readonly PastBlock[];
}

// --- rule 1: draft a block ---

export type BlockGoal = 'hypertrophy' | 'strength';

/** What a rollover hands the next draft. */
export interface CarryOver {
  readonly fromBlockId: string;
  readonly hardWeeks: number;
  readonly light: boolean;
  readonly lifts: readonly {
    readonly exerciseId: string;
    /** Absent: as many as a first block gets. */
    readonly sets?: number;
    readonly load: StartingLoad;
    /** The top of its rep range when the block ended. Fewer reps now make the same load light. */
    readonly repsHigh?: number;
    /** The lift it takes the place of. */
    readonly insteadOf?: string;
  }[];
  /** Lifts the next block must not pick, whatever their history. */
  readonly leftOut?: readonly string[];
}

export interface BlockDraftInput extends CoachInput {
  readonly goal: BlockGoal;
  /** A local Monday. */
  readonly startsOn: string;
  readonly endsBy?: string;
  readonly placed: readonly PlacedBlock[];
  readonly daysWanted?: number;
  /** From a rollover only. */
  readonly carry?: CarryOver;
}

export interface DraftLift {
  readonly exerciseId: string;
  readonly sets: number;
  readonly repsLow: number;
  readonly repsHigh: number;
  /** `null`: this tier does not track reps in reserve. */
  readonly rir: number | null;
  readonly restSec: number;
  readonly load: Load;
  /** What it needs that nobody has said the lifter has. Absent: nothing to ask. */
  readonly unconfirmed?: readonly AttachmentNeed[];
}

export interface DraftDay {
  readonly weekday: Weekday;
  readonly name: string;
  readonly minutes: number;
  readonly lifts: readonly DraftLift[];
}

export interface DraftWeek {
  /** From 1. */
  readonly index: number;
  readonly easy: boolean;
  readonly days: readonly DraftDay[];
}

/** The choices made once for the block. `ramp` is how weeks 2 and on follow from week 1. */
export type BlockChoice = 'days' | 'weekdays' | 'split' | 'length' | 'easy_week' | 'ramp';

export type LiftChoice = 'pick' | 'sets' | 'reps' | 'rir' | 'rest' | 'load';

/** `lift/Monday/cable-row/sets`. Week 1 only: later weeks follow from `ramp` and `easy_week`. */
export type LiftChoicePath = `lift/${Weekday}/${string}/${LiftChoice}`;

/** One reason per choice. The block's own six are required; a lift's are looked up by path. */
export type DraftReasons = Readonly<
  Record<`block/${BlockChoice}`, Reason> & Record<LiftChoicePath, Reason>
>;

export interface BlockDraft {
  readonly weeks: readonly DraftWeek[];
  readonly reasons: DraftReasons;
  readonly unknowns: readonly Unknown[];
  /** Muscles no allowed lift trains as the rules want. */
  readonly gaps: readonly { readonly muscle: TitanMuscleGroup; readonly text: string }[];
  /** Straight from the plan checks. */
  readonly warnings: readonly PlanWarning[];
  readonly rulesVersion: string;
}

export type DraftResult =
  | { readonly ok: true; readonly draft: BlockDraft }
  | { readonly ok: false; readonly why: Reason; readonly needs: readonly Unknown[] };

// --- rule 2: next week's changes ---

/** A stored plan row's weight. A row may predate scales, and then it gives no number to step from. */
export interface PlannedWeight {
  readonly lbs: number;
  readonly scale: LoadScale | null;
}

/** A stored plan row. Unlike a draft's, any field may be one nobody filled in. */
export interface PlannedLift {
  readonly rowId: string;
  readonly exerciseId: string;
  readonly sets: number;
  readonly repsLow: number | null;
  readonly repsHigh: number | null;
  readonly rir: number | null;
  readonly restSec: number | null;
  readonly weight: PlannedWeight | null;
}

export interface PlannedDay {
  readonly dayId: string;
  /** `null`: the day has no weekday, so it cannot be called missed until its week ends. */
  readonly weekday: Weekday | null;
  readonly name: string;
  readonly lifts: readonly PlannedLift[];
}

export interface PlannedWeek {
  /** From 1. */
  readonly index: number;
  /** A local Monday. */
  readonly startsOn: string;
  readonly easy: boolean;
  readonly days: readonly PlannedDay[];
}

/** A workout that was started. A planned day with no `DoneDay` was missed, which is not a failed day. */
export interface DoneDay {
  /** `null`: a workout outside the plan. */
  readonly dayId: string | null;
  readonly sessionId: string;
  readonly on: string;
}

/** What the lifter said. A joint report never says what is wrong, only which lift and how it felt. */
export type LifterReport = { readonly on: string } & (
  | { readonly kind: 'joint'; readonly exerciseId: string; readonly sharp: boolean }
  | { readonly kind: 'dislike'; readonly exerciseId: string }
  /** The lifter asked to change a lift, which is what allows a stall swap inside a block. */
  | { readonly kind: 'swap_request'; readonly exerciseId: string }
  | {
      readonly kind: 'recovery';
      readonly muscle: TitanMuscleGroup;
      /** Before the muscle's next session: with time to spare, just in time, or not. */
      readonly value: 'recovered_early' | 'recovered_on_time' | 'still_sore';
    }
);

export interface WeekInput extends CoachInput {
  readonly plan: readonly PlannedWeek[];
  /** The index of the week that just finished. The changes are for the one after it. */
  readonly finished: number;
  readonly done: readonly DoneDay[];
  readonly reports: readonly LifterReport[];
  /** `reEntryActive` must be stated: a light return week would otherwise read as fatigue. */
  readonly fatigue: DeloadLadderInput & { readonly reEntryActive: boolean };
  readonly answered: readonly {
    readonly key: string;
    readonly response: 'accepted' | 'declined';
  }[];
}

interface WeekChangeBase {
  /** Same change on the same evidence, same key: a declined one is not offered again. */
  readonly key: string;
  readonly reason: Reason;
  /** Session ids and report dates the change rests on. */
  readonly evidence: readonly string[];
  /** Fingerprint of the plan rows it touches. If they changed since, the change is refused. */
  readonly basedOn: string;
}

/** An offer to edit the plan. Accepting one never sets a weight on a unit. */
export type WeekChange = WeekChangeBase &
  (
    | {
        readonly kind: 'load';
        readonly exerciseId: string;
        readonly from: PlannedWeight | null;
        readonly to: KnownLoad;
        /** Reps to add to both ends of the range on every row of the lift, or to take off. */
        readonly repsBy?: number;
      }
    | {
        readonly kind: 'reps' | 'sets';
        readonly exerciseId: string;
        readonly dayId: string;
        readonly from: number;
        readonly to: number;
      }
    | {
        readonly kind: 'swap';
        readonly from: string;
        readonly to: string;
        readonly load: StartingLoad;
      }
    | {
        readonly kind: 'easy';
        readonly scope: 'session' | 'half_week' | 'week';
        readonly muscles: readonly TitanMuscleGroup[];
      }
    /** `to` is a date in the same week. */
    | { readonly kind: 'move_day'; readonly dayId: string; readonly to: string }
    | { readonly kind: 'drop_day'; readonly dayId: string }
  );

export interface WeekProposal {
  /** At most one per lift, and any mix of them leaves a valid week. */
  readonly changes: readonly WeekChange[];
  /** Why something stays as it is, when that is worth saying. */
  readonly kept: readonly Reason[];
  readonly unknowns: readonly Unknown[];
}

// --- rule 3: roll into the next block ---

/** Only `missed` is a miss. The last two say the goal could not be judged. */
export type GoalVerdict = 'met' | 'missed' | 'too_little_data' | 'not_measurable';

/** A goal as the goal read model judged it. */
export interface GoalResult {
  readonly ref: string;
  readonly verdict: GoalVerdict;
  readonly start?: number;
  readonly end?: number;
}

export interface RolloverInput extends CoachInput {
  readonly blockId: string;
  readonly goal: BlockGoal;
  readonly plan: readonly PlannedWeek[];
  readonly done: readonly DoneDay[];
  readonly reports: readonly LifterReport[];
  readonly goals: readonly GoalResult[];
  /** Answers to the block's weekly changes. They say which weeks were eased. */
  readonly answered: WeekInput['answered'];
  /** Offers the lifter has said yes to. */
  readonly chosen?: {
    readonly lightBlock?: boolean;
    readonly days?: number;
    /** `ref` is the priority it changes, and `to` the muscle to put first instead. */
    readonly priority?: { readonly ref: string; readonly to: string };
  };
  /** The next block's local Monday, and the blocks already placed around it. */
  readonly nextStartsOn: string;
  readonly placed: readonly PlacedBlock[];
}

/** Something to put to the lifter. None of it is in `next` until they say yes. */
export type RolloverOffer = { readonly reason: Reason } & (
  | { readonly kind: 'light_block'; readonly weeks: number }
  /** `held`: the blocks in a row it has been first. */
  | { readonly kind: 'change_priority'; readonly ref: string; readonly held: number }
  | { readonly kind: 'days'; readonly from: number; readonly to: number }
);

export interface RolloverResult {
  readonly goals: readonly (GoalResult & { readonly reason: Reason })[];
  readonly lifts: readonly {
    readonly exerciseId: string;
    readonly trend: SwapTrend;
    readonly keep: boolean;
    readonly reason: Reason;
  }[];
  readonly attendance: { readonly planned: number; readonly done: number };
  readonly offers: readonly RolloverOffer[];
  /** What accepting the draft does to the priorities as well, to be said before the yes. */
  readonly priorityChange: {
    readonly from: string;
    readonly to: string;
    readonly reason: Reason;
  } | null;
  /** Editable before drafting. */
  readonly next: BlockDraftInput;
  /** `draftBlock(next)`, never a second drafter. */
  readonly draft: DraftResult;
}
