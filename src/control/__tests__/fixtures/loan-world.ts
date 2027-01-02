// What a command waits on, for the lost-loan recording (VW-1301): the store, each unit's writes and
// its reports. Every wait takes a fixed time on the fake clock, so a loan can be ended in the middle
// of a chosen one, and two units that write side by side always do so in the same order.

import { vi } from 'vitest';

import type { ServerState, SlotState } from '../../../state/server-state.js';
import { LOAN_LIMIT_MS, type WriteLease } from '../../../state/write-lease.js';

export const ENDINGS = [
  'handover begun',
  'handover given up',
  'units taken',
  'time limit',
] as const;
/** Two that only a phone has (VW-1301). They are not in the recording, which is older. */
export const PHONE_ENDINGS = ['app left', 'frozen timer'] as const;
export type Ending = (typeof ENDINGS | typeof PHONE_ENDINGS)[number];

/** A moment to end the loan at, counted from the command's first wait on it. */
export interface Moment {
  atMs: number;
  /** The last write before it. A read is not named, so that one more read changes no recording. */
  phase: string;
}

const STORE_MS = 2;
/** The units differ, so that no two of their writes settle at once. */
const WRITE_MS: Readonly<Record<string, number>> = { left: 10, right: 14 };
/** Later than a whole cascade, so that every report falls in its read-back. */
const REPORT_MS = 200;
/** The phase before the first write. */
export const NOTHING_SENT = '';
const READ = /^(get|list|find|count|describe)/;

export const END: Record<Ending, (lease: WriteLease) => void> = {
  'handover begun': (lease) => lease.beginTransfer(),
  'handover given up': (lease) => {
    lease.beginTransfer();
    lease.abortTransfer();
  },
  'units taken': (lease) => void lease.steal('other'),
  // The lease does this one itself: the first waits are made longer until the time is up.
  'time limit': () => undefined,
  'app left': (lease) => lease.appLeft(),
  // The clock goes on and no timer does, so nobody is told.
  'frozen timer': () => void vi.setSystemTime(Date.now() + LOAN_LIMIT_MS),
};

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

interface Stop {
  at: Moment;
  ending: Ending;
}

/** Watches every wait and write of `state`, and ends the loan at `stop` if there is one. */
export class LoanWorld {
  readonly moments: Moment[] = [];
  /** What went out while the command had the units. */
  readonly written: string[] = [];
  private readonly after: string[] = [];
  /** Writes that have not settled, each with the unit or store it is on. */
  private readonly out = new Map<string, string>();
  private readonly slotBySession = new Map<string, string>();
  private readonly hooks = new Map<string, () => void>();
  private firstWaitAt: number | undefined;
  private atLoss: ReadonlyMap<string, string> | undefined;
  private hold = Promise.resolve();
  private begin = (): void => undefined;

  constructor(
    private readonly state: ServerState,
    private readonly stop?: Stop,
  ) {
    state.store = methodsOf(state.store, (...call) => this.storeCall(...call));
    for (const slot of state.slots.values()) watchUnit(slot, (...write) => this.write(...write));
    state.channels = { publish: (event) => this.hear(event), forSlot: () => state.channels };
    if (stop !== undefined) this.endAt(stop);
  }

  /** Run `act` before each call of this store method. */
  beforeStore(method: string, act: () => void): void {
    this.hooks.set(method, act);
  }

  /** What happened once the loan was over. Undefined when it never ended. */
  afterLoss(): string[] | undefined {
    if (this.atLoss === undefined) return undefined;
    return [...this.after, ...changes(this.atLoss, unitsNow(this.state))];
  }

