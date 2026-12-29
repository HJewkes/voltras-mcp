// `listOwnerWorkingLoads` (VW-1207): one lift's loads over time, without its reps.

import { afterEach, beforeEach, expect, it } from 'vitest';

import type { SessionKind } from '../session-kind.js';
import { LOCAL_USER_ID, type StoredSet } from '../types.js';
import { openTestStore, type SessionStore } from './open-test-store.js';

let store: SessionStore;

beforeEach(() => {
  store = openTestStore();
});
afterEach(() => store.close());

async function lifted(
  day: string,
  weightLbs: number | undefined,
  extra: Partial<StoredSet> & { kind?: SessionKind } = {},
): Promise<void> {
  const { kind = 'training', ...changes } = extra;
  const startedAt = `2026-05-${day}T10:00:00.000Z`;
  const id = `${day}-${JSON.stringify(extra)}`;
  const { lifter } = changes;
  await store.putSession({ id, startedAt, kind, ...(lifter === undefined ? {} : { lifter }) });
  await store.putSet({
    id: `${id}-set`,
    sessionId: id,
    userId: LOCAL_USER_ID,
    exerciseId: 'bench',
    startedAt,
    endedAt: startedAt.replace('10:00', '10:05'),
    partial: false,
    setIndexInSession: 1,
    reps: [],
    ...(weightLbs === undefined ? {} : { weightLbs }),
    ...changes,
  });
}

const loads = async (filter: { startedBefore?: string; excludeSessionIds?: string[] } = {}) =>
  store.listOwnerWorkingLoads({ userId: LOCAL_USER_ID, exerciseId: 'bench', ...filter });

it('lists each working set with its end, oldest first, and one with no load as such', async () => {
  await lifted('08', 60);
  await lifted('01', undefined);
  expect(await loads()).toEqual([
    { endedAt: '2026-05-01T10:05:00.000Z' },
    { endedAt: '2026-05-08T10:05:00.000Z', weightLbs: 60 },
  ]);
});

it('leaves out a guest, a warm-up, bench work and another lift', async () => {
  await lifted('01', 50, { lifter: 'guest' });
  await lifted('02', 50, { setPurpose: 'warmup' });
  await lifted('03', 50, { kind: 'test' });
  await lifted('04', 50, { exerciseId: 'row' });
  expect(await loads()).toEqual([]);
});

it('leaves out the named sessions, and sets started at or after the cut-off', async () => {
  await lifted('01', 40);
  await lifted('08', 60);
  expect(await loads({ excludeSessionIds: ['01-{}'] })).toMatchObject([{ weightLbs: 60 }]);
  const startedBefore = '2026-05-08T10:00:00.000Z';
  expect(await loads({ startedBefore })).toMatchObject([{ weightLbs: 40 }]);
});
