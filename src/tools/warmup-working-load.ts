// The one-unit working load a warm-up ramp climbs to (VW-1176).
//
// The ramp is built from one unit's setting, but a planned weight on a shared bar is both cables
// together: reading that total as one unit's doubles every rung. So the caller names the plan row
// and the server converts, or gives a number and, on a shared bar, says what it counts. A load
// that is not known gives no rungs, only what to ask.

import { UNIT_LADDER } from '../analytics/bar-target.js';
import { UserFacingError } from '../errors.js';
import { readLiftUnits, type LiftUnits } from '../plan/lift-units.js';
import { describePlannedLoad, type PlannedLoad } from '../plan/planned-load-read.js';
import { plannedUnitSetting } from '../plan/planned-load.js';
import { readTodaysRow } from '../plan/todays-plan.js';
import type { WarmupRampInput } from '../schemas/plan.js';
import type { ServerState } from '../state/server-state.js';
import { connectedSlots } from './set-start-units.js';

export type WorkingLoad =
  | { kind: 'known'; perUnitLbs: number; plannedLoad?: PlannedLoad }
  | { kind: 'ask'; ask: string; plannedLoad?: PlannedLoad };

const ASK_TWO_UNITS: Record<'joining' | 'scale', string> = {
  joining:
    'Two units are in use and no card says how they are joined. Ask: one bar or handle, or one ' +
    'each? Record it with exercise.confirm_setup, then ask what the planned number counts.',
  scale:
    'Two units are in use and the row never said if its number is each unit or both cables ' +
    'together. Ask before any set.',
};

export async function resolveWorkingLoad(
  state: ServerState,
  input: WarmupRampInput,
): Promise<WorkingLoad> {
  const { plannedExerciseId, workingWeightLbs } = input;
  if ((plannedExerciseId === undefined) === (workingWeightLbs === undefined)) {
    throw refusal('Pass plannedExerciseId or workingWeightLbs, one of the two.');
  }
  const lift = await readLiftUnits(state, input.exerciseId);
  if (workingWeightLbs !== undefined) return statedLoad(workingWeightLbs, input, lift);
  if (input.workingWeightIs !== undefined) {
    throw refusal('workingWeightIs goes with workingWeightLbs; a planned row knows its own.');
  }
  return plannedLoad(state, input, plannedExerciseId!, lift);
}

/** A number the caller gave. On a shared bar it has two readings, so the call must say which. */
function statedLoad(lbs: number, input: WarmupRampInput, lift: LiftUnits): WorkingLoad {
  const maybeBar = lift === 'shared_bar' || lift === 'unreadable';
  if (input.workingWeightIs === 'bar_total') {
    if (!maybeBar) throw refusal('bar_total is for two units on one bar, and this lift is not.');
    return statedTotal(lbs);
  }
  if (maybeBar && input.workingWeightIs === undefined) {
    throw refusal(
      'This lift may be two units on one bar, so the number could be each unit or both cables ' +
        "together. Pass plannedExerciseId, or workingWeightIs: 'each_unit' or 'bar_total'.",
    );
  }
  return { kind: 'known', perUnitLbs: lbs };
}

function statedTotal(lbs: number): WorkingLoad {
  const scale = 'bar_total' as const;
  const row = { targetWeightLbs: lbs, targetWeightScale: scale, targetLoadBasis: undefined };
  const setting = plannedUnitSetting(row, 'shared_bar', UNIT_LADDER);
  if (setting.kind === 'no_load') {
    throw refusal(`Two units cannot be set to ${lbs} lb both cables together.`);
  }
  return { kind: 'known', perUnitLbs: setting.perUnitLbs };
}

async function plannedLoad(
  state: ServerState,
  input: WarmupRampInput,
  plannedExerciseId: string,
  lift: LiftUnits,
): Promise<WorkingLoad> {
  const row = await readTodaysRow(state.store, plannedExerciseId);
  if (row === undefined) {
    throw refusal(`No planned exercise with id "${plannedExerciseId}" exists.`, 'NOT_FOUND');
  }
  if (row.exerciseId !== input.exerciseId) {
    throw refusal(`That planned row is for "${row.exerciseId}", not "${input.exerciseId}".`);
  }
  const read = describePlannedLoad(row, lift);
  if (read === undefined) {
    return { kind: 'ask', ask: 'The planned row has no weight. Ask what load to work up to.' };
  }
  if (read.kind === 'no_load') return { kind: 'ask', ask: read.note, plannedLoad: read };
  if (lift !== 'one_unit' && twoUnitsInUse(state, input)) {
    const unclear = lift === 'not_stated' ? 'joining' : 'scale';
    if (unclear === 'joining' || row.targetWeightScale === undefined) {
      return { kind: 'ask', ask: ASK_TWO_UNITS[unclear] };
    }
  }
  return { kind: 'known', perUnitLbs: read.perUnitLbs, plannedLoad: read };
}

/** Two open sessions on this lift, or two connected units and no slot named to pick one. */
function twoUnitsInUse(state: ServerState, input: WarmupRampInput): boolean {
  const onLift = [...state.slots.values()].filter(
    (slot) => slot.live.session?.exerciseId === input.exerciseId,
  );
  return onLift.length > 1 || (input.slot === undefined && connectedSlots(state).length > 1);
}

function refusal(message: string, code = 'INVALID_INPUT'): UserFacingError {
  return Object.assign(new UserFacingError(message), { code });
}
