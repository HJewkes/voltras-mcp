import { BLE, MockBLEAdapter } from '@voltras/node-sdk';
import { AppState } from 'react-native';

import { createUnitManager } from '../../bluetooth/unit-manager';
import { FakeLibrary, FakeUnit } from './fake-library';

let mockLibrary: FakeLibrary;
const practiceUnits: MockBLEAdapter[] = [];
jest.mock('react-native-ble-plx', () => ({
  // The real one hands out a single shared manager as well.
  BleManager: jest.fn(() => mockLibrary),
  State: { PoweredOn: 'PoweredOn' },
}));

afterEach(async () => {
  await Promise.all(practiceUnits.map((unit) => unit.disconnect()));
});

/** A made-up unit that answers through the SDK's own practice unit. */
async function practiceUnit(id: string): Promise<FakeUnit> {
  const unit = new FakeUnit(id, `Made-up ${id}`);
  const practice = new MockBLEAdapter({ deviceId: id, connectDelayMs: 0 });
  practiceUnits.push(practice);
  practice.onNotification((data) => unit.report(Buffer.from(data).toString('base64')));
  await practice.connect(id);
  unit.onWrite = (base64) => practice.write(Uint8Array.from(Buffer.from(base64, 'base64')));
  return unit;
}

test('a unit that drops out stays lost when the app returns, and its load is unknown', async () => {
  const returnToApp: ((state: 'active') => void)[] = [];
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_event, listener) => {
    returnToApp.push(listener as (state: 'active') => void);
    return { remove: () => undefined } as ReturnType<typeof AppState.addEventListener>;
  });
  const left = await practiceUnit('left');
  const right = await practiceUnit('right');
  mockLibrary = new FakeLibrary(left, right);
  mockLibrary.channels = [
    { uuid: BLE.NOTIFY_CHAR_UUID, isNotifiable: true },
    { uuid: BLE.WRITE_CHAR_UUID, isNotifiable: false },
  ];
  const manager = createUnitManager();
  const found = await manager.scan({ timeout: 10 });
  const [leftClient] = await Promise.all(found.map((unit) => manager.connect(unit)));
  const events: string[] = [];
  leftClient!.subscribe((event) => events.push(event.type));

  left.drop();
  returnToApp.forEach((listener) => listener('active'));
  await new Promise((resolve) => setTimeout(resolve, 1_500));

  expect(mockLibrary.dials).toEqual(['left', 'right']);
  expect(events).not.toContain('reconnecting');
  expect(leftClient!.isConnected).toBe(false);
  expect(leftClient!.motorState).toBe('unknown');
  expect(manager.isConnected('right')).toBe(true);
}, 20_000);
