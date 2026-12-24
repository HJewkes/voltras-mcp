// Free-weight rows in a plan (VW-1041). A plan template holds free-weight lifts beside the
// cable ones; the device never measures them, so the coach logs their sets with `set.log` and
// never arms a slot for them: no guided load, no cascade, no `set.start`, and no day-1 baseline
// load. Kept out of `plan-tools.ts` so that file only calls in.

import { openReEntryWindowEnd } from '../analytics/re-entry-window.js';
import { todayLocal } from '../analytics/training-days.js';
import { isLoggedLift } from '../exercises/logged-lift.js';
import { blockCalendar, planWeeksOf } from '../plan/block-calendar.js';
import { lintFreeWeightInReturnWindow } from '../plan/lint-free-weight-window.js';
import type { PlanWarning } from '../plan/lint-plan.js';
import type { ServerState } from '../state/server-state.js';
import type { StoredPlannedExercise } from '../store/types.js';

/** How a free-weight row is captured: the lifter's report through `set.log`, never the device. */
export const LOG_DO_NOT_ARM = 'log_do_not_arm';

/** The safety line the planning brief and the next workout carry for free-weight lifts. */
export const FREE_WEIGHT_SAFETY =
  'The coach cannot release a free-weight bar: the stop phrase and the stall release do not ' +
  'apply to it. Before any bench, squat or overhead press, set the rack safeties just below ' +
  'the lowest point of the rep, or use a spotter.';

const LOG_ONLY_NOTE =
  `Rows with capture ${LOG_DO_NOT_ARM} are free-weight lifts: ask the lifter for each set and ` +
  'record it with set.log. Never run guided load, a cascade or set.start for them. ' +
  FREE_WEIGHT_SAFETY;

export type PlanRow = StoredPlannedExercise & { capture?: typeof LOG_DO_NOT_ARM };

type CatalogState = Pick<ServerState, 'exercises'>;

function isLoggedRow(state: CatalogState, exerciseId: string): boolean {
  return isLoggedLift(state.exercises.getById(exerciseId));
}

/** The rows the device can arm a slot for; a free-weight row is never one of them. */
export function deviceRowsOnly<T extends { exerciseId: string }>(
  state: CatalogState,
  rows: readonly T[],
): T[] {
  return rows.filter((row) => !isLoggedRow(state, row.exerciseId));
}

/**
 * The next workout's rows with each free-weight row marked `log_do_not_arm`, and the note that
 * says what that means; nothing when the result holds no workout or no free-weight row.
 */
export function logOnlyRows(
  state: CatalogState,
  result: { plannedExercises: StoredPlannedExercise[] } | { ok: true },
): { plannedExercises?: PlanRow[]; freeWeightNote?: string } {
  if (!('plannedExercises' in result)) return {};
  const rows = result.plannedExercises;
  if (!rows.some((row) => isLoggedRow(state, row.exerciseId))) return {};
  return {
    plannedExercises: rows.map((row) =>
      isLoggedRow(state, row.exerciseId) ? { ...row, capture: LOG_DO_NOT_ARM } : row,
    ),
    freeWeightNote: LOG_ONLY_NOTE,
  };
}

/**
 * Warns when the row just written is a free-weight lift in a week that starts inside the open
 * return window. Advisory: a store miss costs the warning, never the write.
 */
export async function lintFreeWeightWindow(
  state: Pick<ServerState, 'exercises' | 'store'>,
  templateId: string,
  written: StoredPlannedExercise | undefined,
): Promise<PlanWarning[]> {
  const exercise = written && state.exercises.getById(written.exerciseId);
  if (written === undefined || exercise === undefined || !isLoggedLift(exercise)) return [];
  try {
    return lintFreeWeightInReturnWindow({
      freeWeightRows: [{ exerciseId: exercise.id, name: exercise.name }],
      weekStartsOn: await weekStartsOn(state, templateId),
      windowEndsOn: await openReEntryWindowEnd(state.store, undefined),
    });
  } catch {
    return [];
  }
}

/** The first local date of the template's calendar week, or `null` when its block is undated. */
async function weekStartsOn(
  state: Pick<ServerState, 'store'>,
  templateId: string,
): Promise<string | null> {
  const template = await state.store.getWorkoutTemplate(templateId);
  const week = template && (await state.store.getTrainingWeek(template.weekId));
  if (week === undefined) return null;
  const live = await state.store.getLiveBlockSchedule(week.blockId);
  const rows = await state.store.getTrainingWeeksForBlock(week.blockId);
  const calendar = blockCalendar(live, planWeeksOf(rows), todayLocal());
  const planWeek = week.orderIndex + 1;
  return calendar.weeks.find((w) => w.planWeek === planWeek)?.startsOn ?? null;
}
