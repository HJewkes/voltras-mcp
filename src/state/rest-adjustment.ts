// The lifter's changes to the rest that is running: +30 s taps and a skip (VW-1128).
//
// One adjustment per process, for one rest. A rest is named by the last completed set
// with reps (`restId`), so an armed set that closes empty keeps the adjustment and a
// new rest drops it. It sits on top of the resolved rest length and never feeds back
// into it. Nothing here is stored: a restart returns the ring to the planned rest.
//
// The taps are kept in order and folded on read, so removing one by its action id
// after a failed transaction undoes exactly that tap.

import type { ResolvedRest } from '../analytics/rest-defaults.js';

export const REST_EXTEND_SECONDS = 30;

/** Most time +30 s taps may add to one rest. */
export const REST_ADDED_LIMIT_SECONDS = 600;

/** The rest that is running, named by the set it follows. */
export interface CurrentRest {
  readonly restId: string;
  readonly endedAtMs: number;
}

/** One tap as the client sent it. */
export interface RestTapRequest {
  readonly kind: 'extend' | 'skip';
  readonly actionId: string;
  /** The `restId` the client was showing. */
  readonly restId: string;
  /** Whether the client was showing this rest as skipped. */
  readonly sawSkip: boolean;
}

export type RestRefusal = 'rest_over' | 'rest_changed' | 'rest_limit';

interface RestTap {
  readonly kind: RestTapRequest['kind'];
  readonly actionId: string;
  readonly elapsedMs: number;
}

/** The current rest and its taps, read at one instant. */
export interface RestReading {
  readonly restId: string | null;
  readonly elapsedMs: number | null;
  readonly taps: readonly RestTap[];
}

/** The snapshot's `rest`: `seconds` is the adjusted total, the rest of it says how it got there. */
export interface AdjustedRest extends ResolvedRest {
  /** Null while a set is open and before the first set with reps: no rest is running. */
  readonly restId: string | null;
  readonly elapsedMs: number | null;
  readonly addedSeconds: number;
  readonly skipped: boolean;
}

export class RestAdjustment {
  private restId: string | undefined;
  private taps: readonly RestTap[] = [];

  constructor(private readonly now: () => number = Date.now) {}

  /** Read the adjustment for `current`, dropping one that belongs to any other rest. */
  read(current: CurrentRest | undefined): RestReading {
    this.follow(current?.restId);
    if (current === undefined) return { restId: null, elapsedMs: null, taps: [] };
    return { restId: current.restId, elapsedMs: this.elapsedMs(current), taps: this.taps };
  }

  /** Apply one tap to `current`, or say why it is refused. `undefined` means no rest is running. */
  apply(tap: RestTapRequest, current: CurrentRest | undefined): RestRefusal | null {
    if (current === undefined || current.restId !== tap.restId) return 'rest_over';
    this.follow(current.restId);
    if (tap.kind === 'extend') {
      if (isSkipped(this.taps) && !tap.sawSkip) return 'rest_changed';
      if (addedSeconds(this.taps) + REST_EXTEND_SECONDS > REST_ADDED_LIMIT_SECONDS) {
        return 'rest_limit';
      }
    }
    const { kind, actionId } = tap;
    this.taps = [...this.taps, { kind, actionId, elapsedMs: this.elapsedMs(current) }];
    return null;
  }

  /** Undo one tap whose transaction failed. */
  remove(actionId: string): void {
    this.taps = this.taps.filter((tap) => tap.actionId !== actionId);
  }

  private follow(restId: string | undefined): void {
    if (this.restId === restId) return;
    this.restId = restId;
    this.taps = [];
  }

  private elapsedMs(current: CurrentRest): number {
    return Math.max(0, this.now() - current.endedAtMs);
  }
}

/** Lay the taps over the resolved rest. */
export function adjustRest(resolved: ResolvedRest, reading: RestReading): AdjustedRest {
  return {
    ...resolved,
    seconds: totalSeconds(resolved.seconds, reading.taps),
    restId: reading.restId,
    elapsedMs: reading.elapsedMs,
    addedSeconds: addedSeconds(reading.taps),
    skipped: isSkipped(reading.taps),
  };
}

export function addedSeconds(taps: readonly RestTap[]): number {
  return taps.filter((tap) => tap.kind === 'extend').length * REST_EXTEND_SECONDS;
}

export function isSkipped(taps: readonly RestTap[]): boolean {
  return taps[taps.length - 1]?.kind === 'skip';
}

/**
 * Whole seconds, rounded so the ring never contradicts the tap: an extension after the
 * rest ran out gives at least its 30 s, and a skip leaves nothing on the ring.
 */
function totalSeconds(resolvedSeconds: number, taps: readonly RestTap[]): number {
  return taps.reduce((total, tap) => {
    const elapsed = tap.elapsedMs / 1000;
    if (tap.kind === 'skip') return Math.floor(elapsed);
    return Math.max(total, Math.ceil(elapsed)) + REST_EXTEND_SECONDS;
  }, resolvedSeconds);
}
