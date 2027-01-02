// The same state with another store in it, for code that runs inside a store transaction (VW-1301).

import type { SessionStore } from '../store/types.js';
import type { ServerState } from './server-state.js';

/**
 * `state`, except that its `store` is `store`. Every other field is read from and written to the
 * real state, so a handler's change to the process state is not lost with the transaction's view.
 */
export function withStore<S extends Pick<ServerState, 'store'>>(state: S, store: SessionStore): S {
  return new Proxy(state, {
    get: (target, key) => (key === 'store' ? store : Reflect.get(target, key)),
  });
}
