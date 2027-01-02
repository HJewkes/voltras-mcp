// Session-completion read-model for the dashboard (VW-120).
//
// After a session ends, the dashboard shows one card per exercise TOUCHED in
// that session — VW-114's `session.set_exercise` means a session routinely
// spans several — carrying the exercise's VBT summary and a load-progression
// recommendation.
//
// ── Where the numbers come from ───────────────────────────────────────────
//
//   * VBT: `@voltras/workout-analytics`'s `getSetVelocitySummary` /
//     `getSetFatigueVerdict`, adapted from `StoredSet` exactly the way
//     `tools/metrics-tools.ts` does (`{ reps }`, no rep math here). No RIR or RPE:
//     WA's set summary reads them off velocity loss through a fixed table, the
//     conversion VW-302 forbids, so the card states none (VW-485).
//   * Progression: `suggestNextLoad`, imported from `tools/plan-tools.ts`
//     — the SAME function `plan.suggest_progression` runs. The heuristic is not
//     re-implemented; this module only resolves its three inputs (the planned
//     row, the exercise's sets, the basis session id).
//
// ── Grouping ──────────────────────────────────────────────────────────────
//
// Sets are grouped by each set's OWN `exerciseId` via `scopeSessionSetsToExercise`,
// which withdraws the "keep an unattributed set" leniency once a session is known
// to hold more than one exercise — so a set with no exercise recorded is never
// double-counted across two cards. Sets with no exercise in a session that has no
// exercise at all collapse into a single unattributed group rather than vanishing.
//
// Confidentiality: fitness units and plan metadata only — no protocol data (NF-07).

import { todayLocal } from '../../analytics/training-days.js';
import { resolveCurrentBlock } from '../../plan/current-block.js';
import { driftSetFor } from '../../plan/drift-set.js';
import { readLiftUnits, type LiftUnitsSource } from '../../plan/lift-units.js';
import { withPlannedLoad } from '../../plan/planned-load-read.js';
import { statedPlannedLoad } from '../../plan/planned-weight-view.js';
import {
  getRepMeanVelocity,
  getSetFatigueVerdict,
  getSetVelocitySummary,
  type Rep,
  type Set as AnalyticsSet,
} from '@voltras/workout-analytics';

import {
  DEFAULT_PROGRESSION_CONTEXT,
  startsOver,
  suggestNextLoad,
  wasTrainedLater,
  type NextLoadStore,
} from '../../tools/plan-tools.js';
import {
  historicalRepsToThreshold,
  repsToThresholdRange,
  type RepsToThresholdRange,
} from '../../analytics/reps-to-threshold-range.js';
import { describeLoad } from '../../state/set-capture.js';
import { VELOCITY_LOSS_DEFAULT_PCT } from '../../state/velocity-loss-intent.js';
import { setPurposeOf } from '../../store/set-purpose.js';
import { scopeSessionSetsToExerciseId, scopeSetsToLifter } from '../../store/set-scope.js';
import { selectWorkingSets } from '../../store/working-sets.js';
import type { SessionKindFilter } from '../../store/session-kind.js';
import {
  checkLoadDrift,
  type LoadDriftFlag,
  type LoadDriftStore,
} from '../../analytics/load-drift.js';
import type { DashboardPlanStore } from '../plan-api.js';
import { readBarLoads } from './session-bar-loads.js';
import { resolvePrevious, type PreviousSetsStore } from './session-previous.js';
import { readExerciseTotals } from './session-totals.js';
import type { ExerciseNameLookup } from './plan-tree.js';
import type {
  SessionSummaryExercise,
  SessionSummaryProgression,
  SessionSummarySet,
  SessionSummaryView,
} from './session-summary-view.js';
import {
  LOCAL_USER_ID,
  type ExerciseSetsFilter,
  type StoredPlannedExercise,
  type StoredSession,
  type StoredSet,
} from '../../store/types.js';
import { normaliseVelocityToMps } from '../../store/velocity-units.js';
import { isLoggedSet, rowOrLoggedReps } from '../../store/rep-count.js';
import { bodySideOf } from '../../store/body-side.js';
import { freeWeightsWith, isFreeWeightsSession, workoutOnDayOf } from './session-free-weights.js';
import { perHandOf } from './per-hand.js';
import type { PartnerStore } from '../../store/partner-rows.js';

