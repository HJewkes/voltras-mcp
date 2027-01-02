// The prescription of the exercise on screen: from the attached plan, else from last time.

import { localDate } from '../analytics/training-days.js';
import { log } from '../logger.js';
import type { ActiveSession } from '../state/live-state.js';
import { statedCardCoupling } from '../store/bar-efforts.js';
import { scopeSessionSetsToExerciseId, scopeSetsToLifter } from '../store/set-scope.js';
import { LOCAL_USER_ID, type StoredPlannedExercise } from '../store/types.js';
import { getTierSignal, type TierSignalState } from '../tools/tier-signal.js';
import { liftUnitsSource, type DashboardServerState } from './dashboard-state.js';
import { readLifts } from './plan-api.js';
import {
  buildDerivedPrescriptionView,
  buildSessionPlanView,
  composeSessionTitle,
  deriveExerciseTargets,
  lastTimeEfforts,
  type PrescriptionView,
  type SessionPlanRows,
  type TierView,
} from './read-models/index.js';
/**
 * The active exercise's prescription, when the live session is attached to a
 * plan (plan.attach_to_session): a whole workout template, or one planned
 * exercise. The first assignment covering the active exercise wins, as in
 * `findPlannedExerciseForSession`. With no attachment covering it, the targets
 * are derived from the lifter's last training session of the exercise and
 * labelled `derived` (VW-642). Returns null when the plan store isn't
 * available, no session/exercise is active, or neither source knows anything.
 * Plan metadata only (NF-07).
 */
export async function fetchSessionPlan(
  state: DashboardServerState,
): Promise<PrescriptionView | null> {
  const { store } = state;
  if (
    store.getAssignmentsForSession === undefined ||
    store.getPlannedExercisesForTemplate === undefined
  ) {
    return null;
  }
  const live = findLiveSessionForPlan(state);
  if (live === undefined) return null;
  const { session, exerciseId } = live;
  const attached = await resolveAttachedPlan(store, session.sessionId, exerciseId);
  if (attached === undefined) return fetchDerivedPrescription(state, live);
  // VW-669: the tier signal is the owner's; a guest or partner on the cable gets no tier.
  const tier = live.lifter === undefined ? await readTierView(store) : undefined;
  const rows: SessionPlanRows = {
    activeExerciseId: exerciseId,
    match: attached.match,
    planned: attached.planned,
    liftUnits: await readLifts(liftUnitsSource(state), attached.planned),
    title: await resolveSessionTitle(store, attached.match.workoutTemplateId),
    ...(tier !== undefined && { tier }),
  };
  return buildSessionPlanView(rows, state.exercises);
}

/** The live session a prescription is for; `lifter` absent means the owner is lifting. */
interface LiveSessionForPlan {
  session: ActiveSession;
  exerciseId: string;
  lifter?: string;
}

/** The first slot's open session with an active exercise, and who is lifting on it. */
function findLiveSessionForPlan(state: DashboardServerState): LiveSessionForPlan | undefined {
  for (const [, slot] of state.slots) {
    const session = slot.live.snapshotSession();
    if (session === undefined) continue;
    if (session.exerciseId === undefined) return undefined;
    const lifter = slot.live.snapshotSet()?.lifter ?? session.lifter;
    return { session, exerciseId: session.exerciseId, ...(lifter !== undefined && { lifter }) };
  }
  return undefined;
}

/** Every slot's open session id: none of them is "last time" (VW-642). */
function openSessionIds(state: DashboardServerState): string[] {
  const ids: string[] = [];
  for (const [, slot] of state.slots) {
    const session = slot.live.snapshotSession();
    if (session !== undefined) ids.push(session.sessionId);
  }
  return ids;
}

/**
 * Last time's targets for the live exercise (VW-642): this lifter's most recent
 * training session of it, before the live one and excluding every open session.
 * A guest reads only the guest's history and the owner only the owner's.
 */
