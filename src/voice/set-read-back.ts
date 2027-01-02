// When the line that reads back a set may play, and how much of it.
//
// A set is announced as ended before its cable is released (VW-1001), and a "stop" said over a
// line is mostly missed (VW-173). So the line waits a moment for every unit to read unloaded.

/** How long the full line may wait for the units to read unloaded. The owner's choice. */
export const READ_BACK_WAIT_MS = 3000;
const LOAD_POLL_MS = 100;

export interface ReadBackLookups {
  /** Whether every unit reads unloaded. */
  isUnloaded: () => boolean;
  /** Whether a set is being started, which loads the cable before `set_started` is published. */
  isSetStarting: () => boolean;
}

/** What to say when the speaker is free, or `null` to say nothing. */
export type LineAtTurn = () => string | null;

interface PendingLine {
  full: string;
  count: string;
  endedAt: number;
  isCancelled: boolean;
  say: (atTurn: LineAtTurn) => void;
}

export function countLine(reps: string | number): string {
  return Number(reps) === 1 ? '1 rep.' : `${String(reps)} reps.`;
}

/** Says one line for each set: the full one over slack cables, else the count, else nothing. */
export class SetReadBack {
  private readonly pending = new Set<PendingLine>();

  /** Without lookups every cable is taken to be loaded. */
  constructor(private readonly lookups?: ReadBackLookups) {}

  /** `say` is called once, when the line is due, and asks for its words when its turn comes. */
  setEnded(line: Pick<PendingLine, 'full' | 'count' | 'say'>): void {
    const pending = { ...line, endedAt: Date.now(), isCancelled: false };
    this.pending.add(pending);
    this.sayWhenDue(pending);
  }

  /** The next set loads the cable, so nothing about the last one is said any more. */
  setStarted(): void {
    for (const line of this.pending) line.isCancelled = true;
    this.pending.clear();
  }

  private sayWhenDue(line: PendingLine): void {
    if (line.isCancelled) return;
    if (this.isUnloaded() || !isInTime(line)) {
      line.say(() => this.wordsNow(line));
      return;
    }
    setTimeout(() => this.sayWhenDue(line), LOAD_POLL_MS).unref();
  }

  /** Asked when the speaker is free: other lines may have held this one up. */
  private wordsNow(line: PendingLine): string | null {
    this.pending.delete(line);
    if (line.isCancelled || this.lookups?.isSetStarting() === true) return null;
    return this.isUnloaded() && isInTime(line) ? line.full : line.count;
  }

  /** A load that cannot be read counts as loaded. */
  private isUnloaded(): boolean {
    try {
      return this.lookups?.isUnloaded() === true;
    } catch {
      return false;
    }
  }
}

function isInTime({ endedAt }: PendingLine): boolean {
  return Date.now() - endedAt < READ_BACK_WAIT_MS;
}
