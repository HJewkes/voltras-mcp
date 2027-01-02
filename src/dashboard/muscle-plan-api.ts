// Planned and done working sets of the active training week, for each muscle (VW-331).

import { todayLocal } from '../analytics/training-days.js';
import { resolveCurrentBlock } from '../plan/current-block.js';
import type { StoredPlannedExercise, StoredSet, StoredTrainingWeek } from '../store/types.js';
import { hasPlanStore, hasSessionStore, type DashboardServerState } from './dashboard-state.js';
import type { DashboardPlanStore } from './plan-api.js';
import {
  buildMusclePlanView,
  startOfCalendarWeekIso,
  type MusclePlanTemplateRow,
  type MusclePlanView,
} from './read-models/index.js';
/** The active week's plan structure, resolved by `findActiveWeek`. */
interface ActiveWeek {
  week: StoredTrainingWeek;
  templates: MusclePlanTemplateRow[];
}

/**
 * The active training week — the same "first template with no assignment" walk
 * `plan.next_workout` (`plan-tools.ts`) runs, reimplemented here against
 * `DashboardPlanStore` for the same reason `fetchPlanTree` reimplements its own
 * tree walk rather than importing the MCP-bound tool handler (VW-331). The plan
 * in force comes from the shared current-block rule (VW-475): only a current
 * block is walked, and a gap has no active week.
 */
async function findActiveWeek(store: DashboardPlanStore): Promise<ActiveWeek | null> {
  const read = await resolveCurrentBlock(store, todayLocal());
  if (read.program === null || read.state === 'gap' || read.state === 'upcoming') return null;
  const blocks =
    read.state === 'current' && read.block !== null
      ? [read.block]
      : await store.getTrainingBlocksForProgram(read.program.id);
  for (const block of blocks) {
    for (const week of await store.getTrainingWeeksForBlock(block.id)) {
      const templates: MusclePlanTemplateRow[] = [];
      let hasIncomplete = false;
      for (const template of await store.getWorkoutTemplatesForWeek(week.id)) {
        const completed = (await store.getAssignmentsForTemplate(template.id)).length > 0;
        if (!completed) hasIncomplete = true;
        templates.push({
          id: template.id,
          name: template.name,
          completed,
          ...(template.dayLabel !== undefined ? { dayLabel: template.dayLabel } : {}),
        });
      }
      if (hasIncomplete) return { week, templates };
    }
  }
  return null;
}

/**
 * Generous cap on sessions fetched for one calendar week — matches the
 * convention `HISTORY_WEEKLY_VOLUME_SESSION_LIMIT` sets in `metrics-tools.ts`.
 */
const MUSCLE_PLAN_SESSION_LIMIT = 200;

/**
 * `GET /api/muscle-plan` (VW-331, B4 of the body-map plan): planned vs done
 * working sets this week per titan muscle group, plus the upcoming planned
 * exercises per muscle, for the active training week. Answers 200 `null` when
 * no training week is active: lifting without a program is a normal state, and
 * a 404 there logs a console error on every Body page load (VW-948). `undefined` is a store
 * that cannot answer.
 */
export async function fetchMusclePlan(
  state: DashboardServerState,
): Promise<MusclePlanView | null | undefined> {
  if (!hasPlanStore(state.store) || !hasSessionStore(state.store)) return undefined;
  const active = await findActiveWeek(state.store);
  if (active === null) return null;
  const { week, templates } = active;
  const plannedExercises: StoredPlannedExercise[] = [];
  for (const template of templates) {
    plannedExercises.push(...(await state.store.getPlannedExercisesForTemplate(template.id)));
  }

  const now = new Date();
  const weekStart = startOfCalendarWeekIso(now);
  // Slack past the exact week boundary — `buildMusclePlanView` applies the
  // authoritative filter, so this only needs to not miss a session.
  const queryEnd = new Date(weekStart);
  queryEnd.setUTCDate(queryEnd.getUTCDate() + 8);
  const sessions = await state.store.listSessions({
    sort: 'startedAt:asc',
    limit: MUSCLE_PLAN_SESSION_LIMIT,
    offset: 0,
    from: weekStart,
    to: queryEnd.toISOString(),
  });
  const completedSets: StoredSet[] = [];
  for (const session of sessions) {
    completedSets.push(...(await state.store.getSetsForSession(session.id)));
  }

  return buildMusclePlanView({
    week,
    templates,
    plannedExercises,
    completedSets,
    catalog: (id) => state.exercises?.getById(id),
    now,
  });
}
