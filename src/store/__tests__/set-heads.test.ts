// `listSetHeads` and `getReportedRirs` (VW-1298): a whole history without its rep rows.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { rep } from '../../docs/personas/rep.js';
import { RIR_FOUR_OR_MORE } from '../../schemas/set.js';
import type { SessionKind } from '../session-kind.js';
import { LOCAL_USER_ID, type StoredSet } from '../types.js';
import { openTestStore, type SessionStore } from './open-test-store.js';

let store: SessionStore;
beforeEach(() => {
  store = openTestStore();
});
afterEach(() => store.close());

async function lifted(
  id: string,
  day: string,
  { kind = 'training', ...changes }: Partial<StoredSet> & { kind?: SessionKind } = {},
): Promise<void> {
  const startedAt = `2026-05-${day}T10:00:00.000Z`;
  const { lifter } = changes;
  await store.putSession({
    ...{ id: `on-${id}`, startedAt, kind },
    ...(lifter === undefined ? {} : { lifter }),
  });
  await store.putSet({
    ...{ id, sessionId: `on-${id}`, userId: LOCAL_USER_ID, exerciseId: 'bench' },
    ...{ startedAt, endedAt: startedAt.replace('10:00', '10:05'), partial: false },
    reps: [rep(id, 0, 0.5), rep(id, 1, 0.4)],
    ...changes,
  });
}

const ids = async (filter: Parameters<SessionStore['listSetHeads']>[0]): Promise<string[]> =>
  (await store.listSetHeads(filter)).map(({ id }) => id);

describe('set heads', () => {
  it('hold what the whole set holds, and how many reps it has', async () => {
    await lifted('full', '01', {
      ...{ weightLbs: 60, chainsLbs: 10, damperLevel: 2, trainingMode: 'Weight Training' },
      ...{ setPurpose: 'warmup', purposeStated: true, side: 'left', limb: 'right' },
      ...{ coupling: 'rigid', bilateralGroupId: 'pair', deviceId: 'unit', source: 'imported' },
      ...{ firmwareRepCount: 3, firmwareRepsJson: '[{"ts":1}]' },
    });
    const logged = {
      capture: 'logged',
      loggedReps: 8,
      statedRir: 2,
      reps: [] as StoredSet['reps'],
    };
    await lifted('logged', '02', { ...logged, capture: 'logged', loadBasis: 'dumbbell_each' });

    for (const head of await store.listSetHeads({})) {
      const { reps, ...whole } = (await store.getSet(head.id))!;
      const { reps: counted, ...rest } = head;
      expect(whole).toMatchObject(rest);
      expect(counted).toEqual({ length: reps.length });
    }
    const [full, byHand] = await store.listSetHeads({});
    expect(Object.keys(full!)).toHaveLength(22);
    expect(byHand).toMatchObject({ loggedReps: 8, statedRir: 2, loadBasis: 'dumbbell_each' });
  });

  it('leave out a guest and bench work', async () => {
    await lifted('mine', '01');
    await lifted('guest', '02', { lifter: 'guest' });
    await lifted('bench-work', '03', { kind: 'test' });
    expect(await ids({})).toEqual(['mine']);
  });

  it('come oldest first, by lift, by session and by date', async () => {
    await lifted('late', '20');
    await lifted('early', '01');
    await lifted('row', '10', { exerciseId: 'row' });
    expect(await ids({})).toEqual(['early', 'row', 'late']);
    expect(await ids({ exerciseId: 'bench' })).toEqual(['early', 'late']);
    expect(await ids({ sessionId: 'on-row' })).toEqual(['row']);
    expect(await ids({ from: '2026-05-10T10:00:00.000Z' })).toEqual(['row', 'late']);
    expect(await ids({ to: '2026-05-10T10:00:00.000Z' })).toEqual(['early', 'row']);
  });
});

describe('reps left for many sets', () => {
  it('are what each set gives on its own, and nothing for a set nobody was asked about', async () => {
    const all = ['two', 'more', 'changed', 'silent'];
    for (const [i, id] of all.entries()) await lifted(id, `0${i + 1}`);
    const report = async (id: string, rir: Parameters<SessionStore['putReportedRir']>[1]) =>
      store.putReportedRir((await store.getSet(id))!, rir);
    await report('two', 2);
    await report('more', RIR_FOUR_OR_MORE);
    await report('changed', 3);
    await report('changed', 1);

    const many = await store.getReportedRirs(all);

    expect([...many.keys()].sort()).toEqual(['changed', 'more', 'two']);
    for (const id of all) {
      expect(many.get(id)).toBe(await store.getReportedRir(id));
    }
    expect(many.get('changed')).toBe(1);
  });

  it('are read for more sets than one statement can bind', async () => {
    await lifted('last', '01');
    await store.putReportedRir((await store.getSet('last'))!, 2);
    const asked = [...Array.from({ length: 1_200 }, (_, i) => `none-${i}`), 'last'];
    expect(await store.getReportedRirs(asked)).toEqual(new Map([['last', 2]]));
  });
});
