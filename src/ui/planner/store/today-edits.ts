// What the lifter changed for today only (VW-1298). The plan's rows are never touched: the changes
// are kept beside them for one workout on one date (`plan/todays-plan.ts`), where the live workout
// reads them too.

import { keptReason, loadReason } from '../../../coaching/load-reasons.js';
import { keep } from '../../../plan/kept.js';
import type { LiftUnits } from '../../../plan/lift-units.js';
import {
  readDayEdits,
  withDayEdits,
  type DayChange,
  type DayEdits,
  type KeptDayChange,
  type RowEdit,
  type Swap,
} from '../../../plan/todays-plan.js';
import type { ServerState } from '../../../state/server-state.js';
import { LOCAL_USER_ID, type StoredPlannedExercise, type StoredSet } from '../../../store/types.js';
import { openingWeight } from '../../../tools/coach-draft-write.js';
import { logSet, todayRange } from '../../../tools/set-log-tools.js';
import type { DoneSet, PlanLoad, PlannerAnswer, ReadLbs } from '../types.js';
import { statedWeight } from './dress.js';
import { dressSets } from './lift-days.js';
import { fitsLift, ruleLoad } from './loads.js';
import type { StoredDay } from './plan.js';
import { liftOf, type Reads } from './reads.js';
import { GONE, Refusal, refuse } from './refusals.js';
import { openSwaps, type Swaps } from './swaps.js';

type TodayAnswer = Extract<
  PlannerAnswer,
  { kind: 'swap_today' | 'load_today' | 'sets_today' | 'short_today' | 'log_set' | 'undo_set' }
>;

/** Today's workout with today's own changes in its rows. */
export interface EditedDay {
  readonly planned: StoredDay;
  readonly day: StoredDay;
  readonly edits: DayEdits;
  /** By row: what the rules said of the load of a lift that was swapped in. */
  readonly loads: ReadonlyMap<string, PlanLoad>;
  readonly swaps: Swaps;
}

export async function editedDay(reads: Reads, planned: StoredDay): Promise<EditedDay> {
  const edits = await readDayEdits(reads.store, planned.template.id, reads.today);
  const loads = new Map<string, PlanLoad>();
  for (const [rowId, { swap, weight }] of edits.rows) {
    if (swap === undefined || weight !== undefined) continue;
    loads.set(rowId, ruleLoad(swap.opening, reads.exercises.getById(swap.exerciseId)));
  }
  const day = { ...planned, rows: withDayEdits(planned.rows, edits) };
  return { planned, day, edits, loads, swaps: await openSwaps(reads, reads.today) };
}

// --- answers ---

interface TodayAt {
  readonly reads: Reads;
  readonly state: ServerState;
  /** Today's workout. Null: a rest day, or it is done. */
  readonly day: StoredDay | null;
}

const MOST_SETS = 20;

export async function answerToday(
  { reads, state, day }: TodayAt,
  answer: TodayAnswer,
): Promise<void> {
  if (day === null || day.template.id !== answer.dayId) throw new Refusal(GONE);
  const keepIt = (change: DayChange): Promise<void> =>
    keep<KeptDayChange>(
      reads.store,
      'app_today',
      { ...change, dayId: day.template.id },
      reads.nowIso,
    );
  if (answer.kind === 'short_today') {
    return keepIt({ kind: 'short', short: answer.isShort ? { drops: [], reason: null } : null });
  }
  const { rowId } = answer;
  const row = day.rows.find(({ id }) => id === rowId);
  if (row === undefined) throw new Refusal(GONE);
  const edits = (await readDayEdits(reads.store, answer.dayId, reads.today)).rows;
  const exerciseId = edits.get(rowId)?.swap?.exerciseId ?? row.exerciseId;
  switch (answer.kind) {
    case 'swap_today': {
      const { to } = answer;
      const taken = liftsToday(day, edits, rowId);
      const swap = to === null ? null : await swapOf(reads, state, { row, taken, to });
      return keepIt({ kind: 'swap', rowId, swap });
    }
    case 'load_today':
      assertFits(answer.load, await reads.units(exerciseId), reads, exerciseId);
      return keepIt({
        ...{ kind: 'load', rowId },
        weight: { ...statedWeight(answer.load), loadReason: keptReason(loadReason('you_changed')) },
      });
    case 'sets_today':
      assertSets(answer.sets);
      return keepIt({ kind: 'sets', rowId, sets: answer.sets });
    case 'log_set':
      return logByHand(reads, state, exerciseId, answer.set);
    case 'undo_set':
      return undoLast(reads, exerciseId);
  }
}

