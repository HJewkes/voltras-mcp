// The device write-lease (VMCP-01.61).
//
// Exactly one client may drive the device at a time. Everyone else keeps every
// READ tool — see `TOOL_ACCESS` in `tool-registry.ts` — so an observer session
// can watch a live set, read history, and check server health without holding
// anything.
//
// GRANULARITY: one lease covers the whole device, not one per slot. Bilateral
// cascade drives both slots together, and noble imposes a process-wide BLE
// write mutex that the passive scanner already respects
// (`server-state.ts`, `passiveScan`), so per-slot leasing would be a
// granularity the hardware does not actually have.
//
// This class does no I/O and takes an injected clock. Its one timer is the limit
// on a loan (`LOAN_LIMIT_MS`), and every check of a loan reads the clock as well,
// because a phone stops timers while the app is away. Expiry is
// evaluated lazily on each call rather than driven by a `setInterval`, which
// keeps it deterministic under test and means a lease can never expire between
// the check and the use.
//
// With a single stdio client — today's only shape — the first WRITE call
// acquires and nothing ever contends, so behaviour is unchanged.

import { quietTimer } from '../host/timers.js';
import { UserFacingError } from '../user-facing-error.js';
import type { ClientId } from '../client-connection.js';
import { DeviceCommandGate } from './device-command-gate.js';
import type { Loan } from './loan-scope.js';

/**
 * How long a holder may sit idle before another client may take the lease
 * without forcing.
 *
 * An active set PINS the lease (see `isPinned`), so this governs only
 * "connected, holding, doing nothing". It therefore has to outlast a long rest
 * period plus model thinking time — hence minutes, not seconds. Fifteen is a
 * first pick, not a measured one; VW-68 tracks it as an open question.
 */
export const DEFAULT_LEASE_IDLE_MS = 15 * 60 * 1000;

/**
 * How long a loan may be out before it is revoked (VW-1166).
 *
 * A Bluetooth write has no timeout of its own, so a body can wait on one forever. The limit is
 * above the slowest command that still works: "End workout" when a rep opened a set on each of
 * two units after the check. Each unit may take 4 s to confirm its stop (2 s, then 2 s after a
 * re-read), one unit after the other, and the store may wait 5 s for a lock: 13 s. A cascade
 * waits 2 s for the mode and 1 s for the read-back. The rest is room for the writes.
 */
export const LOAN_LIMIT_MS = 20_000;

export interface LeaseHolder {
  clientId: ClientId;
  /** Epoch ms at which this client took the lease. */
  acquiredAt: number;
  /** Epoch ms of the holder's most recent WRITE call. */
  lastActivityAt: number;
}

/** Granted: the caller now holds the lease. */
export interface LeaseGranted {
  ok: true;
  holder: LeaseHolder;
  /** True when the grant took the lease from a different client. */
  stolen: boolean;
}

/** Denied: someone else holds it, and is not idle enough to displace. */
export interface LeaseDenied {
  ok: false;
  holder: LeaseHolder;
  /** True when the device is engaged — a steal must surrender it first. */
  pinned: boolean;
  /** How long the holder has held it, off the injected clock (testable). */
  heldForMs: number;
  /** True when denied because a handover is mid-flight, not because of a holder. */
  transferring?: boolean;
}

export type LeaseDecision = LeaseGranted | LeaseDenied;

/** Why a loan was refused. Nothing ran. */
export type LoanRefusal =
  | 'engaged'
  | 'transferring'
  | 'command_in_flight'
  | 'already_lent'
  | 'app_left';

/** The lease's own side of a loan. Only the lease may end one. */
class OwnLoan implements Loan {
  private readonly lentAt: number;
  private isOver = false;
  private wasLate = false;

  constructor(
    private readonly now: () => number,
    /** Ends this loan, and everything that waits on it, as the timer does. */
    private readonly expire: (loan: OwnLoan) => void,
  ) {
    this.lentAt = now();
  }

