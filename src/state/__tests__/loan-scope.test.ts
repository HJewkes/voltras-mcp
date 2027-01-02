// The state as one loan sees it (VW-1301).

import { describe, expect, it, vi } from 'vitest';

import { onLoan, type Loan } from '../loan-scope.js';
import type { ServerState } from '../server-state.js';
import { LOAN_LIMIT_MS, WriteLease } from '../write-lease.js';

function makeState() {
  const lease = new WriteLease({ mayBeLoaded: () => false });
  return { lease, startLinks: undefined } as unknown as ServerState;
}

/** Ask for a loan, and keep it until `giveBack` is called. */
function takeLoan({ lease }: ServerState): { loan: Loan; giveBack: () => Promise<unknown> } {
  let loan: Loan | undefined;
  let end = (): void => undefined;
  const done = lease.borrow((own) => {
    loan = own;
    return new Promise<void>((resolve) => (end = resolve));
  });
  const giveBack = () => {
    end();
    return done;
  };
  return { loan: loan!, giveBack };
}

describe('the state on a loan', () => {
  it('is the same state, and not a copy of it', () => {
    const state = makeState();
    const own = onLoan(state, { revoked: false });
    const links = new Map();
    own.startLinks = links as never;
    expect(state.startLinks).toBe(links);
    const channels = {} as ServerState['channels'];
    state.channels = channels;
    expect(own.channels).toBe(channels);
  });

  it('knows its loan, which the state itself does not', async () => {
    const state = makeState();
    const { loan, giveBack } = takeLoan(state);
    const { lease } = onLoan(state, loan);
    expect([lease.isOnLoan(), lease.isLoanOver(), lease.isTransferring()]).toEqual([
      true,
      false,
      false,
    ]);
    await giveBack();
    expect([lease.isOnLoan(), lease.isLoanOver(), lease.isTransferring()]).toEqual([
      true,
      true,
      true,
    ]);
    const { lease: shared } = state;
    expect([shared.isOnLoan(), shared.isLoanOver(), shared.isTransferring()]).toEqual([
      false,
      false,
      false,
    ]);
  });

  it('does not know of a loan before it or after it', async () => {
    const state = makeState();
    const first = takeLoan(state);
    const old = onLoan(state, first.loan).lease;
    await first.giveBack();
    const second = takeLoan(state);
    expect([old.isLoanOver(), onLoan(state, second.loan).lease.isLoanOver()]).toEqual([
      true,
      false,
    ]);
    await second.giveBack();
  });

  it('asks the real lease for everything else', () => {
    const state = makeState();
    const { lease } = onLoan(state, { revoked: false });
    state.lease.tryAcquire('coach');
    expect([lease.isHeldBy('coach'), lease.generation()]).toEqual([true, 1]);
    const heard = vi.fn();
    const stop = lease.onChange(heard);
    state.lease.beginTransfer();
    expect([lease.isTransferring(), heard.mock.calls.length]).toEqual([true, 1]);
    stop();
    state.lease.abortTransfer();
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it.each(['handover', 'time limit', 'units taken'])('is over after: %s', async (ending) => {
    vi.useFakeTimers();
    const state = makeState();
    const lent = state.lease.borrow(() => new Promise(() => undefined));
    lent.catch(() => undefined);
    const { loan } = state.lease as unknown as { loan: Loan };
    const own = onLoan(state, loan).lease;
    if (ending === 'handover') {
      state.lease.beginTransfer();
      state.lease.abortTransfer();
    }
    if (ending === 'units taken') state.lease.steal('other');
    if (ending === 'time limit') await vi.advanceTimersByTimeAsync(LOAN_LIMIT_MS);
    const isOver = own.isLoanOver();
    await vi.advanceTimersByTimeAsync(LOAN_LIMIT_MS);
    vi.useRealTimers();
    expect([isOver, own.isLoanOver()]).toEqual([true, true]);
  });
});
