// A finished week's review: each change offered for the next one, with its answer (VW-1300).
//
// The rules offer changes against the plan as it stands, so once one is accepted they would see a
// new plan and could offer a second change on the same lift. `isSpent` holds those back: a lift gets
// one change a week, a muscle one added set, and a week is eased once.

import { liftsHeldByEasy } from '../coaching/easy-days.js';
import type { ServerState } from '../state/server-state.js';
import type { StoredAdvisoryDecision } from '../store/types.js';
import { COACH_CATALOG, freeWeightOf } from '../coaching/pick-lifts.js';
import type {
  FreeWeight,
  Load,
  PlannedWeek,
  PlannedWeight,
  Reason,
  Unknown,
  WeekChange,
} from '../coaching/types.js';
import type { TitanMuscleGroup } from '../exercises/muscle-map.js';
import { addDays } from '../plan/block-calendar.js';
import { proposeWeekChanges } from '../coaching/week-changes.js';
import { reasonOf } from '../coaching/week-context.js';
import { musclesOf } from '../coaching/week-days.js';
import { loadText } from '../coaching/load-reasons.js';
import { readWeek, type WeekRead } from './coach-week-input.js';

export type YesNo = 'accepted' | 'declined';

export interface OfferedChange {
  /** Its `basedOn` covers the plan rows and the offer itself, so neither can change unseen. */
  readonly change: WeekChange;
  /** The lift it changes, or the one a swap takes out. `null` for a change to days or a week. */
  readonly lift: {
    readonly exerciseId: string;
    readonly name: string;
    readonly muscles: readonly TitanMuscleGroup[];
    readonly freeWeight: FreeWeight | null;
  } | null;
  /** What the new load counts. `null`: the change has no load. */
  readonly reads: 'each_unit' | 'bar_total' | 'each_dumbbell' | 'whole_weight' | null;
  readonly ifDeclined: string;
  readonly answer: YesNo | null;
}

export interface WeekReview {
  /** The finished week. 0 while the block's first week is under way. */
  readonly week: number;
  readonly startsOn: string | null;
  readonly endsOn: string | null;
  readonly attendance: WeekRead['attendance'];
  readonly changes: readonly OfferedChange[];
  readonly kept: readonly Reason[];
  readonly unknowns: readonly Unknown[];
  /** Every change has an answer. */
  readonly isSettled: boolean;
}

export const NO_BLOCK_RUNNING = reasonOf(
  'no_block_running',
  'No block with dates is under way, so there is no week to review.',
);

/** The review, with the read it was made from so that an answer is judged on the same facts. */
export interface ReviewRead {
  readonly read: WeekRead;
  readonly review: WeekReview;
}

/** `null` when no dated block is being trained. */
export async function readWeekReview(state: ServerState): Promise<ReviewRead | null> {
  const read = await readWeek(state);
  if (read === null) return null;
  const { input, days, answers, attendance, block } = read;
  const offered = proposeWeekChanges(input);
  const answered = answers
    .filter(({ inputs }) => inputs.blockId === block.id && inputs.week === input.finished)
    .reverse()
    .flatMap(answeredChange);
  const accepted = answered.flatMap(({ answer, change }) =>
    answer === 'accepted' ? [change] : [],
  );
  const next = input.plan.find(({ index }) => index === input.finished + 1);
  const open = uniqueBy([...days.changes, ...offered.changes], ({ key }) => key)
    .filter(({ key }) => !input.answered.some((one) => one.key === key))
    .filter((change) => !isSpent(change, accepted, next))
    .map((change) => offerOf(sealed(change), null));
  const week = input.plan.find(({ index }) => index === input.finished);
  const changes = [...answered, ...open];
  const review = {
    week: input.finished,
    startsOn: week?.startsOn ?? null,
    endsOn: week === undefined ? null : addDays(week.startsOn, 6),
    attendance,
    changes,
    kept: uniqueBy([...days.kept, ...offered.kept], ({ code, text }) => `${code}/${text}`),
    unknowns: uniqueBy([...days.unknowns, ...offered.unknowns], ({ field }) => field),
    isSettled: open.length === 0,
  };
  return { read, review };
}

/** The week a change edits: the one under way for a missed day, otherwise the one after `finished`. */
export function weekOfChange(
  plan: readonly PlannedWeek[],
  finished: number,
  change: WeekChange,
): PlannedWeek | undefined {
  return change.kind === 'move_day' || change.kind === 'drop_day'
    ? plan.find(({ days }) => days.some(({ dayId }) => dayId === change.dayId))
    : plan.find(({ index }) => index === finished + 1);
}

const uniqueBy = <T>(items: readonly T[], keyOf: (item: T) => string): T[] => [
  ...new Map(items.map((item) => [keyOf(item), item])).values(),
];

