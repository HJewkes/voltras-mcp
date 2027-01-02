// What the lifter changed for today only (VW-1298). The plan's rows are never touched: the changes
// are kept beside them, for one workout on one date, and laid over it when Today is read.

import type { Reason } from '../../../coaching/types.js';
import { reasonOf } from '../../../coaching/week-context.js';
import {
  LOCAL_USER_ID,
  type SessionStore,
  type StoredPlannedExercise,
  type StoredSet,
} from '../../../store/types.js';
import type { ServerState } from '../../../state/server-state.js';
import { logSet, todayRange } from '../../../tools/set-log-tools.js';
import type { LiftUnits } from '../../../plan/lift-units.js';
import type { DoneSet, PlanLoad, PlannerAnswer, ReadLbs } from '../types.js';
import { keep, readKept } from './kept.js';
import { dressSets } from './lift-days.js';
import { fitsLift, ruleLoad } from './loads.js';
import { liftOf, type Reads } from './reads.js';
import { GONE, Refusal, refuse } from './refusals.js';
import { openSwaps, type Swaps } from './swaps.js';
import type { StoredDay } from './plan.js';

type TodayAnswer = Extract<
  PlannerAnswer,
  { kind: 'swap_today' | 'load_today' | 'sets_today' | 'short_today' | 'log_set' | 'undo_set' }
>;
type Choice = Extract<
  TodayAnswer,
  { kind: 'swap_today' | 'load_today' | 'sets_today' | 'short_today' }
>;
type KeptChoice = Choice & { readonly on: string };

export interface RowEdit {
  /** The lift done in its place. */
  readonly to?: string;
  readonly load?: ReadLbs;
  readonly sets?: number;
}

export interface DayEdits {
  readonly isShort: boolean;
  readonly rows: ReadonlyMap<string, RowEdit>;
}

export async function readDayEdits(
  store: SessionStore,
  dayId: string,
  on: string,
): Promise<DayEdits> {
  const all = await readKept<KeptChoice>(store, 'app_today');
  const rows = new Map<string, RowEdit>();
  let isShort = false;
  for (const choice of all.filter((one) => one.dayId === dayId && one.on === on)) {
    if (choice.kind === 'short_today') isShort = choice.isShort;
    else rows.set(choice.rowId, withChoice(rows.get(choice.rowId) ?? {}, choice));
  }
  return { isShort, rows };
}

function withChoice(edit: RowEdit, choice: Exclude<Choice, { kind: 'short_today' }>): RowEdit {
  if (choice.kind === 'load_today') return { ...edit, load: choice.load };
  if (choice.kind === 'sets_today') return { ...edit, sets: choice.sets };
  // A load chosen for one lift says nothing about another.
  const { load: _load, to: _to, ...rest } = edit;
  return choice.to === null ? rest : { ...rest, to: choice.to };
}

/** Today's workout with today's own changes in its rows. */
export interface EditedDay {
  readonly planned: StoredDay;
  readonly day: StoredDay;
  readonly edits: DayEdits;
  /** By row: the loads that are not the plan's own, and why. */
  readonly loads: ReadonlyMap<string, PlanLoad>;
  readonly reasons: ReadonlyMap<string, Reason>;
  readonly swaps: Swaps;
}

export async function editedDay(reads: Reads, planned: StoredDay): Promise<EditedDay> {
  const edits = await readDayEdits(reads.store, planned.template.id, reads.today);
  const swaps = await openSwaps(reads, reads.today);
  const loads = new Map<string, PlanLoad>();
  const reasons = new Map<string, Reason>();
  const rows = planned.rows.map(async (row) => {
    const { to, load, sets } = edits.rows.get(row.id) ?? {};
    const swapped =
      to === undefined ? null : ruleLoad(await swaps.openingFor(to), reads.exercises.getById(to));
    if (to !== undefined) reasons.set(row.id, swappedFor(liftOf(reads, row.exerciseId).name));
    const set = load === undefined ? swapped : ({ kind: 'chosen', ...load } as PlanLoad);
    if (set !== null) loads.set(row.id, set);
    return {
      ...(set === null ? row : withWeight(row, set)),
      exerciseId: to ?? row.exerciseId,
      targetSets: sets ?? row.targetSets,
    };
  });
  const day = { ...planned, rows: await Promise.all(rows) };
  return { planned, day, edits, loads, reasons, swaps };
}

const swappedFor = (name: string): Reason =>
  reasonOf('swapped_today', `In for ${name}, today only.`);

/** The load as a plan row holds it, so that it is compared with last time as the plan's own is. */
function withWeight(row: StoredPlannedExercise, load: PlanLoad): StoredPlannedExercise {
  const { targetWeightLbs: _lbs, targetWeightScale: _scale, ...rest } = row;
  if (!('reads' in load)) return rest;
  const mark = load.scale === 'free_weight' ? {} : { targetWeightScale: load.scale };
  return { ...rest, targetWeightLbs: load.lbs, ...mark };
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
  const keepIt = (choice: Choice): Promise<void> =>
    keep(reads.store, 'app_today', { ...choice, on: reads.today }, reads.nowIso);
  if (answer.kind === 'short_today') return keepIt(answer);
  const row = day.rows.find(({ id }) => id === answer.rowId);
  if (row === undefined) throw new Refusal(GONE);
  const edits = (await readDayEdits(reads.store, answer.dayId, reads.today)).rows;
  const exerciseId = edits.get(row.id)?.to ?? row.exerciseId;
  switch (answer.kind) {
    case 'swap_today':
      if (answer.to !== null) {
        const options = await (
          await openSwaps(reads, reads.today)
        ).for(row.exerciseId, liftsToday(day, edits, row.id));
        if (options.every(({ lift }) => lift.exerciseId !== answer.to)) throw new Refusal(GONE);
      }
      return keepIt(answer);
    case 'load_today':
      assertFits(answer.load, await reads.units(exerciseId), reads, exerciseId);
      return keepIt(answer);
    case 'sets_today':
      if (!Number.isInteger(answer.sets) || answer.sets < 1 || answer.sets > MOST_SETS) {
        throw refuse('wrong_sets', `A lift needs 1 to ${MOST_SETS} sets.`);
      }
      return keepIt(answer);
    case 'log_set':
      return logByHand(reads, state, exerciseId, answer.set);
    case 'undo_set':
      return undoLast(reads, exerciseId);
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
    .map(({ id, exerciseId }) => edits.get(id)?.to ?? exerciseId);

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
