import { createStore } from 'zustand/vanilla';

import { hasOpenSet } from '../adapter';
import { newActionId } from '../api-client';
import { refreshSnapshot } from '../refresh-snapshot';
import { dashboardStore } from '../store';
import { isLocked, lockStore } from './control-lock';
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
   * (VW-1143).
   */
  unconfirmed: LoadTarget | null;
}

export const loadStore = createStore<LoadTaps>()(() => ({
  isHolding: false,
  question: null,
  askedAtMs: 0,
  sending: null,
  latestId: null,
  answer: null,
  unconfirmed: null,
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
  remember({ actionId, target, doubt });
  const answer =
    target.kind === 'apply'
      ? sendCommand(
          'apply-offered-load',
          { offerId: target.offerId, shownLbs: target.toLbs },
          actionId,
        )
      : sendCommand(
          'step-load',
          { deltaLbs: target.deltaLbs, shownLbs: target.shownLbs },
          actionId,
        );
  await settle({ actionId, target, doubt }, await answer);
}

async function settle({ actionId, target, doubt }: Pending, answer: CommandAnswer): Promise<void> {
  await within(READ_TIMEOUT_MS, refreshSnapshot);
  // After the last wait: a page that was loaded again takes a new tap during any of them.
  if (loadStore.getState().latestId !== actionId) return;
  if (answer.outcome !== 'ok' && answer.outcome !== 'refused') {
    loadStore.setState({ sending: null, answer: null, unconfirmed: joined(target, doubt) });
    return;
  }
  // A refusal wrote nothing, which says nothing about an earlier doubt. `load_changed` does: every
  // unit it asked has reported one and the same load since.
  const hasHeard = answer.outcome === 'ok' || answer.error === 'load_changed';
  const left = hasHeard ? without(doubt, target.slots) : doubt;
  // The doubt that is left is about an older load, so asking about this tap would not settle it.
  remember(left === null ? null : { actionId: null, target: left, doubt: null });
  const shown: LoadAnswer =
    answer.outcome === 'ok'
      ? { outcome: 'ok', target }
      : { outcome: 'refused', error: answer.error, target };
  showBriefly(shown, left);
}

/** The new doubt, with every unit an older one was about. */
function joined(target: LoadTarget, doubt: LoadTarget | null): LoadTarget {
  return { ...target, slots: [...new Set([...target.slots, ...(doubt?.slots ?? [])])] };
}

/** What is left of a doubt once these units have answered. */
function without(doubt: LoadTarget | null, heard: readonly string[]): LoadTarget | null {
  const slots = doubt?.slots.filter((slot) => !heard.includes(slot)) ?? [];
  return doubt === null || slots.length === 0 ? null : { ...doubt, slots };
}

function showBriefly(answer: LoadAnswer, unconfirmed: LoadTarget | null): void {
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
  /** The load that was already not confirmed when this one was sent. */
  doubt: LoadTarget | null;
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
  const unconfirmed = joined(pending.target, pending.doubt);
  loadStore.setState({ unconfirmed, latestId: pending.actionId });
  if (pending.actionId === null) return;
  await settle(pending, await askForResult(pending.actionId));
}

lockStore.subscribe(({ isUnlocked }) => {
  if (!isUnlocked) cancelLoad();
});
dashboardStore.subscribe(({ snapshot }) => {
  const { question, answer } = loadStore.getState();
  if (snapshot === null || (question === null && answer === null)) return;
  if (hasOpenSet(snapshot)) return loadStore.setState({ question: null, answer: null });
  // A question about the last lift must not be answered on this one, nor its answer read here.
  const lift = liftOf(snapshot);
  if (question !== null && question.lift !== lift) cancelLoad();
  if (answer !== null && answer.target.lift !== lift) loadStore.setState({ answer: null });
});
