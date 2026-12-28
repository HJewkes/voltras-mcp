// The dated facts shown beside a replayed `LiveState`, never inside it (VW-1060).
//
// Each one says "this was named, or reported, at this time". That stays true whatever else
// the store failed to record, so a lost row can only make a fact older. Nothing here says
// what still held at the moment asked about.
//
// This is the only replay code that reads the audit trail.

import type { StoredSession, StoredSet, StoredUiAction, SessionStore } from '../store/types.js';
import type { FirmwareRep } from './live-state.js';
import { PRIMARY_SLOT } from './server-state.js';

export interface ExerciseNamed {
  /** A catalog id from a set. From a call, the id or the free-text name the caller gave. */
  exercise: string;
  at: string;
  source: 'session.start' | 'session.set_exercise' | 'set';
}

export interface WeightReported {
  weightLbs: number;
  at: string;
}

export interface LastKnown {
  /** The latest exercise the store dates to the moment or before. */
  exercise?: ExerciseNamed;
  /** The load in the unit's latest rep event. */
  weight?: WeightReported;
}

export interface CallSource extends Pick<SessionStore, 'listActivity'> {
  listSessionsSpanning(at: string): Promise<StoredSession[]>;
}

/** The calls that name `session`'s exercise, oldest first. */
export interface NamingCalls {
  start?: StoredUiAction;
  switches: readonly StoredUiAction[];
}

const PAGE_ROWS = 1000;
/** A call is claimed before it stamps the session's start, by however long its checks take. */
const START_CLAIM_MARGIN_MS = 60_000;

/** PURE. The latest dated facts about `session` at `at`. `sets` are its rows begun by then. */
export function lastKnownAt(calls: NamingCalls, sets: readonly StoredSet[], at: string): LastKnown {
  const exercise = latestExercise(calls, sets, at);
  const weight = latestWeight(sets, Date.parse(at));
  return {
    ...(exercise !== undefined ? { exercise } : {}),
    ...(weight !== undefined ? { weight } : {}),
  };
}

function latestExercise(
  { start, switches }: NamingCalls,
  sets: readonly StoredSet[],
  at: string,
): ExerciseNamed | undefined {
  // An upgraded set may have gained its exercise after it started, so it dates nothing.
  const fromSets = sets.flatMap((set): ExerciseNamed[] =>
    set.exerciseId === undefined || set.upgraded === true
      ? []
      : [{ exercise: set.exerciseId, at: set.startedAt, source: 'set' }],
  );
  // The sort is stable: within one millisecond a set reads the pointer, then a switch moves it.
  return [
    ...(start === undefined ? [] : named(start, 'session.start')),
    ...fromSets,
    ...switches.flatMap((row) => named(row, 'session.set_exercise')),
  ]
    .filter((fact) => fact.at <= at)
    .sort((a, b) => a.at.localeCompare(b.at))
    .at(-1);
}

function named(row: StoredUiAction, source: ExerciseNamed['source']): ExerciseNamed[] {
  const exercise = summaryField(row, 'exercise');
  if (exercise === undefined || row.completedAt === undefined) return [];
  return [{ exercise, at: row.completedAt, source }];
}

function latestWeight(sets: readonly StoredSet[], ms: number): WeightReported | undefined {
  const latest = sets
    .flatMap((set) => unitReps(set) ?? [])
    // The close adds a rep of its own, with both counters 0. A load of 0 is a mode without one.
    .filter((rep) => rep.setCounter !== 0 || rep.frameCounter !== 0)
    .filter((rep) => rep.targetWeightTenths > 0 && rep.ts <= ms)
    .sort((a, b) => a.ts - b.ts)
    .at(-1);
  if (latest === undefined) return undefined;
  return { weightLbs: latest.targetWeightTenths / 10, at: new Date(latest.ts).toISOString() };
}

/** The unit's own rep events as a row keeps them, or undefined when it keeps no readable list. */
export function unitReps(stored: StoredSet): FirmwareRep[] | undefined {
  if (stored.firmwareRepsJson === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(stored.firmwareRepsJson);
    return Array.isArray(parsed) ? (parsed as FirmwareRep[]) : undefined;
  } catch {
    return undefined;
  }
}

// --- the audit trail ---

/** Read the completed calls that can be shown to have named `session`'s exercise by `at`. */
export async function readNamingCalls(
  source: CallSource,
  session: StoredSession,
  sets: readonly StoredSet[],
  at: string,
): Promise<NamingCalls> {
  const rows = await callsUntil(source, session, at);
  const done = rows.filter((row) => row.resultStatus === 'ok' && row.completedAt! <= at);
  const setSlots = sets.flatMap((set) => set.slot ?? []);
  const start = await startOf(source, session, done, setSlots);
  const slots = new Set([...setSlots, ...(start === undefined ? [] : [slotOf(start)])]);
  // A row carries the session of the FIRST slot that had one, so its own slot must agree too.
  // After a swap a slot no longer tells whose call it was.
  const swapped = slots.size !== 1 || rows.some((row) => row.actionName === 'slot.swap');
  const switches = done.filter(
    (row) =>
      row.actionName === 'session.set_exercise' &&
      row.sessionId === session.id &&
      slots.has(slotOf(row)),
  );
  return { ...(start !== undefined ? { start } : {}), switches: swapped ? [] : switches };
}

/** The one `session.start` in progress when `session` began. Any doubt means none. */
async function startOf(
  source: CallSource,
  session: StoredSession,
  done: readonly StoredUiAction[],
  setSlots: readonly string[],
): Promise<StoredUiAction | undefined> {
  const covers = (row: StoredUiAction, iso: string): boolean =>
    row.createdAt <= iso && row.completedAt! >= iso;
  const [start, ...others] = done.filter(
    (row) => row.actionName === 'session.start' && covers(row, session.startedAt),
  );
  if (start === undefined || others.length > 0) return undefined;
  if (setSlots.some((slot) => slot !== slotOf(start))) return undefined;
  // Two units can start together. If this session's own row was lost, the other's would match.
  const running = await source.listSessionsSpanning(start.completedAt!);
  const rivals = running.filter((row) => row.id !== session.id && covers(start, row.startedAt));
  return rivals.length === 0 ? start : undefined;
}

/** Every call claimed from just before `session` started up to `at`, oldest first. */
async function callsUntil(
  source: CallSource,
  session: StoredSession,
  at: string,
): Promise<StoredUiAction[]> {
  const since = new Date(Date.parse(session.startedAt) - START_CLAIM_MARGIN_MS).toISOString();
  const newestFirst: StoredUiAction[] = [];
  for (;;) {
    const last = newestFirst.at(-1);
    const page = await source.listActivity({
      since,
      until: at,
      limit: PAGE_ROWS,
      ...(last === undefined
        ? {}
        : { after: { createdAt: last.createdAt, actionId: last.actionId } }),
    });
    newestFirst.push(...page);
    if (page.length < PAGE_ROWS) return newestFirst.reverse();
  }
}

/** The slot a call named. The tools read a missing one as the primary slot. */
function slotOf(row: StoredUiAction): string {
  return summaryField(row, 'slot') ?? PRIMARY_SLOT;
}

function summaryField(row: StoredUiAction, field: 'slot' | 'exercise'): string | undefined {
  if (row.summaryJson === undefined) return undefined;
  const value = (JSON.parse(row.summaryJson) as Record<string, unknown>)[field];
  return typeof value === 'string' ? value : undefined;
}