export type {
  SessionSummaryExercise,
  SessionSummaryProgression,
  SessionSummarySet,
  SessionSummaryView,
};

/** The `SessionStore` slice the summary needs beyond the planning methods. */
export interface DashboardSessionStore extends LoadDriftStore, PreviousSetsStore, PartnerStore {
  getSession(id: string): Promise<StoredSession | undefined>;
  getSetsForSession(sessionId: string): Promise<StoredSet[]>;
  listSessions(filter: {
    sort: 'startedAt:desc' | 'startedAt:asc';
    limit: number;
    offset: number;
    exerciseId?: string;
    /** Inclusive/exclusive ISO bounds — the muscle-plan route's calendar-week scope (VW-331). */
    from?: string;
    to?: string;
    /** Absent means `'training'` (VW-489); the summary's `'latest'` asks for `'any'`. */
    kind?: SessionKindFilter;
    /** Absent means the owner's sessions only. */
    lifter?: string;
  }): Promise<StoredSession[]>;
  /** This lifter's cross-session sets for one exercise — feeds `expectedRepRange` (VW-301). */
  getSetsForExercise(filter: ExerciseSetsFilter): Promise<StoredSet[]>;
}

/** Label for the group holding sets that recorded no exercise. */
const UNATTRIBUTED_LABEL = 'Unattributed';

/**
 * Coerce a stored row into the analytics `Set` shape, normalising velocities to
 * m/s first (VW-160) so `bestRepVelocity` reads as a speed on rows captured
 * before the bridge conversion as well as after.
 */
function toAnalyticsSet(stored: StoredSet): AnalyticsSet {
  return { reps: normaliseVelocityToMps(stored).reps };
}

/**
 * How far back `'latest'` looks for a FINISHED session. `listSessions` can only
 * sort by `startedAt`, so the ended-session scan is a bounded window over the
 * most recent starts rather than a query — 20 covers "started several exercises,
 * finished a few" by a wide margin without turning a page load into a table scan.
 */
const LATEST_SCAN_LIMIT = 20;

/**
 * Resolve the session the summary is for. Returns undefined when nothing matches.
 *
 * `'latest'` means the most recently **ENDED** session, not the most recently
 * started one (VW-121). The flow this screen exists for is multi-exercise:
 * finish exercise A, immediately start exercise B, glance at the wall. Sorting
 * by `startedAt` served exercise B's in-progress, zero-set session every single
 * time — the feature's primary use case, wrong by construction.
 *
 * The fallback when NOTHING has ended yet is the most recently started session:
 * mid-first-exercise, an in-progress card is the only truthful answer, and the
 * page already renders "Session in progress" for it.
 *
 * Every kind counts (VW-931): the summary reviews what just happened, the same
 * entitlement `session.get` has. The training-only default left a mock-mode or
 * unreviewed session with no summary at all.
 *
 * A set logged by hand after the workout ends the day's free-weights session last, but the
 * workout's own page shows that set too, so `'latest'` stays on the workout (VW-1177).
 */
export async function resolveSummarySessionId(
  store: DashboardSessionStore,
  requested: string,
): Promise<string | undefined> {
  if (requested !== 'latest') {
    return (await store.getSession(requested)) === undefined ? undefined : requested;
  }
  const recent = await store.listSessions({
    sort: 'startedAt:desc',
    limit: LATEST_SCAN_LIMIT,
    offset: 0,
    kind: 'any',
  });
  const ended = recent
    .filter((s): s is StoredSession & { endedAt: string } => s.endedAt !== undefined)
    .sort((a, b) => b.endedAt.localeCompare(a.endedAt));
  const latest = ended[0] ?? recent[0];
  if (latest === undefined || !isFreeWeightsSession(latest)) return latest?.id;
  return ((await workoutOnDayOf(store, latest)) ?? latest).id;
}

