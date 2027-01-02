// Every number the coaching rules add, with how far it can be trusted (VW-1300).
//
// A number the code already had is imported and labelled here, never typed again. A rule that
// gives a reason names the keys it used, so a screen can say "sourced", "inferred" or "our choice"
// beside each one.
//
// The steps in `computeProgressionDelta` are still private to their file. They join this record
// when it exports them.

import { BREAK_BAND_MAX_DAYS } from '../analytics/re-entry.js';
import { DELOAD_LADDER_CONSTANTS } from '../analytics/deload-ladder.js';
import { FEELER_DEFAULT_TOP_SET_RIR } from '../analytics/feeler-ramp.js';
import { GOAL_BAND_CONSTANTS } from '../analytics/goal-band.js';
import {
  HARD_SETS_PER_MUSCLE_PER_WEEK_CEILING,
  SETS_PER_EXERCISE_CEILING,
  SETS_PER_MUSCLE_PER_SESSION_CEILING,
} from '../plan/lint-plan.js';
import { BEGINNER_ROTATION_CAP } from '../plan/lint-rotation.js';
import { GOAL_GUARDRAIL_THRESHOLDS } from '../tools/goal-guardrails.js';
import { barStep } from '../tools/next-load-bar.js';
import { ACCUMULATION_CEILING, UNKNOWN_TOLERANCE_WEEKS } from '../tools/plan-brief-cadence.js';
import type { CoachNumber } from './types.js';

/** Stamped on a draft. Bump it when a number or a rule changes what a draft says. */
export const COACH_RULES_VERSION = 'vw1300.1';

function sourced<const T>(value: T, rpIds: string) {
  return { value, basis: 'sourced', sourceKind: 'rp', sourceRef: rpIds } as const;
}

/** Read out of a source that does not state the number itself. */
function inferred<const T>(value: T, rpIds: string) {
  return { value, basis: 'inferred', sourceKind: 'rp', sourceRef: rpIds } as const;
}

function ourChoice<const T>(value: T, why: string) {
  return {
    value,
    basis: 'our_choice',
    sourceKind: 'engineering-default',
    sourceRef: why,
  } as const;
}

/** A ceiling the plan checks state for a tier. A tier with none has no key here. */
function stated(ceiling: number | null): number {
  if (ceiling === null) throw new Error('no ceiling is stated for this tier');
  return ceiling;
}

const LADDER = 'rp-s2-fatigue-reduction-ladder';
const INTERMEDIATE_RATIO = 'rp-s5-accumulation-deload-ratio-intermediate';
const ADVANCED_RATIO = 'rp-s6-accumulation-deload-ratio-advanced';
const SWAP_CRITERIA = 'rp-s5-exercise-swap-criteria';
const SPLIT_TRADEOFFS = 'rp-s5-split-day-count-tradeoffs';
const LIGHT_BLOCK = 'rp-s5-low-volume-maintenance-block-cadence';
const PROGRESS_SLOWLY = 'rp-s5-frequency-progression-conservative';
const COMPOUND_REPS = 'rp-s5-rep-range-by-compound-type';
const BEGINNER_REPS = 'rp-s4-beginner-rep-range-5-10';
const SET_RULE = 'rp-s5-set-addition-decision-rule';
const START_LOW = 'rp-s5-volume-err-low-first-week';
const EFFORT = 'rp-s7-rir-self-report-accuracy-by-tier, rp-s4-beginner-rir-floor-progression';

/**
 * The six choices the owner has not answered yet. Each holds the recommended value, and an answer
 * changes that one line. None of them records an approval.
 */
const OPEN_CHOICE_NUMBERS = {
  /** Choice 1. */
  beginnerPlannedEasyWeek: ourChoice(
    false,
    'Open choice 1: a beginner gets an easy week only when results drop, since RP plans none for months.',
  ),
  /** Choice 2. The share of the usual sets, reps and load an easy week keeps. */
  easyWeekShare: ourChoice(
    { sets: 0.5, reps: 0.5, load: 0.5 },
    'Open choice 2: half of each, as in rp-s5-recovery-session-protocol; the ladder text keeps the loads.',
  ),
  /** Choice 3. */
  missedDay: ourChoice(
    'move_if_a_day_is_free_else_drop',
    'Open choice 3: no source covers a single missed day, and two days are never squeezed into one.',
  ),
  /** Choice 4. */
  avoidedMovement: ourChoice(
    'never_until_removed',
    'Open choice 4: the strict reading, so an avoided movement is never drafted until the lifter removes it.',
  ),
  /** Choice 5. Adding the lifts still waits for the owner to see the list. */
  addCatalogLifts: ourChoice(
    true,
    'Open choice 5: some muscles have too few cable lifts for a priority block, so about 8 would be added.',
  ),
  /** Choice 6. Showing the steps to a person still waits for the owner. */
  useFindItSteps: ourChoice(
    true,
    'Open choice 6: the find-a-weight steps of VW-1056 as written, because a guessed load is worse.',
  ),
} as const;

