// Writes one accepted change to the plan (VW-1300).
//
// The caller holds the transaction and passes a state whose store is that transaction's. Only the
// rows and fields the change touches are written, so a rest or a note on the same row stays.

import { applyChange, type ApplyContext } from '../coaching/apply-change.js';
import type { PlannedLift, PlannedWeek, WeekChange } from '../coaching/types.js';
import { COMMITMENT_WEEKDAYS } from '../schemas/accountability.js';
import type { ServerState } from '../state/server-state.js';
import type { StoredPlannedExercise } from '../store/types.js';
import { plannedWeightOf } from './coach-draft-write.js';
import { weekdayOf } from './coach-week-input.js';

export async function writeChange(
  state: ServerState,
  week: PlannedWeek,
  change: WeekChange,
  context: ApplyContext,
): Promise<PlannedWeek> {
  const after = applyChange(week, change, context);
  for (const [at, day] of after.days.entries()) {
    const before = week.days[at]!;
    for (const [n, row] of day.lifts.entries()) {
      if (JSON.stringify(row) !== JSON.stringify(before.lifts[n])) {
        await writeRow(state, before.lifts[n]!, row);
      }
    }
    if (day.weekday !== before.weekday) await putDayOn(state, day.dayId, day.weekday!);
  }
  return after;
}

async function writeRow(state: ServerState, before: PlannedLift, after: PlannedLift) {
  const { exerciseId, sets, repsLow, repsHigh, rir, weight } = after;
  const isSwap = exerciseId !== before.exerciseId;
  const isNewWeight = JSON.stringify(weight) !== JSON.stringify(before.weight);
  const planned =
    weight === null || weight.scale === null
      ? {}
      : await plannedWeightOf(state, exerciseId, { lbs: weight.lbs, scale: weight.scale });
  await state.store.patchPlannedExercise(after.rowId, (live): StoredPlannedExercise => {
    const next: StoredPlannedExercise = { ...live, exerciseId, targetSets: sets };
    if (repsLow !== null) next.targetRepsLow = repsLow;
    if (repsHigh !== null) next.targetRepsHigh = repsHigh;
    if (rir !== null) next.targetRir = rir;
    if (isNewWeight) {
      delete next.targetWeightLbs;
      delete next.targetWeightScale;
      Object.assign(next, planned);
    }
    // Both were written about the lift that went out.
    if (isSwap) {
      delete next.notes;
      delete next.targetTempo;
    }
    return next;
  });
}

/** The next workout is the first one not done in the week's order, so a moved day changes it. */
export async function putDayOn(
  { store }: ServerState,
  dayId: string,
  dayLabel: string,
): Promise<void> {
  const moved = await store.getWorkoutTemplate(dayId);
  if (moved === undefined) return;
  const days = (await store.getWorkoutTemplatesForWeek(moved.weekId)).map((day) =>
    day.id === dayId ? { ...day, dayLabel } : day,
  );
  const orderOf = (label: string | undefined): number => {
    const weekday = weekdayOf(label);
    return weekday === null ? -1 : COMMITMENT_WEEKDAYS.indexOf(weekday);
  };
  const isDated = days.every((day) => orderOf(day.dayLabel) >= 0);
  const sorted = isDated
    ? [...days].sort((a, b) => orderOf(a.dayLabel) - orderOf(b.dayLabel))
    : days;
  const places = days.map(({ orderIndex }) => orderIndex).sort((a, b) => a - b);
  for (const [at, day] of sorted.entries()) {
    const orderIndex = isDated ? places[at]! : day.orderIndex;
    if (day.id === dayId || orderIndex !== day.orderIndex) {
      await store.putWorkoutTemplate({ ...day, orderIndex });
    }
  }
}
