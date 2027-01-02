import { createStore } from 'zustand/vanilla';

import { hasOpenSet } from '../../dashboard/spa/adapter';
import { newActionId } from '../../dashboard/spa/api-client';
import { refreshSnapshot } from '../../dashboard/spa/refresh-snapshot';
import { dashboardStore } from '../../dashboard/spa/store';
import { isLocked, lockStore } from './control-lock';
import {
  hearUnits,
  joinDoubt,
  unitsOfTap,
  withoutSlots,
  type DoubtedUnit,
  type LoadDoubt,
} from './load-doubt';
import { liftOf, type LoadTarget } from './load-view';
import {
  askForResult,
  READ_TIMEOUT_MS,
  sendCommand,
  within,
  type CommandAnswer,
} from './send-command';
import { needsHold } from './use-hold';
import { QUESTION_GUARD_MS } from './workout-taps';

/** An answer that leaves nothing in doubt goes away on its own. */
export const ANSWER_SHOWN_MS = 8000;
const PENDING_KEY = 'vmcp-load-pending';

export type LoadAnswer =
  | { outcome: 'ok'; target: LoadTarget }
  | { outcome: 'refused'; error: string; target: LoadTarget };

interface LoadTaps {
  isHolding: boolean;
  /** Asked on a phone only. An iPad on its stand sends on the first tap. */
  question: LoadTarget | null;
  askedAtMs: number;
  sending: LoadTarget | null;
  /** The id of the newest tap. An older one's answer changes nothing, however late it comes. */
  latestId: string | null;
  answer: LoadAnswer | null;
  /**
   * The load nobody could confirm. The units in `slots` may hold it, the old one, or one of each,
   * so only an answer about those units ends it: never time, a reload, a set, or another lift
   * (VW-1143). A load that the server set and read back since is such an answer.
   */
  unconfirmed: LoadDoubt | null;
  /** The first weight the lifter is picking for a lift. No unit has it until Apply. */
  draft: { lift: string; lbs: number } | null;
}

export const loadStore = createStore<LoadTaps>()(() => ({
  isHolding: false,
  question: null,
  askedAtMs: 0,
  sending: null,
  latestId: null,
  answer: null,
  unconfirmed: null,
  draft: null,
}));

/** A button on the card, with the load it showed. */
export function tapLoad(target: LoadTarget): void {
  if (loadStore.getState().sending !== null || isLocked(lockStore.getState())) return;
  if (target.lift !== liftOnScreen()) return;
  if (needsHold()) {
    loadStore.setState({ question: target, askedAtMs: Date.now(), answer: null });
  } else void setLoad(target);
}

const liftOnScreen = (): string => liftOf(dashboardStore.getState().snapshot);

export function cancelLoad(): void {
  loadStore.setState({ question: null });
}

export async function confirmLoad(): Promise<void> {
  const { question, askedAtMs, sending } = loadStore.getState();
  if (question === null || sending !== null || isLocked(lockStore.getState())) return;
  if (Date.now() - askedAtMs < QUESTION_GUARD_MS) return;
  await setLoad(question);
}

async function setLoad(target: LoadTarget): Promise<void> {
  const actionId = newActionId();
  const doubt = loadStore.getState().unconfirmed;
  loadStore.setState({
    question: null,
    sending: target,
    latestId: actionId,
    answer: null,
  });
  const units = unitsOfTap(target, dashboardStore.getState().snapshot?.devices ?? []);
  remember({ actionId, target, units, doubt });
  const answer = await sendLoad(target, actionId);
  await settle({ actionId, target, units, doubt }, answer);
}

function sendLoad(target: LoadTarget, actionId: string): Promise<CommandAnswer> {
  switch (target.kind) {
    case 'apply': {
      const { offerId, toLbs: shownLbs } = target;
      return sendCommand('apply-offered-load', { offerId, shownLbs }, actionId);
    }
    case 'step': {
      const { deltaLbs, shownLbs } = target;
      return sendCommand('step-load', { deltaLbs, shownLbs }, actionId);
    }
    case 'first': {
      const { firstId, toLbs: perUnitLbs } = target;
      return sendCommand('set-first-load', { firstId, perUnitLbs }, actionId);
    }
  }
}