export interface SessionSummaryDeps {
  store: DashboardSessionStore & DashboardPlanStore & NextLoadStore;
  nameOf: ExerciseNameLookup;
  /** How a lift uses the units, for the planned load. Without it no planned load is known. */
  units?: LiftUnitsSource;
}

/**
 * Build the completion screen for one session: every exercise it touched, that
 * exercise's VBT rollup, and its progression recommendation.
 */
export async function buildSessionSummary(
  deps: SessionSummaryDeps,
  sessionId: string,
): Promise<SessionSummaryView | undefined> {
  const { store, nameOf } = deps;
  const session = await store.getSession(sessionId);
  if (session === undefined) return undefined;

  const { program } = await resolveCurrentBlock(store, todayLocal());

  const exercises: SessionSummaryExercise[] = [];
  for (const lift of await liftsOf(store, session)) {
    exercises.push(await buildExerciseSummary(deps, { ...lift, programId: program?.id }));
  }

  return {
    session: {
      id: session.id,
      startedAt: session.startedAt,
      endedAt: session.endedAt ?? null,
      exerciseId: session.exerciseId ?? null,
      exerciseName:
        session.exerciseId === undefined
          ? null
          : (nameOf(session.exerciseId) ?? session.exerciseId),
    },
    exercises,
  };
}

interface Lift {
  exerciseId: string | null;
  sets: StoredSet[];
  /** The session that stores the sets: a free-weight lift keeps its own. */
  session: StoredSession;
}

/** The session's own lifts, then the free-weight lifts logged with it. */
async function liftsOf(store: DashboardSessionStore, session: StoredSession): Promise<Lift[]> {
  const own = liftsIn(session, await store.getSetsForSession(session.id));
  const logged = await freeWeightsWith(store, session);
  return logged === undefined ? own : [...own, ...liftsIn(logged.session, logged.sets)];
}

function liftsIn(session: StoredSession, all: StoredSet[]): Lift[] {
  return groupExerciseIds(all, session.exerciseId).map((exerciseId) => ({
    exerciseId,
    sets: exerciseId === null ? all : scopeSessionSetsToExerciseId(all, exerciseId),
    session,
  }));
}

/**
 * The exercises a session touched, in first-set order. Falls back to the
 * session's own exercise when no set recorded one, and to a single `null`
 * (unattributed) group when neither does — never an empty screen for a session
 * that has sets.
 */
export function groupExerciseIds(
  sets: readonly Pick<StoredSet, 'exerciseId'>[],
  sessionExerciseId: string | undefined,
): (string | null)[] {
  const seen: string[] = [];
  for (const set of sets) {
    if (set.exerciseId !== undefined && !seen.includes(set.exerciseId)) seen.push(set.exerciseId);
  }
  if (seen.length > 0) return seen;
  if (sessionExerciseId !== undefined) return [sessionExerciseId];
  return sets.length > 0 ? [null] : [];
}

async function buildExerciseSummary(
  deps: SessionSummaryDeps,
  args: Lift & { programId: string | undefined },
): Promise<SessionSummaryExercise> {
  const { exerciseId, sets, session, programId } = args;
  const expectedRangeFor = await resolveExpectedRepRanges(deps.store, { exerciseId, programId });
  const barLoads = await readBarLoads(deps.store, exerciseId, sets);
  const setViews = sets.map((set, index) => {
    const barLoad = barLoads.get(set.id);
    const view = toSetView(set, index, expectedRangeFor);
    return barLoad === undefined ? view : { ...view, barLoad };
  });
  const weights = sets.map((s) => s.weightLbs).filter((w): w is number => w !== undefined);
  const bestVelocities = setViews
    .map((s) => s.bestRepVelocity)
    .filter((v): v is number => v !== null);
  const scored = scoreVerdictSet(sets, setViews);

  const { progression, progressionNote, trainedSince } = await resolveProgression(deps, {
    exerciseId,
    sets,
    sessionId: session.id,
    programId,
  });
  const loadDrift = await resolveLoadDrift(deps, { exerciseId, sets, programId });

  return {
    exerciseId,
    name: exerciseId === null ? UNATTRIBUTED_LABEL : (deps.nameOf(exerciseId) ?? exerciseId),
    ...(await readExerciseTotals(deps.store, exerciseId, sets)),
    workingSetCount: scored.working.length,
    topWeightLbs: weights.length > 0 ? Math.max(...weights) : null,
    bestRepVelocity: bestVelocities.length > 0 ? Math.max(...bestVelocities) : null,
    maxVelocityLossPct: scored.maxVelocityLossPct,
    verdict: scored.set === undefined ? null : getSetFatigueVerdict(toAnalyticsSet(scored.set)),
    verdictSetIndex: scored.setIndex,
    sets: setViews,
    progression,
    progressionNote,
    trainedSince: trainedSince ?? false,
    loadDrift,
    previous: await resolvePrevious(deps.store, { exerciseId, session, sets }),
  };
}

