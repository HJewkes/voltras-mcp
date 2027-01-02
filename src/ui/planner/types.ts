// What the Today, Program, Build a block, Review and Progress screens read, and each answer they
// send (VW-1298). Plain data: no store, no clock and no React, so the app and the web can share it.
//
// Loads, reasons, unknowns and proposed changes are the coaching rules' own types. This file adds
// what a screen needs beside them: a lift's name, what its number counts, and what was answered.
//
// Three habits run through every type:
// - a load never travels without what its number counts, because three meanings of "20 lb" can
//   stand on one screen;
// - an estimate, a weight still to find and a number nobody can read each have their own `kind`,
//   so none of them can be taken for a settled load;
// - `null` means not known, and never zero. Each field that can be null says so.
//
// Dates are local 'YYYY-MM-DD'. Week numbers count from 1.

import type {
  Attachment,
  AttachmentAnswers,
  AttachmentNeed,
  BlockGoal,
  FreeWeight,
  Gear,
  GoalVerdict,
  Load,
  Movement,
  Reason,
  RolloverOffer,
  ScaledLbs,
  Unknown,
  WeekChange,
  Weekday,
} from '../../coaching/types.js';
import type { TitanMuscleGroup } from '../../exercises/muscle-map.js';
import type { UnitsJoined } from '../../plan/units-joined.js';
import type { TargetLoadBasis } from '../../store/types.js';

// --- loads ---

/**
 * What a load's number counts. The rules' scale says `free_weight` for both a dumbbell, where the
 * number is for one of the two, and a barbell, where it is all of it. A screen has to tell them
 * apart, so the pair travels together.
 */
export type ReadAs =
  | { readonly scale: 'each_unit'; readonly reads: 'each_unit' }
  | { readonly scale: 'bar_total'; readonly reads: 'bar_total' }
  | { readonly scale: 'free_weight'; readonly reads: 'each_dumbbell' | 'whole_weight' };

export type LoadReading = ReadAs['reads'];

/** A number of pounds with what it counts. */
export type ReadLbs = ScaledLbs & ReadAs;

type WithReading<L> = L extends ScaledLbs ? L & ReadAs : L;

/** A number written in the plan, or set by the lifter, with no lifted sets on record behind it. */
export type ChosenLoad = ReadLbs & { readonly kind: 'chosen' };

/** An older plan row with a number and no word on what it counts. Never shown as a plain load. */
export interface UnclearLoad {
  readonly kind: 'unclear';
  readonly lbs: number;
  /** `each_or_pair`: for two dumbbells. The lifter can say, with `say_basis`. */
  readonly asks: 'each_or_pair' | 'each_or_total';
}

/** The plan holds no number, and nobody said to find one. */
export interface NotSetLoad {
  readonly kind: 'not_set';
}

/**
 * A planned load. `known` and `chosen` are settled. `projected` is an estimate and is always shown
 * as one. `find_it`, `after_week_one`, `held` and `not_set` have no number.
 */
export type PlanLoad = WithReading<Load> | ChosenLoad | UnclearLoad | NotSetLoad;

// --- lifts ---

export interface Lift {
  readonly exerciseId: string;
  readonly name: string;
  readonly muscles: readonly TitanMuscleGroup[];
  /** `null`: done on the units. Otherwise the lifter logs each set by hand. */
  readonly freeWeight: FreeWeight | null;
}

/** Against the last time the lift was done. `not_known`: there is nothing to compare it with. */
export type SinceLast =
  | { readonly kind: 'not_known' | 'same' }
  | { readonly kind: 'load'; readonly byLbs: number }
  | { readonly kind: 'sets'; readonly by: number };

/** One lift of a planned day. */
export interface PlanLift {
  readonly rowId: string;
  readonly lift: Lift;
  readonly sets: number;
  /** `null`: the plan does not say. */
  readonly repsLow: number | null;
  readonly repsHigh: number | null;
  readonly load: PlanLoad;
  readonly since: SinceLast;
  /** `null`: nobody wrote one down, as on an older plan. */
  readonly reason: Reason | null;
}