  get revoked(): boolean {
    if (!this.isOver && this.isLate()) this.expire(this);
    return this.isOver;
  }

  /**
   * Whether the limit has passed by the clock. A clock that was set back says nothing about how long
   * it took, so that counts as late too. Once late, always late.
   */
  isLate(): boolean {
    const lentForMs = this.now() - this.lentAt;
    this.wasLate ||= lentForMs < 0 || lentForMs >= LOAN_LIMIT_MS;
    return this.wasLate;
  }

  end(): void {
    this.isOver = true;
  }

  /** Settles {@link WriteLease.borrow} without its body, which cannot be stopped. */
  giveUp: (reason: Error) => void = () => undefined;
}

export type LoanResult<T> = { ok: true; value: T } | { ok: false; reason: LoanRefusal };

/** Raised by {@link WriteLease.borrow} at the limit. The body may have changed something. */
export class LoanExpiredError extends UserFacingError {
  readonly code = 'LOAN_EXPIRED';

  constructor() {
    super('This took too long and was given up, so it is not confirmed. Check the units.');
    this.name = 'LoanExpiredError';
  }
}

/** Raised by {@link WriteLease.borrow} when the app was left. The body may have changed something. */
export class AppLeftError extends UserFacingError {
  readonly code = 'APP_LEFT';

  constructor() {
    super('The app was left before this was done, so it is not confirmed. Check the units.');
    this.name = 'AppLeftError';
  }
}

/** Raised when a transfer is begun while one is already in progress. */
export class TransferInProgressError extends UserFacingError {
  constructor() {
    super('a lease transfer is already in progress');
    this.name = 'TransferInProgressError';
  }
}

export interface WriteLeaseOptions {
  /** Injected clock. Defaults to `Date.now`. */
  now?: () => number;
  /** Idle window before a holder can be displaced without forcing. */
  idleTimeoutMs?: number;
  /**
   * Whether a set is currently in progress. The lease asks rather than being
   * told, so it cannot drift out of sync with the real set lifecycle: there is
   * no `set.start` hook to forget to call, and a set that ends by device
   * (rather than by `set.end`) unpins automatically.
   */
  isPinned?: () => boolean;
  /**
   * Whether any unit is in use or may hold a load, `unknown` included. Wider
   * than `isPinned`, which leaves out an offline unit so that it cannot hold a
   * lease forever. Without it every loan is refused.
   */
  mayBeLoaded?: () => boolean;
}

export class WriteLease {
  private holder: LeaseHolder | null = null;
  /**
   * Set while a handover is surrendering the device.
   *
   * Surrender is seconds of async BLE work. Without this, the outgoing holder
   * keeps passing `tryAcquire` for that whole window and can re-engage the
   * motor AFTER the surrender unloaded — handing the incoming client a lease
   * over a device it believes is slack, with a person attached to it. So the
   * transfer window denies EVERYONE, including the current holder.
   *
   * The load-reducing tools are exempt from the guard entirely, so an emergency
   * unload still works while frozen.
   */
  private transferring = false;
  /**
   * Monotonic lease epoch (VMCP-01.65). Bumped on every grant and every clear,
   * so a multi-step writer can capture it before its first BLE write and prove,
   * after an await, that the device is still the one it was given.
   *
   * A counter rather than the holder name because a release followed by the
   * SAME client re-acquiring is still a new epoch — the device was surrendered
   * in between, and an in-flight write from before that surrender must not
   * land.
   */
  private generationCounter = 0;
  /**
   * Listeners notified whenever the epoch moves or the transfer flag flips
   * (VW-200).
   *
   * A blocking tool cannot poll the epoch — it is parked on a timer for
   * seconds or minutes. Rather than give it a second clock to tick against,
   * the lease tells it. The listener carries no arguments on purpose: it is a
   * "look again" nudge, and the fence re-reads {@link generation} and
   * {@link isTransferring} itself, so there is still exactly one source of
   * truth for whether a write is authorised.
   */
  private readonly watchers = new Set<() => void>();
  private readonly now: () => number;
  private readonly idleTimeoutMs: number;
  private readonly isPinned: () => boolean;
  private readonly mayBeLoaded: () => boolean;
  /** The device commands running now; a loan waits for none of them, it is refused. */
  readonly commands = new DeviceCommandGate();
  /** The loan that is out, if any. See {@link borrow}. */
  private loan: OwnLoan | null = null;
  /** See {@link appLeft}. */
  private isLeft = false;

