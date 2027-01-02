import { createStore } from 'zustand/vanilla';

import { hasOpenSet, type Snapshot } from '../../dashboard/spa/adapter';
import { refreshSnapshot } from '../../dashboard/spa/refresh-snapshot';
import { dashboardStore, type DashboardState } from '../../dashboard/spa/store';
import { isLocked, lockStore } from './control-lock';
import { READ_TIMEOUT_MS, sendCommand, within, type CommandAnswer } from './send-command';

/** A question's button does nothing for this long, so a double tap cannot answer it. */
export const QUESTION_GUARD_MS = 400;
/** Nothing changed after a refusal, so its words go away on their own. */
export const REFUSED_SHOWN_MS = 8000;

/** What the lifter was asked, holding what the screen showed when they tapped. */
export type WorkoutQuestion =
  | { kind: 'start'; workoutId: string; name: string }
  | { kind: 'next'; exerciseId: string; name: string }
  | { kind: 'end' };

export type WorkoutNotice = Exclude<CommandAnswer, { outcome: 'ok' }>;

interface WorkoutTaps {
  isHolding: boolean;
  question: WorkoutQuestion | null;
  askedAtMs: number;
  /** What the question was about, as {@link subjectOf} reads it. */
  askedAbout: string;
  isSending: boolean;
  notice: WorkoutNotice | null;
}

/** A store of its own, so an answer outlives the page or the sheet the tap was made on. */
export const workoutStore = createStore<WorkoutTaps>()(() => ({
  isHolding: false,
  question: null,
  askedAtMs: 0,
  askedAbout: '',
  isSending: false,
  notice: null,
}));

/** Whether the lifter is part-way through something, or has an answer still to read. */
export function isWorkoutBusy({ question, isSending, notice }: WorkoutTaps): boolean {
  return question !== null || isSending || notice !== null;
}

export function ask(question: WorkoutQuestion): void {
  if (workoutStore.getState().isSending || isLocked(lockStore.getState())) return;
  const askedAbout = subjectOf(question, dashboardStore.getState().snapshot);
  workoutStore.setState({ question, askedAtMs: Date.now(), askedAbout, notice: null });
}

/**
 * The session a question is about, and for "Next exercise" the lift it moves on from. A command
 * carries the freshness of the moment it is sent, so the server cannot tell that the question was
 * asked about another workout. The screen has to.
 */
function subjectOf({ kind }: WorkoutQuestion, snapshot: Snapshot | null): string {
  const { bootId, sessionId, exercise } = snapshot?.freshness ?? {};
  return JSON.stringify([bootId, sessionId, kind === 'next' ? exercise : null]);
}

export function cancelQuestion(): void {
  if (!workoutStore.getState().isSending) workoutStore.setState({ question: null });
}

/** Send what was asked. The question stays up until there is an answer and a new snapshot. */
export async function confirmQuestion(): Promise<void> {
  const { question, askedAtMs, isSending } = workoutStore.getState();
  if (question === null || isSending || isLocked(lockStore.getState())) return;
  if (Date.now() - askedAtMs < QUESTION_GUARD_MS) return;
  workoutStore.setState({ isSending: true });
  const answer = await send(question);
  await within(READ_TIMEOUT_MS, refreshSnapshot);
  const notice = answer.outcome === 'ok' ? null : answer;
  workoutStore.setState({ isSending: false, question: null, notice });
  if (notice?.outcome !== 'refused') return;
  setTimeout(() => {
    if (workoutStore.getState().notice === notice) workoutStore.setState({ notice: null });
  }, REFUSED_SHOWN_MS);
}

function send(question: WorkoutQuestion): Promise<CommandAnswer> {
  switch (question.kind) {
    case 'start':
      return sendCommand('start-workout', { workoutId: question.workoutId });
    case 'next':
      return sendCommand('next-exercise', { exerciseId: question.exerciseId });
    case 'end':
      return sendCommand('end-workout');
  }
}

// Every device locks when its page is hidden, so none keeps a question from before it was left.
lockStore.subscribe(({ isUnlocked }) => {
  if (!isUnlocked) cancelQuestion();
});
dashboardStore.subscribe(({ snapshot, status }) => {
  const { question, askedAbout, notice } = workoutStore.getState();
  if (question !== null && subjectOf(question, snapshot) !== askedAbout) cancelQuestion();
  if (snapshot === null || (question === null && notice === null)) return;
  if (hasOpenSet(snapshot)) {
    cancelQuestion();
    workoutStore.setState({ notice: null });
  } else if (isOver(notice, { snapshot, status })) workoutStore.setState({ notice: null });
});

/**
 * "A unit may still be loaded" ends when the server reads every unit as unloaded. A failed poll
 * keeps the last snapshot, which may be from before the failure, so it cannot end it.
 */
function isOver(
  notice: WorkoutNotice | null,
  { snapshot, status }: Pick<DashboardState, 'snapshot' | 'status'>,
): boolean {
  if (notice?.outcome !== 'failed' || notice.error !== 'may_be_loaded') return false;
  return status === 'ok' && snapshot?.mayBeLoaded === false;
}
