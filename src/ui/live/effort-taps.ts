import { REST_LINES as LINES } from '../../coach-copy/dashboard.js';
import { RIR_FOUR_OR_MORE, type ReportedRir } from '../../schemas/set.js';
import { refreshSnapshot } from '../../dashboard/spa/refresh-snapshot';
import { screenSource } from '../../dashboard/spa/source-in-use';
import { dashboardStore } from '../../dashboard/spa/store';
import type { RestTapFailure } from './rest-taps';

export const EFFORT_ANSWERS: readonly ReportedRir[] = [0, 1, 2, 3, RIR_FOUR_OR_MORE];

/** How long the screen that took an answer offers to undo it. */
export const UNDO_SECONDS = 8;

/**
 * Save the lifter's answer for one set, or clear it with `null` (VW-499), then re-read the
 * snapshot. Resolves to the failure to show when nothing was saved, else null.
 */
export async function sendEffort(
  setId: string,
  rir: ReportedRir | null,
): Promise<RestTapFailure | null> {
  let line: string | null = null;
  try {
    await screenSource().act(rir === null ? 'set.clear_effort' : 'set.report_effort', {
      setId,
      rir,
    });
  } catch {
    line = LINES.effortFailed.text;
  }
  await refreshSnapshot();
  if (line === null) return null;
  return { line, shownRestId: dashboardStore.getState().snapshot?.rest?.restId ?? null };
}

/** Whole seconds left to undo an answer given at `savedAtMs`; 0 once the offer is over. */
export function undoSecondsLeft(savedAtMs: number, nowMs: number): number {
  const elapsed = Math.max(0, nowMs - savedAtMs) / 1000;
  return Math.max(0, UNDO_SECONDS - Math.floor(elapsed));
}