const DAY_NUMBERS = {
  mostDaysAdded: sourced(1, PROGRESS_SLOWLY),
  steadyBlocksBeforeAddedDay: sourced(
    GOAL_GUARDRAIL_THRESHOLDS.minMesosBeforeSwitch,
    PROGRESS_SLOWLY,
  ),
  /** Whole body every day up to here. The source allows it on 6 days too, where we split. */
  beginnerWholeBodyMostDays: inferred(5, 'rp-s4-beginner-split-by-frequency'),
  /** Push, legs and pull, twice. */
  beginnerPushLegsPullDays: sourced(6, 'rp-s4-beginner-split-by-frequency'),
  /** From this many days an intermediate trains upper and lower body on different days. */
  intermediateUpperLowerFewestDays: inferred(4, SPLIT_TRADEOFFS),
  /** Front and rear delts, abs and obliques: no source states a band for them. */
  daysForAMuscleWithNoBand: ourChoice(
    2,
    'The low end that the other muscles share, for the muscles no source gives a weekly band.',
  ),
  /** What the source's one day off leaves. */
  mostTrainingDays: inferred(6, LADDER),
  fewestDaysOff: sourced(1, LADDER),
} as const;

const LIFT_NUMBERS = {
  /** Different lifts across a beginner's week, the same all block. */
  beginnerLiftsPerWeek: sourced({ min: 10, max: 15 }, 'rp-s4-beginner-exercise-set-stability'),
  /** In each session that trains the muscle. Beginners are exempt. */
  priorityMuscleLiftsPerSession: sourced(2, 'rp-s5-prioritized-muscle-double-exercise-count'),
} as const;

const DOSE_NUMBERS = {
  /** Week 1 for a beginner or an intermediate, and the fewest a lift gets when time is short. */
  startingSetsPerLift: sourced(2, 'rp-s5-set-addition-not-progression-tool'),
  beginnerMostSetsPerLift: sourced(stated(SETS_PER_EXERCISE_CEILING.beginner), START_LOW),
  intermediateMostSetsPerLift: sourced(stated(SETS_PER_EXERCISE_CEILING.intermediate), START_LOW),
  beginnerMostSetsPerMusclePerSession: sourced(
    stated(SETS_PER_MUSCLE_PER_SESSION_CEILING.beginner),
    START_LOW,
  ),
  intermediateMostSetsPerMusclePerSession: sourced(
    stated(SETS_PER_MUSCLE_PER_SESSION_CEILING.intermediate),
    START_LOW,
  ),
  /** No source states a weekly ceiling for the other tiers. */
  beginnerMostWeeklySetsPerMuscle: sourced(
    stated(HARD_SETS_PER_MUSCLE_PER_WEEK_CEILING.beginner),
    START_LOW,
  ),
  /** `high` is week 1 and `low` the last hard week. A beginner does not track it. */
  intermediateRepsInReserve: sourced({ low: 0, high: 3 }, EFFORT),
  advancedRepsInReserve: sourced({ low: 2, high: 3 }, EFFORT),
  advancedSetsWhenNotReported: ourChoice(
    2,
    'An advanced lifter who has not said how many sets they run starts low, and the draft asks.',
  ),
  advancedMostSetsPerLift: ourChoice(
    4,
    'No source states an advanced ceiling, so a draft keeps to the intermediate one.',
  ),
  advancedMostSetsPerMusclePerSession: ourChoice(
    8,
    'No source states an advanced ceiling, so a draft keeps to the intermediate one.',
  ),
  beginnerCompoundReps: sourced({ low: 5, high: 10 }, BEGINNER_REPS),
  beginnerIsolationReps: sourced({ low: 5, high: 10 }, BEGINNER_REPS),
  /** The source gives 5-10 to lifts that share the work widely, and 10-15 to the rest. */
  intermediateCompoundReps: inferred({ low: 5, high: 10 }, COMPOUND_REPS),
  intermediateIsolationReps: sourced({ low: 10, high: 15 }, COMPOUND_REPS),
  advancedCompoundReps: ourChoice(
    { low: 5, high: 10 },
    'The intermediate range, because the notes give an advanced lifter no single one.',
  ),
  advancedIsolationReps: ourChoice(
    { low: 10, high: 20 },
    'The intermediate range opened upwards, because high reps are easier on the joints.',
  ),
  sessionMinutes: ourChoice(
    60,
    'The long end of the 45 to 60 minutes in rp-s1-session-length-default, used when nobody asked.',
  ),
  secondsPerSet: ourChoice(40, 'A rough time for one working set; no source was found for it.'),
  minutesPerLiftSetup: ourChoice(
    2,
    'A rough time to change the handle and the cable height; no source was found for it.',
  ),
} as const;

