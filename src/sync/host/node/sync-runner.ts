// When to sync (VW-1304): soon after the start, soon after a nudge, and every few minutes. The
// timer is what makes sure: the store knows which workouts changed, whoever closed them.

import { quietTimer } from '../../../host/timers.js';
import { log } from '../../../logger.js';
import { StopRun, type RunOutcome } from '../../engine/run.js';
import { type SyncEngine, type SyncReport } from '../../engine/sync.js';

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

export class SyncRunner {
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
    private readonly timing: SyncTiming = SYNC_TIMING,
  ) {
    this.runIn(timing.firstMs);
  }

  /** Something may be ready to send. Returns at once and never throws. */
  nudge(): void {
    this.nudged = true;
    // A run in progress has read the list of changes already, so another follows it.
    if (this.running === undefined) this.runIn(this.timing.nudgedMs);
  }

  /** Starts no more runs, and resolves when the one in progress is over. */
  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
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
    const startedAt = performance.now();
    const checkNothingMissing = startedAt - this.checkedAt > WEEK_MS;
    try {
      const report = await this.engine.sync({ checkNothingMissing });
      if (report.outcome === 'done') this.checkedAt = startedAt;
      this.report(report);
    } catch (error) {
      if (error instanceof StopRun) return this.note(error.outcome);
      if (this.lastOutcome !== 'failed') log.warn('sync failed and will try again', error);
      this.lastOutcome = 'failed';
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
    if (outcome === 'workout_open') return log.debug('sync waits until the workout is over');
    if (outcome === this.lastOutcome) return;
    this.lastOutcome = outcome;
    if (outcome === 'done') log.info('sync works again');
    else log.warn(`sync: ${PROBLEMS[outcome]}`);
  }
}

const PROBLEMS: Readonly<Record<Exclude<RunOutcome, 'done' | 'workout_open'>, string>> = {
  unreachable: 'the server cannot be reached; changes stay here until it can',
  unauthorized: 'the server does not accept the key; pair this computer again',
  server_error: 'the server failed; changes stay here until it works',
  server_changed: 'the server was replaced during the run; the next run goes on',
};
