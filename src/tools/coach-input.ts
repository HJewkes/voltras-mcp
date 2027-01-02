// What the coaching rules are told about the lifter, read from the store (VW-1300).
//
// The rules in `src/coaching/` read nothing themselves. This is the one place that gathers their
// facts, so a draft, a week's changes and a rollover judge the same history.
//
// A load is only as good as its scale. A bar two units share is read at its total, and a bar row
// whose other unit is missing gives no load: nobody can say what was really on the bar.

import { resistanceFamilyOf } from '../analytics/resistance-family.js';
import { selectReEntry } from '../analytics/re-entry.js';
import { profileBreakDays } from '../analytics/re-entry-window.js';
import { localDate, readTrainingDaysMatching } from '../analytics/training-days.js';
import { COACH_CATALOG } from '../coaching/pick-lifts.js';
import { swapCheckOf } from '../coaching/swap-check.js';
import type {
  CoachInput,
  CoachPriority,
  LiftHistory,
  LiftSession,
  PastBlock,
  ScaledLbs,
} from '../coaching/types.js';
import { isLoggedLift } from '../exercises/logged-lift.js';
import { isWorkoutDone } from '../plan/current-block.js';
import { isFreeWeight, readLiftUnits } from '../plan/lift-units.js';
import type { ServerState } from '../state/server-state.js';
import { asBarEfforts, statedCardCoupling, withNeededReps } from '../store/bar-efforts.js';
import { setPurposeOf } from '../store/set-purpose.js';
import {
  LOCAL_USER_ID,
  type SessionStore,
  type SetHead,
  type StoredSet,
  type StoredTrainingBlock,
  type StoredWorkoutTemplate,
  type UnitCoupling,
} from '../store/types.js';
import { readDietPhaseState } from './diet-phase-state.js';
import { readTopLoadTrend } from './plan-brief-advisories.js';
import { calendarOf, placedBlocks } from './plan-schedule-tools.js';
import { getTierSignal } from './tier-signal.js';

/** The `advisory_decisions.code` of a block drafted on its own, and of one rolled over. */
export const BLOCK_DRAFT_CODE = 'block_draft';
export const BLOCK_ROLLOVER_CODE = 'block_rollover';

/** What the lifter says for one draft, and the clock. `null` gear or avoid: read the saved answer. */
export interface CoachAsked extends Pick<
  CoachInput,
  'gear' | 'avoid' | 'sessionMinutes' | 'weekdays'
> {
  readonly today: string;
  readonly nowIso: string;
  /** Blocks that end before this local date are the past ones. */
  readonly before: string;
}

export async function readCoachInput(state: ServerState, asked: CoachAsked): Promise<CoachInput> {
  const { today, nowIso, before, ...said } = asked;
  const { store } = state;
  const profile = await store.getTrainingProfile(LOCAL_USER_ID);
  const { tier, confidence, source } = await getTierSignal(state);
  const diet = await readDietPhaseState(state);
  const trainingDays = await readTrainingDaysMatching(store, { to: nowIso });
  const declaredBreakDays = profileBreakDays(profile);
  const { daysReliable, reportedSetsPerMuscle, returnClearance, attachments } = profile ?? {};
  return {
    ...said,
    // An answer given for this draft stands over the saved one. Neither means not asked.
    gear: said.gear ?? profile?.gear ?? null,
    avoid: said.avoid ?? profile?.avoid ?? null,
    ...(attachments === undefined ? {} : { attachments }),
    today,
    tier,
    tierConfidence: confidence,
    tierSource: source,
    ...(daysReliable === undefined ? {} : { daysReliable }),
    ...(reportedSetsPerMuscle === undefined ? {} : { reportedSetsPerMuscle }),
    ...(returnClearance === undefined ? {} : { clearance: returnClearance }),
    ...(diet.phase === 'unknown' ? {} : { dietPhase: diet.phase }),
    priorities: await readPriorities(state),
    returning: selectReEntry({ trainingDays, today, declaredBreakDays }),
    trainingDays,
    lifts: await readLifts(state, nowIso),
    pastBlocks: await readPastBlocks(state, today, before),
  };
}

