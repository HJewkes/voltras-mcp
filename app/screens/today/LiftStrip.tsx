import { SetStrip, type SetStripSet } from '@titan-design/react-ui/workout';
import type { TodayLift } from '../../../src/ui/planner/types';

type StripLift = Pick<TodayLift, 'sets' | 'repsLow' | 'repsHigh' | 'logged'>;

/** One bar for each planned set. None when the plan gives no reps, as their length would be a guess. */
export function stripSets({ sets, repsLow, repsHigh, logged }: StripLift): SetStripSet[] {
  const low = repsLow ?? repsHigh;
  if (low === null) return [];
  return Array.from({ length: Math.max(sets, logged.length) }, (_, i): SetStripSet => {
    const reps = logged[i]?.reps;
    if (reps !== undefined) return { status: 'done', velocities: Array<number>(reps).fill(1) };
    if (repsHigh === null || repsHigh <= low) return { status: 'todo', planned: low };
    return { status: 'range', floor: low, max: repsHigh, doneVels: [] };
  });
}

export function LiftStrip({ row }: { row: StripLift }) {
  const sets = stripSets(row);
  return sets.length === 0 ? null : <SetStrip sets={sets} height={6} />;
}