/**
 * Pick the ONE set the card's headline verdict, RPE, dimension lights, and
 * velocity-loss gauge all read from.
 *
 * ── Why this exists (VW-121 / F4) ─────────────────────────────────────────
 * VW-120 computed the verdict from the LAST working set and the gauge from the
 * WORST loss across ALL sets (warm-ups included). Two different sets, two
 * different populations, rendered two inches apart: a card could show "Good" in
 * green with RPE 4.5 while the gauge below it sat at 31.3% — past VL30, the
 * "stop training" mark. Both numbers were individually correct and the pairing
 * was a lie.
 *
 * The fix is one basis, not softer wording: the WORST working set by within-set
 * velocity loss — the same measure and the same set population the gauge shows.
 * Warm-ups are excluded from both (a light warm-up's loss is not a training
 * signal), falling back to all sets only when nothing is a working set.
 * Ties go to the LATER set, so a session that degrades and repeats its worst
 * loss still reads as "this is where you ended up".
 *
 * When no set carries velocity telemetry there is no worst set to pick, so the
 * basis falls back to the last working set — the old behaviour, which is the
 * right one precisely when there is no gauge value to contradict.
 */
function scoreVerdictSet(
  sets: readonly StoredSet[],
  views: readonly SessionSummarySet[],
): {
  set: StoredSet | undefined;
  setIndex: number | null;
  working: StoredSet[];
  maxVelocityLossPct: number | null;
} {
  const paired = sets.map((set, index) => ({ set, view: views[index] }));
  // VMCP-02.84: the verdict is scored against WORKING sets, by the SAME
  // `selectWorkingSets` predicate the wall and `plan.suggest_progression`
  // use (VW-283) — a probe, a technique rung, and an unflagged heavy-primer
  // warm-up are all excluded the same way everywhere.
  const workingSetIds = new Set(selectWorkingSets(sets));
  const working = paired.filter((p) => workingSetIds.has(p.set));
  const scoped = working.length > 0 ? working : paired;
  let worst: (typeof scoped)[number] | undefined;
  for (const candidate of scoped) {
    const loss = candidate.view?.velocityLossPct;
    if (loss === undefined || loss === null) continue;
    const best = worst?.view?.velocityLossPct;
    if (best === undefined || best === null || loss >= best) worst = candidate;
  }
  const chosen = worst ?? scoped[scoped.length - 1];
  return {
    set: chosen?.set,
    setIndex: chosen?.view?.index ?? null,
    working: working.map((p) => p.set),
    maxVelocityLossPct: worst?.view?.velocityLossPct ?? null,
  };
}

function toSetView(
  set: StoredSet,
  index: number,
  expectedRangeFor: (set: StoredSet) => RepsToThresholdRange | null,
): SessionSummarySet {
  const velocity = setVelocity(set);
  return {
    id: set.id,
    index: set.setIndexInSession ?? index + 1,
    startedAt: set.startedAt,
    endedAt: set.endedAt,
    weightLbs: set.weightLbs ?? null,
    loadLabel: describeLoad(set),
    ...perHandOf(set),
    repCount: rowOrLoggedReps(set),
    setPurpose: setPurposeOf(set),
    velocityLossPct: velocity.lossPct ?? null,
    bestRepVelocity: velocity.best ?? null,
    repVelocities: velocity.reps,
    expectedRepRange: expectedRangeFor(set),
    side: bodySideOf(set) ?? null,
    bilateralGroupId: set.bilateralGroupId ?? null,
  };
}

