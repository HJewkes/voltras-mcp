// VW-1031: what each unit reported after a `bilateral.cascade` wrote to it.
//
// The SDK setters resolve on the write; the device's confirmation arrives
// later as a settings report. A read-back here is only ever a report that
// arrived AFTER the write it describes. The request is never echoed back, and
// a value cached from before the write (the SDK's last-known settings) is not
// used: with no way to tell it is fresh, the field reads `unconfirmed`.

import { TrainingMode, type VoltraClient } from '@voltras/node-sdk';

/**
 * Bound on the wait for the written fields to be reported. Reports usually
 * land a few hundred milliseconds after a write; the slots wait in parallel,
 * so this caps the time a cascade adds, not a per-unit sum.
 */
export const CASCADE_READ_BACK_TIMEOUT_MS = 1000;
const READ_BACK_POLL_MS = 25;

/** The settings-report fields the read-back consumes. */
export interface SettingsReport {
  baseWeight?: number;
  chains?: number;
  inverseChains?: number;
  eccentric?: number;
  trainingMode?: TrainingMode;
  damperLevel?: number;
}

/** A field's read-back name, spelled as the cascade's own input fields. */
export type ReadBackField =
  | 'mode'
  | 'weightLbs'
  | 'eccentricOverloadLbs'
  | 'chainsLbs'
  | 'inverseChainsLbs'
  | 'damperLevel';

const REPORT_KEY: Record<ReadBackField, keyof SettingsReport> = {
  mode: 'trainingMode',
  weightLbs: 'baseWeight',
  eccentricOverloadLbs: 'eccentric',
  chainsLbs: 'chains',
  inverseChainsLbs: 'inverseChains',
  damperLevel: 'damperLevel',
};

/**
 * Settings that add load in `mode`. A setting that does not apply in the
 * target mode is never a leftover.
 */
function loadSettingsFor(mode: TrainingMode): ReadBackField[] {
  if (mode === TrainingMode.WeightTraining) {
    return ['eccentricOverloadLbs', 'chainsLbs', 'inverseChainsLbs'];
  }
  return mode === TrainingMode.Damper ? ['damperLevel'] : [];
}

type Reading = number | string | 'unconfirmed';

/** One unit's read-back: one short line of fields. */
export interface SlotReadBack {
  mode: Reading;
  weightLbs: Reading;
  eccentricOverloadLbs: Reading;
  chainsLbs: Reading;
  /** Load settings for the target mode, not asked for, that read non-zero. */
  leftover?: ReadBackField[];
  /** Load settings for the target mode the unit did not report after the writes. */
  unconfirmed?: ReadBackField[];
  /** Present when a written field was still unreported at the bound. */
  timedOut?: true;
}

/**
 * Records every settings report a slot's client delivers from `start()` on.
 * Reports are numbered, so "after the write" is an ordering, not a clock.
 */
export class ReadBackRecorder {
  private readonly reports: SettingsReport[] = [];
  private readonly writtenAt = new Map<ReadBackField, number>();
  private unsubscribe: (() => void) | undefined;

  constructor(private readonly client: Partial<Pick<VoltraClient, 'onSettingsUpdate'>>) {}

  start(): void {
    if (typeof this.client.onSettingsUpdate !== 'function') return;
    const unsub = this.client.onSettingsUpdate((report) => this.reports.push(report));
    this.unsubscribe = typeof unsub === 'function' ? unsub : () => undefined;
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
  }

  /** Mark `field` as written now: only reports from here on describe it. */
  markWrite(field: ReadBackField): void {
    this.writtenAt.set(field, this.reports.length);
  }

  /** The latest value reported for `field` after its write (or after start). */
  read(field: ReadBackField): number | undefined {
    const key = REPORT_KEY[field];
    const from = this.writtenAt.get(field) ?? 0;
    for (let i = this.reports.length - 1; i >= from; i -= 1) {
      const value = this.reports[i]?.[key];
      if (typeof value === 'number') return value;
    }
    return undefined;
  }

  /**
   * Wait until every field in `fields` has been read, or the bound passes.
   * Without a report listener there is nothing to wait for. The bound counts
   * poll ticks, not the clock, so a faked clock cannot stall it.
   */
  async waitFor(fields: ReadBackField[], timeoutMs: number): Promise<boolean> {
    const allRead = (): boolean => fields.every((field) => this.read(field) !== undefined);
    if (this.unsubscribe === undefined) return allRead();
    for (let waitedMs = 0; !allRead(); waitedMs += READ_BACK_POLL_MS) {
      if (waitedMs >= timeoutMs) return false;
      await new Promise((resolve) => setTimeout(resolve, READ_BACK_POLL_MS));
    }
    return true;
  }
}

/** What the read-back needs to know about the request and the mode echo. */
export interface ReadBackRequest {
  /** Requested values, by read-back field; absent when not requested. */
  requested: Partial<Record<ReadBackField, number>>;
  /** Fields whose write succeeded: the wait covers these, except the mode. */
  written: ReadBackField[];
  /** The mode the device echoed during this cascade, when it did. */
  echoedMode?: TrainingMode;
  timeoutMs?: number;
}

/** Wait (bounded) for the written fields, then build the unit's read-back. */
export async function readBackSlot(
  recorder: ReadBackRecorder,
  request: ReadBackRequest,
): Promise<SlotReadBack> {
  // The mode is not waited on: the mode echo already waited for a changed
  // mode, and the mode-revert guard watches it after that.
  const complete = await recorder.waitFor(
    request.written.filter((field) => field !== 'mode'),
    request.timeoutMs ?? CASCADE_READ_BACK_TIMEOUT_MS,
  );
  const modeValue = recorder.read('mode') ?? request.echoedMode;
  const out: SlotReadBack = {
    mode: modeValue === undefined ? 'unconfirmed' : modeName(modeValue),
    weightLbs: recorder.read('weightLbs') ?? 'unconfirmed',
    eccentricOverloadLbs: recorder.read('eccentricOverloadLbs') ?? 'unconfirmed',
    chainsLbs: recorder.read('chainsLbs') ?? 'unconfirmed',
  };
  const targetMode = request.requested.mode ?? modeValue;
  addLeftovers(out, recorder, request.requested, targetMode as TrainingMode | undefined);
  if (!complete) out.timedOut = true;
  return out;
}

function addLeftovers(
  out: SlotReadBack,
  recorder: ReadBackRecorder,
  requested: ReadBackRequest['requested'],
  targetMode: TrainingMode | undefined,
): void {
  const candidates = targetMode === undefined ? [] : loadSettingsFor(targetMode);
  const leftover: ReadBackField[] = [];
  const unconfirmed: ReadBackField[] = [];
  for (const field of candidates) {
    // A non-zero request is the lifter's choice, and any difference from it
    // already shows in the field itself; only a setting the request left
    // alone or asked to clear can be left over.
    if ((requested[field] ?? 0) !== 0) continue;
    const value = recorder.read(field);
    if (value === undefined) {
      if (!(field in out)) unconfirmed.push(field);
    } else if (value !== 0) {
      leftover.push(field);
    }
  }
  if (leftover.length > 0) out.leftover = leftover;
  if (unconfirmed.length > 0) out.unconfirmed = unconfirmed;
}

function modeName(mode: number): string {
  return (TrainingMode as unknown as Record<number, string>)[mode] ?? String(mode);
}
