import type { KeyStore } from '../../../src/sync/host/device-sync';
import { secureKeys } from '../../sync/secure-keys';

const KEY = { server: 'https://server.example.ts.net', deviceId: 'phone', deviceKey: 'made-up' };

const mockItems = new Map<string, string>();
const mockOptions: unknown[] = [];

jest.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'this phone, unlocked',
  getItemAsync: async (name: string, options: unknown) => {
    mockOptions.push(options);
    return mockItems.get(name) ?? null;
  },
  setItemAsync: async (name: string, text: string, options: unknown) => {
    mockOptions.push(options);
    mockItems.set(name, text);
  },
  deleteItemAsync: async (name: string, options: unknown) => {
    mockOptions.push(options);
    mockItems.delete(name);
  },
}));

beforeEach(() => mockItems.clear());

const keys: KeyStore = secureKeys;

test('gives back the key it was given, until that is removed', async () => {
  expect(await keys.read()).toBeNull();
  await keys.write(KEY);
  expect(await keys.read()).toEqual(KEY);
  await keys.remove();
  expect(await keys.read()).toBeNull();
});

test('takes anything else it finds for no key', async () => {
  await keys.write(KEY);
  for (const name of mockItems.keys()) mockItems.set(name, '{"deviceKey":');

  expect(await keys.read()).toBeNull();
});

test('keeps the key on this phone only', async () => {
  await keys.write(KEY);

  expect(new Set(mockOptions)).toEqual(new Set([{ keychainAccessible: 'this phone, unlocked' }]));
});
