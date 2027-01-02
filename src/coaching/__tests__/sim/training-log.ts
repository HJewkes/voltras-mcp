// Everything a made-up lifter has lifted and said, and the coach's input built from it. This is the
// only road from the body to a rule, and only finished sets travel it.

import type { DeloadMuscleSignal } from '../../../analytics/deload-ladder.js';
import { selectReEntry } from '../../../analytics/re-entry.js';
import type { LiftUnits } from '../../../plan/lift-units.js';
import type { StoredSet } from '../../../store/types.js';
import type {
  CoachInput,
  DoneDay,
  LiftHistory,
  LifterReport,
  LiftSession,
  PastBlock,
} from '../../types.js';
import type { ObservedSet } from './hidden-body.js';
import { isFreeWeight, isSharedBar, musclesOf } from './lift-facts.js';
import type { KnownFacts } from './lifters.js';
import { scaleFor, sessionsOf } from './observed.js';
import { trendOf } from './trend.js';

export interface TrainedDay {
  readonly dayId: string;
  readonly sessionId: string;
  readonly on: string;
  readonly easy: boolean;
  readonly lifts: readonly { readonly exerciseId: string; readonly session: LiftSession }[];
}

export interface TrainingLog {
  readonly days: readonly TrainedDay[];
  readonly reports: readonly LifterReport[];
  readonly pastBlocks: readonly PastBlock[];
}

export const EMPTY_LOG: TrainingLog = { days: [], reports: [], pastBlocks: [] };

export function coachInput(known: KnownFacts, log: TrainingLog, today: string): CoachInput {
  const trainingDays = [...new Set(log.days.map(({ on }) => on))].sort();
  return {
    ...known,
    today,
    returning: selectReEntry({ trainingDays, today }),
    trainingDays,
    lifts: liftHistories(known, log),
    pastBlocks: log.pastBlocks,
  };
}

export const doneDays = ({ days }: TrainingLog): DoneDay[] =>
  days.map(({ dayId, sessionId, on }) => ({ dayId, sessionId, on }));

export function liftHistories(known: KnownFacts, { days }: TrainingLog): LiftHistory[] {
  const sessions = new Map<string, { easy: boolean; session: LiftSession }[]>();
  for (const { easy, lifts } of days) {
    for (const { exerciseId, session } of lifts) {
      const earlier = sessions.get(exerciseId);
      if (earlier === undefined) sessions.set(exerciseId, [{ easy, session }]);
      else earlier.push({ easy, session });
    }
  }
  return [...sessions.keys()].sort().map((exerciseId) => {
    const trained = sessions.get(exerciseId) ?? [];
    return {
      exerciseId,
      units: unitsOf(exerciseId, known.gear),
      sessions: trained.map(({ session }) => session),
      trend: trendOf(trained.filter(({ easy }) => !easy).map(({ session }) => session)),
    };
  });
}

/** One workout as the log keeps it. */
export function trainedDay(
  day: Pick<TrainedDay, 'dayId' | 'on' | 'easy'>,
  sets: readonly ObservedSet[],
): TrainedDay {
  const sessionId = `s-${day.on}`;
  const ids = [...new Set(sets.map(({ exerciseId }) => exerciseId))];
  const lifts = ids.map((exerciseId) => ({
    exerciseId,
    session: liftSession(sessionId, day.on, exerciseId, sets),
  }));
  return { ...day, sessionId, lifts };
}

function unitsOf(exerciseId: string, gear: KnownFacts['gear']): LiftUnits {
  if (isFreeWeight(exerciseId)) return 'no_unit';
  if (isSharedBar(exerciseId)) return 'shared_bar';
  return gear?.units === 1 ? 'one_unit' : 'separate';
}

function liftSession(
  sessionId: string,
  on: string,
  exerciseId: string,
  sets: readonly ObservedSet[],
): LiftSession {
  const done = sets.filter((set) => set.exerciseId === exerciseId && set.repsDone > 0);
  const top = Math.max(0, ...done.map(({ loadLbs }) => loadLbs));
  return {
    sessionId,
    on,
    top: done.length === 0 ? null : { lbs: top, scale: scaleFor(exerciseId) },
    sets: done.map((set, at) => storedSet(set, `${sessionId}/${exerciseId}/${at}`, sessionId, on)),
  };
}

/** A set as `set.log` keeps one: reps counted by hand and reps in reserve as the lifter said. */
function storedSet(set: ObservedSet, id: string, sessionId: string, on: string): StoredSet {
  return {
    id,
    sessionId,
    startedAt: `${on}T17:00:00.000Z`,
    endedAt: `${on}T17:01:00.000Z`,
    partial: false,
    exerciseId: set.exerciseId,
    weightLbs: set.loadLbs,
    reps: [],
    capture: 'logged',
    loggedReps: set.repsDone,
    statedRir: set.reportedRir,
  };
}

const SIGNAL_SESSIONS = 3;

/** A muscle reads as tired when one of its lifts got worse twice running. Easy days count too. */
export function fatigueSignals(lifts: readonly LiftHistory[]): DeloadMuscleSignal[] {
  const signals = new Map<string, DeloadMuscleSignal>();
  for (const { exerciseId } of lifts) {
    const recent = sessionsOf(lifts, exerciseId).slice(-SIGNAL_SESSIONS);
    const [first, second, third] = recent;
    if (first === undefined || second === undefined || third === undefined) continue;
    if (!(showing(first) > showing(second) && showing(second) > showing(third))) continue;
    const sessionIds = [first.sessionId, second.sessionId, third.sessionId] as const;
    const reasoning = `${exerciseId} got worse twice running`;
    for (const muscle of musclesOf(exerciseId)) {
      const confirmedAt = `${third.on}T17:01:00.000Z`;
      const evidence = [{ exerciseId, sessionIds, reasoning }];
      signals.set(muscle, { muscle, state: 'confirmed', confirmedAt, evidence });
    }
  }
  return [...signals.values()];
}

/** Load and reps in one number, from the best set. */
function showing({ sets }: LiftSession): number {
  return Math.max(...sets.map((set) => (set.weightLbs ?? 0) * (1 + (set.loggedReps ?? 0) / 30)));
}
