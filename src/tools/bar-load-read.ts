// Reading the load on a bar two units share (VW-1112) for tool results: a finished set, a
// report line, a cascade read-back and a load-limit refusal.
//
// Read-only. A failed read is logged and reads as a bar with no rig, so it shows
// "bar weight not measured" rather than a number, and never stops the tool it decorates.
// Nothing here chooses, caps or sends a unit's load.

import {
  estimateFromCables,
  estimatedBarLoad,
  type BarLoadEstimate,
} from '../analytics/bar-load.js';
import { barLoadView, type BarLoadView } from '../analytics/bar-load-text.js';
import { getStatedRigId } from '../analytics/setup-cards.js';
import { log } from '../logger.js';
import type { ServerState } from '../state/server-state.js';
import {
  LOCAL_USER_ID,
  type SessionStore,
  type StoredRig,
  type StoredSet,
} from '../store/types.js';
import { couplingAtClose, statedCouplingFor } from './set-coupling.js';

type RigStore = Pick<SessionStore, 'getRig'>;

async function readRig(store: RigStore, rigId: string | undefined): Promise<StoredRig | undefined> {
  if (rigId === undefined) return undefined;
  try {
    return await store.getRig(rigId);
  } catch (err) {
    log.warn('bar load: the rig could not be read; its weight reads as not measured', err);
    return undefined;
  }
}

/** One finished set's bar load, from the rig it names. */
export async function barLoadForSet(store: RigStore, set: StoredSet): Promise<BarLoadEstimate> {
  if (set.coupling !== 'rigid') return { kind: 'not_a_bar' };
  return estimatedBarLoad(set, await readRig(store, set.rigId));
}

/** `{ bar_load }` for a set on a shared bar, else nothing. */
export async function barLoadField(
  store: RigStore,
  set: StoredSet,
): Promise<{ bar_load?: BarLoadView }> {
  const view = barLoadView(await barLoadForSet(store, set));
  return view === undefined ? {} : { bar_load: view };
}

/**
 * A bar pair's load from both rows: the cables are the two settings added, so two units left
 * at different settings still total right. Unknown when either setting is.
 */
export async function barLoadForPair(
  store: RigStore,
  rows: readonly [StoredSet, StoredSet],
): Promise<BarLoadEstimate> {
  const [a, b] = rows;
  const rig = await readRig(store, a.rigId ?? b.rigId);
  const cables =
    a.weightLbs === undefined || b.weightLbs === undefined ? null : a.weightLbs + b.weightLbs;
  return estimateFromCables(cables, rig);
}

/** The bar the given slots' active exercise is on, with its rig (undefined when none named). */
export interface SharedBar {
  exerciseId: string;
  rig: StoredRig | undefined;
}

/**
 * The shared bar the slots' active session is on, or undefined when it is not a bar lift.
 * Uses the rule a closing set freezes: the card's coupling, else the catalog's bar default.
 */
export async function sharedBarFor(
  state: ServerState,
  slotIds: readonly string[],
): Promise<SharedBar | undefined> {
  const exerciseId = slotIds
    .map((slotId) => state.slots.get(slotId)?.live.snapshotSession()?.exerciseId)
    .find((id) => id !== undefined);
  if (exerciseId === undefined) return undefined;
  const coupling = couplingAtClose(await statedCouplingFor(state, exerciseId), exerciseId, false);
  if (coupling !== 'rigid') return undefined;
  return { exerciseId, rig: await readRig(state.store, await statedRigId(state, exerciseId)) };
}

async function statedRigId(state: ServerState, exerciseId: string): Promise<string | undefined> {
  try {
    return await getStatedRigId(state.store, { userId: LOCAL_USER_ID, exerciseId });
  } catch (err) {
    log.warn('bar load: the setup card rig could not be read; the bar names no rig', err);
    return undefined;
  }
}

/** What a cascade over both units of a shared bar says about the bar. */
export interface CascadeBarLoad extends BarLoadView {
  /** Each unit's read-back setting, null when it did not read one back. */
  unit_lbs: [number | null, number | null];
}

/** A unit's read-back setting, or null when it did not report a number. */
function readBackLbs(reading: unknown): number | null {
  return typeof reading === 'number' && Number.isFinite(reading) ? reading : null;
}

/** `40 lb each`, `40 + 42 lb`, or the unknown wording with `?` for a unit that read back none. */
function settingsText([a, b]: [number | null, number | null]): string {
  if (a !== null && a === b) return `${a} lb each`;
  return `${a ?? '?'} + ${b ?? '?'} lb`;
}

/**
 * The bar load a cascade over both units of a shared bar left, from what each unit READ BACK,
 * never from the request. The unit settings come first; the total only with "on the bar". A
 * unit that read back no setting leaves no total. Undefined when the cascade was not over two
 * units of a shared bar.
 */
export async function cascadeBarLoad(
  state: ServerState,
  results: readonly { slot: string; readBack?: { weightLbs: unknown } }[],
): Promise<CascadeBarLoad | undefined> {
  if (results.length !== 2) return undefined;
  const bar = await sharedBarFor(
    state,
    results.map((result) => result.slot),
  ).catch(() => undefined);
  if (bar === undefined) return undefined;
  const units: [number | null, number | null] = [
    readBackLbs(results[0]?.readBack?.weightLbs),
    readBackLbs(results[1]?.readBack?.weightLbs),
  ];
  if (units[0] === null || units[1] === null) {
    return {
      text: `${settingsText(units)}: a unit did not read back its setting, treat the bar as loaded`,
      unknown_reason: 'no_cable_load',
      unit_lbs: units,
    };
  }
  const view = barLoadView(estimateFromCables(units[0] + units[1], bar.rig));
  if (view === undefined) return undefined;
  return { ...view, text: `${settingsText(units)}, ${view.text}`, unit_lbs: units };
}
