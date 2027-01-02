// Drafts a whole block: the days, the lifts, their sets, and their loads (VW-1300).
//
// The choices are made in order, each by its own file: length, split, lifts, sets, loads. Then
// every plan check runs on every week. A muscle a check objects to is taken out, named as a gap,
// and the block is drafted again. What cannot be fixed that way stays in `warnings`.
//
// The caller stores the result and adds the ids. Nothing here reads a clock or a store.

import type { TitanMuscleGroup } from '../exercises/muscle-map.js';
import { isIsoDate, isMonday } from '../plan/block-calendar.js';
import type { PlanWarning, PlanWarningCode } from '../plan/lint-plan.js';
import { attachmentsUnknown, unconfirmedNeeds } from './attachments.js';
import { chooseLength, loadBlock, type BlockLength, type BlockWeeks } from './block-loads.js';
import { doseWeek, type WeekDose } from './dose.js';
import { COACH_RULES_VERSION } from './numbers.js';
import {
  COACH_CATALOG,
  pickLifts,
  type PickInput,
  type PickedDay,
  type PickedLift,
} from './pick-lifts.js';
import { planWarnings } from './plan-gate.js';
import { chooseSplit, type Split } from './split.js';
import { returnOn } from './starting-load.js';
import type {
  BlockDraft,
  BlockDraftInput,
  DraftReasons,
  DraftResult,
  DraftWeek,
  Gear,
  LiftChoicePath,
  Reason,
  Unknown,
} from './types.js';

type Gaps = BlockDraft['gaps'];

const plain = (slug: string): string => slug.replaceAll('_', ' ');

const refuse = (code: string, text: string, needs: readonly Unknown[] = []): DraftResult => ({
  ok: false,
  why: { code, text, numbers: [] },
  needs,
});

// --- coming back from a break ---

/** Whether the block starts inside a return window, and how many lifts a muscle may then have. */
function returnWindow(input: BlockDraftInput): { readonly oneLiftAMuscle: boolean } | null {
  const { startsOn, returning } = input;
  const back = returnOn(input, startsOn);
  const isInWindow =
    (back !== null && startsOn <= back.windowEndsOn) || startsOn <= (returning?.windowEndsOn ?? '');
  return isInWindow ? { oneLiftAMuscle: back?.rule.setsPerMuscle !== undefined } : null;
}

/**
 * One lift a muscle on each day, since the window gives a muscle one set. The lifts that cover the
 * most muscles stay. The rest stay out of the later weeks too: a block keeps the same lifts.
 */
function oneLiftEach(day: PickedDay): PickedDay {
  const covered = new Set<TitanMuscleGroup>();
  const kept = new Set<PickedLift>();
  for (const lift of [...day.lifts].sort((a, b) => b.targets.length - a.targets.length)) {
    if (lift.targets.some((muscle) => covered.has(muscle))) continue;
    kept.add(lift);
    lift.targets.forEach((muscle) => covered.add(muscle));
  }
  return { ...day, lifts: day.lifts.filter((lift) => kept.has(lift)) };
}

// --- the lifts ---

/** Last block's lifts come first, whether a rollover hands them on or the history names them. */
function carriedLifts({ carry, pastBlocks }: BlockDraftInput): PickInput['carry'] {
  const last = pastBlocks.at(-1);
  if (carry !== undefined || last === undefined) return carry;
  const load = { kind: 'find_it', start: null, topSetRir: 0 } as const;
  const lifts = last.exerciseIds.map((exerciseId) => ({ exerciseId, sets: 0, load }));
  return { fromBlockId: last.blockId, hardWeeks: last.hardWeeks, light: last.light, lifts };
}

function pickInput(input: BlockDraftInput, gear: Gear | null): PickInput {
  const { carry: _, ...rest } = input;
  const carry = carriedLifts(input);
  return { ...rest, gear, ...(carry === undefined ? {} : { carry }) };
}

interface Lifts {
  readonly days: readonly PickedDay[];
  readonly gaps: Gaps;
  readonly unknowns: readonly Unknown[];
}

type Picked = ({ readonly ok: true } & Lifts) | Extract<DraftResult, { ok: false }>;

function chooseLifts(input: BlockDraftInput, split: Split): Picked {
  const window = returnWindow(input);
  const { gear } = input;
  // The first weeks back are done on the units, where the load can be let go at once.
  const allowed = window === null || gear === null ? gear : { ...gear, freeWeights: [] };
  if (window !== null && gear?.units === 0 && gear.freeWeights.length > 0) {
    const text =
      'The first weeks back from a break leave out free weights, and there is no unit to use instead.';
    return { ok: false, why: { code: 'return_needs_a_unit', text, numbers: [] }, needs: [] };
  }
  const picks = pickLifts(pickInput(input, allowed), split.days);
  if (!picks.ok) return picks;
  const days = window?.oneLiftAMuscle === true ? picks.days.map(oneLiftEach) : picks.days;
  return { ok: true, days, gaps: picks.gaps, unknowns: picks.unknowns };
}

// --- one try ---

interface Drafted {
  readonly dose: WeekDose;
  readonly block: BlockWeeks;
  readonly warnings: readonly PlanWarning[];
}

function draftOnce(
  input: BlockDraftInput,
  days: readonly PickedDay[],
  length: Extract<BlockLength, { ok: true }>,
): Drafted {
  const dose = doseWeek(input, days);
  const block = loadBlock(input, dose.days, length);
  return { dose, block, warnings: planWarnings(input, block.weeks) };
}

// --- the gate ---

