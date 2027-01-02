// The lifter's answer about what a lift's old planned weights count (VW-1176).
//
// A plan holds one lift on many rows, so the coach asks once and the answer covers every unmarked
// row of the lift in the workouts ahead or under way. "Each" on a shared bar doubles the stored number, so a
// wrong write here can double the load on a person:
// - every unmarked row must be named, to answer or to skip, with the weight the lifter was told;
// - only an unmarked row can be answered, so a repeated call cannot double twice;
// - all of it is written or none of it, against one reading of the card and the rows.

import type { z } from 'zod';

import { UNIT_LADDER } from '../analytics/bar-target.js';
import { todayLocal } from '../analytics/training-days.js';
import { UserFacingError } from '../errors.js';
import { isWorkoutDone, resolveCurrentBlock } from '../plan/current-block.js';
import { isFreeWeight, readLiftUnits, type LiftUnits } from '../plan/lift-units.js';
import { describePlannedLoad, type PlannedLoad } from '../plan/planned-load-read.js';
import type { PlanExerciseConfirmLoadInput } from '../schemas/plan.js';
import type { KeptReason } from '../store/kept-reason.js';
import type { ServerState } from '../state/server-state.js';
import type { PlannedWeightScale, StoredPlannedExercise } from '../store/types.js';

type Input = z.infer<typeof PlanExerciseConfirmLoadInput>;
type Source = Pick<ServerState, 'store' | 'exercises'>;
type WeightedRow = StoredPlannedExercise & { targetWeightLbs: number };

class ToolError extends UserFacingError {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = 'ToolError';
  }
}

export interface UnmarkedRow {
  plannedExerciseId: string;
  targetWeightLbs: number;
  workout: string;
  /** From the trainer's import, not written here. */
  imported: boolean;
  /** The row's text as written: the trainer's own words on an imported row. */
  text?: string;
}

export interface AnsweredRow {
  plannedExerciseId: string;
  oldWeightLbs: number;
  newWeightLbs: number;
  targetWeightScale: PlannedWeightScale;
  plannedLoad?: PlannedLoad;
}

export interface ConfirmLoadResult {
  written: boolean;
  exerciseId: string;
  units: LiftUnits;
  answered: AnsweredRow[];
  /** Rows nobody has answered for yet, the skipped ones included. */
  stillUnmarked: UnmarkedRow[];
  /** The rows' texts differ in more than their numbers, so one answer may not fit them all. */
  textsDiffer: boolean;
  note: string;
}

export async function confirmPlannedLoad(
  { store, exercises }: Source,
  input: Input,
): Promise<ConfirmLoadResult> {
  return store.transaction(async (tx) => {
    const state: Source = { store: tx, exercises };
    const open = await unmarkedRows(state, input.exerciseId);
    const lift = await readLiftUnits(state, input.exerciseId);
    if (input.answer === undefined) return listing(input, open, lift);
    const answered = checkedRows(input, open);
    const scale = scaleFor(input.answer, lift, answered);
    const factor = input.answer === 'each_unit' && scale === 'bar_total' ? 2 : 1;
    const written: AnsweredRow[] = [];
    for (const { row } of answered) {
      written.push(await answerRow(state, row, { factor, scale, lift }));
    }
    const left = open.filter(({ row }) => input.skip?.includes(row.id));
    return { ...result(input, left, lift), written: true, answered: written, note: READ_BACK };
  });
}

const READ_BACK = 'Read the new numbers back to the lifter.';

const LISTED: Record<LiftUnits, string> = {
  shared_bar: 'Nothing written. Say the numbers and ask once: each unit, or both cables together?',
  separate: "Nothing written. Say the numbers and ask once: is that each unit's?",
  one_unit: 'Nothing written. Say the numbers and ask once if they are right.',
  not_stated: 'Nothing written. No card says how two units are joined: confirm the card first.',
  unreadable: 'Nothing written. The card is unreadable or contradicts itself: confirm it first.',
  no_unit: 'Nothing written. A free-weight lift: no unit holds this load.',
  two_dumbbells:
    'Nothing written. Ask if the number is one dumbbell or the pair, and write the row again ' +
    'with `targetLoadBasis`.',
};