export interface DoneSet {
  readonly reps: number;
  /** `null`: no load was recorded. */
  readonly load: ReadLbs | null;
  /** Reps the lifter said were left. `null`: not asked or not answered. */
  readonly repsLeft: number | null;
}

/** A lift's sets on one day. */
export interface LiftDay {
  readonly on: string;
  readonly sessionId: string;
  readonly sets: readonly DoneSet[];
  /** `null`: no set had a load. */
  readonly top: DoneSet | null;
  /** What its best set says one rep could lift. `null`: no set had a load. */
  readonly bestSingle: ReadLbs | null;
  /** An easy week. Charts and records leave it out. */
  readonly isEasy: boolean;
  readonly isRecord: boolean;
}

export interface SwapOption {
  readonly lift: Lift;
  /** Why it fits. */
  readonly reason: Reason;
  readonly load: PlanLoad;
}

// --- the plan ---

/** `missed` was not answered yet. `skipped` is the lifter's own choice, so it is never a miss. */
export type DayStatus = 'done' | 'today' | 'missed' | 'skipped' | 'planned';

export interface PlanDay {
  readonly dayId: string;
  readonly name: string;
  /** The day it is on now. `null`: the plan gives it no day. */
  readonly on: string | null;
  /** The day the plan first gave it. It differs from `on` once the day has moved. */
  readonly plannedOn: string | null;
  readonly status: DayStatus;
  readonly lifts: readonly PlanLift[];
  /** An estimate for a planned day, the real length for a done one. `null`: not known. */
  readonly minutes: number | null;
  /** The workout that did it. `null`: none yet. */
  readonly sessionId: string | null;
}

export type WeekKind = 'normal' | 'easy' | 'away' | 'return';

export interface PlanWeek {
  readonly weekId: string;
  /** `null` for a week the block did not plan: away, or on the way back. */
  readonly index: number | null;
  readonly kind: WeekKind;
  readonly startsOn: string;
  readonly endsOn: string;
  /** What is different about this week, such as how light a return week is. */
  readonly note: Reason | null;
  readonly days: readonly PlanDay[];
  /** The most planned sets first. A skipped day counts for nothing. */
  readonly muscles: readonly MuscleSets[];
}

export type BlockStatus = 'done' | 'now' | 'next';

export interface BlockSummary {
  readonly blockId: string;
  readonly name: string;
  /** `null`: nobody said, as on an imported block. */
  readonly goal: BlockGoal | null;
  readonly startsOn: string;
  readonly endsOn: string;
  readonly status: BlockStatus;
}

export interface Attendance {
  readonly done: number;
  readonly planned: number;
  /** Sets done. */
  readonly sets: number;
}

/** What a block gave one lift: its first top set, then its best. */
export interface LiftGain {
  readonly lift: Lift;
  /** `null`: the lift was never done in the block. */
  readonly first: DoneSet | null;
  readonly best: DoneSet | null;
  /** `null`: not judged. */
  readonly reason: Reason | null;
}

export interface FreeDay {
  readonly on: string;
  /** The workout beside it that trains the same muscles. `null`: none does. */
  readonly nextTo: string | null;
}

// --- Today ---

/** A lift of today's workout, with today's own changes applied. */
export interface TodayLift extends PlanLift {
  /** The planned lift this one stands in for, today only. `null`: it is the planned one. */
  readonly insteadOf: Lift | null;
  readonly swaps: readonly SwapOption[];
  /** How its two units are joined. `null`: it uses one unit or none, or nobody has said. */
  readonly joined: UnitsJoined | null;
  /** The step one tap on load makes. */
  readonly stepLbs: number;
  /** The last time it was done, before today. `null`: never. */
  readonly last: LiftDay | null;
  /** Twelve weeks, oldest first. */
  readonly recent: readonly LiftDay[];
  /** Sets logged by hand today. */
  readonly logged: readonly DoneSet[];
}