/** Warnings that say one muscle is trained too much or too rarely, which taking it out settles. */
const SETTLED_BY_REMOVAL: ReadonlySet<PlanWarningCode> = new Set([
  'muscle_frequency_below_band',
  'muscle_frequency_above_band',
  'sets_per_muscle_per_session_over_tier_ceiling',
  'hard_sets_per_muscle_per_week_over_tier_ceiling',
  'same_muscle_high_volume_consecutive_days',
]);

/** The days without any lift for the muscle, or `null` when that would leave a day empty. */
function withoutMuscle(days: readonly PickedDay[], muscle: string): PickedDay[] | null {
  const left = days.map((day) => ({
    ...day,
    lifts: day.lifts.filter(({ targets }) => targets.every((target) => target !== muscle)),
  }));
  return left.some(({ lifts }) => lifts.length === 0) ? null : left;
}

interface Settled extends Drafted {
  readonly days: readonly PickedDay[];
  readonly removed: Gaps;
}

/** Drafts, checks, takes out a muscle a check objects to, and drafts again until none is left. */
function settle(
  input: BlockDraftInput,
  picked: readonly PickedDay[],
  length: Extract<BlockLength, { ok: true }>,
): Settled {
  let days = picked;
  const removed: Gaps[number][] = [];
  for (;;) {
    const drafted = draftOnce(input, days, length);
    const next = drafted.warnings
      .filter(({ code }) => SETTLED_BY_REMOVAL.has(code))
      .map(({ muscleGroup }) => muscleGroup as TitanMuscleGroup)
      .map((muscle) => ({ muscle, left: withoutMuscle(days, muscle) }))
      .find(({ left }) => left !== null);
    if (next === undefined || next.left === null) return { ...drafted, days, removed };
    const text = `No room to train ${plain(next.muscle)} as often as it needs.`;
    removed.push({ muscle: next.muscle, text });
    days = next.left;
  }
}

/** A priority left with one lift is the one warning that may stay, and it is always named. */
function namedGaps(gaps: Gaps, { warnings }: Drafted): Gaps {
  const single = warnings
    .filter(({ code }) => code === 'specialized_muscle_single_exercise')
    .map(({ muscleGroup }) => muscleGroup as TitanMuscleGroup)
    .filter((muscle) => gaps.every((gap) => gap.muscle !== muscle))
    .map((muscle) => ({
      muscle,
      text: `A priority gets two lifts a session, and ${plain(muscle)} has room for one in this block.`,
    }));
  return [...gaps, ...single];
}

// --- the draft ---

function pickReasons({ dose, days }: Settled): Record<LiftChoicePath, Reason> {
  const reasons = dose.days.flatMap(({ weekday, lifts }) => {
    const picks = days.find((day) => day.weekday === weekday)?.lifts ?? [];
    return lifts.flatMap(({ exerciseId }) =>
      picks
        .filter((pick) => pick.exerciseId === exerciseId)
        .map((pick) => [`lift/${weekday}/${exerciseId}/pick`, pick.reason]),
    );
  });
  return Object.fromEntries(reasons) as Record<LiftChoicePath, Reason>;
}

/** Names on each lift what it needs and nobody has answered for. */
function withUnconfirmed(
  weeks: readonly DraftWeek[],
  { attachments }: BlockDraftInput,
): DraftWeek[] {
  const needs = new Map(
    COACH_CATALOG.map((lift) => [lift.id, unconfirmedNeeds(lift, attachments)]),
  );
  return weeks.map((week) => ({
    ...week,
    days: week.days.map((day) => ({
      ...day,
      lifts: day.lifts.map((lift) => {
        const unconfirmed = needs.get(lift.exerciseId) ?? [];
        return unconfirmed.length === 0 ? lift : { ...lift, unconfirmed };
      }),
    })),
  }));
}

const needsIn = (weeks: readonly DraftWeek[]) =>
  weeks.flatMap(({ days }) =>
    days.flatMap(({ lifts }) => lifts.flatMap(({ unconfirmed = [] }) => unconfirmed)),
  );

const distinct = (gaps: Gaps): Gaps => [
  ...new Map(gaps.map((gap) => [`${gap.muscle}/${gap.text}`, gap])).values(),
];

export function draftBlock(input: BlockDraftInput): DraftResult {
  const { startsOn } = input;
  if (!isIsoDate(startsOn) || !isMonday(startsOn)) {
    return refuse('not_a_monday', 'A block starts on a Monday.');
  }
  const length = chooseLength(input);
  if (!length.ok) return { ok: false, why: length.why, needs: [] };
  const split = chooseSplit(input);
  const lifts = chooseLifts(input, split);
  if (!lifts.ok) return lifts;
  const filled = lifts.days.filter((day) => day.lifts.length > 0);
  if (filled.length === 0) {
    return refuse('no_lift_allowed', 'No lift fits the gear you have and the movements you avoid.');
  }
  const settled = settle(input, filled, length);
  const { dose, block, warnings, removed } = settled;
  const reasons: DraftReasons = {
    ...split.reasons,
    ...length.reasons,
    ...pickReasons(settled),
    ...dose.reasons,
    ...block.reasons,
  };
  const weeks = withUnconfirmed(block.weeks, input);
  const draft: BlockDraft = {
    weeks,
    reasons,
    unknowns: [
      ...split.unknowns,
      ...lifts.unknowns,
      ...dose.unknowns,
      ...attachmentsUnknown(needsIn(weeks)),
    ],
    gaps: distinct(namedGaps([...lifts.gaps, ...dose.gaps, ...removed], settled)),
    warnings,
    rulesVersion: COACH_RULES_VERSION,
  };
  return { ok: true, draft };
}