async function settle(
  { actionId, target, units, doubt }: Pending,
  answer: CommandAnswer,
): Promise<void> {
  await within(READ_TIMEOUT_MS, refreshSnapshot);
  // After the last wait: a page that was loaded again takes a new tap during any of them.
  if (loadStore.getState().latestId !== actionId) return;
  if (answer.outcome !== 'ok' && answer.outcome !== 'refused') {
    const unconfirmed = joinDoubt(target, units, doubt, endOf(answer));
    loadStore.setState({ sending: null, answer: null, unconfirmed });
    hearSnapshot();
    return;
  }
  // A refusal wrote nothing, which says nothing about an earlier doubt. `load_changed` does: every
  // unit it asked has reported one and the same load since.
  const hasHeard = answer.outcome === 'ok' || answer.error === 'load_changed';
  const left = hasHeard ? withoutSlots(doubt, target.slots) : doubt;
  // The doubt that is left is about an older load, so asking about this tap would not settle it.
  remember(left === null ? null : { actionId: null, target: left, units: [], doubt: left });
  const shown: LoadAnswer =
    answer.outcome === 'ok'
      ? { outcome: 'ok', target }
      : { outcome: 'refused', error: answer.error, target };
  showBriefly(shown, left);
  hearSnapshot();
}

function hearSnapshot(): void {
  const { unconfirmed, sending } = loadStore.getState();
  const devices = dashboardStore.getState().snapshot?.devices;
  if (unconfirmed === null || devices === undefined) return;
  const left = hearUnits(unconfirmed, devices);
  loadStore.setState({ unconfirmed: left });
  // What is kept for a reload is about the tap that is out, if there is one.
  if (left === null && sending === null) remember(null);
}

/** When the server was done with a failed tap. It leaves it out if a write may still land. */
function endOf(answer: CommandAnswer): number | undefined {
  if (answer.outcome !== 'failed') return undefined;
  const { endedAt } = (answer.result ?? {}) as { endedAt?: unknown };
  return typeof endedAt === 'number' ? endedAt : undefined;
}

function showBriefly(answer: LoadAnswer, unconfirmed: LoadDoubt | null): void {
  const isOnItsLift = answer.target.lift === liftOnScreen();
  loadStore.setState({ sending: null, answer: isOnItsLift ? answer : null, unconfirmed });
  setTimeout(() => {
    if (loadStore.getState().answer === answer) loadStore.setState({ answer: null });
  }, ANSWER_SHOWN_MS);
}

interface Pending {
  /** Null when only the doubt is left, with no tap to ask about. */
  actionId: string | null;
  target: LoadTarget;
  units: DoubtedUnit[];
  /** The load that was already not confirmed when this one was sent. */
  doubt: LoadDoubt | null;
}

/** Kept in the tab, so that a page the phone threw away can still ask what became of its tap. */
function remember(pending: Pending | null): void {
  try {
    if (pending === null) sessionStorage.removeItem(PENDING_KEY);
    else sessionStorage.setItem(PENDING_KEY, JSON.stringify(pending));
  } catch {
    // No storage: a reload then forgets the tap, and the units' own screens decide.
  }
}

function recall(): Pending | null {
  try {
    return JSON.parse(sessionStorage.getItem(PENDING_KEY) ?? 'null') as Pending | null;
  } catch {
    return null;
  }
}

/** After a reload: ask about the last load that was not confirmed. It is never sent again. */
export async function resumeLoad(): Promise<void> {
  const pending = recall();
  if (pending === null || loadStore.getState().sending !== null) return;
  // Not confirmed from the start: until there is an answer, that is all this page knows.
  const unconfirmed = joinDoubt(pending.target, pending.units, pending.doubt);
  loadStore.setState({ unconfirmed, latestId: pending.actionId });
  if (pending.actionId === null) return;
  await settle(pending, await askForResult(pending.actionId));
}

lockStore.subscribe(({ isUnlocked }) => {
  if (!isUnlocked) cancelLoad();
});
dashboardStore.subscribe(({ snapshot }, { snapshot: before }) => {
  if (snapshot !== before) hearSnapshot();
  const { question, answer } = loadStore.getState();
  if (snapshot === null || (question === null && answer === null)) return;
  if (hasOpenSet(snapshot)) return loadStore.setState({ question: null, answer: null });
  // A question about the last lift must not be answered on this one, nor its answer read here.
  const lift = liftOf(snapshot);
  if (question !== null && question.lift !== lift) cancelLoad();
  if (answer !== null && answer.target.lift !== lift) loadStore.setState({ answer: null });
});