function answeredChange({ inputs, userResponse }: StoredAdvisoryDecision): OfferedChange[] {
  const isAnswer = userResponse === 'accepted' || userResponse === 'declined';
  return isAnswer ? [offerOf(inputs.change as WeekChange, userResponse)] : [];
}

// --- one change a lift ---

const liftsIn = (change: WeekChange): string[] => {
  if (change.kind === 'swap') return [change.from, change.to];
  return 'exerciseId' in change ? [change.exerciseId] : [];
};

/** A swap is never held back: pain on a lift that was just raised still takes it out. */
function isSpent(
  offer: WeekChange,
  accepted: readonly WeekChange[],
  week: PlannedWeek | undefined,
): boolean {
  if (offer.kind === 'easy') return accepted.some(({ kind }) => kind === 'easy');
  if (offer.kind !== 'load' && offer.kind !== 'reps' && offer.kind !== 'sets') return false;
  const muscles = musclesOf(offer.exerciseId);
  const sharesMuscle = (others: readonly TitanMuscleGroup[]): boolean =>
    muscles.some((muscle) => others.includes(muscle));
  const addsSet = (change: WeekChange): boolean =>
    change.kind === 'sets' && change.to > change.from;
  return accepted.some(
    (change) =>
      liftsIn(change).includes(offer.exerciseId) ||
      (change.kind === 'easy' &&
        week !== undefined &&
        liftsHeldByEasy(week, change).has(offer.exerciseId)) ||
      (addsSet(change) &&
        addsSet(offer) &&
        liftsIn(change).some((id) => sharesMuscle(musclesOf(id)))),
  );
}

// --- what was shown ---

/**
 * The rule's own fingerprint covers the plan rows, not where a day moves to or what a lift is
 * swapped for. This one covers both, and is short enough to be sent back.
 */
function sealed(change: WeekChange): WeekChange {
  const { reason: _reason, evidence: _evidence, ...offer } = change;
  return { ...change, basedOn: shortHash(JSON.stringify(offer)) };
}

const FNV_PRIME = 16777619;

/** Two 32-bit FNV-1a passes. It tells two offers apart; it is not for secrets. */
function shortHash(text: string): string {
  const pass = (seed: number): string => {
    let hash = seed;
    for (let at = 0; at < text.length; at += 1) {
      hash = Math.imul(hash ^ text.charCodeAt(at), FNV_PRIME);
    }
    return (hash >>> 0).toString(36);
  };
  return `${pass(2166136261)}-${pass(5381)}`;
}

function offerOf(change: WeekChange, answer: YesNo | null): OfferedChange {
  const [exerciseId] = liftsIn(change);
  const load = change.kind === 'load' ? change.to : change.kind === 'swap' ? change.load : null;
  const loaded = change.kind === 'swap' ? change.to : exerciseId;
  return {
    change,
    lift: exerciseId === undefined ? null : liftOf(exerciseId),
    reads: load === null || loaded === undefined ? null : readingOf(load, loaded),
    ifDeclined: ifDeclined(change),
    answer,
  };
}

const catalogLift = (exerciseId: string) => COACH_CATALOG.find(({ id }) => id === exerciseId);

function liftOf(exerciseId: string): OfferedChange['lift'] {
  const known = catalogLift(exerciseId);
  return {
    exerciseId,
    name: known?.name ?? exerciseId,
    muscles: musclesOf(exerciseId),
    freeWeight: known === undefined ? null : freeWeightOf(known),
  };
}

function readingOf(load: Load, exerciseId: string): OfferedChange['reads'] {
  if (load.kind !== 'known' && load.kind !== 'projected') return null;
  if (load.scale !== 'free_weight') return load.scale;
  return liftOf(exerciseId)?.freeWeight === 'dumbbell' ? 'each_dumbbell' : 'whole_weight';
}

const counted = (count: number, one: string): string => `${count} ${one}${count === 1 ? '' : 's'}`;

function ifDeclined(change: WeekChange): string {
  switch (change.kind) {
    case 'load':
      return change.from?.lbs === change.to.lbs
        ? 'Keep the weight and the reps.'
        : stayAt(change.from);
    case 'reps':
      return `Stay at ${counted(change.from, 'rep')}.`;
    case 'sets':
      return `Stay at ${counted(change.from, 'set')}.`;
    case 'swap':
      return `Keep ${liftOf(change.from)?.name ?? change.from}.`;
    case 'easy':
      return 'Train the week as planned.';
    case 'move_day':
    case 'drop_day':
      return 'It stays in the plan as missed.';
  }
}

function stayAt(from: PlannedWeight | null): string {
  if (from === null) return 'The plan keeps no weight for it.';
  return from.scale === null
    ? 'Stay at the planned weight.'
    : `Stay at ${loadText({ lbs: from.lbs, scale: from.scale })}.`;
}
