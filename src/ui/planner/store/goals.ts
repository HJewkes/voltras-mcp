// The lifter's own goals for a lift (VW-1298). Whether one is met is the goal page's answer
// (`goal-progress.ts`), asked for and never worked out again here.

import { goalTargetScaleFor } from '../../../analytics/bar-goal-scale.js';
import { localDate } from '../../../analytics/training-days.js';
import { fetchGoalProgressViews } from '../../../dashboard/goal-progress-api.js';
import type { GoalProgressView } from '../../../dashboard/read-models/goal-progress.js';
import {
  LOCAL_USER_ID,
  type ExerciseSetsFilter,
  type SessionStore,
  type SetHead,
  type SetHeadsFilter,
  type StoredGoalTarget,
  type StoredSet,
} from '../../../store/types.js';
import type { DoneSet, LiftDay, LiftGoal, ReadAs } from '../types.js';
import { heavier, readLiftDays, type IsEasy } from './lift-days.js';
import { EACH_UNIT } from './loads.js';
import type { DatedBlock } from './plan.js';
import { liftOf, once, type Reads } from './reads.js';

/**
 * Goals in force that name a load and reps. One whose load nobody can read is left out.
 * `ofBlock`: only the goals set for that block.
 */
export async function readGoals(
  reads: Reads,
  blocks: readonly DatedBlock[],
  isEasy: IsEasy,
  ofBlock?: string,
): Promise<LiftGoal[]> {
  const store = forGoalRules(reads);
  const now = new Date(reads.nowIso);
  const found: LiftGoal[] = [];
  for (const priority of await store.listPriorities(LOCAL_USER_ID)) {
    for (const view of await fetchGoalProgressViews(store, priority, now, { withFatigue: false })) {
      if (ofBlock !== undefined && view.target.blockId !== ofBlock) continue;
      const goal = await goalOf({ ...reads, store }, view, blocks, isEasy);
      if (goal !== null) found.push(goal);
    }
  }
  return found;
}

async function goalOf(
  reads: Reads,
  view: GoalProgressView,
  blocks: readonly DatedBlock[],
  isEasy: IsEasy,
): Promise<LiftGoal | null> {
  const { target } = view;
  const aim = aimOf(target);
  if (target.acceptedBy === undefined || target.exerciseId === undefined || aim === null) {
    return null;
  }
  const block = blocks.find((dated) => dated.block.id === target.blockId);
  const from = block?.calendar.startsOn ?? localDate(target.derivedAt);
  const all = await readLiftDays(reads, target.exerciseId, isEasy, ({ on }) => on >= from);
  const reading = await readingOf(reads, target);
  if (reading === null) return null;
  const days = all.filter((day) => !day.isEasy);
  return {
    goalId: target.id,
    lift: liftOf(reads, target.exerciseId),
    target: { load: { lbs: aim.lbs, ...reading }, reps: aim.reps },
    best: bestTowards(days, reading),
    verdict: verdictOf(view),
    pace: verdictOf(view) === 'open' ? paceOf(view) : null,
    days,
  };
}

/** Null for a goal that is not a load for a number of reps, such as sessions or bodyweight. */
function aimOf(target: StoredGoalTarget): { lbs: number; reps: number } | null {
  const { metric, committedValue, anchorReps, anchorLoad } = target;
  if (metric === 'top_load_at_reps' && anchorReps !== undefined) {
    return { lbs: committedValue, reps: anchorReps };
  }
  if (metric === 'reps_at_load' && anchorLoad !== undefined) {
    return { lbs: anchorLoad, reps: committedValue };
  }
  return null;
}

/** A goal was set from the lift's own sets, so its number counts what theirs do. */
async function readingOf(reads: Reads, target: StoredGoalTarget): Promise<ReadAs | null> {
  const scale = await goalTargetScaleFor(reads.store, target);
  if (scale === 'unresolved') return null;
  if (scale === 'per_unit') return EACH_UNIT;
  const days = await readLiftDays(reads, target.exerciseId!, () => false);
  const loads = days.flatMap(({ sets }) => sets.flatMap(({ load }) => load ?? []));
  const [first] = loads;
  if (first === undefined || loads.some(({ reads: counts }) => counts !== first.reads)) return null;
  const { lbs: _lbs, ...reading } = first;
  return reading;
}

function bestTowards(days: readonly LiftDay[], { reads }: ReadAs): DoneSet | null {
  const sets = days.flatMap((day) => day.sets).filter(({ load }) => load?.reads === reads);
  return sets.length === 0 ? null : sets.reduce(heavier);
}

function verdictOf({ mesoMilestone, weekOutcomes }: GoalProgressView): LiftGoal['verdict'] {
  if (mesoMilestone.state === 'hit') return 'met';
  if (mesoMilestone.state === 'upcoming') return 'open';
  return weekOutcomes.every(({ outcome }) => outcome === 'none') ? 'too_little_data' : 'missed';
}

/** The goal page has more words than two. One still finding its level is not judged. */
function paceOf({ status }: GoalProgressView): LiftGoal['pace'] {
  if (status === 'on_track' || status === 'ahead') return 'on_track';
  return status === 'behind' || status === 'stalled' ? 'behind' : null;
}

/** The trend behind a goal goes back twelve weeks, and a day more covers the time it was asked. */
const TREND_MS = (12 * 7 + 1) * 86_400_000;

/** The goal rules ask for the same sets several times over: one page reads them once. */
function forGoalRules(reads: Reads): SessionStore {
  const { store } = reads;
  const since = new Date(Date.parse(reads.nowIso) - TREND_MS).toISOString();
  const recent = once((exerciseId) =>
    store.getSetsForExercise({ userId: LOCAL_USER_ID, exerciseId, from: since }),
  );
  const getSetsForExercise = async (filter: ExerciseSetsFilter): Promise<StoredSet[]> => {
    const { userId: _userId, exerciseId, from = '', to = '9999', ...narrower } = filter;
    if (from < since || Object.values(narrower).some((value) => value !== undefined)) {
      return store.getSetsForExercise(filter);
    }
    const sets = await recent(exerciseId);
    return sets.filter(({ startedAt }) => from <= startedAt && startedAt <= to);
  };
  const listSetHeads = (filter: SetHeadsFilter): Promise<SetHead[]> => {
    const { exerciseId, ...narrower } = filter;
    const isWholeLift = exerciseId !== undefined && Object.keys(narrower).length === 0;
    return isWholeLift ? reads.liftSets(exerciseId) : store.listSetHeads(filter);
  };
  return Object.create(store, {
    getSetsForExercise: { value: getSetsForExercise },
    listSetHeads: { value: listSetHeads },
  }) as SessionStore;
}
