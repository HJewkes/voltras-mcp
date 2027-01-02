// Which screens are too old to act on (VW-1143). Synthetic ids and times.
//
// MUTATION CONTROL: `freshness.test.mutations.json`.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadConfig } from '../../config.js';
import { startDashboardServer, type DashboardServerHandle } from '../../dashboard/server.js';
import { bootstrapState } from '../../state/bootstrap-state.js';
import type { ServerState } from '../../state/server-state.js';
import {
  FreshnessSchema,
  MAX_SCREEN_AGE_MS,
  readFreshness,
  staleReason,
  type Freshness,
  type FreshnessUnit,
} from '../freshness.js';
import { createDashboardControl } from '../release-load.js';

const NOW = 1_800_000_000_000;
const SHOWN: Freshness = {
  bootId: 'boot-1',
  sessionId: 'session-1',
  exercise: 'row',
  lastSetId: 'set-1',
  serverTime: NOW,
};

describe('staleReason', () => {
  it('accepts a screen that still matches', () => {
    expect(staleReason(SHOWN, SHOWN)).toBeNull();
  });

  it.each([
    ['bootId', { bootId: 'boot-2' }, 'server_restarted'],
    ['sessionId', { sessionId: 'session-2' }, 'session_changed'],
    ['sessionId, now closed', { sessionId: null }, 'session_changed'],
    ['exercise', { exercise: 'curl' }, 'exercise_changed'],
    ['lastSetId', { lastSetId: 'set-2' }, 'set_changed'],
    ['serverTime', { serverTime: NOW + MAX_SCREEN_AGE_MS + 1 }, 'screen_too_old'],
  ])('refuses when only %s has changed', (_field, change, reason) => {
    expect(staleReason(SHOWN, { ...SHOWN, ...change })).toBe(reason);
  });

  it('accepts a screen at exactly 10 s', () => {
    expect(MAX_SCREEN_AGE_MS).toBe(10_000);
    expect(staleReason(SHOWN, { ...SHOWN, serverTime: NOW + 10_000 })).toBeNull();
  });

  it.each([NOW + 1, Number.NaN])(
    'refuses a time this server cannot have sent: %s',
    (serverTime) => {
      expect(staleReason({ ...SHOWN, serverTime }, SHOWN)).toBe('screen_too_old');
    },
  );
});

function unit(session: object | undefined, closed: [setId: string, endedAt: string][] = []) {
  const records = closed.map(([setId, endedAt]) => ({ set: { setId, endedAt } }));
  return {
    live: { snapshotSession: () => session, snapshotCompletedSets: () => records },
  } as unknown as FreshnessUnit;
}

describe('readFreshness', () => {
  const read = (...units: FreshnessUnit[]) => readFreshness(units, 'boot-1', NOW);

  it('reads null for everything there is none of', () => {
    const nothing = { sessionId: null, exercise: null, lastSetId: null };
    expect(read(unit(undefined))).toEqual({ ...SHOWN, ...nothing });
  });

  it('takes the last set to close on any unit, not only the first', () => {
    const session = { sessionId: 'session-1', exerciseId: 'row' };
    const left = unit(session, [['set-1', '2026-01-01T10:00:00.000Z']]);
    const right = unit(session, [['set-2', '2026-01-01T10:00:01.000Z']]);
    expect(read(left, right)).toEqual({ ...SHOWN, lastSetId: 'set-2' });
    expect(read(right, left)).toEqual({ ...SHOWN, lastSetId: 'set-2' });
  });

  it('tells apart exercises known only by name', () => {
    const named = (exerciseName: string) => unit({ sessionId: 'session-1', exerciseName });
    expect(read(named('Row')).exercise).toBe('Row');
    expect(read(named('Curl')).exercise).toBe('Curl');
  });
});

describe('the snapshot', () => {
  let state: ServerState;
  let server: DashboardServerHandle;

  beforeEach(async () => {
    const env = { VOLTRA_ADAPTER: 'mock', VMCP_DB_PATH: ':memory:' };
    state = await bootstrapState(loadConfig(env));
    state.control = createDashboardControl(state.config, state);
    server = await startDashboardServer({ port: 0, state });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await server.close();
    await state.store.close();
  });

  async function readSnapshot(): Promise<{ freshness: Freshness | null }> {
    const response = await fetch(`http://127.0.0.1:${server.port}/api/snapshot`);
    return (await response.json()) as { freshness: Freshness | null };
  }

  it('carries what a command must send back, on this server clock', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(NOW);
    const { freshness } = await readSnapshot();
    expect(FreshnessSchema.parse(freshness)).toEqual({
      bootId: state.control?.bootId,
      sessionId: null,
      exercise: null,
      lastSetId: null,
      serverTime: NOW,
    });
  });

  it('is stale after a restart', async () => {
    const { freshness } = await readSnapshot();
    state.control = createDashboardControl(state.config, state);
    const { freshness: later } = await readSnapshot();
    expect(staleReason(freshness!, later!)).toBe('server_restarted');
  });

  it('carries none when no control is wired', async () => {
    delete state.control;
    expect((await readSnapshot()).freshness).toBeNull();
  });
});
