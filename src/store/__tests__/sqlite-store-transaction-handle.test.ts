// Who may use the store while a caller transaction is open (VW-1301).
//
// `store.transaction(fn)` hands `fn` a store of its own. Any other one is refused by who it is, not
// by where the call came from, because a phone cannot tell the second. Every row is synthetic.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  LOCAL_USER_ID,
  RIR_FOUR_OR_MORE,
  type ReportedRir,
  type SessionStore,
  type StoredSet,
} from '../types.js';
import { log } from '../../logger.js';
import { TRANSACTION_STALL_WARN_MS, type SqliteSessionStore } from '../sqlite-store.js';
import { openSqliteTestStore } from './open-test-store.js';

const AT = '2026-09-20T18:00:00.000Z';
const BUSY = { code: 'STORE_TRANSACTION_BUSY' };
const OVER = { code: 'STORE_TRANSACTION_OVER' };

let store: SqliteSessionStore;

function setWithId(id: string): StoredSet {
  return {
    id,
    sessionId: 'sess-1',
    userId: LOCAL_USER_ID,
    exerciseId: 'synthetic-row',
    startedAt: AT,
    endedAt: AT,
    partial: false,
    weightLbs: 40,
    reps: [],
  };
}

const holds = async (id: string): Promise<boolean> => (await store.getSet(id)) !== undefined;

beforeEach(async () => {
  store = openSqliteTestStore();
  await store.putSession({ id: 'sess-1', startedAt: AT });
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await store.close();
});

describe('the outer store inside a transaction', () => {
  it.each<[string, () => Promise<unknown>]>([
    ['a read', () => store.getSet('set-a')],
    ['a single write', () => store.putBodyMetric(reading())],
    ['a write that opens a savepoint', () => store.putSet(setWithId('set-b'))],
  ])('is refused for %s', async (_name, call) => {
    await store.transaction(async (tx) => {
      await tx.putSet(setWithId('set-a'));
      await expect(call()).rejects.toMatchObject(BUSY);
    });

    expect(await holds('set-a')).toBe(true);
    expect(await holds('set-b')).toBe(false);
    expect(await store.listBodyMetrics(LOCAL_USER_ID)).toEqual([]);
  });

  it('works again once the transaction ends, kept or not', async () => {
    await store.transaction((tx) => tx.putSet(setWithId('set-a')));
    await store.putSet(setWithId('set-b'));
    const failed = store.transaction(async (tx) => {
      await tx.putSet(setWithId('set-lost'));
      throw new Error('caller failed');
    });
    await expect(failed).rejects.toThrow('caller failed');
    await store.putSet(setWithId('set-c'));

    expect(await Promise.all(['set-a', 'set-b', 'set-lost', 'set-c'].map(holds))).toEqual([
      true,
      true,
      false,
      true,
    ]);
  });
});

describe('a transaction inside another', () => {
  it('undoes only its own writes when it throws', async () => {
    await store.transaction(async (tx) => {
      await tx.putSet(setWithId('set-a'));
      const inner = tx.transaction(async (nested) => {
        await nested.putSet(setWithId('set-lost'));
        throw new Error('inner failed');
      });
      await expect(inner).rejects.toThrow('inner failed');
      await tx.putSet(setWithId('set-b'));
    });

    expect(await Promise.all(['set-a', 'set-lost', 'set-b'].map(holds))).toEqual([
      true,
      false,
      true,
    ]);
  });

  it('refuses the store of the transaction around it until it ends', async () => {
    await store.transaction(async (tx) => {
      await tx.transaction(async (nested) => {
        await nested.putSet(setWithId('set-a'));
        await expect(tx.putSet(setWithId('set-b'))).rejects.toMatchObject(BUSY);
      });
      await tx.putSet(setWithId('set-c'));
    });

    expect(await Promise.all(['set-a', 'set-b', 'set-c'].map(holds))).toEqual([true, false, true]);
  });

  it('undoes everything and frees the store when the outer one does not wait for it', async () => {
    let finishInner!: () => void;
    let inner!: Promise<void>;
    const outer = store.transaction(async (tx) => {
      await tx.putSet(setWithId('set-a'));
      inner = tx.transaction(async (nested) => {
        await nested.putSet(setWithId('set-b'));
        await new Promise<void>((resolve) => (finishInner = resolve));
      });
    });
    await expect(outer).rejects.toMatchObject({ code: 'STORE_TRANSACTION_OVERLAP' });
    finishInner();
    await expect(inner).rejects.toMatchObject(OVER);

    await store.transaction((tx) => tx.putSet(setWithId('set-c')));

    expect(await Promise.all(['set-a', 'set-b', 'set-c'].map(holds))).toEqual([false, false, true]);
  });
});