export async function readPriorities({ store }: ServerState): Promise<CoachPriority[]> {
  const live = await store.listPriorities(LOCAL_USER_ID);
  return live.map(({ kind, ref, level, mesosHeld }) => ({
    kind,
    ref,
    level,
    blocksHeld: mesosHeld,
  }));
}

// --- what was lifted ---

/** Every catalog lift that has a history or a setup the rules must know about. */
async function readLifts(state: ServerState, nowIso: string): Promise<LiftHistory[]> {
  const endedOn = sessionDays(state);
  const lifts: LiftHistory[] = [];
  for (const { id } of COACH_CATALOG) {
    const sessions = await readLiftSessions(state, id, nowIso, endedOn);
    const units = await readLiftUnits(state, id);
    if (sessions.length === 0 && (units === 'not_stated' || isFreeWeight(units))) continue;
    const found = sessions.length === 0 ? null : await readTopLoadTrend(state, id);
    const edit = { outgoingExerciseId: id, incomingExerciseId: id };
    const { trend, slopeLbsPerWeek, windowDays } = swapCheckOf(edit, found);
    lifts.push({
      exerciseId: id,
      units,
      sessions,
      trend: { trend, slopeLbsPerWeek, windowDays },
    });
  }
  return lifts;
}

/** The local day a session counts for, by the training-day rule: the day it ended. */
export function sessionDays({
  store,
}: Pick<ServerState, 'store'>): (id: string, sets: readonly SetHead[]) => Promise<string> {
  const known = new Map<string, string>();
  return async (sessionId, sets) => {
    const seen = known.get(sessionId);
    if (seen !== undefined) return seen;
    const ended = (await store.getSession(sessionId))?.endedAt;
    const lastSet = sets.map((set) => set.endedAt).sort();
    const on = localDate(ended ?? lastSet.at(-1)!);
    known.set(sessionId, on);
    return on;
  };
}

export async function readLiftSessions(
  { store, exercises }: Pick<ServerState, 'store' | 'exercises'>,
  exerciseId: string,
  nowIso: string,
  dayOf: ReturnType<typeof sessionDays>,
): Promise<LiftSession[]> {
  const key = { userId: LOCAL_USER_ID, exerciseId };
  const card = await statedCardCoupling(store, key);
  const bySession = new Map<string, SetHead[]>();
  for (const set of await setsToJudge(store, key, nowIso, card)) {
    if (setPurposeOf(set) !== 'working') continue;
    bySession.set(set.sessionId, [...(bySession.get(set.sessionId) ?? []), set]);
  }
  const isFree = isLoggedLift(exercises.getById(exerciseId));
  const sessions: LiftSession[] = [];
  for (const [sessionId, rows] of bySession) {
    const sets = rows.filter((set) => !set.partial);
    const top = topOf(asBarEfforts(sets, card).sets, isFree);
    sessions.push({ sessionId, on: await dayOf(sessionId, rows), top, sets: sets as StoredSet[] });
  }
  return sessions.sort((a, b) => a.on.localeCompare(b.on));
}

const JUDGED_MS = 12 * 7 * 86_400_000;
const JUDGED_SESSIONS = 2;

/**
 * Every set of a lift, with its rep rows only where a rule judges reps: the last twelve weeks, and
 * the last two sessions however old. Reading every rep ever done took most of a draft's time. An
 * older set has the number of its rows and no rows, so a rule that loops over them fails at once.
 */
