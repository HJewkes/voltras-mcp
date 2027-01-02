// What the lifter changed in a drafted block (VW-1298). The draft is the coaching rules' own and is
// never rewritten: the changes are kept beside it, laid over it to be seen, and written to the plan
// with it when it is approved.

import { unconfirmedNeeds } from '../../../coaching/attachments.js';
import { COACH_CATALOG } from '../../../coaching/pick-lifts.js';
import type {
  AttachmentAnswers,
  AttachmentNeed,
  BlockDraft,
  DraftLift,
  StartingLoad,
  Weekday,
} from '../../../coaching/types.js';
import type { PlanLoad, PlannerAnswer } from '../types.js';
import { ruleLoad } from './loads.js';
import type { Reads } from './reads.js';

type EditAnswer = Extract<PlannerAnswer, { kind: 'edit_draft' }>;
export type RowEdit = Pick<EditAnswer, 'rowId' | 'edit'>;

export interface DraftRow {
  /** Stays with the place in the day, so that it survives a swap. */
  readonly rowId: string;
  /** The lift the rules picked, by which its plan row is found. */
  readonly pickedId: string;
  readonly exerciseId: string;
  readonly sets: number;
  readonly repsLow: number;
  readonly repsHigh: number;
  readonly restSec: number;
  readonly load: PlanLoad;
  readonly unconfirmed: readonly AttachmentNeed[];
  readonly isChanged: boolean;
}

export interface DraftDayRows {
  readonly weekday: Weekday;
  readonly name: string;
  /** The rules' own number. Null once a lift of the day was changed. */
  readonly minutes: number | null;
  readonly rows: readonly DraftRow[];
}

export interface DraftWeekRows {
  readonly index: number;
  readonly isEasy: boolean;
  readonly days: readonly DraftDayRows[];
}

const rowIdOf = (weekday: Weekday, exerciseId: string): string => `${weekday}/${exerciseId}`;

export function rowsOfDraft({ weeks }: BlockDraft, { exercises }: Reads): DraftWeekRows[] {
  const rowOf = (weekday: Weekday, lift: DraftLift): DraftRow => ({
    rowId: rowIdOf(weekday, lift.exerciseId),
    pickedId: lift.exerciseId,
    ...{ exerciseId: lift.exerciseId, sets: lift.sets, restSec: lift.restSec },
    ...{ repsLow: lift.repsLow, repsHigh: lift.repsHigh },
    load: ruleLoad(lift.load, exercises.getById(lift.exerciseId)),
    unconfirmed: lift.unconfirmed ?? [],
    isChanged: false,
  });
  return weeks.map(({ index, easy, days }) => ({
    index,
    isEasy: easy,
    days: days.map(({ weekday, name, minutes, lifts }) => ({
      ...{ weekday, name, minutes },
      rows: lifts.map((lift) => rowOf(weekday, lift)),
    })),
  }));
}

export interface EditContext {
  readonly reads: Reads;
  readonly attachments: AttachmentAnswers;
  /** What a lift swapped in opens at, by the block rules. */
  readonly openingFor: (exerciseId: string) => Promise<StartingLoad>;
}

/** Each change in turn, so that the last word on a row stands. */
export async function withEdits(
  weeks: readonly DraftWeekRows[],
  edits: readonly RowEdit[],
  context: EditContext,
): Promise<readonly DraftWeekRows[]> {
  let now = weeks;
  for (const one of edits) now = await withEdit(now, one, context);
  return now;
}

async function withEdit(
  weeks: readonly DraftWeekRows[],
  { rowId, edit }: RowEdit,
  context: EditContext,
): Promise<DraftWeekRows[]> {
  const first = findRow(weeks, rowId)?.row;
  const opening =
    edit.kind === 'swap'
      ? ruleLoad(await context.openingFor(edit.to), context.reads.exercises.getById(edit.to))
      : null;
  const changed = (row: DraftRow, week: number): DraftRow[] => {
    if (row.rowId !== rowId || first === undefined) return [row];
    if (edit.kind === 'remove') return [];
    const next = { ...row, isChanged: true };
    if (edit.kind === 'swap') {
      const load: PlanLoad = week === 1 ? opening! : { kind: 'after_week_one' };
      const unconfirmed = needsOf(edit.to, context.attachments);
      return [{ ...next, exerciseId: edit.to, load, unconfirmed }];
    }
    if (edit.kind === 'sets') {
      return [{ ...next, sets: Math.max(1, row.sets + edit.sets - first.sets) }];
    }
    if (week === 1) return [{ ...next, load: { kind: 'chosen', ...edit.load } as PlanLoad }];
    return [{ ...next, load: shifted(row.load, first.load, edit.load.lbs) }];
  };
  return weeks.map((week) => ({
    ...week,
    days: week.days.map((day) =>
      day.rows.some((row) => row.rowId === rowId)
        ? { ...day, minutes: null, rows: day.rows.flatMap((row) => changed(row, week.index)) }
        : day,
    ),
  }));
}

/** A later week's estimate moves with week 1. With none to move, there is still none. */
function shifted(load: PlanLoad, first: PlanLoad, lbs: number): PlanLoad {
  if (!('reads' in load) || !('reads' in first)) return load;
  const moved = load.lbs + lbs - first.lbs;
  if (moved <= 0) return { kind: 'after_week_one' };
  const { lbs: _lbs, scale, reads } = load;
  // Nobody lifted the new number, so a load with sets behind it has none now.
  const kind = load.kind === 'projected' ? 'projected' : 'chosen';
  return { kind, lbs: moved, scale, reads } as PlanLoad;
}

function needsOf(exerciseId: string, attachments: AttachmentAnswers): AttachmentNeed[] {
  const lift = COACH_CATALOG.find(({ id }) => id === exerciseId);
  return lift === undefined ? [] : unconfirmedNeeds(lift, attachments);
}

/** A row as week 1 has it, with its day. */
export function findRow(
  [first]: readonly DraftWeekRows[],
  rowId: string,
): { readonly day: DraftDayRows; readonly row: DraftRow } | null {
  for (const day of first?.days ?? []) {
    const row = day.rows.find((one) => one.rowId === rowId);
    if (row !== undefined) return { day, row };
  }
  return null;
}
