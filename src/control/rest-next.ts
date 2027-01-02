// What a rest leads into (VW-1273): the next planned set, and whether to move on to it.
//
// The server decides and the page only draws. `move` is `next_exercise` when all of it is certain,
// because the page then takes the load card away. Any doubt is `stay`, or null when even the next
// set is not certain. It reads the plan and the set log, and sends nothing to a unit.

import { UNIT_LADDER } from '../analytics/bar-target.js';
import { localDate, localMidnightIso } from '../analytics/training-days.js';
import {
  buildPlannedExerciseList,
  type PlannedExerciseView,
} from '../dashboard/read-models/session-plan.js';
import { log } from '../logger.js';
import { isFreeWeight, readLiftUnits } from '../plan/lift-units.js';
import { plannedUnitSetting } from '../plan/planned-load.js';
import { statedPlannedLoad } from '../plan/planned-weight-view.js';
import type { ServerState, SlotState } from '../state/server-state.js';
import type { StoredPlannedExercise } from '../store/types.js';
import { readReturnCap } from '../tools/plan-tools.js';
import {
  notSkipped,
  ownerSessions,
  readPlace,
  type NextExercise,
  type Place,
} from './next-exercise.js';
import { lowerOf } from './offered-load.js';
import { fromStore, fromUnit, joined, tally, type DoneSet } from './set-tally.js';
import { Refusal } from './workout-sessions.js';

type Row = StoredPlannedExercise;

/** The planned lift as the session's list has it, and the set of it that comes next. */
export interface RestNext extends Omit<PlannedExerciseView, 'order' | 'active'> {
  /** Counted from 1, within that row of the plan. */
  setNumber: number;
  move: 'stay' | 'next_exercise';
}

/** `offered` is the snapshot's own `nextExercise`: a move is only ever to that lift. */
export async function readRestNext(
  state: ServerState,
  offered: NextExercise | null,
): Promise<RestNext | null> {
  try {
    const before = liveKey(state);
    const place = await readPlace(state, ownerSessions(state));
    if (place.slots.some(({ live }) => live.set !== undefined)) return null;
    const next = await findNext(state, place, offered);
    // A set may have opened, or a unit moved, while the store was read.
    return liveKey(state) === before ? next : null;
  } catch (err) {
    if (!(err instanceof Refusal)) log.warn('snapshot: the next set could not be read', err);
    return null;
  }
}

async function findNext(
  state: ServerState,
  { workoutId, from, rows: planned, slots }: Place,
  offered: NextExercise | null,
): Promise<RestNext | null> {
  const rows = notSkipped(planned, slots);
  const openIds = slots.map(({ live }) => live.session!.sessionId);
  const sets = await readSets(state, workoutId, slots, openIds);
  if (sets === null) return null;
  const progress = await readProgress(state, rows, sets, openIds);
  const own = rows.flatMap(({ exerciseId }, index) => (exerciseId === from ? [index] : []));
  const ownNext = own.find((index) => progress[index]!.left > 0);
  if (ownNext !== undefined) {
    // Planned again later, with another lift still to do in between: either may come next.
    const isApart = progress.some(({ left }, i) => i > own[0]! && i < ownNext && left > 0);
    return isApart ? null : view(state, rows[ownNext]!, progress[ownNext]!, 'stay');
  }
  // The last set was another lift's, so the lifter came back to this one for a reason.
  const onUnits = sets.filter(({ sessionId }) => openIds.includes(sessionId));
  if (onUnits.at(-1)?.exerciseId !== from) return null;
  const index = progress.findIndex(({ left }, i) => i > own.at(-1)! && left > 0);
  if (index === -1) return null;
  const row = rows[index]!;
  // The button's lift is always a cable one, so a free-weight row is never the same.
  const isCertain = !progress[own[0]!]!.isUnclear && row.exerciseId === offered?.id;
  return view(state, row, progress[index]!, isCertain ? 'next_exercise' : 'stay');
}

interface RowProgress {
  left: number;
  isUnclear: boolean;
}

