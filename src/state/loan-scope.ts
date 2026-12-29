// The loan that the running code belongs to, if any (VW-1143, VW-1166).
//
// It follows a loan's body through every await, so a tool can tell that it runs for a command
// whose loan is over, however late it gets there. Code outside a loan never reads one.

import { AsyncLocalStorage } from 'node:async_hooks';

/** One loan. `revoked` is one-way: a handover that is later abandoned does not restore it. */
export interface Loan {
  revoked: boolean;
}

const scope = new AsyncLocalStorage<Loan>();

export function runOnLoan<T>(loan: Loan, body: () => Promise<T>): Promise<T> {
  return scope.run(loan, body);
}

/** Whether the caller runs on a loan, revoked or not. */
export function isOnLoan(): boolean {
  return scope.getStore() !== undefined;
}

/** Whether the caller runs on a loan that is over. It must change nothing more. */
export function isLoanRevoked(): boolean {
  return scope.getStore()?.revoked === true;
}
