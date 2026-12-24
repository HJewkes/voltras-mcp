// When a guided load on two units of one bar has started, and when it must be
// called off (VW-1005).
//
// Pure: phases and times in, a decision out. "Engaged" is the device-reported
// `active` phase only. The SDK reaches it solely by decoding a device status
// response; `armed` is synthesised locally, and `timeout` is a closed poll
// window rather than a report, so neither counts.
//
// The skew limit is timed from the FIRST side's engagement, not from the
// trigger. Engagement waits for the lifter to pull, and then for the unit's own
// countdown (about 3 s), so a limit timed from the trigger would call off
// every good start. The overall limit is the SDK's poll window.

/** Phases in which a side's guided-load flow is still running. */
const RUNNING_PHASES: ReadonlySet<string> = new Set(['armed', 'countdown', 'engaging', 'active']);

/** How long after the first side engages the other may still engage. */
export const PAIR_ENGAGE_SKEW_MS = 2000;

export type PairAbortReason = 'skew' | 'flow_ended' | 'window';

export type PairEngagementDecision =
  | { kind: 'wait' }
  | { kind: 'engaged' }
  | { kind: 'abort'; reason: PairAbortReason; notEngaged: string[] };

export interface PairEngagementInput {
  /** The current phase of each side, by slot id. */
  phases: ReadonlyMap<string, string>;
  startedAtMs: number;
  /** When the first side was seen engaged, if one has been. */
  firstEngagedAtMs: number | undefined;
  nowMs: number;
  skewMs: number;
  windowMs: number;
}

export function isEngaged(phase: string): boolean {
  return phase === 'active';
}

export function decidePairEngagement(input: PairEngagementInput): PairEngagementDecision {
  const sides = [...input.phases];
  const notEngaged = sides.filter(([, phase]) => !isEngaged(phase)).map(([slotId]) => slotId);
  if (notEngaged.length === 0) return { kind: 'engaged' };
  if (sides.some(([, phase]) => !RUNNING_PHASES.has(phase))) {
    return { kind: 'abort', reason: 'flow_ended', notEngaged };
  }
  const first = input.firstEngagedAtMs;
  if (first !== undefined && input.nowMs - first >= input.skewMs) {
    return { kind: 'abort', reason: 'skew', notEngaged };
  }
  if (input.nowMs - input.startedAtMs >= input.windowMs) {
    return { kind: 'abort', reason: 'window', notEngaged };
  }
  return { kind: 'wait' };
}