export interface TodayWorkout extends Omit<PlanDay, 'lifts'> {
  readonly lifts: readonly TodayLift[];
  readonly isShort: boolean;
  /** Lifts the short day leaves out, or would. The first to go comes first. */
  readonly shortDrops: readonly Lift[];
  /** Why those and not others. `null`: the day has nothing to spare. */
  readonly shortReason: Reason | null;
  /** The day's sets before any change made for today. */
  readonly plannedSets: number;
  /** The same workout the time before. `null`: never done. */
  readonly lastTime: PastWorkout | null;
}

/** Sets a muscle gets today, and in this week: what is done, today, and the days still to come. */
export interface MuscleToday {
  readonly muscle: TitanMuscleGroup;
  readonly today: number;
  readonly week: number;
}

/** Something Today says first. Each one leads somewhere or asks for one answer. */
export type TodayNews =
  | {
      readonly kind: 'missed_day';
      readonly day: PlanDay;
      /** Days left this week with nothing on them, the best one first. */
      readonly freeDays: readonly FreeDay[];
      /** The muscle a skip costs most. `null`: none to name. */
      readonly skipCosts: {
        readonly muscle: TitanMuscleGroup;
        readonly planned: number;
        readonly left: number;
      } | null;
    }
  | { readonly kind: 'day_changed'; readonly day: PlanDay }
  | {
      readonly kind: 'back_after_break';
      readonly daysOff: number;
      readonly blockId: string;
      readonly blockEndsOn: string;
      /** How this week is loaded, then how the next ones climb. */
      readonly reasons: readonly Reason[];
    }
  | { readonly kind: 'block_finished'; readonly block: BlockSummary }
  | { readonly kind: 'next_block_set'; readonly block: BlockSummary };

/**
 * What Today says of the weekly review. It is a page of its own because working it out is slow, and
 * the workout must not wait for it. `none`: there is no review to speak of.
 */
export type ReviewNews =
  | { readonly kind: 'review_due'; readonly week: number; readonly changes: number }
  | { readonly kind: 'review_done'; readonly week: number };

export interface TodayView {
  readonly today: string;
  readonly news: readonly TodayNews[];
  /** `null`: a rest day. */
  readonly workout: TodayWorkout | null;
  readonly muscles: readonly MuscleToday[];
  /** `null`: no plan covers today. */
  readonly week: PlanWeek | null;
  /** The next planned day after today. */
  readonly next: PlanDay | null;
  readonly bodyweight: BodyweightNow;
}

// --- Program ---

export interface ProgramView {
  readonly today: string;
  /** Oldest first. Gaps between blocks are real, so a year bar keeps them. */
  readonly blocks: readonly BlockSummary[];
}

export interface BlockView {
  readonly today: string;
  readonly block: BlockSummary;
  readonly weeks: readonly PlanWeek[];
  /** What a finished block gave. `null` while it runs or waits. */
  readonly result: {
    readonly attendance: Attendance;
    readonly gains: readonly LiftGain[];
  } | null;
}

/** One planned workout, with what moving it would mean. */
export interface WorkoutView {
  readonly today: string;
  readonly block: BlockSummary;
  readonly week: PlanWeek;
  readonly day: PlanDay;
  /** What was done. `null`: not done. */
  readonly done: PastWorkout | null;
  readonly freeDays: readonly FreeDay[];
  /** By lift of this day: every row in the plan that asks "each or pair?", this day's own too. */
  readonly unsaid: Readonly<Record<string, readonly string[]>>;
}

// --- Build a block ---

/** What can come first. The source turns an area into the rules' priorities. */
export type MuscleArea = 'chest' | 'back' | 'legs' | 'shoulders' | 'arms';

