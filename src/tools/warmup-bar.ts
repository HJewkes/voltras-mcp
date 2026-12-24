// Warm-up rungs on a bar two units share (VW-1112).
//
// On a bar the lifter moves both cables and the bar, so a rung that is a share of the cable
// setting alone is heavier than it reads: the bar's own weight is on top of every rung. When the
// bar has been weighed, each rung is instead a share of the load on the bar, 2 × setting + W, and
// each unit is set to (rung − W) / 2 (`perUnitForBarTarget`). That only ever lightens a rung: it
// is never above the cable-only rung, so a mistyped bar weight cannot raise one. A bar nobody
// weighed keeps the cable rungs as they are and says so.
//
// A read: nothing here writes to a unit. The rows are per-unit settings, and setting them goes
// through the same per-unit checks as any other load.

import { perUnitForBarTarget, type UnitLadder } from '../analytics/bar-target.js';
import { getStatedRigId } from '../analytics/setup-cards.js';
import { log } from '../logger.js';
import type { ServerState } from '../state/server-state.js';
import { LOCAL_USER_ID, type StoredRig } from '../store/types.js';
import { couplingAtClose, statedCouplingFor } from './set-coupling.js';

/** A shared bar a warm-up is for, and its rig when the card names one. */
export interface WarmupBar {
  rig: StoredRig | undefined;
}

/** The weighed rig's mass, or undefined when the bar's weight is not known. */
export function weighedMassLbs(bar: WarmupBar): number | undefined {
  const { rig } = bar;
  return rig?.method === undefined ? undefined : rig.movingMassLbs;
}

/**
 * The shared bar the exercise is done on, or undefined when it is not a bar lift: the card's
 * coupling, else the catalog's bar default. A failed rig read reads as a bar with no rig.
 */
export async function warmupBarFor(
  state: ServerState,
  exerciseId: string,
): Promise<WarmupBar | undefined> {
  const coupling = couplingAtClose(await statedCouplingFor(state, exerciseId), exerciseId, false);
  if (coupling !== 'rigid') return undefined;
  try {
    const rigId = await getStatedRigId(state.store, { userId: LOCAL_USER_ID, exerciseId });
    return { rig: rigId === undefined ? undefined : await state.store.getRig(rigId) };
  } catch (err) {
    log.warn('warm-up: the bar rig could not be read; its weight reads as not measured', err);
    return { rig: undefined };
  }
}

/**
 * Each rung's unit setting from its share of the load on a weighed bar, never above its
 * cable-only setting. `shares[i]` is rung i's fraction of the working load.
 */
export function barRungSettings(input: {
  workingWeightLbs: number;
  shares: readonly number[];
  cableRungsLbs: readonly number[];
  rig: StoredRig;
  ladder: UnitLadder;
}): number[] {
  const { rig, ladder } = input;
  const onBar = 2 * input.workingWeightLbs + (rig.movingMassLbs ?? 0);
  return input.shares.map((share, index) => {
    const cable = input.cableRungsLbs[index]!;
    const setting = perUnitForBarTarget(share * onBar, rig, ladder, cable);
    return setting.kind === 'per_unit' ? setting.weightLbs : cable;
  });
}

/** About what the lifter moves at a unit setting: both cables and the bar, to 1 lb. */
export function onBarLbs(settingLbs: number, massLbs: number): number {
  return Math.round(2 * settingLbs + massLbs);
}

/**
 * The note a ramp on a shared bar carries. `shares`: the rungs were rebuilt as shares of the
 * load on the bar. `settings`: the rows are unit settings as given (a feel set or a feeler).
 */
export function warmupBarNote(bar: WarmupBar, rungs: 'shares' | 'settings'): string {
  const mass = weighedMassLbs(bar);
  if (mass === undefined) {
    return (
      'Both units share one bar, and the bar weight is not measured, so these rungs are shares ' +
      "of the unit setting only. The bar's own weight is on top of every rung, so the light " +
      'rungs are heavier than they read.'
    );
  }
  const source = bar.rig?.method === 'bar_lift_test' ? 'measured' : 'stated';
  if (rungs === 'settings') {
    return (
      `Both units share one bar, which weighs about ${mass} lb (${source}). These are unit ` +
      'settings; `onBarLbs` is about what the lifter moves.'
    );
  }
  return (
    `Both units share one bar, which weighs about ${mass} lb (${source}), so each rung is a ` +
    `share of the load on the bar and each unit is set to (rung − ${mass}) ÷ 2, rounded down, ` +
    'never above the cable-only rung. Say the unit setting first; `onBarLbs` is about what the ' +
    'lifter moves.'
  );
}