const LOAD_NUMBERS = {
  /** A lift trained within this many days has a load to start from. Longer is a gap. */
  recentHistoryDays: { ...BREAK_BAND_MAX_DAYS.none, basis: 'sourced', sourceKind: 'paper' },
  /**
   * How far back from a lift's last day to look for where it stood before a break. An easy week is
   * light on purpose and the history does not mark it.
   */
  loadBeforeBreakDays: ourChoice(
    21,
    'Three weeks reach past an easy week at the end of a block, so it is not read as a loss.',
  ),
  findItTopSetRir: ourChoice(
    FEELER_DEFAULT_TOP_SET_RIR.value,
    'From the find-a-weight steps of VW-1056: stop with 3 to 4 reps left.',
  ),
  /** An easy week is light and the history does not mark it, so the last session alone misleads. */
  startingLoadLookbackDays: ourChoice(
    21,
    'The heaviest session in the three weeks up to the last one, so an easy week is not read as a loss.',
  ),
  /** An estimate moves by what a weekly review can offer: 2 lb on each unit of a shared bar. */
  estimateStepLbs: ourChoice(
    { eachUnit: 5, barTotal: barStep(undefined).upLbs * 2, barbell: 5 },
    'The steps the next-load rule takes today, so an estimate never shows a load it cannot offer.',
  ),
  /** When a load step is too coarse, and at high reps. */
  repsAddedPerWeek: sourced(
    GOAL_BAND_CONSTANTS.rampRepFloorPerWeek,
    'rp-s4-rep-progression-before-load-jump, rp-s5-rep-progression-alternative',
  ),
  /** A load step over this share of the current load waits until the rep range is used up. */
  coarseLoadStepShare: ourChoice(
    0.1,
    'No source states a line; past a tenth of the load, one more rep is the smaller step.',
  ),
  /** Every set at the top of its reps with this many left: the load goes up, sore or not. */
  repsLeftWhenTooLight: ourChoice(
    5,
    'No source states a line; with five or more reps left the sets are too easy to be what made it sore.',
  ),
  mostLoadRisePerWeekLbsPerUnit: inferred(
    GOAL_BAND_CONSTANTS.rampIncrementCapLbs,
    'rp-s5-load-increment-by-exercise-type',
  ),
} as const;

const LENGTH_NUMBERS = {
  beginnerBlockWeeks: ourChoice(
    6,
    'Inside the 4 to 12 weeks a beginner keeps the same lifts; no source picks one length.',
  ),
  intermediateHardWeeksWhenUnknown: sourced(UNKNOWN_TOLERANCE_WEEKS, INTERMEDIATE_RATIO),
  /** Once an earlier block has shown how long they last. */
  intermediateHardWeeks: sourced(
    { min: 4, max: ACCUMULATION_CEILING.intermediate },
    INTERMEDIATE_RATIO,
  ),
  advancedHardWeeks: sourced({ min: 3, max: ACCUMULATION_CEILING.advanced }, ADVANCED_RATIO),
  easyWeeksPerBlock: sourced(1, `${INTERMEDIATE_RATIO}, ${ADVANCED_RATIO}`),
  fewestHardWeeks: ourChoice(
    2,
    'With under 2 hard weeks before the end date there is no block to plan, so the draft refuses.',
  ),
} as const;