/** The five answers. */
export interface BlockAnswers {
  readonly goal: BlockGoal;
  readonly days: number;
  /** Two at most. */
  readonly first: readonly MuscleArea[];
  /** `null`: not asked, and then no block is drafted. */
  readonly gear: Gear | null;
  /** `null`: not asked. The block is drafted, and cannot be used until this is answered. */
  readonly avoid: readonly Movement[] | null;
  /** A missing one is not answered: lifts that need it stay, and say so. `false` rules them out. */
  readonly attachments: AttachmentAnswers;
  /** A local Monday. */
  readonly startsOn: string;
  readonly weeks: number;
}

export interface DraftLiftView extends PlanLift {
  readonly stepLbs: number;
  readonly swaps: readonly SwapOption[];
  readonly isChanged: boolean;
  /** What it needs that the lifter has not answered for. Empty: nothing to ask. */
  readonly unconfirmed: readonly AttachmentNeed[];
}

export interface DraftDayView {
  readonly name: string;
  readonly weekday: Weekday;
  readonly on: string;
  readonly minutes: number;
  readonly lifts: readonly DraftLiftView[];
}

export interface DraftWeekView {
  readonly index: number;
  readonly isEasy: boolean;
  readonly startsOn: string;
  /** The same days and the same lifts in every week, in the same order. */
  readonly days: readonly DraftDayView[];
}

export interface DraftView {
  readonly name: string;
  readonly goal: BlockGoal;
  readonly startsOn: string;
  readonly endsOn: string;
  readonly weeks: readonly DraftWeekView[];
  /** The week with the most sets, and what each muscle gets in it, the most first. */
  readonly busiestWeek: {
    readonly index: number;
    readonly muscles: readonly { readonly muscle: TitanMuscleGroup; readonly sets: number }[];
  };
  /** Muscles the rules could not fill, in words. */
  readonly gaps: readonly string[];
  /** What the rules were not told. Attachments are not here: the lift that needs one says so. */
  readonly unknowns: readonly Unknown[];
  /** Why it cannot be used yet. `null`: it can. */
  readonly blockedBy: Reason | null;
}

export interface BuildView {
  readonly answers: BlockAnswers;
  /**
   * What to ask about: all that a lift may need, of the lifts that fit the gear and the movements
   * to avoid. Empty: leave the question out.
   */
  readonly attachments: readonly Attachment[];
  /** Mondays the block could start on. */
  readonly starts: readonly string[];
  /** Days a week actually trained. `null`: too little history to say. */
  readonly usualDays: number | null;
  /** What the answers make, or why they make nothing. */
  readonly preview: DraftView | { readonly needs: readonly Unknown[] };
}

// --- Reviews ---

/** One lift, this week against the last. `not_known`: one of the two has nothing to compare. */
export interface LiftCompared {
  readonly lift: Lift;
  readonly now: readonly DoneSet[];
  readonly before: readonly DoneSet[];
  readonly way: 'up' | 'same' | 'down' | 'not_known';
}

export type YesNo = 'accepted' | 'declined';

export interface OfferedChange {
  readonly change: WeekChange;
  /** The lift it changes. `null` for a change to days or to the whole week. */
  readonly lift: Lift | null;
  /** The lift a swap brings in. `null`: it is not a swap. */
  readonly swapTo: Lift | null;
  /** The day it is about. `null`: no single day. */
  readonly day: { readonly name: string; readonly on: string | null } | null;
  /** What a changed load, or the load of a swap, counts. `null`: it has no load. */
  readonly reads: LoadReading | null;
  /** What "no" means, such as "Stay at 135 lb". */
  readonly ifDeclined: string;
  /** `null`: not answered, and then next week stays as it was planned. */
  readonly answer: YesNo | null;
}

export interface WeekReviewView {
  readonly week: number;
  readonly startsOn: string;
  readonly endsOn: string;
  readonly attendance: Attendance;
  readonly changes: readonly OfferedChange[];
  readonly kept: readonly Reason[];
  readonly unknowns: readonly Unknown[];
  readonly lifts: readonly LiftCompared[];
  readonly isSettled: boolean;
}

