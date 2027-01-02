import { createStore } from 'zustand/vanilla';

import type { ConnectResult } from '../../control/connect-units.js';
import { refreshSnapshot } from '../../dashboard/spa/refresh-snapshot';
import { dashboardStore, type DashboardState } from '../../dashboard/spa/store';
import type { LimbSide } from '../../dashboard/spa/limb';
import { newActionId } from '../../dashboard/spa/api-client';
import { connectedSides } from './connect-view';
import { isLocked, lockStore } from './control-lock';
import { READ_TIMEOUT_MS, sendCommand, within, type CommandAnswer } from './send-command';
import { REFUSED_SHOWN_MS } from './workout-taps';

/** The server may take 140 seconds: 20 to look, then 60 for each unit (VW-1280). */
export const CONNECT_ASK_MS = 150_000;

/** What a tap on Connect came to. */
export interface ConnectAnswer {
  outcome: CommandAnswer['outcome'];
  error: string | null;
  result: ConnectResult | null;
  /** The side the lifter named, when the tap was about one unit. */
  onlySide: LimbSide | null;
}

interface ConnectTaps {
  isSending: boolean;
  answer: ConnectAnswer | null;
  /** The server that answered. After a restart the answer says nothing. */
  answeredBy: string | undefined;
}

/** A store of its own, so an answer outlives the page the tap was made on. */
export const connectStore = createStore<ConnectTaps>()(() => ({
  isSending: false,
  answer: null,
  answeredBy: undefined,
}));

/**
 * One tap is one try: it is never sent again, and nothing else sends it. `onlySide` says which
 * side the one unit that is on has.
 */
export async function tapConnect(onlySide: LimbSide | null = null): Promise<void> {
  if (isConnecting(dashboardStore.getState()) || isLocked(lockStore.getState())) return;
  connectStore.setState({ isSending: true, answer: null });
  const fields = onlySide === null ? {} : { onlySide };
  const sent = await sendCommand('connect', fields, newActionId(), CONNECT_ASK_MS);
  await within(READ_TIMEOUT_MS, refreshSnapshot);
  const answer = readAnswer(sent, onlySide);
  const answeredBy = dashboardStore.getState().snapshot?.freshness?.bootId;
  connectStore.setState({ isSending: false, answer, answeredBy });
  if (answer.outcome !== 'refused') return;
  setTimeout(() => {
    if (connectStore.getState().answer === answer) connectStore.setState({ answer: null });
  }, REFUSED_SHOWN_MS);
}

function readAnswer(sent: CommandAnswer, onlySide: LimbSide | null): ConnectAnswer {
  const result = 'result' in sent ? (sent.result as ConnectResult | undefined) : undefined;
  return {
    outcome: sent.outcome,
    error: 'error' in sent ? sent.error : null,
    result: Array.isArray(result?.sides) ? result : null,
    onlySide,
  };
}

/** A Connect is running, tapped here or on another screen. */
export function isConnecting({
  snapshot,
  status,
}: Pick<DashboardState, 'snapshot' | 'status'>): boolean {
  return connectStore.getState().isSending || (status === 'ok' && snapshot?.connecting != null);
}

/** An answer is over once both units are here, a workout is open, or the server has restarted. */
dashboardStore.subscribe(({ snapshot }) => {
  const { answer, answeredBy } = connectStore.getState();
  if (answer === null || snapshot === null) return;
  const isOver =
    connectedSides(snapshot).length === 2 ||
    snapshot.session !== null ||
    snapshot.freshness?.bootId !== answeredBy;
  if (isOver) connectStore.setState({ answer: null });
});