async function setsToJudge(
  store: SessionStore,
  key: { readonly userId: string; readonly exerciseId: string },
  nowIso: string,
  card: UnitCoupling | undefined,
): Promise<SetHead[]> {
  const heads = await store.listSetHeads({ exerciseId: key.exerciseId, to: nowIso });
  if (heads.length === 0) return [];
  const startOf = new Map<string, string>();
  for (const { sessionId, startedAt } of heads) {
    const known = startOf.get(sessionId);
    if (known === undefined || startedAt < known) startOf.set(sessionId, startedAt);
  }
  const lastStarts = [...startOf.values()].sort().slice(-JUDGED_SESSIONS);
  const recent = new Date(Date.parse(nowIso) - JUDGED_MS).toISOString();
  const from = lastStarts[0]! < recent ? lastStarts[0]! : recent;
  const whole = await store.getSetsForExercise({ ...key, from, to: nowIso });
  const wholeIds = new Set(whole.map(({ id }) => id));
  const older = heads.filter(({ id }) => !wholeIds.has(id));
  return [...(await withNeededReps(store, older, card)), ...whole];
}

/** The heaviest load of the day. A mode with no set weight has none to compare. */
function topOf(efforts: readonly SetHead[], isFree: boolean): ScaledLbs | null {
  const loads = efforts.flatMap(({ weightLbs, coupling, trainingMode }): ScaledLbs[] => {
    if (weightLbs === undefined) return [];
    if (isFree) return [{ lbs: weightLbs, scale: 'free_weight' }];
    const isWeightMode =
      trainingMode === undefined || resistanceFamilyOf({ trainingMode }) === 'constant';
    if (!isWeightMode) return [];
    return [{ lbs: weightLbs, scale: coupling === 'rigid' ? 'bar_total' : 'each_unit' }];
  });
  return loads.reduce<ScaledLbs | null>(
    (top, load) => (top === null || load.lbs > top.lbs ? load : top),
    null,
  );
}

// --- the blocks before ---

/** Blocks under way or over that end before `before`, oldest first. */
async function readPastBlocks(
  state: ServerState,
  today: string,
  before: string,
): Promise<PastBlock[]> {
  const placed = (await placedBlocks(state))
    .filter(({ startsOn, endsOn }) => startsOn <= today && endsOn < before)
    .sort((a, b) => a.startsOn.localeCompare(b.startsOn));
  const blocks: PastBlock[] = [];
  for (const { blockId } of placed) {
    const block = await state.store.getTrainingBlock(blockId);
    if (block !== undefined) blocks.push(await pastBlock(state, block, today));
  }
  // A dated block nobody filled in says nothing about the days the lifter trains.
  return blocks.filter(({ trainingDays }) => trainingDays > 0);
}

async function pastBlock(
  state: ServerState,
  block: StoredTrainingBlock,
  today: string,
): Promise<PastBlock> {
  const { store } = state;
  const calendar = await calendarOf(state, block.id, today);
  const run = calendar.weeks.filter(({ planWeek, skipped }) => planWeek !== null && !skipped);
  const byWeek = new Map<number, StoredWorkoutTemplate[]>();
  for (const week of await store.getTrainingWeeksForBlock(block.id)) {
    byWeek.set(week.orderIndex + 1, await store.getWorkoutTemplatesForWeek(week.id));
  }
  const begun = run.filter(({ startsOn }) => startsOn <= today);
  const planned = begun.flatMap(({ planWeek }) => byWeek.get(planWeek!) ?? []);
  let doneDays = 0;
  for (const { id } of planned) if (await isWorkoutDone(store, id)) doneDays += 1;
  const templates = [...byWeek.values()];
  const rows = await Promise.all(
    templates.flat().map(({ id }) => store.getPlannedExercisesForTemplate(id)),
  );
  return {
    blockId: block.id,
    trainingDays: Math.max(0, ...templates.map(({ length }) => length)),
    hardWeeks: run.filter(({ isDeload }) => !isDeload).length,
    hadEasyWeek: run.some(({ isDeload }) => isDeload),
    light: block.focus === 'deload',
    plannedDays: planned.length,
    doneDays,
    exerciseIds: [...new Set(rows.flat().map(({ exerciseId }) => exerciseId))],
  };
}