/** The lift to do instead, with the load a block would open it at. */
async function swapOf(
  reads: Reads,
  state: ServerState,
  { row, taken, to }: { row: StoredPlannedExercise; taken: readonly string[]; to: string },
): Promise<Swap> {
  const swaps = await openSwaps(reads, reads.today);
  const options = await swaps.for(row.exerciseId, taken);
  if (options.every(({ lift }) => lift.exerciseId !== to)) throw new Refusal(GONE);
  const opening = await swaps.openingFor(to);
  const why = loadReason('swapped_today', { from: row.exerciseId });
  return { exerciseId: to, opening, weight: await openingWeight(state, to, opening, why) };
}

export function assertSets(sets: number): void {
  if (!Number.isInteger(sets) || sets < 1 || sets > MOST_SETS) {
    throw refuse('wrong_sets', `A lift needs 1 to ${MOST_SETS} sets.`);
  }
}

/** The lifts of the other rows, as they stand today. */
export const liftsToday = (
  day: StoredDay,
  edits: ReadonlyMap<string, RowEdit>,
  rowId: string,
): string[] =>
  day.rows
    .filter(({ id }) => id !== rowId)
    .map(({ id, exerciseId }) => edits.get(id)?.swap?.exerciseId ?? exerciseId);

export function assertFits(
  load: ReadLbs,
  units: LiftUnits,
  { exercises }: Pick<Reads, 'exercises'>,
  exerciseId: string,
): void {
  if (!fitsLift(load, units, exercises.getById(exerciseId))) {
    throw refuse('wrong_load', 'That load does not fit this lift.');
  }
}

// --- sets done by hand ---

const MOST_REPS = 100;
const MOST_LEFT = 10;

async function logByHand(
  reads: Reads,
  state: ServerState,
  exerciseId: string,
  { reps, load, repsLeft }: DoneSet,
): Promise<void> {
  const isCount = (n: number, least: number, most: number): boolean =>
    Number.isInteger(n) && n >= least && n <= most;
  if (!isCount(reps, 1, MOST_REPS)) throw refuse('wrong_reps', 'A set needs at least one rep.');
  if (repsLeft !== null && !isCount(repsLeft, 0, MOST_LEFT)) {
    throw refuse('wrong_reps_left', `Reps left go from 0 to ${MOST_LEFT}.`);
  }
  if (liftOf(reads, exerciseId).freeWeight === null) {
    throw refuse('done_on_units', 'This lift is done on the units, and they count its sets.');
  }
  if (load !== null) assertFits(load, await reads.units(exerciseId), reads, exerciseId);
  await logSet(state, {
    exerciseId,
    reps,
    lifter: null,
    ...(load === null ? {} : { weightLbs: load.lbs }),
    ...(repsLeft === null ? {} : { rir: repsLeft }),
  });
}

/** Today's sets of a lift that were logged by hand, in the order done. */
async function handLogged({ store, nowIso }: Reads, exerciseId: string): Promise<StoredSet[]> {
  const session = await store.findLoggedDaySession(todayRange(nowIso, undefined));
  if (session === undefined) return [];
  const sets = await store.getSetsForSession(session.id);
  return sets
    .filter((set) => set.exerciseId === exerciseId && set.userId === LOCAL_USER_ID)
    .sort((a, b) => (a.setIndexInSession ?? 0) - (b.setIndexInSession ?? 0));
}

async function undoLast(reads: Reads, exerciseId: string): Promise<void> {
  const last = (await handLogged(reads, exerciseId)).at(-1);
  if (last === undefined) throw refuse('nothing_to_undo', 'No set of this lift was logged today.');
  await reads.store.deleteLoggedSet(last.id);
}

export async function loggedToday(reads: Reads, exerciseId: string): Promise<DoneSet[]> {
  const sets = await handLogged(reads, exerciseId);
  return dressSets(reads, exerciseId, sets);
}