  effect(what: string): string {
    const all = [...this.written, ...this.after];
    const times = all.filter((one) => one.replace(/ #\d+$/, '') === what).length;
    const label = times === 0 ? what : `${what} #${String(times + 1)}`;
    (this.atLoss === undefined ? this.written : this.after).push(label);
    return label;
  }

  /** One wait. `start` runs at once, as a call to the store or the radio does. */
  async wait<T>(ms: number, start: () => T): Promise<Awaited<T>> {
    const isOnLoan = this.state.lease.isLent();
    if (isOnLoan) this.noteFirstWait();
    const done = Promise.resolve(start());
    done.catch(() => undefined);
    await this.hold;
    await sleep(ms / 2);
    const phase = this.written.at(-1) ?? NOTHING_SENT;
    if (isOnLoan) this.moments.push({ atMs: Date.now() - this.firstWaitAt!, phase });
    await sleep(ms / 2);
    return done;
  }

  private endAt({ at, ending }: Stop): void {
    const { lease } = this.state;
    lease.onChange(() => (this.atLoss ??= unitsNow(this.state)));
    const first = new Promise<void>((resolve) => (this.begin = resolve));
    // Registered out here, so that whatever ends the loan does not run as part of it.
    void first
      .then(() => sleep(at.atMs))
      .then(() => {
        END[ending](lease);
        if (ending === 'frozen timer') this.atLoss ??= unitsNow(this.state);
      });
  }

  private noteFirstWait(): void {
    if (this.firstWaitAt !== undefined) return;
    this.firstWaitAt = Date.now();
    if (this.stop?.ending === 'time limit') this.hold = sleep(LOAN_LIMIT_MS - this.stop.at.atMs);
    this.begin();
  }

  private write(ms: number, name: string, on: string, start: () => unknown): Promise<unknown> {
    const busy = [...this.out.values()].filter((other) => other === on).length;
    const label = this.effect(busy === 0 ? name : `${name} (beside ${String(busy)} more)`);
    this.out.set(label, on);
    return this.wait(ms, start).finally(() => this.out.delete(label));
  }

  private storeCall(method: string, args: unknown[], start: () => unknown): Promise<unknown> {
    for (const { slotId, live } of this.state.slots.values()) {
      if (live.session !== undefined) this.slotBySession.set(live.session.sessionId, slotId);
    }
    this.hooks.get(method)?.();
    // The tap's own row only repeats the answer, and every tap writes one.
    if (READ.test(method) || isTapRow(args)) return this.wait(STORE_MS, start);
    const name = `store ${method}${describeRow(args, this.slotBySession)}`;
    return this.write(STORE_MS, name, 'store', start);
  }

  private hear({ meta }: { meta: Record<string, string> }): void {
    if (meta.event_type !== 'lease_lost') return;
    this.effect('the coach is told that it lost the units');
  }
}

type Write = (ms: number, name: string, on: string, start: () => unknown) => Promise<unknown>;

/** Every method of a unit's client is a write, except the ones that listen to it. */
function watchUnit(slot: SlotState, write: Write): void {
  const { slotId } = slot;
  slot.client = new Proxy(slot.client, {
    get: (target, key) => {
      const value: unknown = Reflect.get(target, key);
      if (typeof value !== 'function' || /^on[A-Z]/.test(String(key))) return value;
      return (...args: unknown[]) => {
        const name = [slotId, String(key), ...args.map(String)].join(' ');
        return write(WRITE_MS[slotId], name, slotId, () => value.apply(target, args) as unknown);
      };
    },
  });
}

type StoreCall = (method: string, args: unknown[], start: () => unknown) => unknown;

function methodsOf<S extends object>(store: S, call: StoreCall): S {
  return new Proxy(store, {
    get: (target, key) => {
      const value: unknown = Reflect.get(target, key);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) =>
        call(String(key), args, () => value.apply(target, args) as unknown);
    },
  });
}

const isTapRow = ([row]: unknown[]): boolean =>
  String((row as { actionId?: string } | undefined)?.actionId).startsWith('tap-');

/** Ids are new on every run, so a row is named by the unit whose session it belongs to. */
function describeRow([row]: unknown[], sessions: ReadonlyMap<string, string>): string {
  if (typeof row !== 'object' || row === null) return '';
  const { id, sessionId, endedAt } = row as Record<string, string | undefined>;
  const unit = sessions.get(sessionId ?? id ?? '');
  const isEnd = id !== undefined && sessionId === undefined && endedAt !== undefined;
  return `${unit === undefined ? '' : ` ${unit}`}${isEnd ? ', ended' : ''}`;
}

/** What a screen shows of each unit, which a command may change without a write. */
function unitsNow(state: ServerState): Map<string, string> {
  const entries = [...state.slots.values()].map(({ slotId, live: { session, set } }) => {
    const shown = session === undefined ? 'no session' : `session on ${String(session.exerciseId)}`;
    return [slotId, set === undefined ? shown : `${shown}, set open`] as const;
  });
  return new Map(entries);
}

function changes(from: ReadonlyMap<string, string>, to: ReadonlyMap<string, string>): string[] {
  return [...to].flatMap(([slotId, now]) =>
    from.get(slotId) === now ? [] : [`${slotId} now shows: ${now}`],
  );
}

/** Report each setting `REPORT_MS` after its write, as a wait the loan can end in. */
export const reportLater = (world: () => LoanWorld) => (report: () => void) =>
  void world()
    .wait(REPORT_MS, () => undefined)
    .then(report);