  constructor(options: WriteLeaseOptions = {}) {
    this.now = options.now ?? Date.now;
    this.idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_LEASE_IDLE_MS;
    this.isPinned = options.isPinned ?? ((): boolean => false);
    this.mayBeLoaded = options.mayBeLoaded ?? ((): boolean => true);
  }

  /**
   * Current holder, or `null` when free. Expires an idle holder first, so this
   * is a MUTATING read — use {@link peek} from anything classified `read`.
   */
  status(): LeaseHolder | null {
    this.expireIfIdle();
    return this.holder === null ? null : { ...this.holder };
  }

  /**
   * Current holder without expiring an idle one.
   *
   * `server.health` and `system.lease_status` are classified `read`, whose
   * contract is "touches no shared mutable state". Routing them through
   * `status()` would let an observer's polling decide WHEN a holder record
   * disappears. The answers differ only for a holder already past the idle
   * timeout, which the next `tryAcquire` expires anyway.
   */
  peek(): LeaseHolder | null {
    if (this.holder === null) return null;
    // Report what a write would actually see. Without this, `server.health`
    // names a holder that the very next `tryAcquire` would expire, and the
    // model relays "client-a holds the device" about a dead lease.
    if (this.wouldExpire()) return null;
    return { ...this.holder };
  }

  /**
   * Current lease epoch. Never decreases; a change means the device changed
   * hands (or was let go) since the value was read. See `lease-fence.ts`.
   */
  generation(): number {
    return this.generationCounter;
  }

  /**
   * Subscribe to lease changes; returns the unsubscribe handle.
   *
   * Fires on every grant, every release, and both edges of a transfer — i.e.
   * every event that can make a fence stop being intact. Listeners must not
   * throw: one bad subscriber would strand the rest.
   */
  onChange(listener: () => void): () => void {
    // Its own entry, so that one listener added twice is told twice and dropped once.
    const watcher = (): void => listener();
    this.watchers.add(watcher);
    return (): void => {
      this.watchers.delete(watcher);
    };
  }

  private notifyWatchers(): void {
    for (const watcher of [...this.watchers]) {
      try {
        watcher();
      } catch {
        // A listener that throws must not stop the lease from changing hands.
      }
    }
  }

  /** Whether the holder is past the idle window and unpinned — no mutation. */
  private wouldExpire(): boolean {
    if (this.holder === null) return false;
    // Expiry moves the counter, which would cut the loan and the holder's rest short.
    if (this.isLent()) return false;
    if (this.isPinned()) return false;
    return this.now() - this.holder.lastActivityAt >= this.idleTimeoutMs;
  }

  /** Whether `clientId` currently holds the lease. */
  isHeldBy(clientId: ClientId): boolean {
    this.expireIfIdle();
    return this.holder?.clientId === clientId;
  }

