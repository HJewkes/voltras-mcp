import { BLE, MockBLEAdapter } from '@voltras/node-sdk';
import { AppState } from 'react-native';

import { createUnitManager } from '../../bluetooth/unit-manager';
import { Leaving, type LeavingUnit } from '../../runtime/leaving';
import { Units } from '../../runtime/units';
import { FakeLibrary, FakeUnit } from './fake-library';

// The app's own Bluetooth part on a made-up library that counts every dial. No radio.

let mockLibrary: FakeLibrary;
const practiceUnits: MockBLEAdapter[] = [];
jest.mock('react-native-ble-plx', () => ({
  BleManager: jest.fn(() => mockLibrary),
  State: { PoweredOn: 'PoweredOn' },
}));

afterEach(async () => {
  await Promise.all(practiceUnits.map((unit) => unit.disconnect()));
});

async function practiceUnit(id: string): Promise<FakeUnit> {
  const unit = new FakeUnit(id, `Made-up ${id}`);
  const practice = new MockBLEAdapter({ deviceId: id, connectDelayMs: 0 });
  practiceUnits.push(practice);
  practice.onNotification((data) => unit.report(Buffer.from(data).toString('base64')));
  await practice.connect(id);
  unit.onWrite = (base64) => practice.write(Uint8Array.from(Buffer.from(base64, 'base64')));
  return unit;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('after a lost link, only a tap dials: not time, not leaving and not coming back', async () => {
  const onAppState: ((state: 'active' | 'background') => void)[] = [];
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_event, listener) => {
    onAppState.push(listener as (state: 'active' | 'background') => void);
    return { remove: () => undefined } as ReturnType<typeof AppState.addEventListener>;
  });
  const left = await practiceUnit('left');
  mockLibrary = new FakeLibrary(left, await practiceUnit('right'));
  mockLibrary.channels = [
    { uuid: BLE.NOTIFY_CHAR_UUID, isNotifiable: true },
    { uuid: BLE.WRITE_CHAR_UUID, isNotifiable: false },
  ];
  const manager = createUnitManager();
  const slots: LeavingUnit[] = [];
  const units = new Units({
    slots: () => slots,
    sides: { list: () => [] },
    loadRecords: () => [],
    connect: async () => {
      const found = await manager.scan({ timeout: 10 });
      const clients = await Promise.all(found.map((unit) => manager.connect(unit)));
      const live = { snapshotDevice: () => ({ weightLbs: 40 }), snapshotSet: () => undefined };
      slots.push(...clients.map((client, i) => ({ slotId: found[i]!.id, client, live })));
      return { outcome: 'ok' };
    },
    lease: { borrow: async (body) => ({ ok: true, value: await body() }) },
    swapSlots: () => undefined,
    keepSet: async () => undefined,
    setAside: { ids: () => [], add: () => false },
    saved: { read: () => undefined, write: () => undefined },
  });
  let isInFront = true;
  const leaving = new Leaving({
    app: {
      isInFront: () => isInFront,
      onChange: (listener) => {
        onAppState.push((state) => listener(state === 'active'));
        return () => undefined;
      },
    },
    lease: { appLeft: () => undefined, appReturned: () => undefined },
    units: () => slots,
    keepSet: async () => undefined,
    recordLoads: () => undefined,
    runningConnect: units.runningConnect,
  });
  const stops = [units.start(), leaving.start()];
  const tell = (state: 'active' | 'background') => {
    isInFront = state === 'active';
    onAppState.forEach((listener) => listener(state));
  };
  expect(mockLibrary.dials).toEqual([]);
  await units.connect();
  expect(mockLibrary.dials).toEqual(['left', 'right']);

  left.drop();
  await wait(1_500);
  tell('background');
  await wait(200);
  tell('active');
  await wait(2_500);
  stops.forEach((stop) => stop());

  expect(mockLibrary.dials).toEqual(['left', 'right']);
  expect(units.current().units).toMatchObject([
    { deviceId: 'left', link: 'lost', load: 'unknown' },
    { deviceId: 'right', link: 'connected' },
  ]);
}, 20_000);
