// A planned workout as it stands on the day it is done (VW-1298): the plan's rows with the lifter's
// changes for that day laid over them.
//
// The plan itself is never touched, so whatever edits, checks or judges the plan reads its rows from
// the store. Whatever runs or reports a workout reads them here, and then it cannot offer a lift or
// a load the lifter changed on the phone.

import { localDate, localMidnightIso, todayLocal } from '../analytics/training-days.js';
import type { Reason, StartingLoad } from '../coaching/types.js';
import type { SessionStore, StoredPlannedExercise } from '../store/types.js';
import { addDays } from './block-calendar.js';
import { readKept } from './kept.js';

type Row = StoredPlannedExercise;

/** What a row says of its weight. All of it changes together. */
export type RowWeight = Pick<
  Row,
  'targetWeightLbs' | 'targetWeightScale' | 'targetLoadBasis' | 'targetRir' | 'loadReason'
>;

export interface Swap {
  readonly exerciseId: string;
  readonly weight: RowWeight;
  /** What the rules said of its load when it was chosen. */
  readonly opening: StartingLoad;
}

/** One choice, worked out when it was made: a later reader only lays it over the row. */
export type DayChange =
  | { readonly kind: 'swap'; readonly rowId: string; readonly swap: Swap | null }
  | { readonly kind: 'load'; readonly rowId: string; readonly weight: RowWeight }
  | { readonly kind: 'sets'; readonly rowId: string; readonly sets: number }
  | { readonly kind: 'short'; readonly short: ShortDay | null }
  /** The lifter says it is done, with planned sets left. */
  | { readonly kind: 'finished'; readonly isFinished: boolean };
export type KeptDayChange = DayChange & { readonly dayId: string };

export interface ShortDay {
  readonly drops: readonly string[];
  readonly reason: Reason | null;
}

export interface RowEdit {
  readonly swap?: Swap;
  readonly weight?: RowWeight;
  readonly sets?: number;
}

export interface DayEdits {
  readonly short: ShortDay | null;
  readonly isFinished: boolean;
  readonly rows: ReadonlyMap<string, RowEdit>;
}

export async function readDayEdits(
  store: Pick<SessionStore, 'listAdvisoryDecisions'>,
  dayId: string,
  on: string,
): Promise<DayEdits> {
  const all = await readKept<KeptDayChange>(store, 'app_today', {
    issuedFrom: localMidnightIso(on),
    issuedBefore: localMidnightIso(addDays(on, 1)),
  });
  const rows = new Map<string, RowEdit>();
  let short: ShortDay | null = null;
  let isFinished = false;
  for (const change of all.filter((one) => one.dayId === dayId)) {
    if (change.kind === 'short') short = change.short;
    else if (change.kind === 'finished') isFinished = change.isFinished;
    else rows.set(change.rowId, withChange(rows.get(change.rowId) ?? {}, change));
  }
  return { short, isFinished, rows };
}

function withChange(edit: RowEdit, change: Extract<DayChange, { rowId: string }>): RowEdit {
  if (change.kind === 'load') return { ...edit, weight: change.weight };
  if (change.kind === 'sets') return { ...edit, sets: change.sets };
  // A load chosen for one lift says nothing about another.
  const { weight: _weight, swap: _swap, ...rest } = edit;
  return change.swap === null ? rest : { ...rest, swap: change.swap };
}

/** The rows of the day, with its changes. A lift a short day leaves out is not in them. */
export const withDayEdits = (rows: readonly Row[], { short, rows: edits }: DayEdits): Row[] =>
  rows
    .filter(({ id }) => short?.drops.includes(id) !== true)
    .map((row) => editedRow(row, edits.get(row.id)));

function editedRow(row: Row, { swap, weight, sets }: RowEdit = {}): Row {
  const lift = swap === undefined ? row : { ...forAnyLift(row), exerciseId: swap.exerciseId };
  const set = weight ?? swap?.weight;
  return {
    ...(set === undefined ? lift : withRowWeight(lift, set)),
    targetSets: sets ?? row.targetSets,
  };
}

/** The coach's note and tempo were written for the lift that was planned. */
function forAnyLift({ notes: _notes, targetTempo: _tempo, ...row }: Row): Row {
  return row;
}

/**
 * `targetRir` stays when the new weight does not come with one of its own. `externalId` goes: it says
 * that a trainer's import gave the number, and the scale of such a number is not trusted.
 */
export function withRowWeight(row: Row, weight: RowWeight): Row {
  const {
    targetWeightLbs: _lbs,
    targetWeightScale: _scale,
    targetLoadBasis: _basis,
    loadReason: _reason,
    externalId: _imported,
    ...rest
  } = row;
  return { ...rest, ...weight };
}

// --- for whatever runs or reports the workout ---

export type TodaysPlanReader = Pick<
  SessionStore,
  'getPlannedExercisesForTemplate' | 'getAssignmentsForTemplate' | 'listAdvisoryDecisions'
>;

/**
 * A workout keeps the changes of the day it was begun, past midnight and in a later report. One
 * nobody has begun has today's.
 */
export async function readTodaysRows(store: TodaysPlanReader, templateId: string): Promise<Row[]> {
  const rows = await store.getPlannedExercisesForTemplate(templateId);
  const links = await store.getAssignmentsForTemplate(templateId);
  const [begun] = links.map(({ assignedAt }) => assignedAt).sort();
  const on = begun === undefined ? todayLocal() : localDate(begun);
  return withDayEdits(rows, await readDayEdits(store, templateId, on));
}

/** One planned row by its id. A lift the short day leaves out is as it was planned. */
export async function readTodaysRow(
  store: TodaysPlanReader & Pick<SessionStore, 'getPlannedExercise'>,
  rowId: string,
): Promise<Row | undefined> {
  const planned = await store.getPlannedExercise(rowId);
  if (planned === undefined) return undefined;
  const rows = await readTodaysRows(store, planned.workoutTemplateId);
  return rows.find(({ id }) => id === rowId) ?? planned;
}

/**
 * Today's rows while the units are still on `exerciseId`. When the lifter swapped or dropped that
 * lift with its session open, it stays where it was, with no set left to do: what follows it is then
 * still known.
 */
export async function readRowsInHand(
  store: TodaysPlanReader,
  templateId: string,
  exerciseId: string | undefined,
): Promise<Row[]> {
  const rows = await readTodaysRows(store, templateId);
  if (rows.some((row) => row.exerciseId === exerciseId)) return rows;
  const planned = await store.getPlannedExercisesForTemplate(templateId);
  const left = planned.find((row) => row.exerciseId === exerciseId);
  if (left === undefined) return rows;
  const at = rows.findIndex(({ orderIndex }) => orderIndex >= left.orderIndex);
  const before = at === -1 ? rows.length : at;
  return [...rows.slice(0, before), { ...left, targetSets: 0 }, ...rows.slice(before)];
}