  /**
   * Take the lease for `clientId`, or report who is in the way.
   *
   * Granted when the lease is free, already held by this client (a no-op
   * refresh), or held by a client that has been idle past the timeout without
   * a set in progress. Never grants by displacing an active holder — that is
   * {@link steal}, which the caller must safety-unload before.
   */
  tryAcquire(clientId: ClientId): LeaseDecision {
    if (this.transferring) {
      // Deny everyone mid-handover, the outgoing holder included.
      return {
        ok: false,
        holder: this.holder ?? { clientId: 'transferring', acquiredAt: 0, lastActivityAt: 0 },
        pinned: this.isPinned(),
        heldForMs: 0,
        transferring: true,
      };
    }
    this.expireIfIdle();
    if (this.holder === null) {
      return { ok: true, holder: this.grant(clientId), stolen: false };
    }
    if (this.holder.clientId === clientId) {
      this.holder.lastActivityAt = this.now();
      return { ok: true, holder: { ...this.holder }, stolen: false };
    }
    return {
      ok: false,
      holder: { ...this.holder },
      pinned: this.isPinned(),
      heldForMs: this.now() - this.holder.acquiredAt,
    };
  }

  /**
   * Transfer the lease to `clientId` regardless of the current holder.
   *
   * SAFETY: when a set is in progress the caller MUST unload the device before
   * calling this. Handing motor control to another session mid-rep, with a
   * person attached to the cable, is a physical hazard rather than a
   * data-consistency one — this class cannot enforce that, so
   * `lease-tools.ts` owns the ordering.
   */
  steal(clientId: ClientId): LeaseGranted {
    const previous = this.holder;
    this.transferring = false;
    const holder = this.grant(clientId);
    // The loan is revoked, so a body still winding down must not lock out the new holder.
    this.loan = null;
    return {
      ok: true,
      holder,
      stolen: previous !== null && previous.clientId !== clientId,
    };
  }

  /**
   * Freeze the lease for the duration of a handover, so nobody — not even the
   * current holder — can drive the device while it is being surrendered.
   *
   * Must be paired with {@link steal} (completes the transfer) or
   * {@link abortTransfer} (restores the previous holder). Throws rather than
   * queueing when a transfer is already running: two concurrent forced
   * acquires would otherwise both surrender and both steal, and the loser
   * would be told it succeeded.
   */
  beginTransfer(): void {
    if (this.transferring) throw new TransferInProgressError();
    this.transferring = true;
    this.revokeLoan();
    this.notifyWatchers();
  }

  /** Abandon a transfer, leaving the previous holder in place. */
  abortTransfer(): void {
    this.transferring = false;
    this.notifyWatchers();
  }

  /**
   * Whether the caller must not write because the device is changing hands. On a
   * loan that is over this stays true for good, see `loan-scope.ts`.
   */
  isTransferring(): boolean {
    return this.transferring;
  }

  /** Whether the caller runs on a loan, over or not. Only a command's own state says so. */
  isOnLoan(): boolean {
    return false;
  }

  /** Whether the caller runs on a loan that is over. It must change nothing more. */
  isLoanOver(): boolean {
    return false;
  }

  /**
   * Lend the device to `body` without taking the lease (VW-1143). The body must reach the units
   * through `onLoan(state, loan)` and nothing else, as `control/run-command.ts` does.
   *
   * The holder and the counter do not move, so the holder's running
   * `timer.wait` survives. While the loan is out the holder's device commands
   * are refused (`lease-guard.ts`); the load-reducing tools are not. A handover
   * revokes the loan, and every fence the body holds or takes then trips.
   *
   * So does {@link LOAN_LIMIT_MS}, by a timer and by the clock: whichever is noticed first. And so
   * does {@link appLeft}. The body cannot be stopped, so this rejects with
   * {@link LoanExpiredError} or {@link AppLeftError} and leaves it behind: the holder's commands are accepted
   * again at once, and whatever the body still tries finds its loan over. But a unit's writes
   * go out in turn, so on a unit whose write hangs every later one waits, a release included.
   */
  async borrow<T>(body: (loan: Loan) => Promise<T>): Promise<LoanResult<T>> {
    const reason = this.loanRefusal();
    if (reason !== null) return { ok: false, reason };
    const expire = (late: OwnLoan): void => this.cutShort(late, new LoanExpiredError());
    // One whose time is up, but whose frozen timer has not said so.
    if (this.loan !== null) expire(this.loan);
    const loan = new OwnLoan(this.now, expire);
    this.loan = loan;
    const givenUp = new Promise<never>((_resolve, reject) => (loan.giveUp = reject));
    const timer = quietTimer(setTimeout(() => expire(loan), LOAN_LIMIT_MS));
    try {
      return { ok: true, value: await Promise.race([body(loan), givenUp]) };
    } finally {
      clearTimeout(timer);
      this.endLoan(loan);
    }
  }

