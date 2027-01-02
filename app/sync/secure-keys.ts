// The sync key, in the phone's own key store (VW-1304). It never leaves this phone, not in a backup
// either.

import * as SecureStore from 'expo-secure-store';

import type { KeyStore } from '../../src/sync/host/device-sync';
import { parseKey } from '../../src/sync/host/key';

const NAME = 'voltras.sync-key';
const OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

/** Every call rejects where there is no such store, as in a browser. */
export const secureKeys: KeyStore = {
  async read() {
    const text = await SecureStore.getItemAsync(NAME, OPTIONS);
    return text === null ? null : parseKey(text);
  },
  write: (key) => SecureStore.setItemAsync(NAME, JSON.stringify(key), OPTIONS),
  remove: () => SecureStore.deleteItemAsync(NAME, OPTIONS),
};