/**
 * A logged set carries no reps to measure, and the analytics summary reads an empty set as
 * 0 loss at 0 m/s: absent is the honest answer, so both fields render as unknown.
 */
function setVelocity(set: StoredSet): { lossPct?: number; best?: number; reps: number[] } {
  if (isLoggedSet(set)) return { reps: [] };
  const analyticsSet = toAnalyticsSet(set);
  const { lossPct, best } = getSetVelocitySummary(analyticsSet);
  return { lossPct, best, reps: analyticsSet.reps.map((rep: Rep) => getRepMeanVelocity(rep)) };
}

/**
 * Per-set lookup for {@link SessionSummarySet.expectedRepRange} (VW-301): one
 * cross-session history fetch per exercise card, reused for every set on it.
 *
 * The threshold pct is the same goal-keyed default `timer.start`'s rest
 * extension reads (`VELOCITY_LOSS_DEFAULT_PCT`, VW-297) — the planned
 * exercise's `trainingIntent` when one is prescribed, else the hypertrophy
 * default — so history and the set it is compared against are always judged
 * against the same threshold. History is scoped to WORKING sets only
 * (`setPurposeOf`), matching `scoreVerdictSet`'s own population, and excludes
 * the set being described from its own history so the range never trivially
 * contains itself.
 */
async function resolveExpectedRepRanges(
  store: DashboardSessionStore & DashboardPlanStore,
  args: { exerciseId: string | null; programId: string | undefined },
): Promise<(set: StoredSet) => RepsToThresholdRange | null> {
  if (args.exerciseId === null) return () => null;
  const exerciseId = args.exerciseId;
  const planned =
    args.programId === undefined
      ? undefined
      : await findPlannedExercise(store, args.programId, exerciseId);
  const thresholdPct = VELOCITY_LOSS_DEFAULT_PCT[planned?.trainingIntent ?? 'hypertrophy'];
  const filter: ExerciseSetsFilter = { userId: LOCAL_USER_ID, exerciseId };
  const history = (await store.getSetsForExercise(filter)).filter(
    (s) => setPurposeOf(s) === 'working',
  );
  return (set) => {
    if (set.weightLbs === undefined) return null;
    const counts = historicalRepsToThreshold(
      history.filter((h) => h.id !== set.id),
      set.weightLbs,
      thresholdPct,
    );
    return repsToThresholdRange(counts);
  };
}

type ProgressionAnswer = Pick<SessionSummaryExercise, 'progression' | 'progressionNote'> & {
  trainedSince?: true;
};

/**
 * Score this exercise's sets against its planned row using the SAME heuristic
 * `plan.suggest_progression` runs. The basis session is the one being summarised
 * — the point of the screen is "given what you just did, what next time?" — so
 * unlike the MCP tool there is no most-recent-session lookup to do.
 */