async function fetchDerivedPrescription(
  state: DashboardServerState,
  live: LiveSessionForPlan,
): Promise<PrescriptionView | null> {
  const { store } = state;
  const { getMostRecentSessionIdForExercise, getSession, getSetsForSession } = store;
  if (!getMostRecentSessionIdForExercise || !getSession || !getSetsForSession) return null;
  const { session, exerciseId, lifter } = live;
  const lastId = await getMostRecentSessionIdForExercise.call(store, {
    userId: LOCAL_USER_ID,
    exerciseId,
    ...(lifter !== undefined && { lifter }),
    excludeSessionIds: openSessionIds(state),
    startedBefore: session.startedAt,
  });
  if (lastId === null) return null;
  const last = await getSession.call(store, lastId);
  if (last === undefined) return null;
  const sessionSets = await getSetsForSession.call(store, lastId);
  const sets = scopeSetsToLifter(scopeSessionSetsToExerciseId(sessionSets, exerciseId), lifter);
  const card = await statedCardCoupling(store, { userId: LOCAL_USER_ID, exerciseId });
  const targets = deriveExerciseTargets(lastTimeEfforts(sets, card));
  if (targets === null) return null;
  return buildDerivedPrescriptionView(
    {
      activeExerciseId: exerciseId,
      targets,
      derivedFromStartedAt: last.startedAt,
      today: localDate(session.startedAt),
    },
    state.exercises,
  );
}

/** The planned row covering `exerciseId` and the rail it sits in: its whole template, or itself alone. */
async function resolveAttachedPlan(
  store: DashboardServerState['store'],
  sessionId: string,
  exerciseId: string,
): Promise<
  { match: StoredPlannedExercise; planned: readonly StoredPlannedExercise[] } | undefined
> {
  if (
    store.getAssignmentsForSession === undefined ||
    store.getPlannedExercisesForTemplate === undefined
  ) {
    return undefined;
  }
  for (const assignment of await store.getAssignmentsForSession(sessionId)) {
    if (assignment.workoutTemplateId !== undefined) {
      const planned = await store.getPlannedExercisesForTemplate(assignment.workoutTemplateId);
      const match = planned.find((p) => p.exerciseId === exerciseId);
      if (match !== undefined) return { match, planned };
    } else if (assignment.plannedExerciseId !== undefined && store.getPlannedExercise) {
      const match = await store.getPlannedExercise(assignment.plannedExerciseId);
      if (match?.exerciseId === exerciseId) return { match, planned: [match] };
    }
  }
  return undefined;
}

/** @see hasPlanStore — same narrowing, for the tier read on the plan channel (VW-668). */
function hasTierStore(
  store: DashboardServerState['store'],
): store is DashboardServerState['store'] & TierSignalState['store'] {
  return (
    typeof store.getTrainingProfile === 'function' &&
    typeof store.listTrainingDayInstants === 'function' &&
    typeof store.getSessionDateSpan === 'function' &&
    typeof store.listSessionReviewRows === 'function'
  );
}

/** The tier signal as of now; fails soft, so a tier-read error never blanks the prescription. */
async function readTierView(store: DashboardServerState['store']): Promise<TierView | undefined> {
  if (!hasTierStore(store)) return undefined;
  try {
    const { tier, confidence, source } = await getTierSignal({ store });
    return { tier, confidence, source };
  } catch (err) {
    log.debug('session-plan: tier read failed; omitting the tier', err);
    return undefined;
  }
}

/**
 * Walk the template → week → block chain (VW-43) and compose the session title.
 * Each hop is optional on the store slice and each lookup can miss — either yields
 * null, never a fabricated title.
 */
async function resolveSessionTitle(
  store: DashboardServerState['store'],
  workoutTemplateId: string,
): Promise<string | null> {
  if (
    store.getWorkoutTemplate === undefined ||
    store.getTrainingWeek === undefined ||
    store.getTrainingBlock === undefined
  ) {
    return null;
  }
  const template = await store.getWorkoutTemplate(workoutTemplateId);
  if (template === undefined) return null;
  const week = await store.getTrainingWeek(template.weekId);
  const block = week === undefined ? undefined : await store.getTrainingBlock(week.blockId);
  return composeSessionTitle({
    templateName: template.name,
    blockName: block?.name,
    focus: block?.focus,
  });
}
