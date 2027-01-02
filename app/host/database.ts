// The app's version of src/host/database.ts. Nothing in the app opens a database by path: the store
// is opened with `SqliteSessionStore.openOn` on the driver from `store/expo-driver.ts`.

import type { SqlDriver } from '../../src/store/driver';

export function openDriver(path: string): SqlDriver {
  throw new Error(`The app cannot open ${path} here. Use openAppDriver and openOn.`);
}
