import { describe, expect, it } from 'vitest';

import type { SessionStore } from '../../store/types.js';
import type { ServerState } from '../server-state.js';
import { withStore } from '../with-store.js';

const named = (name: string) => ({ name }) as unknown as SessionStore;
type Slice = Pick<ServerState, 'store' | 'slots' | 'isStopping'>;

function stateOn(store: SessionStore): Slice {
  return { store, slots: new Map() };
}

describe('withStore', () => {
  it('swaps the store in the view and leaves the real state alone', () => {
    const [outer, inner] = [named('outer'), named('inner')];
    const state = stateOn(outer);

    const view = withStore(state, inner);

    expect(view.store).toBe(inner);
    expect({ ...view }.store).toBe(inner);
    expect(state.store).toBe(outer);
  });

  it('shares every other field both ways', () => {
    const state = stateOn(named('outer'));
    const view = withStore(state, named('inner'));

    view.isStopping = true;

    expect(view.slots).toBe(state.slots);
    expect(state.isStopping).toBe(true);
  });
});
