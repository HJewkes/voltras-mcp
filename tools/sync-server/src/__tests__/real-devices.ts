// Made-up devices with real stores, and real servers for them (VW-1304).

import { SqliteDeviceStore } from '../../../../src/sync/store/__tests__/sqlite-device-store.js';
import { type VersionServer } from '../../../../src/sync/version-server.js';
import { RealServer, versionServer } from './real-server.js';

const stores: SqliteDeviceStore[] = [];
const servers: Promise<RealServer>[] = [];

export const makeStore = (): SqliteDeviceStore => {
  const store = new SqliteDeviceStore();
  stores.push(store);
  return store;
};

export const makeServer = (): VersionServer => {
  const starting = RealServer.start();
  servers.push(starting);
  return versionServer(starting);
};

/** The server made last. */
export const newestServer = (): Promise<RealServer> => servers.at(-1)!;

/** For `afterEach`. */
export async function closeRealDevices(): Promise<void> {
  for (const store of stores.splice(0)) await store.close();
  for (const starting of servers.splice(0)) await (await starting).close();
}
