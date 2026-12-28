// The dated record behind a replay (VW-1060): what the audit trail says happened, and when.
//
// A session row keeps only its LAST exercise, lifter and carb note, so none of them can be
// read as "what it said at t". The trail dates every `session.start` and
// `session.set_exercise` with the exercise it named, and dates the calls that can rewrite a
// row later. A set's own `exerciseId`, snapshotted when it started, is the second witness.
//
// `exercise_chapters` is not a source here: it holds declared resets of a lift's records,
// never a change of exercise within a session.

import type { ExerciseService } from '../exercises/exercise-service.js';
import type { SessionStore, StoredSession, StoredSet, StoredUiAction } from '../store/types.js';

export type ExerciseLookup = Pick<ExerciseService, 'getById' | 'search'>;

/** What a session points at. Neither field present means it named no exercise. */
export interface ExercisePointer {
  exerciseId?: string;
  exerciseName?: string;
}

export interface DatedExercise {
  pointer: ExercisePointer;
  /** False when only a set dates it: a set keeps the exercise's id, never a name shown with it. */
  nameKnown: boolean;
}

/** `undefined` means the store cannot say. */
export type ExerciseAt = (iso: string) => DatedExercise | undefined;

const PAGE_ROWS = 1000;
/** A call is claimed before it stamps the session's start, by however long its checks take. */
const START_CLAIM_MARGIN_MS = 60_000;

export class AuditTrail {
  /** `rows` are completed calls that succeeded, oldest first. */
  constructor(private readonly rows: readonly StoredUiAction[]) {}

  /** Whether tool calls were being recorded, so that a missing row means nothing happened. */
  get recorded(): boolean {
    return this.rows.some((row) => row.surface === 'mcp');
  }

  /** Whether `tool` may have run after `iso`. True when nothing was being recorded. */
  mayHaveRunAfter(tool: string, iso: string): boolean {
    return !this.recorded || this.calls(tool).some((row) => row.completedAt! > iso);
  }

  calls(tool: string): StoredUiAction[] {
    return this.rows.filter((row) => row.actionName === tool && row.completedAt !== undefined);
  }

  /** The `session.start` call that opened `session`. */
  startOf(session: StoredSession): StoredUiAction | undefined {
    return this.calls('session.start').find(
      (row) => row.createdAt <= session.startedAt && row.completedAt! >= session.startedAt,
    );
  }
}

/** Read every successful call from just before `session` started to the end of the store. */
export async function readAuditTrail(
  store: Pick<SessionStore, 'listActivity'>,
  session: StoredSession,
): Promise<AuditTrail> {
  const since = new Date(Date.parse(session.startedAt) - START_CLAIM_MARGIN_MS).toISOString();
  const newestFirst: StoredUiAction[] = [];
  for (;;) {
    const last = newestFirst.at(-1);
    const page = await store.listActivity({
      since,
      status: 'ok',
      limit: PAGE_ROWS,
      ...(last === undefined
        ? {}
        : { after: { createdAt: last.createdAt, actionId: last.actionId } }),
    });
    newestFirst.push(...page);
    if (page.length < PAGE_ROWS) return new AuditTrail(newestFirst.reverse());
  }
}

/** One field of a call's recorded summary. */
export function summaryField(row: StoredUiAction, field: 'slot' | 'exercise'): string | undefined {
  if (row.summaryJson === undefined) return undefined;
  const value = (JSON.parse(row.summaryJson) as Record<string, unknown>)[field];
  return typeof value === 'string' ? value : undefined;
}

interface PointerEvent {
  at: string;
  /** Orders events within one millisecond: a set reads the pointer, a switch moves it. */
  rank: number;
  fromSet: boolean;
  pointer: ExercisePointer | undefined;
}

/** The session's exercise as a function of time, from the calls and sets that date it. */
export function exerciseTimeline(
  session: StoredSession,
  calls: { start: StoredUiAction | undefined; switches: readonly StoredUiAction[] },
  sets: readonly StoredSet[],
  recorded: boolean,
  exercises: ExerciseLookup,
): ExerciseAt {
  const events: PointerEvent[] = calls.switches.map((row) => ({
    at: row.completedAt!,
    rank: 2,
    fromSet: false,
    pointer: switchedPointer(summaryField(row, 'exercise'), exercises),
  }));
  if (calls.start !== undefined) {
    const pointer = startedPointer(summaryField(calls.start, 'exercise'), exercises);
    events.push({ at: session.startedAt, rank: 0, fromSet: false, pointer });
  }
  for (const set of sets) {
    // An upgraded set may have gained its exercise after it started, so it dates nothing.
    if (set.exerciseId === undefined || set.upgraded === true) continue;
    const pointer = { exerciseId: set.exerciseId };
    events.push({ at: set.startedAt, rank: 1, fromSet: true, pointer });
  }
  events.sort((a, b) => a.at.localeCompare(b.at) || a.rank - b.rank);
  return (iso) => {
    const past = events.filter((event) => event.at <= iso);
    const last = past.at(-1);
    // With no trail, a switch after the set would have left no mark.
    if (last?.pointer === undefined || (last.fromSet && !recorded)) return undefined;
    const called = past.filter((event) => !event.fromSet).at(-1)?.pointer;
    const nameKnown = !last.fromSet || called?.exerciseId === last.pointer.exerciseId;
    return { pointer: last.pointer, nameKnown };
  };
}

/** `session.start` keeps a name as a name; only an id is checked against the catalog. */
function startedPointer(
  text: string | undefined,
  exercises: ExerciseLookup,
): ExercisePointer | undefined {
  if (text === undefined) return undefined;
  return exercises.getById(text) === undefined ? { exerciseName: text } : { exerciseId: text };
}

/** `session.set_exercise` promotes a name that matches one catalog entry exactly to its id. */
function switchedPointer(
  text: string | undefined,
  exercises: ExerciseLookup,
): ExercisePointer | undefined {
  const pointer = startedPointer(text, exercises);
  if (pointer?.exerciseName === undefined) return pointer;
  const key = comparable(pointer.exerciseName);
  const matches = exercises
    .search(pointer.exerciseName)
    .filter((exercise) => comparable(exercise.name) === key);
  return matches.length === 1 ? { exerciseId: matches[0]!.id } : pointer;
}

/** The comparison `session.set_exercise` makes (`normalizeExerciseName`, session-tools.ts). */
function comparable(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}
