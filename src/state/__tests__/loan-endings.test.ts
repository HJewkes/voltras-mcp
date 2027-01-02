// The two ends of a loan that a phone needs (VW-1301): by the clock, and when the app is left.
//
// The clock is set by hand and the timers are fake, so that one can go on without the other, as on
// a phone that stops an app's timers while another app is in front.
//
// MUTATION CONTROL: `loan-endings.test.mutations.json`.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fence } from '../lease-fence.js';
import { onLoan, type Loan } from '../loan-scope.js';
import type { ServerState } from '../server-state.js';
import {
  AppLeftError,
  LOAN_LIMIT_MS,
  LoanExpiredError,
  TransferInProgressError,
  WriteLease,
} from '../write-lease.js';

let clock: number;
let lease: WriteLease;

beforeEach(() => {
  vi.useFakeTimers();
  clock = 1_000_000;
  lease = new WriteLease({ now: () => clock, mayBeLoaded: () => false });
});
afterEach(() => void vi.useRealTimers());

/** A loan whose body never ends by itself. `settled` is set when its caller hears. */
function takeLoan() {
  const out: { loan?: Loan; settled?: unknown } = {};
  const body = (loan: Loan) => {
    out.loan = loan;
    return new Promise<never>(() => undefined);
  };
  lease.borrow(body).then(
    (result) => (out.settled = result),
    (err: unknown) => (out.settled = err),
  );
  const state = { lease, channels: { forSlot: vi.fn() } } as unknown as ServerState;
  return { out, state: onLoan(state, out.loan!) };
}

const tick = () => vi.advanceTimersByTimeAsync(0);

describe('the limit, by the clock', () => {
  it('ends a loan at 20 seconds and not before, with no timer', async () => {
    const { out, state } = takeLoan();
    clock += LOAN_LIMIT_MS - 1;
    expect([state.lease.isLoanOver(), lease.isLent()]).toEqual([false, true]);
    clock += 1;
    expect([state.lease.isLoanOver(), lease.isLent()]).toEqual([true, false]);
    await tick();
    expect(out.settled).toBeInstanceOf(LoanExpiredError);
  });

  it('still ends it by the timer when nothing asks', async () => {
    const { out } = takeLoan();
    await vi.advanceTimersByTimeAsync(LOAN_LIMIT_MS - 1);
    expect(out.settled).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(out.settled).toBeInstanceOf(LoanExpiredError);
  });

  it('stops the next write, and cuts short what the command waits on', () => {
    const { state } = takeLoan();
    const held = fence(state, 'test');
    const waiting = held.signal();
    clock += LOAN_LIMIT_MS;
    expect(held.intact()).toBe(false);
    expect(() => held.check('left')).toThrow('stopped partway');
    expect(waiting.aborted).toBe(true);
  });

  it('gives the units to the next command, and not back to the late one', async () => {
    const first = takeLoan();
    clock += LOAN_LIMIT_MS;
    const second = takeLoan();
    await tick();
    expect(first.out.settled).toBeInstanceOf(LoanExpiredError);
    expect([first.state.lease.isLoanOver(), second.state.lease.isLoanOver()]).toEqual([
      true,
      false,
    ]);
    expect(lease.isLent()).toBe(true);
  });

  it('stays over when the clock is set back, and ends when it is set back during the loan', () => {
    const late = takeLoan();
    clock += LOAN_LIMIT_MS;
    expect(lease.isLent()).toBe(false);
    clock -= LOAN_LIMIT_MS;
    expect([lease.isLent(), late.state.lease.isLoanOver()]).toEqual([false, true]);
    const next = takeLoan();
    clock -= 60_000;
    expect(next.state.lease.isLoanOver()).toBe(true);
  });
});

describe('leaving the app', () => {
  it('ends the loan at once and tells its caller, and returning does not restore it', async () => {
    const { out, state } = takeLoan();
    const waiting = fence(state, 'test').signal();
    lease.appLeft();
    expect([state.lease.isLoanOver(), waiting.aborted, lease.isLent()]).toEqual([
      true,
      true,
      false,
    ]);
    await tick();
    expect(out.settled).toBeInstanceOf(AppLeftError);
    lease.appReturned();
    expect(state.lease.isLoanOver()).toBe(true);
  });

  it('gives no loan until the app has returned, and runs nothing', async () => {
    const body = vi.fn(() => Promise.resolve('done'));
    lease.appLeft();
    lease.appLeft();
    expect(await lease.borrow(body)).toEqual({ ok: false, reason: 'app_left' });
    expect(body).not.toHaveBeenCalled();
    lease.appReturned();
    expect(await lease.borrow(body)).toEqual({ ok: true, value: 'done' });
  });

  it('leaves the holder, its counter and a handover alone', () => {
    lease.tryAcquire('coach');
    const before = lease.generation();
    lease.beginTransfer();
    lease.appLeft();
    expect([lease.isHeldBy('coach'), lease.generation()]).toEqual([true, before]);
    expect(() => lease.beginTransfer()).toThrow(TransferInProgressError);
  });
});