async function resolveProgression(
  { store, units }: SessionSummaryDeps,
  args: {
    exerciseId: string | null;
    sets: StoredSet[];
    sessionId: string;
    programId: string | undefined;
  },
): Promise<ProgressionAnswer> {
  if (args.exerciseId === null) {
    return {
      progression: null,
      progressionNote: 'Sets recorded no exercise; nothing to progress.',
    };
  }
  // Ahead of the plan checks: on an old page those would read as advice the lift lacks.
  const lifter = args.sets.some((s) => s.lifter === undefined) ? undefined : args.sets[0]?.lifter;
  if (await wasTrainedLater(store, args.exerciseId, args.sessionId, lifter)) {
    return {
      progression: null,
      trainedSince: true,
      progressionNote: 'You have trained this lift since, so the later session sets its next load.',
    };
  }
  if (args.programId === undefined) {
    return {
      progression: null,
      progressionNote:
        'No active training program — create one to get progression recommendations.',
    };
  }
  const planned = await findPlannedExercise(store, args.programId, args.exerciseId);
  if (planned === undefined) {
    return {
      progression: null,
      // The page heads the band with the exercise's display name, so the note
      // repeats no id (VW-944: the raw catalog id used to show here in quotes).
      progressionNote: 'Not in your current program, so there is no load to progress.',
    };
  }
  const plannedLbs = await plannedUnitLoad(units, planned);
  const { suggestion, loadLbs } = await suggestNextLoad(store, {
    plannedExercise: units === undefined ? planned : await withPlannedLoad(units, planned),
    sessionId: args.sessionId,
    sets: scopeSetsToLifter(args.sets, lifter),
    tier: DEFAULT_PROGRESSION_CONTEXT.tier,
    lifter,
    plannedLbs: plannedLbs ?? undefined,
    lift: units === undefined ? undefined : await readLiftUnits(units, args.exerciseId),
  });
  // A bare "Hold" over the old set rows would read as the old load again.
  if (startsOver(suggestion)) {
    return {
      progression: null,
      progressionNote:
        'It has been more than six months since this session, so its load is no guide. ' +
        'Ask Claude for a starting load.',
    };
  }
  return {
    progression: {
      delta: suggestion.delta,
      nextLoadLbs: loadLbs,
      nextPerUnitLbs: suggestion.nextLoad?.perUnitLbs ?? null,
      reasoning: suggestion.reasoning,
      basedOnSessionId: suggestion.basedOnSessionId,
      targetSets: planned.targetSets,
      targetRepsLow: planned.targetRepsLow ?? null,
      targetRepsHigh: planned.targetRepsHigh ?? null,
      targetWeightLbs: plannedLbs,
    },
    progressionNote: null,
  };
}

/** One unit's planned load, or null while the row's number is not known (VW-1186). */
async function plannedUnitLoad(
  units: LiftUnitsSource | undefined,
  planned: StoredPlannedExercise,
): Promise<number | null> {
  // A lift nobody can look up is not one whose number is known.
  const lift = units === undefined ? 'unreadable' : await readLiftUnits(units, planned.exerciseId);
  return statedPlannedLoad(planned, lift)?.perUnitLbs ?? null;
}

/**
 * VW-300: whether this exercise's WORKING set at its programmed absolute load
 * still sits at the %1RM it was prescribed as. `null` — nothing to flag, not
 * an error — when the exercise isn't prescribed in the current program, no
 * set in THIS session matches the planned setting for one unit, that setting is
 * not known (VW-1176), or the lifter's own profile can't anchor an e1RM yet.
 * See `analytics/load-drift.ts`.
 */
async function resolveLoadDrift(
  { store, units }: SessionSummaryDeps,
  args: { exerciseId: string | null; sets: StoredSet[]; programId: string | undefined },
): Promise<LoadDriftFlag | null> {
  if (units === undefined) return null;
  if (args.exerciseId === null || args.programId === undefined) return null;
  const planned = await findPlannedExercise(store, args.programId, args.exerciseId);
  if (planned === undefined) return null;
  const working = new Set(selectWorkingSets(args.sets));
  const drift = await driftSetFor(
    { units, history: store },
    planned,
    args.sets.filter((s) => working.has(s)),
  );
  if (drift === undefined) return null;
  return checkLoadDrift(store, { exerciseId: args.exerciseId, ...drift });
}

/**
 * Walk a program's blocks → weeks → templates for the first planned row naming
 * `exerciseId`. Mirrors `findPlannedExerciseInProgram` in `plan-tools.ts`, over
 * the narrow dashboard store slice instead of `ServerState`.
 */
async function findPlannedExercise(
  store: DashboardPlanStore,
  programId: string,
  exerciseId: string,
): Promise<StoredPlannedExercise | undefined> {
  for (const block of await store.getTrainingBlocksForProgram(programId)) {
    for (const week of await store.getTrainingWeeksForBlock(block.id)) {
      for (const template of await store.getWorkoutTemplatesForWeek(week.id)) {
        const planned = await store.getPlannedExercisesForTemplate(template.id);
        const match = planned.find((p) => p.exerciseId === exerciseId);
        if (match !== undefined) return match;
      }
    }
  }
  return undefined;
}