/** How far each row is. A lift planned in several rows fills them in the plan's order. */
async function readProgress(
  state: ServerState,
  rows: readonly Row[],
  sets: readonly DoneSet[],
  openIds: readonly string[],
): Promise<RowProgress[]> {
  const progress: RowProgress[] = [];
  for (const exerciseId of new Set(rows.map((row) => row.exerciseId))) {
    const own = rows.filter((row) => row.exerciseId === exerciseId);
    const done = sets.filter((set) => set.exerciseId === exerciseId);
    // A load is a few reads, and only a set nobody labelled is held to it.
    const needsLoad = done.some(({ isWork, purposeStated }) => isWork && purposeStated !== true);
    const loads: (number | undefined)[] = [];
    for (const row of own) {
      const lbs = needsLoad ? await plannedSettingLbs(state, row, openIds) : undefined;
      loads.push(...Array.from({ length: row.targetSets }, () => lbs));
    }
    const count = tally(done, loads);
    let spare = count.done;
    for (const row of own) {
      const taken = Math.min(spare, row.targetSets);
      spare -= taken;
      progress[rows.indexOf(row)] = { left: row.targetSets - taken, isUnclear: count.unclear > 0 };
    }
  }
  return progress;
}

/** What one unit is to be set to, or less on the way back from a break. Undefined if not known. */
async function plannedSettingLbs(
  state: ServerState,
  row: Row,
  openIds: readonly string[],
): Promise<number | undefined> {
  const lift = await readLiftUnits(state, row.exerciseId);
  // No unit holds this load: it is the number the lifter reports.
  if (isFreeWeight(lift)) return statedPlannedLoad(row, lift)?.perUnitLbs;
  const planned = plannedUnitSetting(row, lift, UNIT_LADDER);
  if (planned.kind === 'no_load') return undefined;
  const cap = await readReturnCap(state, row, openIds);
  if (cap.kind === 'unknown') return undefined;
  if (cap.kind !== 'held') return lowerOf(planned, cap).perUnitLbs;
  return planned.perUnitLbs <= (cap.upToLbs ?? -1) ? planned.perUnitLbs : undefined;
}

/** The owner's sets of this workout, oldest first. Null when some of them may be out of sight. */
async function readSets(
  state: ServerState,
  workoutId: string,
  slots: readonly SlotState[],
  openIds: readonly string[],
): Promise<DoneSet[] | null> {
  const startMs = Math.min(...slots.map(({ live }) => Date.parse(live.session!.startedAt)));
  const from = localMidnightIso(localDate(new Date(startMs).toISOString()));
  if (await hasEarlierPart(state, workoutId, openIds, from)) return null;
  const onUnits = await Promise.all(slots.map((slot) => readSlotSets(state, slot)));
  // `set.log` keeps free-weight sets in a session of their own, one for the whole day.
  const to = new Date(Date.now() + 1).toISOString();
  const day = await state.store.findLoggedDaySession({ from, to });
  const logged = day === undefined ? [] : await state.store.getSetsForSession(day.id);
  return [...onUnits.flat(), ...logged.map(fromStore)]
    .filter(({ lifter, startedAt }) => lifter === undefined && Date.parse(startedAt) >= startMs)
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}

/** A set that just closed may not be stored yet, and an old one may be gone from the unit. */
async function readSlotSets(state: ServerState, { live }: SlotState): Promise<DoneSet[]> {
  const sets = new Map(live.snapshotCompletedSets().map((r) => [r.set.setId, fromUnit(r)]));
  for (const row of await state.store.getSetsForSession(live.session!.sessionId)) {
    const unit = sets.get(row.id);
    sets.set(row.id, unit === undefined ? fromStore(row) : joined(fromStore(row), unit));
  }
  return [...sets.values()];
}

/** Started again after a restart and not continued, a workout has its first sets in another session. */
async function hasEarlierPart(
  { store }: ServerState,
  workoutId: string,
  openIds: readonly string[],
  today: string,
): Promise<boolean> {
  const links = await store.getAssignmentsForTemplate(workoutId);
  const others = links.filter(({ sessionId }) => !openIds.includes(sessionId));
  const sessions = await Promise.all(others.map(({ sessionId }) => store.getSession(sessionId)));
  return sessions.some((session) => session !== undefined && session.startedAt >= today);
}

async function view(
  state: ServerState,
  row: Row,
  { left, isUnclear }: RowProgress,
  move: RestNext['move'],
): Promise<RestNext | null> {
  if (isUnclear) return null;
  const units = new Map([[row.exerciseId, await readLiftUnits(state, row.exerciseId)]]);
  const [lift] = buildPlannedExerciseList([row], '', state.exercises, units);
  const { order: _order, active: _active, ...planned } = lift!;
  return { ...planned, setNumber: row.targetSets - left + 1, move };
}

/** Whatever changes when a set opens or closes, or a unit changes lift. */
function liveKey(state: ServerState): string {
  const units = [...state.slots.values()].map(({ live }) => [
    live.session?.sessionId,
    live.session?.exerciseId,
    live.session?.lifter,
    live.set?.setId,
    live.snapshotCompletedSets().length,
  ]);
  return JSON.stringify(units);
}
