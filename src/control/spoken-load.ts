// A weight change said out loud (VW-1263). It passes the checks a tap passes and is written the
// same way, so the rules are in `apply-load.ts`. Here is only how the words are read.
//
// On a shared bar a spoken number is the total of both cables, as on every screen, and the units
// change together. On any other lift it is one unit's setting.

import { UNIT_LADDER } from '../analytics/bar-target.js';
import type { ServerState } from '../state/server-state.js';
import { DEFAULT_STEP_LBS } from '../voice/weight-command.js';
import {
  checkMove,
  notReported,
  raiseTo,
  reportedWeight,
  setLoad,
  slotsOf,
  type LoadResult,
} from './apply-load.js';
import { noOffer, targetUnits } from './offered-load.js';
import { readLiftFacts } from './read-offer.js';
import { runLent, type CommandResult } from './run-command.js';
import { checkThen, Refusal, type WorkoutDeps } from './workout-sessions.js';

type Side = 'left' | 'right';

/** The setting some units had for a lift, so that "cancel" can go back to it. */
export interface HeldLoad {
  exerciseId: string | undefined;
  perUnitLbs: number;
  slots: string[];
}

export type SpokenAsk = { side?: Side | undefined } & (
  | { kind: 'to'; lbs: number }
  | { kind: 'by'; deltaLbs: number }
  /** "Heavier" or "lighter" with no number: what one tap on the buttons does. */
  | { kind: 'step'; sign: 1 | -1 }
  | { kind: 'back'; held: HeldLoad }
);

/** The `result` of a spoken change, on `ok` and on `failed`. */
export interface SpokenLoad extends LoadResult {
  isBar: boolean;
  /** Null when the units did not all hold the same load. */
  before: HeldLoad | null;
}

export function changeLoadBySpeech(deps: WorkoutDeps, ask: SpokenAsk): Promise<CommandResult> {
  return runLent(deps.state, 'a spoken weight change', () =>
    checkThen(planSpoken(deps.state, ask), (plan) => setLoad(deps, plan)),
  );
}

interface SpokenLift {
  exerciseId: string | undefined;
  slots: string[];
  isBar: boolean;
  ceilingFor(isRaise: boolean): Promise<number>;
}

/**
 * When speech may change a load at all: the buttons' rule, and the one place that says so. It
 * takes an open workout whose exercise has a setup card, and a raise also takes a planned weight.
 */
async function readSpokenLift(state: ServerState): Promise<SpokenLift> {
  const facts = await readLiftFacts(state);
  const target = targetUnits(facts);
  if ('reason' in target) throw new Refusal(target.reason, noOffer(target.reason).message);
  const { slots } = target;
  return {
    exerciseId: facts.units.find(({ slotId }) => slots.includes(slotId))?.exerciseId,
    slots,
    isBar: facts.lift === 'shared_bar',
    ceilingFor: async (isRaise) =>
      isRaise ? (await raiseTo(state)).ceilingLbs : UNIT_LADDER.maxLbs,
  };
}

async function planSpoken(state: ServerState, ask: SpokenAsk): Promise<SpokenLoad> {
  const lift = await readSpokenLift(state);
  const slots = slotsFor(lift, ask);
  const perUnitLbs = settingFor(state, lift, slots, ask);
  const isRaise = isAnyRaised(state, slots, perUnitLbs);
  const ceilingLbs = await lift.ceilingFor(isRaise);
  // The ceiling took a wait. A unit's own controls may have moved the load meanwhile.
  const isSame = settingFor(state, lift, slots, ask) === perUnitLbs;
  if (!isSame || isAnyRaised(state, slots, perUnitLbs) !== isRaise) {
    throw new Refusal('load_changed', 'The load just changed. Say it again.');
  }
  checkMove(state, { perUnitLbs, isRaise, ceilingLbs });
  const { isBar, exerciseId } = lift;
  const [before, ...others] = new Set(weightsOf(state, slots));
  const held = others.length > 0 ? null : { exerciseId, perUnitLbs: before, slots };
  return { perUnitLbs, slots, isBar, before: held };
}

/** Both units of a bar, always. With a handle on each, a side may be named. */
function slotsFor({ slots, isBar, exerciseId }: SpokenLift, ask: SpokenAsk): string[] {
  const { side } = ask;
  if (side !== undefined && isBar) {
    const message = 'Both sides of the bar change together. Leave out left or right.';
    throw new Refusal('side_on_a_bar', message);
  }
  if (side !== undefined && !slots.includes(side)) {
    throw new Refusal('side_not_used', `This exercise does not use the ${side} unit.`);
  }
  const named = side === undefined ? slots : [side];
  if (ask.kind !== 'back') return named;
  const { held } = ask;
  const again = held.slots.filter((slot) => named.includes(slot));
  const isWhole = !isBar || again.length === slots.length;
  if (held.exerciseId === exerciseId && again.length > 0 && isWhole) return again;
  throw new Refusal('nothing_to_undo', 'There is no earlier load to go back to.');
}

/** What each unit would be set to. */
function settingFor(
  state: ServerState,
  { isBar }: SpokenLift,
  slots: readonly string[],
  ask: SpokenAsk,
): number {
  switch (ask.kind) {
    case 'to':
      return isBar ? halfOfTotal(ask.lbs) : ask.lbs;
    case 'by':
      return reportedWeight(state, slots) + (isBar ? halfOfStep(ask.deltaLbs) : ask.deltaLbs);
    case 'step':
      return reportedWeight(state, slots) + ask.sign * DEFAULT_STEP_LBS;
    case 'back':
      return ask.held.perUnitLbs;
  }
}

function halfOfTotal(lbs: number): number {
  const half = lbs / 2;
  // Out of range first, so that no number is suggested that a unit cannot take.
  if (Number.isInteger(half) || half < UNIT_LADDER.minLbs || half > UNIT_LADDER.maxLbs) return half;
  throw uneven(lbs, `${String(lbs - 1)} or ${String(lbs + 1)}`);
}

function halfOfStep(deltaLbs: number): number {
  if (deltaLbs % 2 === 0) return deltaLbs / 2;
  const lbs = Math.abs(deltaLbs);
  const word = deltaLbs > 0 ? 'add' : 'drop';
  const more = `${word} ${String(lbs + 1)}`;
  throw uneven(lbs, lbs === 1 ? more : `${word} ${String(lbs - 1)} or ${more}`);
}

function uneven(lbs: number, instead: string): Refusal {
  return new Refusal('uneven', `${String(lbs)} does not split evenly. Say ${instead}.`);
}

function isAnyRaised(state: ServerState, slots: readonly string[], perUnitLbs: number): boolean {
  return weightsOf(state, slots).some((lbs) => perUnitLbs > lbs);
}

/** What each unit has reported on this connection. */
function weightsOf(state: ServerState, slots: readonly string[]): number[] {
  return slotsOf(state, slots).map(({ client }) => {
    const { weight } = client.confirmedSettings;
    if (weight === undefined) throw notReported();
    return weight;
  });
}