export interface LiftGoal {
  readonly goalId: string;
  readonly lift: Lift;
  readonly target: { readonly load: ReadLbs; readonly reps: number };
  /** `null`: nothing was done towards it. */
  readonly best: DoneSet | null;
  /** `open` while its block runs. */
  readonly verdict: GoalVerdict | 'open';
  /** `null`: not judged. */
  readonly pace: 'on_track' | 'behind' | null;
  readonly days: readonly LiftDay[];
}

export interface BlockEndView {
  readonly block: BlockSummary;
  readonly attendance: Attendance;
  readonly goals: readonly LiftGoal[];
  readonly gains: readonly LiftGain[];
}

/** What the rules put to the lifter about the next block, with what a screen needs to take it. */
export type NextBlockOffer =
  | Extract<RolloverOffer, { kind: 'light_block' | 'days' }>
  | (Extract<RolloverOffer, { kind: 'change_priority' }> & {
      /** The blocks in a row it has been first. */
      readonly held: number;
      /** `ref` in words, as it stands inside a sentence: "back". A priority can be a lift too. */
      readonly name: string;
      /** What can come first instead. Never what already does. */
      readonly choices: readonly MuscleArea[];
    });

export interface NextBlockView {
  /** The three or four things that change, each with its reason. */
  readonly headlines: readonly {
    readonly title: string;
    readonly reason: Reason;
    /** The offer this change came from, as it was taken. `null`: the rules' own change. */
    readonly taken: TakenOffer | null;
  }[];
  readonly offers: readonly NextBlockOffer[];
  readonly draft: DraftView;
  readonly isApproved: boolean;
}

// --- Progress ---

export interface PastWorkoutSummary {
  readonly sessionId: string;
  readonly on: string;
  readonly name: string;
  /** `null`: not known. */
  readonly part: 'upper' | 'lower' | 'full' | null;
  readonly sets: number;
  /** `null`: not known. */
  readonly minutes: number | null;
  readonly isEasy: boolean;
}

export interface PastWorkout extends PastWorkoutSummary {
  readonly reps: number;
  /** Load times reps, with both dumbbells counted. `null`: a set had no load. */
  readonly liftedLbs: number | null;
  readonly lifts: readonly { readonly lift: Lift; readonly sets: readonly DoneSet[] }[];
}

export interface LiftRecord {
  readonly lift: Lift;
  /** `null`: no load was ever recorded. */
  readonly heaviest: { readonly on: string; readonly set: DoneSet } | null;
  /** The most one rep could lift, worked out from a set. It is never a planned load. */
  readonly bestSingle: {
    readonly on: string;
    readonly from: DoneSet;
    readonly estimate: ReadLbs;
  } | null;
  /** Its best single came in the last 30 days. */
  readonly isNew: boolean;
}

/** Sets done and planned. It never says "enough": no rule can. */
export interface MuscleSets {
  readonly muscle: TitanMuscleGroup;
  readonly done: number;
  /** `null`: no plan covered the week. */
  readonly planned: number | null;
}

export interface MuscleWeek {
  readonly startsOn: string;
  readonly endsOn: string;
  readonly isEasy: boolean;
  /** The most sets first. Empty: a week off. */
  readonly muscles: readonly MuscleSets[];
}

export interface WeighIn {
  readonly on: string;
  readonly lbs: number;
}

export interface BodyweightNow {
  /** `null`: not weighed today. */
  readonly today: WeighIn | null;
  /** `null`: never weighed. */
  readonly last: WeighIn | null;
  /** `null`: not weighed this week. */
  readonly weekAverageLbs: number | null;
}

/** One line for each part of Progress. */
export interface ProgressView {
  readonly today: string;
  readonly workouts: number;
  readonly since: string | null;
  readonly newestRecord: { readonly lift: Lift; readonly on: string } | null;
  readonly mostTrained: MuscleSets | null;
  readonly goals: { readonly met: number; readonly of: number };
  readonly bodyweight: BodyweightNow;
}

export interface CalendarView {
  readonly today: string;
  /** Newest first. */
  readonly workouts: readonly PastWorkoutSummary[];
}

