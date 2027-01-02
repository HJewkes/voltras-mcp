// What a lifter with no planned weight does on the load card (VW-1298): says how the two units are
// joined for the lift in hand, and sets a first weight on them.
//
// The answer changes no unit. The weight goes through the same checks and the same read-back as an
// offered load (`setLoad`), and the limits it may not pass are worked out again on every tap.

import { z } from 'zod';

import { UNIT_LADDER } from '../analytics/bar-target.js';
import { log } from '../logger.js';
import { saveUnitsJoined, type UnitsJoined } from '../plan/units-joined.js';
import type { ServerState } from '../state/server-state.js';
import { checkMove, setLoad, type LoadResult } from './apply-load.js';
import { liftKey, workOutOffer } from './offered-load.js';
import { readOfferFacts } from './read-offer.js';
import { controlCommand, type CommandResult, type ControlCommand } from './run-command.js';
import { checkThen, Refusal } from './workout-sessions.js';

interface JoinedAnswer {
  exerciseId: string;
  joined: UnitsJoined;
}

export function unitsJoinedCommand(): ControlCommand {
  return controlCommand({
    name: 'control.set_units_joined',
    path: '/api/control/set-units-joined',
    level: 'load',
    input: { exerciseId: z.string().min(1), joined: z.enum(['one_bar', 'each_side']) },
    run: (answer, { state }) =>
      checkThen(checkAnswer(state, answer), () => keepAnswer(state, answer)),
  });
}

export function firstLoadCommand(): ControlCommand {
  return controlCommand({
    name: 'control.set_first_load',
    path: '/api/control/set-first-load',
    level: 'load',
    input: { firstId: z.string().min(1), perUnitLbs: z.number() },
    run: ({ firstId, perUnitLbs }, units) =>
      checkThen(planFirst(units.state, firstId, perUnitLbs), async ({ lift, ...plan }) => {
        const result = await setLoad(units, plan);
        if (result.outcome === 'ok') units.state.firstLoadOn = lift;
        return result;
      }),
  });
}

/** Only while the card asks. A lift whose units are known is changed from the lift itself. */
async function checkAnswer(state: ServerState, { exerciseId }: JoinedAnswer): Promise<void> {
  const offer = workOutOffer(await readOfferFacts(state));
  if (offer.kind !== 'none' || offer.ask?.exerciseId !== exerciseId) {
    throw new Refusal('question_changed', 'That was answered already. Read the snapshot again.');
  }
  // A set keeps how its units were joined when it closes.
  if ([...state.slots.values()].some(({ live }) => live.set !== undefined)) {
    throw new Refusal('set_open', 'Finish the set first.');
  }
}

async function keepAnswer(
  { store, lease }: ServerState,
  { exerciseId, joined }: JoinedAnswer,
): Promise<CommandResult> {
  const message = 'The answer could not be saved. Try again.';
  if (lease.isLoanOver()) return { outcome: 'failed', error: 'answer_not_saved', message };
  try {
    await saveUnitsJoined(store, exerciseId, joined);
  } catch (err) {
    log.warn('control: how the units are joined could not be stored', err);
    return { outcome: 'failed', error: 'answer_not_saved', message };
  }
  return { outcome: 'ok', result: { exerciseId, joined } };
}

async function planFirst(
  state: ServerState,
  firstId: string,
  perUnitLbs: number,
): Promise<LoadResult & { lift: string }> {
  const facts = await readOfferFacts(state);
  const offer = workOutOffer(facts);
  if (offer.kind === 'offer' || offer.first?.id !== firstId) {
    throw new Refusal('offer_changed', 'The planned load changed. Read the snapshot again.');
  }
  if (!Number.isInteger(perUnitLbs / UNIT_LADDER.stepLbs)) {
    throw new Refusal('out_of_range', 'A unit cannot be set to that.');
  }
  checkMove(state, { perUnitLbs, isRaise: true, ceilingLbs: UNIT_LADDER.maxLbs });
  if (perUnitLbs > offer.first.maxLbs) {
    throw new Refusal('over_return_load', 'That is too heavy after your break.');
  }
  return { perUnitLbs, slots: offer.first.slots, lift: liftKey(facts) };
}