  /** A write the body left running is not covered once the loan is back. */
  private endLoan(loan: OwnLoan): void {
    loan.end();
    if (this.loan === loan) this.loan = null;
  }

  /** End a loan while its body runs: its waits are cut short, and its caller hears at once. */
  private cutShort(loan: OwnLoan, reason: Error): void {
    this.endLoan(loan);
    this.notifyWatchers();
    loan.giveUp(reason);
  }

  /** Whether a loan is out. One whose time is up is not, even if its timer was frozen. */
  isLent(): boolean {
    return this.loan !== null && !this.loan.isLate();
  }

  /**
   * The phone app is no longer in front (VW-1301). A loan that is out ends at once, and no other is
   * given until {@link appReturned}: a tap may still be on its way here. This sends nothing, so a
   * load stays as it is. A release needs no loan, so it goes on working.
   *
   * Call it on every such change; a second call does nothing more. If the phone stops the app before
   * it can call, the clock still ends the loan.
   */
  appLeft(): void {
    this.isLeft = true;
    if (this.loan !== null) this.cutShort(this.loan, new AppLeftError());
  }

  /** The app is in front again and has asked every unit what it holds. An ended loan stays ended. */
  appReturned(): void {
    this.isLeft = false;
  }

  /** Whether the app was left and has not returned. */
  isAppLeft(): boolean {
    return this.isLeft;
  }

  private loanRefusal(): LoanRefusal | null {
    if (this.transferring) return 'transferring';
    if (this.isLeft) return 'app_left';
    if (this.isLent()) return 'already_lent';
    if (this.commands.isBusy()) return 'command_in_flight';
    return this.mayBeLoaded() ? 'engaged' : null;
  }

  private revokeLoan(): void {
    this.loan?.end();
  }

  /**
   * Release the lease if `clientId` holds it. Returns whether it did.
   * A non-holder calling this is a no-op, not an error — releasing something
   * you do not hold is already the state you asked for.
   */
  release(clientId: ClientId): boolean {
    if (this.holder?.clientId !== clientId) return false;
    this.clearHolder();
    return true;
  }

  /**
   * Drop the lease because a client went away (socket close / stdio EOF).
   *
   * Mechanically identical to {@link release} — the distinction is at the CALL
   * SITE, not here: `system.lease_release` surrenders an engaged device before
   * releasing, whereas the disconnect path in `ClientConnection.close` has to
   * surrender it too but cannot ask the departed client's permission.
   */
  releaseOnDisconnect(clientId: ClientId): boolean {
    return this.release(clientId);
  }

  private grant(clientId: ClientId): LeaseHolder {
    const at = this.now();
    this.holder = { clientId, acquiredAt: at, lastActivityAt: at };
    this.generationCounter += 1;
    this.revokeLoan();
    this.notifyWatchers();
    return { ...this.holder };
  }

  /** Drop the holder and open a new epoch. */
  private clearHolder(): void {
    this.holder = null;
    this.generationCounter += 1;
    this.revokeLoan();
    this.notifyWatchers();
  }

  /**
   * Drop an idle holder so the lease is takeable again. A set in progress pins
   * the lease unconditionally — a lifter mid-set is not "idle" just because
   * the model has not issued a tool call recently.
   */
  private expireIfIdle(): void {
    if (this.wouldExpire()) this.clearHolder();
  }
}