describe('a store kept after its transaction', () => {
  it('is refused, alone and while another transaction is open', async () => {
    let kept!: SessionStore;
    await store.transaction((tx) => {
      kept = tx;
      return tx.putSet(setWithId('set-a'));
    });

    await expect(kept.putSet(setWithId('set-b'))).rejects.toMatchObject(OVER);
    await expect(kept.transaction(() => Promise.resolve())).rejects.toMatchObject(OVER);
    await store.transaction(async () => {
      await expect(kept.getSet('set-a')).rejects.toMatchObject(OVER);
    });
    expect(await holds('set-b')).toBe(false);
  });
});

describe('a caller queued behind a transaction that reaches the stall limit', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.spyOn(log, 'warn').mockImplementation(() => undefined);
  });

  const passLimit = () => vi.advanceTimersByTimeAsync(TRANSACTION_STALL_WARN_MS);
  const settled = (run: Promise<unknown>) =>
    run.then(
      () => 'done',
      (err: unknown) => err,
    );

  /** A transaction that writes set-a and stays open until told to finish. */
  function hold(): { finish: () => void; held: Promise<void> } {
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => (finish = resolve));
    const held = store.transaction(async (tx) => {
      await tx.putSet(setWithId('set-a'));
      await gate;
    });
    return { finish, held };
  }

  it('ends a transaction that waits for itself, undoes it and frees the store', async () => {
    const stuck = settled(
      store.transaction(async (tx) => {
        await tx.putSet(setWithId('set-lost'));
        await store.transaction((other) => other.putSet(setWithId('set-never')));
      }),
    );

    await passLimit();

    expect(await stuck).toMatchObject(BUSY);
    await store.transaction((tx) => tx.putSet(setWithId('set-b')));
    expect(await Promise.all(['set-lost', 'set-never', 'set-b'].map(holds))).toEqual([
      false,
      false,
      true,
    ]);
  });

  it('refuses a genuine second caller, names both causes, and keeps the first', async () => {
    const { finish, held } = hold();
    const second = settled(store.transaction((tx) => tx.putSet(setWithId('set-b'))));

    await passLimit();
    const refusal = (await second) as Error;
    const late = await settled(store.transaction((tx) => tx.putSet(setWithId('set-c'))));
    finish();
    await held;

    expect(refusal).toMatchObject(BUSY);
    expect(refusal.message).toContain('that transaction is slow');
    expect(refusal.message).toContain('waiting for this one');
    expect(late).toMatchObject(BUSY);
    expect(await Promise.all(['set-a', 'set-b', 'set-c'].map(holds))).toEqual([true, false, false]);
  });

  it('lets a second caller in when the first ends just before the limit', async () => {
    const { finish, held } = hold();
    const second = store.transaction((tx) => tx.putSet(setWithId('set-b')));

    await vi.advanceTimersByTimeAsync(TRANSACTION_STALL_WARN_MS - 1);
    finish();
    await held;
    await second;

    expect(await holds('set-b')).toBe(true);
  });

  it('keeps a finished set when the effort stated for it is refused, and takes it again', async () => {
    await store.putSet(setWithId('set-done'));
    const { finish, held } = hold();
    const effort = settled(store.putReportedRir(setWithId('set-done'), 2));

    await passLimit();
    expect(await effort).toMatchObject(BUSY);
    finish();
    await held;

    expect(await holds('set-done')).toBe(true);
    await store.putReportedRir(setWithId('set-done'), 2);
    expect(await store.getReportedRir('set-done')).toBe(2);
  });

  it('never queues a closing set, so the limit changes nothing for it', async () => {
    const { finish, held } = hold();
    await vi.advanceTimersByTimeAsync(0);
    const before = await settled(store.putSet(setWithId('set-b')));
    await passLimit();
    const after = await settled(store.putSet(setWithId('set-b')));
    finish();
    await held;

    expect([before, after]).toMatchObject([BUSY, BUSY]);
    await store.putSet(setWithId('set-b'));
    expect(await holds('set-b')).toBe(true);
  });
});

describe('a stated effort written with nothing to await', () => {
  beforeEach(() => store.putSet(setWithId('set-a')));

  it.each<[ReportedRir]>([[2], [RIR_FOUR_OR_MORE]])('reads back as %s at once', async (rir) => {
    store.writeReportedRir(setWithId('set-a'), 1);
    store.writeReportedRir(setWithId('set-a'), rir);

    expect(await store.getReportedRir('set-a')).toBe(rir);
  });

  it('is removed with null', async () => {
    store.writeReportedRir(setWithId('set-a'), 2);
    store.writeReportedRir(setWithId('set-a'), null);

    expect(await store.getReportedRir('set-a')).toBeUndefined();
  });

  it('joins a transaction and is undone with it', async () => {
    const run = store.transaction(async (tx) => {
      await tx.putReportedRir(setWithId('set-a'), 2);
      throw new Error('caller failed');
    });

    await expect(run).rejects.toThrow('caller failed');
    expect(await store.getReportedRir('set-a')).toBeUndefined();
  });
});

function reading(): Parameters<SessionStore['putBodyMetric']>[0] {
  return { userId: LOCAL_USER_ID, measuredAt: AT, bodyweightLbs: 180 };
}
