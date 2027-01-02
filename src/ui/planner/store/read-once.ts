// A store that answers the same question once (VW-1298). The coaching rules, the goal rules and the
// page itself each ask for the same rows, and nothing can change while one page is read.

import type { SessionStore } from '../../../store/types.js';

const IS_READ = /^(get|list|find|chapter)/;

/** For reading only: a write through it would leave the old answers standing. */
export function readOnce(store: SessionStore): SessionStore {
  const asked = new Map<string, Promise<unknown>>();
  return new Proxy(store, {
    get(target, name) {
      const found: unknown = Reflect.get(target, name);
      if (typeof found !== 'function') return found;
      if (!IS_READ.test(String(name))) {
        return () => {
          throw new Error(`a page that only reads called ${String(name)}`);
        };
      }
      return async (...args: unknown[]): Promise<unknown> => {
        const key = `${String(name)}${JSON.stringify(args)}`;
        const answer = asked.get(key) ?? (found.apply(target, args) as Promise<unknown>);
        asked.set(key, answer);
        const rows = await answer;
        // A caller may sort what it was given.
        return Array.isArray(rows) ? [...(rows as unknown[])] : rows;
      };
    },
  });
}