export interface PastWorkoutView {
  readonly workout: PastWorkout;
  readonly before: PastWorkoutSummary | null;
  readonly after: PastWorkoutSummary | null;
}

export interface LiftView {
  readonly today: string;
  readonly record: LiftRecord;
  /** Oldest first. */
  readonly days: readonly LiftDay[];
}

export interface MusclesView {
  readonly today: string;
  /** Newest first. */
  readonly weeks: readonly MuscleWeek[];
}

export interface GoalsView {
  readonly block: BlockSummary | null;
  /** Where the block is. `null`: no block, or a week it did not plan. */
  readonly week: { readonly index: number; readonly of: number } | null;
  readonly goals: readonly LiftGoal[];
  readonly bodyweight: BodyweightNow;
  /** Workouts in the last four weeks. */
  readonly attendance: Attendance;
}

export interface BodyweightView {
  readonly now: BodyweightNow;
  /** Oldest first. */
  readonly days: readonly WeighIn[];
  /** Every week since the first, oldest first. `null`: not weighed that week. */
  readonly weeks: readonly { readonly startsOn: string; readonly averageLbs: number | null }[];
  /** The newest weekly average against the first. `null`: fewer than two to compare. */
  readonly change: { readonly byLbs: number; readonly since: string } | null;
}

// --- what a screen asks for ---

export interface PlannerViews {
  readonly today: TodayView;
  readonly today_review: ReviewNews;
  readonly program: ProgramView;
  readonly block: BlockView;
  readonly workout: WorkoutView;
  readonly build: BuildView;
  readonly draft: DraftView;
  readonly week_review: WeekReviewView;
  readonly block_end: BlockEndView;
  readonly next_block: NextBlockView;
  readonly progress: ProgressView;
  readonly calendar: CalendarView;
  readonly past_workout: PastWorkoutView;
  readonly records: readonly LiftRecord[];
  readonly lift: LiftView;
  readonly muscles: MusclesView;
  readonly goals: GoalsView;
  readonly bodyweight: BodyweightView;
}

type PageWithId = 'block' | 'workout' | 'past_workout' | 'lift';

export type PlannerQuery =
  | { readonly page: Exclude<keyof PlannerViews, PageWithId> }
  | { readonly page: 'block'; readonly blockId: string }
  | { readonly page: 'workout'; readonly dayId: string }
  | { readonly page: 'past_workout'; readonly sessionId: string }
  | { readonly page: 'lift'; readonly exerciseId: string };

export type ViewOf<Q extends PlannerQuery> = PlannerViews[Q['page']];

/** `none`: nothing like it, such as an old link, a draft not made yet or no review due. */
export type PlannerRead<V> =
  | { readonly kind: 'found'; readonly view: V }
  | { readonly kind: 'none' };

// --- what a screen sends ---

/** Today only: the plan stays as it is. Each survives closing the app. */
export type TodayAnswer =
  /** `to: null` goes back to the planned lift. */
  | {
      readonly kind: 'swap_today';
      readonly dayId: string;
      readonly rowId: string;
      readonly to: string | null;
    }
  | {
      readonly kind: 'load_today';
      readonly dayId: string;
      readonly rowId: string;
      readonly load: ReadLbs;
    }
  | {
      readonly kind: 'sets_today';
      readonly dayId: string;
      readonly rowId: string;
      readonly sets: number;
    }
  | { readonly kind: 'short_today'; readonly dayId: string; readonly isShort: boolean }
  /** Holds for every day, not only today: it says how the lifter does this lift. */
  | {
      readonly kind: 'join_units';
      readonly dayId: string;
      readonly rowId: string;
      readonly joined: UnitsJoined;
    };

/** A set done by hand. */
export type LoggedSetAnswer =
  | {
      readonly kind: 'log_set';
      readonly dayId: string;
      readonly rowId: string;
      readonly set: DoneSet;
    }
  | { readonly kind: 'undo_set'; readonly dayId: string; readonly rowId: string }
  /**
   * The workout is done as it stands. It is done by itself once every planned set is; with some
   * left, only this ends it. Refused when no set of it was logged by hand.
   */
  | { readonly kind: 'finish_today'; readonly dayId: string };