const TEXTS_DIFFER =
  'The texts differ: ask if one answer fits every row, and leave the others out with `skip`.';

interface OpenRow {
  row: WeightedRow;
  workout: string;
}

function listing(input: Input, open: OpenRow[], lift: LiftUnits): ConfirmLoadResult {
  if (input.rows !== undefined || input.skip !== undefined) {
    throw new ToolError('INVALID_INPUT', '`rows` and `skip` need an `answer`. Nothing written.');
  }
  const found = result(input, open, lift);
  if (open.length === 0)
    return { ...found, note: 'No unmarked weight on this lift, finished workouts left out.' };
  return { ...found, note: found.textsDiffer ? `${LISTED[lift]} ${TEXTS_DIFFER}` : LISTED[lift] };
}

function result(input: Input, open: OpenRow[], lift: LiftUnits): Omit<ConfirmLoadResult, 'note'> {
  return {
    written: false,
    exerciseId: input.exerciseId,
    units: lift,
    answered: [],
    stillUnmarked: open.map(toUnmarkedRow),
    textsDiffer: new Set(open.map(({ row }) => wording(row.notes))).size > 1,
  };
}

function toUnmarkedRow({ row, workout }: OpenRow): UnmarkedRow {
  return {
    plannedExerciseId: row.id,
    targetWeightLbs: row.targetWeightLbs,
    workout,
    imported: row.externalId !== undefined,
    ...(row.notes !== undefined ? { text: row.notes } : {}),
  };
}

