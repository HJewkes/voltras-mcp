// Sync as the app has it (VW-1304). The runtime starts and stops it, and a page shows `view()`.

import { fetch } from 'expo/fetch';

import { DeviceSync } from '../../src/sync/host/device-sync';
import { secureKeys } from './secure-keys';

// React Native's own fetch follows a redirect whatever it is told, and the key would go with it.
export const appSync = new DeviceSync({ keys: secureKeys, folder: 'sync', fetch });
