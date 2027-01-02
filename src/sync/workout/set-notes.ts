// Keeping each report's `set_id` in step with which sets live (VW-1304).
//
// The store clears `self_reports.set_id` when the set is deleted. So an empty `set_id` can be the
// lifter's choice or only the trace of a delete, and a delete that loses must take its trace along.

import { type WorkoutContents } from './schema.js';

type Report = WorkoutContents['reports'][number];

/**
 * The reports of `body`, each naming a set in `live` or none.
 *
 * `live` holds the ids of the sets the result will have. `others` are versions of the same workout,
 * the shared one first. An empty `set_id` is filled in again from the first of them that holds the
 * report, unless `body` still has that set: then the lifter detached the report on purpose.
 */
export function settleReports(
  body: WorkoutContents,
  live: { has(setId: string): boolean },
  others: readonly (WorkoutContents | null)[] = [],
): Report[] {
  const held = new Set(body.sets.map((set) => set.row.id));
  const known = others.map((other) => new Map(other?.reports.map((row) => [row.id, row])));
  const lostSetOf = (id: string): string | null => {
    const setId = known.find((rows) => rows.has(id))?.get(id)?.set_id ?? null;
    return setId !== null && held.has(setId) ? null : setId;
  };
  return body.reports.map((report) => {
    const setId = report.set_id ?? lostSetOf(report.id);
    return { ...report, set_id: setId !== null && live.has(setId) ? setId : null };
  });
}
