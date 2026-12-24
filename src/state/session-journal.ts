// The session journal (VW-1059, slice R2a): one JSONL file per server process
// recording what happened in a workout, in order, each line with its time, so a
// later replay can rebuild and time it.
//
// Four line kinds:
//   - `journal` — opened / closed markers. The opening line carries
//     `voiceText: false`; slice R2b adds a `voice` kind for the lifter's words
//     behind its own flag and flips that marker for the files it writes.
//   - `signal`  — the derived live signal off the frame tap, already in fitness
//     units (`live-signal.ts`). No protocol bytes reach this writer.
//   - `push`    — every channel push as the client received it.
//   - `tool`    — every tool call: name, the stored part of its validated
//     input, outcome and duration. `t` is when the call finished.
//
// Lines are buffered and handed to the sink once per flush, never per frame.
// Every public method swallows its own faults: the callers sit on the device
// frame path and inside tool calls, and a journal that fails must only stop
// journaling.

import { log } from '../logger.js';
import type { LiveSignalEvent } from './live-signal.js';
import { journalPush, type JournalPushFields } from './journal-redact.js';

/** Where flushed text goes. May throw; the journal absorbs it. */
export interface JournalSink {
  write(text: string): void;
  close(): void;
}

export interface JournalToolCall {
  readonly name: string;
  /** The scrubbed validated input, or absent when none was captured or it is withheld. */
  readonly input?: unknown;
  readonly outcome: 'ok' | 'error';
  readonly code?: string;
  readonly durationMs: number;
}

export interface SessionJournalOptions {
  readonly sink: JournalSink;
  readonly now?: () => number;
  /** How often buffered lines are flushed; 0 leaves flushing to the caller. */
  readonly flushIntervalMs?: number;
  readonly header?: Readonly<Record<string, unknown>>;
}

/** Frame-tap signal types worth a line. The rest of the hub's traffic repeats a push. */
const DEVICE_SIGNAL_TYPES: ReadonlySet<LiveSignalEvent['type']> = new Set([
  'phase',
  'phaseflip',
  'rep',
  'set',
]);

export const JOURNAL_FORMAT_VERSION = 1;
export const DEFAULT_FLUSH_INTERVAL_MS = 1000;

export class SessionJournal {
  private buffer: string[] = [];
  private readonly now: () => number;
  private readonly timer: ReturnType<typeof setInterval> | undefined;
  private closed = false;
  private faultLogged = false;
  private faults = 0;

  constructor(private readonly options: SessionJournalOptions) {
    this.now = options.now ?? Date.now;
    this.append({
      kind: 'journal',
      event: 'opened',
      version: JOURNAL_FORMAT_VERSION,
      voiceText: false,
      ...options.header,
    });
    const interval = options.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL_MS;
    if (interval > 0) {
      this.timer = setInterval(() => this.flush(), interval);
      this.timer.unref();
    }
  }

  /** Write failures absorbed so far. */
  get faultCount(): number {
    return this.faults;
  }

  signal(event: LiveSignalEvent): void {
    if (!DEVICE_SIGNAL_TYPES.has(event.type)) return;
    // A set signal's own `kind` (started / ended) is stored as `event`, so it
    // cannot overwrite the line kind.
    const { t, kind, ...data } = event.data as unknown as Record<string, unknown>;
    const fields = { ...data, ...(kind === undefined ? {} : { event: kind }) };
    this.append(
      { kind: 'signal', type: event.type, ...fields },
      typeof t === 'number' ? t : undefined,
    );
  }

  push(event: { content: string; meta: Record<string, string> }): void {
    this.guard(() => {
      const fields: JournalPushFields = journalPush(event);
      this.append({ kind: 'push', ...fields });
    });
  }

  toolCall(call: JournalToolCall): void {
    this.append({ kind: 'tool', ...call });
  }

  /** Hand everything buffered to the sink in one write. */
  flush(): void {
    if (this.buffer.length === 0) return;
    const text = this.buffer.join('');
    this.buffer = [];
    try {
      this.options.sink.write(text);
    } catch (err) {
      this.noteFault(err);
    }
  }

  /** Write the closing line, flush and release the sink. Idempotent. */
  close(): void {
    if (this.closed) return;
    this.append({ kind: 'journal', event: 'closed', faults: this.faults });
    this.closed = true;
    if (this.timer !== undefined) clearInterval(this.timer);
    this.flush();
    this.guard(() => this.options.sink.close());
  }

  private append(fields: Record<string, unknown>, at?: number): void {
    if (this.closed) return;
    this.guard(() => {
      this.buffer.push(`${JSON.stringify({ t: at ?? this.now(), ...fields })}\n`);
    });
  }

  private guard(step: () => void): void {
    try {
      step();
    } catch (err) {
      this.noteFault(err);
    }
  }

  private noteFault(err: unknown): void {
    this.faults += 1;
    if (this.faultLogged) return;
    this.faultLogged = true;
    log.warn('session journal: a write failed; the workout is unaffected', err);
  }
}
