// "Apply planned load" and the -5 / +5 steps from a dashboard screen (VW-1143).
//
// They set a number on each unit and never switch the load on. Everything runs on the runner's
// loan, through `bilateral.cascade`, the one load handler that reads back what each unit reports.
//
// Every number here is one unit's setting. The screen's own number is compared and never used.
// `ok` means every unit reported the setting and still reads `unloaded`. Any other ending is not
// confirmed: there is no retry and no undo, because both would be another write nobody checked.

import { TrainingMode } from '@voltras/node-sdk';
import { z } from 'zod';

import { UNIT_LADDER } from '../analytics/bar-target.js';
import { log } from '../logger.js';
import { loadCeilingLbs } from '../state/load-ceiling.js';
import { isLoanRevoked } from '../state/loan-scope.js';
import { mayAnyUnitBeLoaded, type ServerState, type SlotState } from '../state/server-state.js';
import type { StoppedCascade, UnitWrites } from '../tools/cascade-stop.js';
import { noOffer, workOutOffer, type LoadOffer } from './offered-load.js';
import { readOfferFacts, readTargetUnits } from './read-offer.js';
import { controlCommand, type CommandResult, type ControlCommand } from './run-command.js';
import { checkThen, Refusal, type WorkoutDeps } from './workout-sessions.js';

/** How far over the offered load a tap may go, on one unit. */
const TAP_CEILING_LBS = 10;

/** The `result`, on `ok` and on `failed`. Only `ok` says that a unit holds the number. */
export interface LoadResult {
  perUnitLbs: number;
  slots: string[];
  /** What each unit got, when the writes were stopped partway. Written is not confirmed. */
  units?: UnitWrites[];
  /**
   * On `failed`: when it was over, by this server's clock, so a load confirmed later is news. Left
   * out when a write may still be on its way.
   */
  endedAt?: number;
}

export function applyLoadCommand(deps: WorkoutDeps): ControlCommand {
  return controlCommand({
    name: 'control.apply_offered_load',
    path: '/api/control/apply-offered-load',
    level: 'load',
    input: { offerId: z.string().min(1), shownLbs: z.number() },
    run: ({ offerId, shownLbs }) =>
      checkThen(planApply(deps.state, offerId, shownLbs), (plan) => setLoad(deps, plan)),
  });
}

export function stepLoadCommand(deps: WorkoutDeps): ControlCommand {
  return controlCommand({
    name: 'control.step_load',
    path: '/api/control/step-load',
    level: 'load',
    input: { deltaLbs: z.union([z.literal(5), z.literal(-5)]), shownLbs: z.number() },
    run: ({ deltaLbs, shownLbs }) =>
      checkThen(planStep(deps.state, deltaLbs, shownLbs), (plan) => setLoad(deps, plan)),
  });
}

/** Work the offer out again. One made from anything that has changed since has another id. */
async function planApply(
  state: ServerState,
  offerId: string,
  shownLbs: number,
): Promise<LoadResult> {
  const { id, perUnitLbs, slots } = await currentOffer(state);
  if (id !== offerId || perUnitLbs !== shownLbs) {
    throw new Refusal('offer_changed', 'The planned load changed. Read the snapshot again.');
  }
  return { perUnitLbs, slots };
}

async function planStep(
  state: ServerState,
  deltaLbs: number,
  shownLbs: number,
): Promise<LoadResult> {
  const isRaise = deltaLbs > 0;
  // Going lighter needs no offer, so a plan nobody can read never keeps a load up.
  const { slots, ceilingLbs } = isRaise ? await raiseTo(state) : await lowerOn(state);
  const currentLbs = reportedWeight(state, slots);
  if (currentLbs !== shownLbs) {
    throw new Refusal('load_changed', 'The load changed. Read the snapshot again.');
  }
  const perUnitLbs = currentLbs + deltaLbs;
  checkMove(state, { perUnitLbs, isRaise, ceilingLbs });
  return { perUnitLbs, slots };
}

/** The rules on every new number that is not the offer itself, tapped or spoken. */
export function checkMove(
  state: ServerState,
  { perUnitLbs, isRaise, ceilingLbs }: { perUnitLbs: number; isRaise: boolean; ceilingLbs: number },
): void {
  if (perUnitLbs < UNIT_LADDER.minLbs || perUnitLbs > UNIT_LADDER.maxLbs) {
    throw new Refusal('out_of_range', 'A unit cannot be set to that.');
  }
  if (perUnitLbs > ceilingLbs) {
    throw new Refusal('over_tap_ceiling', 'That is too far over the planned load. Ask the coach.');
  }
  const limitLbs = loadCeilingLbs({ lifterLimitLbs: state.config.loadLimitLbs });
  if (isRaise && limitLbs !== undefined && perUnitLbs > limitLbs) {
    throw new Refusal('over_load_limit', 'That is over your load limit.');
  }
}

interface StepBounds {
  slots: string[];
  ceilingLbs: number;
}

/** From the offer as it is now, not from the last number applied, so steps cannot add up. */
export async function raiseTo(state: ServerState): Promise<StepBounds> {
  const { slots, perUnitLbs } = await currentOffer(state);
  return { slots, ceilingLbs: perUnitLbs + TAP_CEILING_LBS };
}