export type DayAnswer =
  | { readonly kind: 'move_day'; readonly dayId: string; readonly to: string }
  | { readonly kind: 'skip_day'; readonly dayId: string }
  /** Undoes a move or a skip. */
  | { readonly kind: 'restore_day'; readonly dayId: string };

/**
 * What the weight of these rows counts: one dumbbell, or the pair. A row that says already is left
 * alone. `unsay_basis` takes the same answer back.
 */
export interface BasisAnswer {
  readonly kind: 'say_basis' | 'unsay_basis';
  readonly rowIds: readonly string[];
  readonly basis: TargetLoadBasis;
}

export type BuildAnswer =
  | { readonly kind: 'answer_block'; readonly answers: BlockAnswers }
  | { readonly kind: 'make_draft' }
  | {
      readonly kind: 'edit_draft';
      /** A row of week 1. Later weeks follow it. */
      readonly rowId: string;
      readonly edit:
        | { readonly kind: 'load'; readonly load: ReadLbs }
        | { readonly kind: 'sets'; readonly sets: number }
        | { readonly kind: 'swap'; readonly to: string }
        | { readonly kind: 'remove' };
    }
  | { readonly kind: 'approve_draft' };

export type TakenOffer =
  | { readonly kind: 'light_block' }
  | { readonly kind: 'days'; readonly to: number }
  /** `ref` is the offer's own. One at a time: no other one is offered while it is taken. */
  | { readonly kind: 'change_priority'; readonly ref: string; readonly to: MuscleArea };

/**
 * Why an answer about the next block is refused: the `code` of its reason. A screen has its own
 * line for each. After any of them the next read gives the block as it is now.
 */
export const NEXT_BLOCK_REFUSALS = [
  'NOT_FOUND',
  'ADVISORY_ALREADY_ANSWERED',
  'OFFER_NOT_MADE',
  'NOT_FIRST',
  'ALREADY_FIRST',
  'UNKNOWN_MUSCLE',
  'DRAFT_OUT_OF_DATE',
] as const;
export type NextBlockRefusal = (typeof NEXT_BLOCK_REFUSALS)[number];

export type ReviewAnswer =
  /** `basedOn` is the change's own. If the plan moved on since, the answer is refused. */
  | {
      readonly kind: 'answer_change';
      readonly key: string;
      readonly basedOn: string;
      readonly answer: YesNo;
    }
  /**
   * Settles next week. Says yes to each change that has no answer yet. `seen` is those changes as
   * they were shown: if one has moved on or is not in it, the answer is refused.
   */
  | {
      readonly kind: 'settle_week';
      readonly week: number;
      readonly seen: readonly { readonly key: string; readonly basedOn: string }[];
    }
  /**
   * Says yes to an offer on the next block. The block is proposed again with this and every offer
   * taken before it, to look at: nothing is approved. Refused when the offer is no longer there.
   */
  | { readonly kind: 'take_offer'; readonly offer: TakenOffer }
  /**
   * Takes back an offer that was taken. The block is proposed again without it, and with every
   * other one still in it. Refused when that offer is not taken, or the block is approved.
   */
  | { readonly kind: 'undo_offer'; readonly offer: TakenOffer }
  | { readonly kind: 'approve_next_block' }
  /** Opens the proposed block in Build a block. */
  | { readonly kind: 'edit_next_block' };

export type PlannerAnswer =
  | TodayAnswer
  | LoggedSetAnswer
  | DayAnswer
  | BasisAnswer
  | BuildAnswer
  | ReviewAnswer
  | { readonly kind: 'weigh_in'; readonly lbs: number };

/** `unknown`: it may have been saved, so it is never shown as done. */
export type AnswerResult =
  | { readonly outcome: 'done' }
  | { readonly outcome: 'refused'; readonly why: Reason }
  | { readonly outcome: 'unknown' };