const WEEK_NUMBERS = {
  mostChangesPerLift: ourChoice(
    1,
    'One change a lift, so any mix of yes and no still leaves a valid week.',
  ),
  setsAdded: sourced(1, SET_RULE),
  liftsGainingASetPerMuscle: ourChoice(
    1,
    'One lift a muscle each week, so that accepting everything stays under the set ceilings.',
  ),
  setsDropped: sourced(1, SET_RULE),
  /** Muscles confirmed tired that turn an easy session into an easy half week. */
  musclesForEasyHalfWeek: sourced(
    DELOAD_LADDER_CONSTANTS.halfWeekMinConfirmedMuscles,
    'rp-s5-multi-muscle-underperformance-systemic, rp-s6-local-vs-systemic-fatigue-response',
  ),
  /** The first report gets a technique note; this one gets a swap. */
  jointReportsBeforeSwap: inferred(2, 'rp-s3-joint-pain-first-response-is-technique'),
  sharpReportsBeforeSwap: ourChoice(
    1,
    'The cautious reading: sharp pain on a lift swaps it at once and offers no load on it.',
  ),
  beginnerMostSwappedShare: sourced(BEGINNER_ROTATION_CAP, 'rp-s4-exercise-rotation-quarter-rule'),
  /** Intermediate and advanced. The source states it for an intermediate. */
  mostSwappedShare: inferred(1 / 3, SWAP_CRITERIA),
} as const;

const ROLLOVER_NUMBERS = {
  blocksBeforePriorityChange: sourced(
    GOAL_GUARDRAIL_THRESHOLDS.minMesosBeforeSwitch,
    'rp-s5-goal-persistence-multi-meso',
  ),
  /** On top of the last hard week's load. */
  beginnerStartLoadSteps: ourChoice(
    0,
    'RP allows the last load or up to 5 lb more; the cautious end is the last load itself.',
  ),
  /** The week of the last block whose lifted load opens the next one. */
  intermediateStartLoadWeek: ourChoice(
    2,
    'The source says week 2 or 3 by how fast they gain; week 2 is the lighter of the two.',
  ),
  advancedStartLoadWeek: sourced(2, 'rp-s6-exercise-carryover-between-mesocycles'),
  /** On top of that week's load. The source says a small increment, not its size. */
  advancedStartLoadSteps: inferred(1, 'rp-s6-exercise-carryover-between-mesocycles'),
  beginnerSetsAfterGoodBlock: ourChoice(
    3,
    'One more than the starting 2 for a beginner who finished the block and recovered from it.',
  ),
  /** Under this share of planned days done, the next block has one day fewer. */
  attendanceForSameDays: ourChoice(
    0.75,
    'No source states a line; three days in four is where the plan stops matching the week.',
  ),
  daysRemovedForLowAttendance: ourChoice(
    1,
    'One day at a time, the same size of step as adding a day.',
  ),
  /** When loads still rose in the last hard week, and inside the tier's range. */
  hardWeeksAdded: inferred(1, INTERMEDIATE_RATIO),
  lightBlockWeeks: sourced(3, LIGHT_BLOCK),
  /** The source says after 3 or 4 groups of 2 to 4 of our blocks, so 6 blocks at the earliest. */
  hardBlocksBeforeLightBlock: inferred(6, LIGHT_BLOCK),
} as const;

export const COACH_NUMBERS = {
  ...OPEN_CHOICE_NUMBERS,
  ...DAY_NUMBERS,
  ...LIFT_NUMBERS,
  ...DOSE_NUMBERS,
  ...LOAD_NUMBERS,
  ...LENGTH_NUMBERS,
  ...WEEK_NUMBERS,
  ...ROLLOVER_NUMBERS,
} as const satisfies Record<string, CoachNumber<unknown>>;

/** What `Reason.numbers` holds. Look one up with `COACH_NUMBERS[key]`. */
export type CoachNumberKey = keyof typeof COACH_NUMBERS;

/** The keys still waiting for the owner, so a screen or a report can list them. */
export const OPEN_CHOICES = Object.keys(
  OPEN_CHOICE_NUMBERS,
) as readonly (keyof typeof OPEN_CHOICE_NUMBERS)[];