async function lowerOn(state: ServerState): Promise<StepBounds> {
  const target = await readTargetUnits(state);
  if ('reason' in target) throw new Refusal(target.reason, noOffer(target.reason).message);
  return { slots: target.slots, ceilingLbs: UNIT_LADDER.maxLbs };
}

async function currentOffer(state: ServerState): Promise<LoadOffer> {
  const offer = workOutOffer(await readOfferFacts(state));
  if (offer.kind === 'none') throw new Refusal(offer.reason, offer.message);
  return offer;
}

/** The one weight every unit has reported on this connection. */
export function reportedWeight(state: ServerState, slotIds: readonly string[]): number {
  const [weight, ...others] = new Set(
    slotsOf(state, slotIds).map(({ client }) => client.confirmedSettings.weight),
  );
  if (others.length > 0) {
    throw new Refusal(
      'loads_differ',
      'The units are set to different loads. Apply the planned load, or ask the coach.',
    );
  }
  if (weight === undefined) throw notReported();
  return weight;
}

/** The check runs in the same step as the handler call, so nothing can change in between. */
export async function setLoad(
  { state, handlers }: WorkoutDeps,
  plan: LoadResult,
): Promise<CommandResult> {
  const { perUnitLbs, slots } = plan;
  const refusal = whyNotReady(state, slots);
  if (refusal !== null) {
    return { outcome: 'refused', error: refusal.code, message: refusal.message };
  }
  const answer = await handlers['bilateral.cascade']({
    slots,
    mode: 'WeightTraining',
    weightLbs: perUnitLbs,
    chainsLbs: 0,
    eccentricOverloadLbs: 0,
  });
  if (answer.outcome !== 'ok') {
    // The tool's message goes to the log only: a result makes no claim about any one side.
    log.warn(`control: the load is not confirmed: ${answer.error}. ${answer.message}`);
    const result = answer.outcome === 'failed' ? answer.result : undefined;
    const { stopped, results } = (result ?? {}) as { stopped?: StoppedCascade; results?: unknown };
    const known = stopped ? { ...plan, units: stopped.units } : plan;
    // Only a cascade that reports on its units has waited for every write.
    return notConfirmed(answer.error, known, results !== undefined);
  }
  const problem = whyNotReady(state, slots);
  const isHeld = slotsOf(state, slots).every(
    ({ client }) => client.confirmedSettings.weight === perUnitLbs,
  );
  if (problem !== null) return notConfirmed(problem.code, plan);
  return isHeld ? { outcome: 'ok', result: plan } : notConfirmed('load_changed', plan);
}

function notConfirmed(error: string, plan: LoadResult, isOver = true): CommandResult {
  const message = "Not confirmed. Do not lift. Check the unit's screen.";
  const result = isOver && !isLoanRevoked() ? { ...plan, endedAt: Date.now() } : plan;
  return { outcome: 'failed', error, message, result };
}

/** Why no load may be set now, or null. Anything a unit has not reported counts against it. */
function whyNotReady(state: ServerState, slotIds: readonly string[]): Refusal | null {
  if ([...state.slots.values()].some(({ live }) => live.set !== undefined)) {
    return new Refusal('set_open', 'Finish the set first.');
  }
  // Every unit, so a side of the bar that nobody named counts. A load set now would land after it.
  if ([...state.slots.values()].some(({ unloadHold }) => unloadHold !== undefined)) {
    return new Refusal('release_pending', 'A unit is still releasing its load.');
  }
  // Every unit, not only these: `unknown` counts as loaded, and so does a release still pending.
  if (mayAnyUnitBeLoaded(state)) return new Refusal('may_be_loaded', 'A cable may be loaded.');
  const slots = slotsOf(state, slotIds);
  if (slots.length !== slotIds.length) return notConnected();
  const problems = slots.map(unitProblem);
  return problems.find((problem) => problem !== null) ?? null;
}

/** The read-back cannot catch a setting nobody asked for, so each one is a known zero first. */
function unitProblem({ client, modeRevertGuard }: SlotState): Refusal | null {
  if (!client.isConnected) return notConnected();
  // Reported on this connection only. The last-known settings outlive a dropped link.
  const { mode, chains, inverseChains, eccentric } = client.confirmedSettings;
  if (mode === undefined) return notReported();
  // Setting the mode here would also clear a standing warning that the unit left another one.
  if (mode !== TrainingMode.WeightTraining || modeRevertGuard.peekAbort() !== null) {
    return new Refusal('other_mode', 'A unit is not in Weight Training. Ask the coach.');
  }
  const extras = [chains, inverseChains, eccentric];
  if (extras.includes(undefined)) return notReported();
  if (extras.some((lbs) => lbs !== 0)) {
    return new Refusal('extra_load', 'A unit has chains or eccentric set. Ask the coach.');
  }
  return null;
}

function notConnected(): Refusal {
  return new Refusal('unit_missing', 'A unit this exercise uses is not connected.');
}

export function notReported(): Refusal {
  return new Refusal('settings_unknown', 'A unit has not reported its settings. Ask the coach.');
}

export function slotsOf(state: ServerState, slotIds: readonly string[]): SlotState[] {
  return [...state.slots.values()].filter(({ slotId }) => slotIds.includes(slotId));
}
