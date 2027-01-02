// How the store opens a database by path, a host file (see `ids.ts`). A caller that has a driver
// already, as an app does, uses `SqliteSessionStore.openOn` and never comes here.

import { openNodeDriver } from '../store/node-driver.js';
import type { SqlDriver } from '../store/driver.js';

export function openDriver(path: string): SqlDriver {
  return openNodeDriver(path);
}
