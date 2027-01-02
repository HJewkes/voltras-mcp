// When to sync (VW-1304): soon after the start, soon after a nudge, and every few minutes. The
// timer is what makes sure: the store knows which workouts changed, whoever closed them.

import { quietTimer } from '../../host/timers.js';
import { steadyNow } from '../../host/web.js';
import { log } from '../../logger.js';
import { StopRun, type RunOutcome } from '../engine/run.js';
import { type SyncEngine, type SyncReport } from '../engine/sync.js';

export interface SyncTiming {
  /** From the start of the server to the first run, so that it takes nothing from the start. */
  readonly firstMs: number;
  /** From a nudge to the run, so that the workout's own close is over. */
  readonly nudgedMs: number;
  /** From the end of a run to the next. */
  readonly everyMs: number;
}

export const SYNC_TIMING: SyncTiming = { firstMs: 5_000, nudgedMs: 1_000, everyMs: 300_000 };

const WEEK_MS = 7 * 24 * 3_600_000;

export interface SyncRunnerOptions {
  readonly timing?: SyncTiming | undefined;
  /** Asked before each run. False ends syncing until the next start. */
  readonly isPaired?: () => boolean;
  /** Not called for a run that was stopped. */
  readonly noteRun?: (outcome: Exclude<RunOutcome, 'stopped'> | 'failed') => void;
  /** Makes a run in progress end with `stopped` at its next step. */
  readonly cutOff?: () => void;
}

export class SyncRunner {
  private readonly timing: SyncTiming;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running: Promise<void> | undefined;
  private nudged = false;
  private stopped = false;
  private lastOutcome: RunOutcome | 'failed' = 'done';
  private checkedAt = -Infinity;
  /** What the log has said already about documents that the server did not take. */
  private toldUnsent: ReadonlySet<string> = new Set();

  constructor(
    private readonly engine: SyncEngine,
    private readonly options: SyncRunnerOptions = {},
  ) {
    this.timing = options.timing ?? SYNC_TIMING;
    this.runIn(this.timing.firstMs);
  }

  /** Something may be ready to send. Returns at once and never throws. */
  nudge(): void {
    this.nudged = true;
    // A run in progress has read the list of changes already, so another follows it.
    if (this.running === undefined) this.runIn(this.timing.nudgedMs);
  }

  /**
   * Starts no more runs, and resolves when the one in progress is over. `atOnce` does not let that
   * one finish its work; the next start goes on from there.
   */
  async stop({ atOnce = false } = {}): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    if (atOnce) this.options.cutOff?.();
    await this.running;
  }

  private runIn(ms: number): void {
    if (this.stopped) return;
    clearTimeout(this.timer);
    this.timer = quietTimer(setTimeout(() => this.start(), ms));
  }

  private start(): void {
    this.nudged = false;
    this.running = this.runOnce().finally(() => {
      this.running = undefined;
      this.runIn(this.nudged ? this.timing.nudgedMs : this.timing.everyMs);
    });
  }

  private async runOnce(): Promise<void> {
    if (this.options.isPaired?.() === false) {
      this.stopped = true;
      log.warn('sync is off: this computer was unpaired or paired again; restart Voltras');
      return;
    }
    const outcome = await this.tryOnce();
    if (outcome === 'stopped') return;
    try {
      this.options.noteRun?.(outcome);
    } catch (error) {
      log.debug('the time of the last sync could not be saved', error);
    }
  }

  private async tryOnce(): Promise<RunOutcome | 'failed'> {
    const startedAt = steadyNow();
    const checkNothingMissing = startedAt - this.checkedAt > WEEK_MS;
    try {
      const report = await this.engine.sync({ checkNothingMissing });
      if (report.outcome === 'done') this.checkedAt = startedAt;
      this.report(report);
      return report.outcome;
    } catch (error) {
      if (error instanceof StopRun) {
        this.note(error.outcome);
        return error.outcome;
      }
      if (this.lastOutcome !== 'failed') log.warn('sync failed and will try again', error);
      this.lastOutcome = 'failed';
      return 'failed';
    }
  }

  private report({ outcome, sent, merged, applied, unsent }: SyncReport): void {
    if (sent + merged + applied > 0) {
      log.info(`sync: sent ${sent}, merged ${merged}, received ${applied}`);
    }
    const unsentNow = unsent.map(({ kind, docId, reason }) => `${kind} ${docId} (${reason})`);
    for (const text of unsentNow) {
      if (!this.toldUnsent.has(text)) log.warn(`sync: could not send ${text}; it stays here`);
    }
    this.toldUnsent = new Set(unsentNow);
    this.note(outcome);
  }

  /** Says a problem once, not every few minutes. */
  private note(outcome: RunOutcome): void {
    if (outcome === 'stopped') return;
    if (outcome === 'workout_open') return log.debug('sync waits until the workout is over');
    if (outcome === this.lastOutcome) return;
    this.lastOutcome = outcome;
    if (outcome === 'done') log.info('sync works again');
    else log.warn(`sync: ${RUN_PROBLEMS[outcome]}`);
  }
}

/** What a person reads about a run that did not get everything done. */
export const RUN_PROBLEMS: Readonly<
  Record<Exclude<RunOutcome, 'done' | 'workout_open' | 'stopped'>, string>
> = {
  unreachable: 'the server cannot be reached; changes stay here until it can',
  unauthorized: 'the server does not accept the key; pair this computer again',
  server_error: 'the server failed; changes stay here until it works',
  server_changed: 'the server was replaced during the run; the next run goes on',
};
