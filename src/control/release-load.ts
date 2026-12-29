// "Release load" from a dashboard screen (VW-848): one tap drops the load on every unit.
//
// It is not a way to stop a unit. A tap crosses the network, this process and Bluetooth,
// and any of them can fail; the unit's own controls are the stop.
//
// No lease, no loan and no snapshot: a release must work while another client holds the
// device, during a handover and while a screen has it on loan.

import { randomUUID } from 'node:crypto';

import { DASHBOARD_CONTROL_LEVELS, type Config, type DashboardControlLevel } from '../config.js';
import { log } from '../logger.js';
import { unloadBar, type SideVerdictName } from '../tools/bar-unload.js';
import { readSlotLoadState } from '../state/load-state.js';
import type { ServerState } from '../state/server-state.js';
import type { NextExercise } from './next-exercise.js';
import type { OfferedLoad } from './offered-load.js';
import { CommandRunner, type ControlCommand } from './run-command.js';

export interface ReleaseLoadReport {
  /** Every side reads `confirmed`, and there was at least one side. */
  ok: boolean;
  /** One entry per unit, any not `confirmed` first. */
  sides: { slot: string; verdict: SideVerdictName }[];
}

/** What a dashboard screen may do to the units, fixed at startup. */
export interface DashboardControl {
  readonly level: DashboardControlLevel;
  /** New on every server start, so a screen drawn before a restart can be told (VW-1143). */
  readonly bootId: string;
  /** Never goes through `commands`: it needs no loan, no fresh screen and no record first. */
  releaseLoad(): Promise<ReleaseLoadReport>;
  readonly commands: CommandRunner;
  /** What a "Next exercise" tap would move to (VW-1162), or null when it would be refused. */
  nextExercise(): Promise<NextExercise | null>;
  /** The load a tap could apply (VW-1143), or null below level `load`. */
  offeredLoad(): Promise<OfferedLoad | null>;
}

export function createDashboardControl(
  config: Pick<Config, 'dashboardControl'>,
  state: ServerState,
  commands: readonly ControlCommand[] = [],
  nextExercise: DashboardControl['nextExercise'] = () => Promise.resolve(null),
  readOffer: (bootId: string) => Promise<OfferedLoad | null> = () => Promise.resolve(null),
): DashboardControl {
  const bootId = randomUUID();
  const isLoadOn = controlIncludes(config.dashboardControl, 'load');
  return Object.freeze({
    level: config.dashboardControl,
    bootId,
    releaseLoad: () => releaseLoad(state),
    commands: new CommandRunner(state, bootId, commands),
    nextExercise,
    offeredLoad: () => (isLoadOn ? readOffer(bootId) : Promise.resolve(null)),
  });
}

/** Whether `level` switches on what `needed` names. Each level includes the ones before it. */
export function controlIncludes(
  level: DashboardControlLevel,
  needed: Exclude<DashboardControlLevel, 'off'>,
): boolean {
  return DASHBOARD_CONTROL_LEVELS.indexOf(level) >= DASHBOARD_CONTROL_LEVELS.indexOf(needed);
}

/**
 * Release every unit. All the writes go out before this function first yields. The command
 * gate counts it, so no loan starts in the middle, and never holds it back.
 */
export async function releaseLoad(state: ServerState): Promise<ReleaseLoadReport> {
  const { sides } = await state.lease.commands.run(() => unloadBar(state, slotsToRelease(state)));
  for (const { slot, verdict, note } of sides) {
    if (verdict !== 'confirmed') log.warn(`release load: ${slot} is ${verdict}. ${note ?? ''}`);
  }
  return {
    ok: sides.length > 0 && sides.every(({ verdict }) => verdict === 'confirmed'),
    sides: sides.map(({ slot, verdict }) => ({ slot, verdict })),
  };
}

/**
 * Every connected unit, whatever its load reads, and an offline one that may still be
 * loaded. A slot no unit has used is left out: it would read `offline` and raise a false alarm.
 */
function slotsToRelease(state: ServerState): string[] {
  return [...state.slots.values()]
    .filter((slot) => slot.client.isConnected || readSlotLoadState(slot) !== 'unloaded')
    .map((slot) => slot.slotId);
}
