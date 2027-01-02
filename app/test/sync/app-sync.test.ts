import { fetch } from 'expo/fetch';
import { URL as PhoneUrl } from 'whatwg-url-minimum';

import { readServerAddress } from '../../../src/sync/host/http-sync-server';
import { secureKeys } from '../../sync/secure-keys';

const mockStarted: { keys: unknown; fetch: unknown }[] = [];

jest.mock('expo/fetch', () => ({ fetch: () => undefined }));
jest.mock('expo-secure-store', () => ({}));
// It opens the store, which Jest cannot load. The browser check runs it in full.
jest.mock('../../../src/sync/host/device-sync', () => ({
  DeviceSync: class {
    constructor(options: (typeof mockStarted)[number]) {
      mockStarted.push(options);
    }
  },
}));

test('keeps the key in the key store, and uses the fetch that can refuse a redirect', () => {
  jest.requireActual('../../sync/app-sync');

  expect(mockStarted).toHaveLength(1);
  expect(mockStarted[0]!.keys).toBe(secureKeys);
  expect(mockStarted[0]!.fetch).toBe(fetch);
});

describe("with the phone's own URL", () => {
  const usual = globalThis.URL;
  beforeAll(() => void (globalThis.URL = PhoneUrl as never));
  afterAll(() => void (globalThis.URL = usual));

  test.each([
    ['https://server.example.ts.net/', 'https://server.example.ts.net'],
    ['https://server.example.ts.net:8443', 'https://server.example.ts.net:8443'],
    ['http://server.example.ts.net', null],
    ['https://me:secret@server.example.ts.net', null],
    ['https://server.example.ts.net/path', null],
    ['https://server.example.ts.net/?a=b', null],
    ['https://server.example.ts.net/#a', null],
    ['server', null],
  ])('reads %s as %s', (text, origin) => {
    expect(readServerAddress(text)).toBe(origin);
  });
});
