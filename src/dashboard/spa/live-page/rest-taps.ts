import { REST_LINES as LINES } from '../../../coach-copy/dashboard.js';
import { ActionRefusedError, writeJson } from '../api-client';
import { refreshSnapshot } from '../refresh-snapshot';
import type { RestTapModel } from './model';

export type RestTapKind = 'extend' | 'skip';

/**
 * Send one tap about the rest as the screen shows it (VW-1128). Each call is its own submit
 * with its own action id, so two quick taps add twice. The snapshot is re-read whatever the
 * answer was, and a refused tap is never sent again: the lifter decides on what they now see.
 *
 * Resolves to the line to show when the tap did not count, else null.
 */
export async function sendRestTap(kind: RestTapKind, rest: RestTapModel): Promise<string | null> {
  const { restId, skipped } = rest;
  let failure: string | null = null;
  try {
    await writeJson('POST', `/api/rest/${kind}`, { restId, skipped });
  } catch (err) {
    failure = failureLine(err);
  }
  await refreshSnapshot();
  return failure;
}

function failureLine(err: unknown): string {
  switch (err instanceof ActionRefusedError ? err.code : null) {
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
