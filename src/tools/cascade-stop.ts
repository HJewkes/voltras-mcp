// What stops a `bilateral.cascade` partway, and what it then reports (VW-1143, VW-1198).
//
// The cascade waits between its writes. In a wait a release can start on one of its units, or a
// slot can take another unit. A weight written after either lands behind the release, or was
// meant for a unit that is gone. One reason stops every unit, so no side is loaded further.

import { READ_BACK_FIELD, type CascadePlan, type SlotResult } from '../state/bilateral-cascade.js';
import type { ReadBackField } from '../state/cascade-read-back.js';
import { isStillBound, type BoundUnit } from '../state/device-load-marks.js';
import type { ServerState } from '../state/server-state.js';
import { assertNoUnloadRunning } from '../state/unload-hold.js';
import { mapSdkError } from '../errors.js';
import { isDisconnecting } from './device-disconnect.js';
import { slotsSharingABar } from './held-bar.js';

/** What one unit got. Written means the unit took the write, not that it reported the setting. */
export interface UnitWrites {
  slot: string;
  written: ReadBackField[];
  failed: ReadBackField[];
  notWritten: ReadBackField[];
}

export interface StoppedCascade {
  code: string;
  message: string;
  units: UnitWrites[];
}

export interface CascadeStop {
  /** Ask right before each write, with no wait in between. Once `false`, always `false`. */
  mayWrite(): boolean;
  /** Once `false`, it stops every unit like `mayWrite`, so the caller may end a unit's writes. */
  isBound(unit: BoundUnit): boolean;
  /** Undefined when nothing stopped it. */
  report(plan: CascadePlan, results: readonly SlotResult[]): StoppedCascade | undefined;
}

/** `units` must be bound before the call's first wait. */
export async function watchCascade(
  state: ServerState,
  units: readonly BoundUnit[],
): Promise<CascadeStop> {
  const named = units.map(({ slot }) => slot);
  const others = [...state.slots.values()].filter((slot) => !named.includes(slot));
  const reach = [...named, ...(await slotsSharingABar(state, named, others))];
  let reason: { code: string; message: string } | undefined;
  const findReason = (): typeof reason => {
    const changed = units.find((unit) => !holdsSameUnit(state, unit));
    if (changed !== undefined) return unitChanged(changed.slot.slotId);
    try {
      for (const slot of reach) assertNoUnloadRunning(slot, slot.slotId);
      return undefined;
    } catch (err) {
      return mapSdkError(err);
    }
  };
  return {
    isBound: (unit) => {
      if (holdsSameUnit(state, unit)) return true;
      reason ??= unitChanged(unit.slot.slotId);
      return false;
    },
    mayWrite: () => (reason ??= findReason()) === undefined,
    report: (plan, results) => {
      // The unit can have gone after the last write was asked for.
      const gone = units.find((unit) => !holdsSameUnit(state, unit));
      if (gone !== undefined) reason ??= unitChanged(gone.slot.slotId);
      if (reason === undefined) return undefined;
      return {
        code: reason.code,
        message: `Stopped partway. ${reason.message} Read \`units\`: the sides may differ.`,
        units: results.map((result) => writesOf(plan, result)),
      };
    },
  };
}

function holdsSameUnit(state: ServerState, unit: BoundUnit): boolean {
  const { slot, client, deviceId } = unit;
  if (!isStillBound(unit) || state.slots.get(slot.slotId) !== slot) return false;
  // A disconnect waits on its own writes first, with the unit still on its slot (VW-1232).
  if (isDisconnecting(client)) return false;
  // A dropped link has no id, and its write then fails on its own.
  const now = client.connectedDeviceId ?? deviceId;
  return deviceId === undefined || now === deviceId;
}

function unitChanged(slotId: string): { code: string; message: string } {
  return {
    code: 'UNIT_CHANGED',
    message: `Slot \`${slotId}\` no longer has the unit this call was for.`,
  };
}

function writesOf(plan: CascadePlan, { slot, applied }: SlotResult): UnitWrites {
  const keys = (Object.keys(READ_BACK_FIELD) as (keyof CascadePlan)[]).filter(
    (key) => plan[key] !== undefined,
  );
  const named = (test: (ok: boolean | undefined) => boolean): ReadBackField[] =>
    keys.filter((key) => test(applied[key]?.ok)).map((key) => READ_BACK_FIELD[key]);
  return {
    slot,
    written: named((ok) => ok === true),
    failed: named((ok) => ok === false),
    notWritten: named((ok) => ok === undefined),
  };
}
