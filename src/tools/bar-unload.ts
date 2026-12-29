// Unloading a bar shared by two units: one verdict per side (VW-1005).
//
// `bilateral.unload` and `device.unload` on one slot of a live pair both end
// here. Every side's unload write is issued before the first await, so the
// two cables release together, and each side is read back on its own: one
// side failing, rejecting or being offline never hides or delays the other.
// A side that is not confirmed released leads the list, and the result
// carries a warning to read to the lifter at once.

import { z } from 'zod';

import { mapSdkError, UserFacingError } from '../errors.js';
import {
  GUIDED_LOAD_ACTIVE_PHASES,
  settleSideUnload,
  type SideUnload,
} from '../state/device-exit.js';
import {
  flowMayRun,
  loadUnknownNote,
  readSlotLoadState,
  type LoadState,
} from '../state/load-state.js';
import { getSlot, type ServerState } from '../state/server-state.js';
import { RELEASE_PENDING_NOTE, isReleaseHeld } from '../state/unload-hold.js';
import { mayEngageText } from './pair-call-off.js';

export const BilateralUnloadInput = z
  .object({
    slots: z.array(z.string().min(1)).min(1).optional(),
  })
  .strict();

export const BILATERAL_UNLOAD_DESCRIPTION =
  'Unload the units on one bar together: every write goes out at once, before any read-back, and ' +
  'a failed or offline side never holds up the other. Omit `slots` for every bound slot. `sides` ' +
  'gives one `verdict` per slot, any not `confirmed` first; then read `warning` to the lifter at once. ' +
  'Not lease-gated.';

export type SideVerdictName = 'confirmed' | 'unconfirmed' | 'failed' | 'offline';

export interface SideVerdict {
  slot: string;
  verdict: SideVerdictName;
  observed_load_state: LoadState;
  note?: string;
}

const SIDE_NOTES: Record<Exclude<SideVerdictName, 'confirmed'>, string> = {
  unconfirmed:
    'The unload was sent but the device did not report the release. Treat this side as loaded.',
  failed: 'The unload could not be sent. Treat this side as loaded.',
  offline: 'The unit is not connected, so no unload was sent. Treat this side as loaded.',
};

/** Unload every named slot together and report each side. */
export async function unloadBar(
  state: ServerState,
  slotIds: readonly string[],
): Promise<BarUnloadReport> {
  const sides = await Promise.all(slotIds.map((slotId) => settleSideUnload(state, slotId)));
  return reportBar(state, sides);
}

/** The slots `bilateral.unload` acts on: the named ones, or every bound slot. */
export function resolveBarSlots(state: ServerState, slots: string[] | undefined): string[] {
  if (slots === undefined) return [...state.slots.keys()];
  const unknown = slots.filter((slotId) => !state.slots.has(slotId));
  if (unknown.length > 0) {
    const err = new UserFacingError(
      `Unknown slot(s): ${unknown.join(', ')}.`,
    ) as UserFacingError & {
      code: string;
    };
    err.code = 'INVALID_INPUT';
    throw err;
  }
  return [...new Set(slots)];
}

export interface BarUnloadReport {
  ok: boolean;
  warning?: string;
  sides: SideVerdict[];
}

/** Per-side verdicts, any side not confirmed first, with the lifter warning ahead of them. */
export function reportBar(state: ServerState, sides: readonly SideUnload[]): BarUnloadReport {
  const verdicts = sides.map((side) => sideVerdict(state, side));
  const open = verdicts.filter((side) => side.verdict !== 'confirmed');
  const confirmed = verdicts.filter((side) => side.verdict === 'confirmed');
  if (open.length === 0) return { ok: true, sides: confirmed };
  return { ok: false, warning: lifterWarning(state, open), sides: [...open, ...confirmed] };
}

function sideVerdict(state: ServerState, side: SideUnload): SideVerdict {
  const slot = getSlot(state, side.slotId);
  const flowStillRunning = GUIDED_LOAD_ACTIVE_PHASES.has(slot.client.guidedLoadState.phase);
  const verdict: SideVerdictName =
    side.outcome === 'confirmed' && flowStillRunning ? 'unconfirmed' : side.outcome;
  const base = { slot: side.slotId, verdict, observed_load_state: readSlotLoadState(slot) };
  if (verdict === 'confirmed') return base;
  const reason = verdict === 'failed' ? ` ${mapSdkError(side.error).message}` : '';
  if (isReleaseHeld(slot))
    return { ...base, note: `Treat this side as loaded. ${RELEASE_PENDING_NOTE}` };
  if (!flowMayRun(slot)) return { ...base, note: SIDE_NOTES[verdict] + reason };
  // `unconfirmed` here can follow a release the device did report, so its usual note may be false.
  const lead = verdict === 'unconfirmed' ? 'Treat this side as loaded.' : SIDE_NOTES[verdict];
  return { ...base, note: `${lead}${reason} ${loadUnknownNote(slot)}` };
}

function lifterWarning(state: ServerState, open: readonly SideVerdict[]): string {
  const engaging = open.filter((side) => flowMayRun(getSlot(state, side.slot)));
  const mayEngage =
    engaging.length === 0 ? '' : `${mayEngageText(engaging.map((side) => side.slot).join(', '))} `;
  const held = open.some((side) => isReleaseHeld(getSlot(state, side.slot)));
  const names = open.map((side) => `${side.slot} (${side.verdict})`).join(', ');
  return (
    `Not confirmed released: ${names}. Tell the lifter now that this side may still be loaded: ` +
    `keep hold of the bar and rack it. ${mayEngage}Then call bilateral.unload again and check ` +
    `each cable by eye.${held ? ` ${RELEASE_PENDING_NOTE}` : ''}`
  );
}
