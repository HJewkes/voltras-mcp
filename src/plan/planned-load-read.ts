// The planned load as the coach reads it (VW-1176): each row carries what one unit is set to, or
// why there is no load and what to ask. The coach never works a unit's setting out by hand.

import { UNIT_LADDER } from '../analytics/bar-target.js';
import type { StoredPlannedExercise } from '../store/types.js';
import { readLiftUnits, type LiftUnits, type LiftUnitsSource } from './lift-units.js';
import {
  plannedUnitSetting,
  type NoLoadReason,
  type PlannedLoadRow,
  type PlannedUnitSetting,
} from './planned-load.js';
import { statedPlannedLoad } from './planned-weight-view.js';

export type PlannedLoad = PlannedUnitSetting & {
  /** The numbers to say, or what to ask before any load is set. */
  note: string;
  /** Present when no card says how two units are joined on this lift. */
  joining?: 'not_stated';
  /**
   * Present when a card says two handles or one unit and the row never said what its number
   * counts: ask before a set. One unit is no answer: the row may have been written for a bar the
   * lift used before, or moved here from one. With no card, `joining` asks alone.
   */
  scale?: 'not_stored';
};

export type RowWithLoad = StoredPlannedExercise & { plannedLoad?: PlannedLoad };

const ASK: Record<Exclude<NoLoadReason, 'no_weight'>, string> = {
  scale_unknown: 'Nobody said if this is each unit or both cables together. Ask; set no load.',
  scale_mismatch: 'This was written for another setup. Ask what it means now; set no load.',
  lift_unreadable: 'The setup card is unreadable or contradicts itself. Ask; set no load.',
  not_on_units: 'A free-weight lift: no unit holds this load.',
  out_of_range: 'A unit cannot be set to this. Ask for another number; set no load.',
};

const ASK_DUMBBELLS =
  'Nobody said if this is one dumbbell or the pair. Ask, and name no load until then.';
const ASK_UNMARKED = 'The row never said if that is each unit or both; ask before the first set.';
const CHECK_ONE_UNIT = 'Say the number and ask if it is right.';

/** The row with its reading beside it. A row with no planned weight carries none. */
export async function withPlannedLoad(
  source: LiftUnitsSource,
  row: StoredPlannedExercise,
): Promise<RowWithLoad> {
  if (row.targetWeightLbs === undefined) return row;
  const plannedLoad = describePlannedLoad(row, await readLiftUnits(source, row.exerciseId));
  return plannedLoad === undefined ? row : { ...row, plannedLoad };
}

export function describePlannedLoad(row: PlannedLoadRow, lift: LiftUnits): PlannedLoad | undefined {
  const setting = plannedUnitSetting(row, lift, UNIT_LADDER);
  const joining = lift === 'not_stated' ? { joining: 'not_stated' as const } : {};
  if (setting.kind === 'set') {
    const unmarked =
      row.targetWeightScale === undefined && (lift === 'separate' || lift === 'one_unit');
    const note = unmarked
      ? `${settingNote(setting)}. ${lift === 'one_unit' ? CHECK_ONE_UNIT : ASK_UNMARKED}`
      : settingNote(setting);
    return { ...setting, note, ...joining, ...(unmarked ? { scale: 'not_stored' as const } : {}) };
  }
  if (setting.reason === 'no_weight') return undefined;
  if (lift === 'two_dumbbells') return { ...setting, note: dumbbellNote(row, lift) };
  return { ...setting, note: ASK[setting.reason], ...joining };
}

/** What the number of a lift with a dumbbell in each hand counts, or what to ask. */
function dumbbellNote(row: PlannedLoadRow, lift: LiftUnits): string {
  const load = statedPlannedLoad(row, lift);
  if (load === undefined) return ASK_DUMBBELLS;
  return `${load.perUnitLbs} lb each dumbbell. ${ASK.not_on_units}`;
}

function settingNote(setting: Extract<PlannedUnitSetting, { kind: 'set' }>): string {
  const each = `${setting.perUnitLbs} lb each unit`;
  return setting.totalLbs === undefined
    ? each
    : `${setting.totalLbs} lb both cables together, ${each}`;
}
