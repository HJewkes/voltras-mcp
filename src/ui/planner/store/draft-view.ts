// A drafted block as the screens show it (VW-1298).

import type { BlockDraft, BlockGoal, Reason } from '../../../coaching/types.js';
import { reasonOf } from '../../../coaching/week-context.js';
import { estimateSessionMinutes } from '../../../dashboard/read-models/session-pace.js';
import { TITAN_MUSCLE_GROUPS } from '../../../exercises/muscle-map.js';
import { COMMITMENT_WEEKDAYS } from '../../../schemas/accountability.js';
import type { StoredPlannedExercise } from '../../../store/types.js';
import { addDays } from '../dates.js';
import type { DraftDayView, DraftLiftView, DraftView, DraftWeekView } from '../types.js';
import { planLift, withWeight } from './dress.js';
import {
  rowsOfDraft,
  type DraftDayRows,
  type DraftRow,
  type DraftWeekRows,
} from './draft-edits.js';
import { stepFor } from './loads.js';
import { plannedSets } from './muscles.js';
import type { Reads } from './reads.js';
import { AVOID_FIRST } from './refusals.js';
import type { Swaps } from './swaps.js';

export interface DraftAsked {
  readonly goal: BlockGoal;
  readonly startsOn: string;
  readonly lightBlock?: boolean | undefined;
}

const BLOCK_NAME = { hypertrophy: 'Build muscle', strength: 'Heavier lifts' } as const;

export const draftName = ({ goal, lightBlock }: DraftAsked): string =>
  lightBlock === true ? 'Light block' : BLOCK_NAME[goal];

const YOU_CHANGED = reasonOf('you_changed', 'You changed this.');

interface Dressing {
  readonly reads: Reads;
  readonly draft: BlockDraft;
  /** Only for a draft open to changes: working them out is most of what a draft costs to show. */
  readonly swaps?: Swaps | undefined;
}

/** `weeks`: with what the lifter changed. Left out: as the rules made it. */
export async function draftView(
  { reads, draft, swaps }: Dressing,
  asked: DraftAsked,
  weeks: readonly DraftWeekRows[] = rowsOfDraft(draft, reads),
): Promise<DraftView> {
  const { goal, startsOn } = asked;
  const isAsked = draft.unknowns.every(({ field }) => field !== 'avoid');
  return {
    ...{ name: draftName(asked), goal, startsOn },
    endsOn: addDays(startsOn, weeks.length * 7 - 1),
    weeks: await Promise.all(
      weeks.map((week) => weekView({ reads, draft, swaps }, week, startsOn)),
    ),
    busiestWeek: busiestWeek(reads, weeks),
    gaps: draft.gaps.map(({ text }) => text),
    unknowns: draft.unknowns.filter(({ field }) => field !== 'attachments'),
    blockedBy: isAsked ? null : AVOID_FIRST,
  };
}

async function weekView(
  dressing: Dressing,
  week: DraftWeekRows,
  blockStartsOn: string,
): Promise<DraftWeekView> {
  const startsOn = addDays(blockStartsOn, (week.index - 1) * 7);
  const days = week.days.map(async (day): Promise<DraftDayView> => {
    const on = addDays(startsOn, COMMITMENT_WEEKDAYS.indexOf(day.weekday));
    return {
      ...{ name: day.name, weekday: day.weekday, on },
      minutes: day.minutes ?? minutesOf(dressing.reads, day),
      lifts: await Promise.all(day.rows.map((row) => liftView(dressing, week, day, row))),
    };
  });
  return { index: week.index, isEasy: week.isEasy, startsOn, days: await Promise.all(days) };
}

const minutesOf = ({ exercises }: Reads, { rows }: DraftDayRows): number =>
  estimateSessionMinutes(rows.map(planRow), exercises) ?? 0;

const planRow = (row: DraftRow, at: number): StoredPlannedExercise =>
  withWeight(
    {
      ...{ id: row.rowId, workoutTemplateId: '', orderIndex: at, exerciseId: row.exerciseId },
      ...{ targetSets: row.sets, targetRepsLow: row.repsLow, targetRepsHigh: row.repsHigh },
      restSec: row.restSec,
    },
    row.load,
  );

async function liftView(
  { reads, draft, swaps }: Dressing,
  week: DraftWeekRows,
  day: DraftDayRows,
  row: DraftRow,
): Promise<DraftLiftView> {
  const { exerciseId, pickedId, load, isChanged, unconfirmed } = row;
  const dressed = await planLift(reads, planRow(row, 0), {
    ...{ isLater: week.index > 1, before: reads.nowIso, set: load },
  });
  const others = day.rows.filter((one) => one !== row).map((one) => one.exerciseId);
  return {
    ...dressed,
    reason: isChanged ? YOU_CHANGED : reasonFor(draft, week, `${day.weekday}/${pickedId}`),
    stepLbs: stepFor(await reads.units(exerciseId), reads.exercises.getById(exerciseId)),
    swaps: (await swaps?.for(exerciseId, others)) ?? [],
    isChanged,
    unconfirmed,
  };
}

/** Week 1 has a reason for each lift. The later ones follow from the block's own two. */
function reasonFor({ reasons }: BlockDraft, week: DraftWeekRows, lift: string): Reason | null {
  if (week.index > 1) return reasons[week.isEasy ? 'block/easy_week' : 'block/ramp'];
  return (reasons as Readonly<Record<string, Reason | undefined>>)[`lift/${lift}/load`] ?? null;
}

function busiestWeek(reads: Reads, weeks: readonly DraftWeekRows[]): DraftView['busiestWeek'] {
  const totalOf = ({ days }: DraftWeekRows): number =>
    days.flatMap(({ rows }) => rows).reduce((sum, { sets }) => sum + sets, 0);
  const most = weeks.reduce((best, week) => (totalOf(week) > totalOf(best) ? week : best));
  const setsFor = plannedSets(
    reads,
    most.days.map(({ rows }) => ({ status: 'planned', rows: rows.map(planRow) })),
  );
  const muscles = TITAN_MUSCLE_GROUPS.map((muscle) => ({ muscle, sets: setsFor(muscle) }))
    .filter(({ sets }) => sets > 0)
    .sort((a, b) => b.sets - a.sets);
  return { index: most.index, muscles };
}
