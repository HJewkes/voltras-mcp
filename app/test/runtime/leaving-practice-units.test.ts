import { MockBLEAdapter, VoltraClient } from '@voltras/node-sdk';

import { Leaving, type LeavingUnit } from '../../runtime/leaving';

// The SDK's own client and practice unit, so that the order of its reports is the real one.
// This practice unit always says it is loaded.

const clients: VoltraClient[] = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.disconnect()));
});

async function practiceSlot(slotId: string) {
  const adapter = new MockBLEAdapter({ deviceId: slotId, connectDelayMs: 0 });
  const client = new VoltraClient({ adapter, autoReconnect: false });
  clients.push(client);
  await client.connect({ id: slotId, name: `Made-up ${slotId}`, rssi: -50 });
  const live = { snapshotDevice: () => ({ weightLbs: 40 }), snapshotSet: () => undefined };
  const slot: LeavingUnit = { slotId, client, live };
  return { slot, write: jest.spyOn(adapter, 'write') };
}

test('leaving writes nothing to a real client, and its answer is taken on return', async () => {
  const [left, right] = await Promise.all([practiceSlot('left'), practiceSlot('right')]);
  [left, right].forEach(({ write }) => write.mockClear());
  let tell: (isInFront: boolean) => void = () => undefined;
  let isInFront = true;
  const lease = { appLeft: jest.fn(), appReturned: jest.fn() };
  const leaving = new Leaving({
    app: {
      isInFront: () => isInFront,
      onChange: (listener) => {
        tell = listener;
        return () => undefined;
      },
    },
    lease,
    units: () => [left.slot, right.slot],
    keepSet: async () => undefined,
    recordLoads: () => undefined,
    runningConnect: () => undefined,
  });
  const stop = leaving.start();

  tell((isInFront = false));
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(left.write).not.toHaveBeenCalled();
  expect(right.write).not.toHaveBeenCalled();
  expect(leaving.current()?.units.map(({ load }) => load)).toEqual(['unknown', 'unknown']);

  tell((isInFront = true));
  while (lease.appReturned.mock.calls.length === 0) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  stop();

  expect(leaving.current()?.units).toMatchObject([
    { slotId: 'left', answer: 'answered', load: 'loaded' },
    { slotId: 'right', answer: 'answered', load: 'loaded' },
  ]);
}, 20_000);
