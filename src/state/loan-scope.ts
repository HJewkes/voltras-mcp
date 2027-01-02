// The units as one loan sees them (VW-1143, VW-1166, VW-1301).
//
// A command is handed this state and has no other, so everything it calls can ask whether its own
// loan is over, however late it gets there. Nothing here follows a command from outside: a phone
// has no way to do that.

import type { ServerState } from './server-state.js';
import type { WriteLease } from './write-lease.js';

/** One loan. `revoked` is one-way: a handover that is later abandoned does not restore it. */
export interface Loan {
  readonly revoked: boolean;
}

/**
 * The same state, except that its lease knows this loan. It is a view and not a copy: what a
 * command sets on it is set for everyone, and a later change outside shows through.
 */
export function onLoan<S extends Pick<ServerState, 'lease'>>(state: S, loan: Loan): S {
  const lease = leaseOnLoan(state.lease, loan);
  return new Proxy(state, {
    get: (target, key) => (key === 'lease' ? lease : (Reflect.get(target, key) as unknown)),
    set: (target, key, value) => Reflect.set(target, key, value),
  });
}

/** Everything that is not about the loan goes to the real lease. */
function leaseOnLoan(lease: WriteLease, loan: Loan): WriteLease {
  const own: Pick<WriteLease, 'isOnLoan' | 'isLoanOver' | 'isTransferring'> = {
    isOnLoan: () => true,
    isLoanOver: () => loan.revoked,
    // For good once the loan is over. The counter alone would miss a handover that was abandoned
    // (it never moved) and one that ended before a handler took its fence (it has moved already).
    isTransferring: () => loan.revoked || lease.isTransferring(),
  };
  return new Proxy(lease, {
    get: (target, key) => {
      if (Object.hasOwn(own, key)) return own[key as keyof typeof own];
      const value: unknown = Reflect.get(target, key);
      return typeof value === 'function' ? (value.bind(target) as unknown) : value;
    },
  });
}
