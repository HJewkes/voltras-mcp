// The snapshot outside the web server (VW-1301): its number follows the order the live state was
// read in, however long the store takes, and the route sends it unchanged.
//
// MUTATION CONTROL: `snapshot-builder.test.mutations.json`.

import { describe, expect, it } from 'vitest';

import type { ActiveSession } from '../../state/live-state.js';
import { startDashboardServer, type DashboardServerState } from '../server.js';
import { buildSnapshotWithRev } from '../snapshot-builder.js';

const SESSION: ActiveSession = {
  sessionId: 'sess-1',
  startedAt: '2026-05-09T12:00:00.000Z',
  exerciseId: 'cable-row',
  setIds: [],
  status: 'active',
};

/** One unit in a session. `weightLbs` is its live reading; each card read waits its turn. */
function makeState() {
  const unit = { weightLbs: 40 };
  const waiting: (() => void)[] = [];
  let isHeld = false;
  const state: DashboardServerState = {
    slots: new Map([
      [
        'left',
        {
          live: {
            snapshotDevice: () => ({ connected: true, weightLbs: unit.weightLbs }),
            snapshotSession: () => SESSION,
            snapshotSet: () => undefined,
          },
        },
      ],
    ]),
    store: {
      listSessions: () => Promise.resolve([]),
      listExerciseSetups: async () => {
        if (isHeld) await new Promise<void>((resolve) => waiting.push(resolve));
        return [];
      },
    },
    exercises: { getById: () => ({ name: 'Cable Row', muscleGroups: ['back'] }) },
  };
  const hold = (held: boolean) => void (isHeld = held);
  return { state, unit, hold, releaseAll: () => waiting.splice(0).forEach((go) => go()) };
}

describe('buildSnapshotWithRev', () => {
  it('numbers a slow snapshot below one whose live state was read later', async () => {
    const { state, unit, hold, releaseAll } = makeState();
    hold(true);
    const slow = buildSnapshotWithRev(state);
    hold(false);
    unit.weightLbs = 60;
    const later = await buildSnapshotWithRev(state);
    releaseAll();
    const earlier = await slow;

    expect(earlier.devices[0].device.weightLbs).toBe(40);
    expect(later.devices[0].device.weightLbs).toBe(60);
    expect(earlier.rev).toBeLessThan(later.rev);
  });

  it('is what GET /api/snapshot sends, byte for byte, with the next number', async () => {
    const { state } = makeState();
    const server = await startDashboardServer({ port: 0, state });
    try {
      const built = await buildSnapshotWithRev(state);
      const response = await fetch(`http://127.0.0.1:${server.port}/api/snapshot`);
      expect(await response.text()).toBe(JSON.stringify({ ...built, rev: built.rev + 1 }));
    } finally {
      await server.close();
    }
  });
});
