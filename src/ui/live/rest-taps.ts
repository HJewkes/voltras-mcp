import { REST_LINES as LINES } from '../../coach-copy/dashboard.js';
import type { CommandAnswer } from '../source/screen-source.js';
import { newActionId } from '../../dashboard/spa/api-client';
import { refreshSnapshot } from '../../dashboard/spa/refresh-snapshot';
import { dashboardStore } from '../../dashboard/spa/store';
import { screenSource } from '../../dashboard/spa/source-in-use';
import type { RestTapModel } from './model';

export type RestTapKind = 'extend' | 'skip';

/** Why a tap did not count, and the rest on screen once the answer was in. */
export interface RestTapFailure {
  line: string;
  /** Not the tapped rest: a tap is refused as over exactly when that one is gone. */
  shownRestId: string | null;
}

/**
 * Send one tap about the rest as the screen shows it (VW-1128). Each call is its own submit
 * with its own action id, so two quick taps add twice. The snapshot is re-read whatever the
 * answer was, and a refused tap is never sent again: the lifter decides on what they now see.
 *
 * Resolves to the failure to show when the tap did not count, else null.
 */
export async function sendRestTap(
  kind: RestTapKind,
  rest: RestTapModel,
): Promise<RestTapFailure | null> {
  const { restId, skipped } = rest;
  const fields = { restId, skipped };
  const actionId = newActionId();
  const answer = await screenSource().send({ kind: 'rest', name: kind, fields, actionId });
  const line = answer.outcome === 'ok' ? null : failureLine(answer);
  await refreshSnapshot();
  if (line === null) return null;
  return { line, shownRestId: dashboardStore.getState().snapshot?.rest?.restId ?? null };
}

function failureLine(answer: CommandAnswer): string {
  switch (answer.outcome === 'refused' ? answer.error : null) {
    case 'rest_over':
      return LINES.tapRestOver.text;
    case 'rest_changed':
      return LINES.tapRestChanged.text;
    case 'rest_limit':
      return LINES.tapRestLimit.text;
    default:
      return LINES.tapFailed.text;
  }
}