/** The text without its numbers, so "3 x 8 @ 80 lb" and "3 x 8 @ 85 lb" read the same. */
function wording(text: string | undefined): string {
  return (text ?? '')
    .toLowerCase()
    .replace(/\d+(\.\d+)?/g, '#')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Every row of the lift with an unmarked weight, in the workouts still ahead or under way. */
async function unmarkedRows({ store }: Source, exerciseId: string): Promise<OpenRow[]> {
  const { program } = await resolveCurrentBlock(store, todayLocal());
  if (program === null) throw new ToolError('NO_PROGRAM_FOUND', 'No training program is active.');
  const open: OpenRow[] = [];
  for (const block of await store.getTrainingBlocksForProgram(program.id)) {
    for (const week of await store.getTrainingWeeksForBlock(block.id)) {
      for (const template of await store.getWorkoutTemplatesForWeek(week.id)) {
        if (await isBehind(store, template.id)) continue;
        const rows = await store.getPlannedExercisesForTemplate(template.id);
        const found = rows.filter((row) => row.exerciseId === exerciseId).filter(isUnmarked);
        open.push(...found.map((row) => ({ row, workout: template.name })));
      }
    }
  }
  return open;
}

/**
 * Trained and over. `plan.next_workout` passes over a workout as soon as a session is linked, but
 * its rows are still being lifted until that session has ended. Read from the store, so a restart
 * in the middle of a workout changes nothing.
 */
async function isBehind(store: Source['store'], templateId: string): Promise<boolean> {
  if (!(await isWorkoutDone(store, templateId))) return false;
  for (const { sessionId } of await store.getAssignmentsForTemplate(templateId)) {
    const session = await store.getSession(sessionId);
    if (session !== undefined && session.endedAt === undefined) return false;
  }
  return true;
}

function isUnmarked(row: StoredPlannedExercise): row is WeightedRow {
  return row.targetWeightLbs !== undefined && row.targetWeightScale === undefined;
}

/** The rows to answer, once every unmarked row is accounted for exactly once. */
function checkedRows(input: Input, open: OpenRow[]): OpenRow[] {
  const rows = input.rows ?? [];
  const named = [...rows.map((row) => row.plannedExerciseId), ...(input.skip ?? [])];
  if (rows.length === 0) throw new ToolError('INVALID_INPUT', 'An `answer` needs `rows`.');
  if (new Set(named).size !== named.length) {
    throw new ToolError('INVALID_INPUT', 'A row is named twice across `rows` and `skip`.');
  }
  const byId = new Map(open.map((entry) => [entry.row.id, entry]));
  const stranger = named.find((id) => !byId.has(id));
  if (stranger !== undefined) {
    throw refused(
      'ROW_NOT_UNMARKED',
      `"${stranger}" is not an unmarked row of this lift in a workout ahead or under way`,
    );
  }
  const missing = open.filter(({ row }) => !named.includes(row.id)).map(({ row }) => row.id);
  if (missing.length > 0) {
    throw refused('ROWS_MISSING', `Not in \`rows\` or \`skip\`: ${missing.join(', ')}`);
  }
  return rows.map(({ plannedExerciseId, targetWeightLbs }) => {
    const entry = byId.get(plannedExerciseId)!;
    if (entry.row.targetWeightLbs === targetWeightLbs) return entry;
    const now = `now ${entry.row.targetWeightLbs} lb, not ${targetWeightLbs} lb`;
    throw refused('WEIGHT_CHANGED', `"${plannedExerciseId}" is ${now}`);
  });
}

function refused(code: string, why: string): ToolError {
  return new ToolError(code, `${why}. Nothing written. List the rows again and ask again.`);
}

/** What the answer is stored as on this lift. Throws when the lift cannot take the answer. */
function scaleFor(
  answer: PlannedWeightScale,
  lift: LiftUnits,
  answered: OpenRow[],
): PlannedWeightScale {
  if (lift === 'not_stated' || lift === 'unreadable' || isFreeWeight(lift)) {
    throw new ToolError('LIFT_UNITS_UNKNOWN', LISTED[lift]);
  }
  if (lift !== 'shared_bar') {
    if (answer === 'each_unit') return 'each_unit';
    throw new ToolError(
      'NOT_A_SHARED_BAR',
      "This lift is not on a shared bar. Ask for each unit's number and write that. Nothing written.",
    );
  }
  const heavy = answered.find(({ row }) => row.targetWeightLbs > UNIT_LADDER.maxLbs);
  if (answer === 'each_unit' && heavy !== undefined) {
    const { targetWeightLbs } = heavy.row;
    throw new ToolError(
      'OVER_UNIT_LIMIT',
      `One unit holds ${UNIT_LADDER.maxLbs} lb at most, so ${targetWeightLbs} lb is probably both ` +
        'cables together. Ask again. Nothing written.',
    );
  }
  return 'bar_total';
}

/** What was lifted to set the load was counted as the load was, so it follows the same answer. */
const scaledReason = ({ from, ...reason }: KeptReason, factor: number): KeptReason =>
  from === undefined
    ? reason
    : { ...reason, from: { ...from, liftedLbs: from.liftedLbs * factor } };

async function answerRow(
  { store }: Source,
  row: WeightedRow,
  { factor, scale, lift }: { factor: number; scale: PlannedWeightScale; lift: LiftUnits },
): Promise<AnsweredRow> {
  const next = {
    ...row,
    targetWeightLbs: row.targetWeightLbs * factor,
    targetWeightScale: scale,
    ...(row.loadReason === undefined ? {} : { loadReason: scaledReason(row.loadReason, factor) }),
  };
  await store.putPlannedExercise(next);
  const plannedLoad = describePlannedLoad(next, lift);
  return {
    plannedExerciseId: row.id,
    oldWeightLbs: row.targetWeightLbs,
    newWeightLbs: next.targetWeightLbs,
    targetWeightScale: scale,
    ...(plannedLoad !== undefined ? { plannedLoad } : {}),
  };
}
