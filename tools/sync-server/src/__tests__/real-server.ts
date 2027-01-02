// The whole sync server on a free port of this computer, for tests of a device's side (VW-1304).
// In front of it stands a small proxy that adds what Tailscale Serve would.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request, type IncomingMessage, type ServerResponse } from 'node:http';
import { type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type DatabaseSync } from 'node:sqlite';

import { sha256 } from '../../../../src/sync/__tests__/sha256.js';
import { type DeviceCredential } from '../../../../src/sync/device-auth.js';
import { type SyncServer } from '../../../../src/sync/engine/ports.js';
import { createHttpSyncServer } from '../../../../src/sync/host/http-sync-server.js';
import { type VersionServer } from '../../../../src/sync/version-server.js';
import { addDevice, hashSecret } from '../auth/devices.js';
import { issuePairCode } from '../auth/pair-codes.js';
import { createFirstCopyStore } from '../first-copy/first-copy-store.js';
import { HOST, LOGIN, PROXY_HEADERS } from '../http/__tests__/http-client.js';
import { startListener, type Listener } from '../http/listener.js';
import { openVersionsDatabase } from '../versions/database.js';
import { createVersionStore } from '../versions/version-store.js';

/** Small, so that every test pages. */
const PAGE_SIZE = 3;
const START = Date.parse('2026-03-01T00:00:00.000Z');

/** Called with `GET /v1/…` before a request goes on. It may answer the request itself. */
export type Intercept = (name: string, res: ServerResponse) => boolean | void;

export class RealServer {
  readonly folder = mkdtempSync(join(tmpdir(), 'sync-server-'));
  /** Every request that arrived, in order. */
  readonly requests: string[] = [];
  onRequest: Intercept = () => undefined;
  db!: DatabaseSync;
  private listener!: Listener;
  private ticks = 0;
  private readonly credentials = new Map<string, DeviceCredential>();
  private readonly proxy = createServer((req, res) => this.forward(req, res));

  static async start(path = ':memory:'): Promise<RealServer> {
    const server = new RealServer();
    await server.open(path);
    await new Promise<void>((resolve) => server.proxy.listen(0, '127.0.0.1', resolve));
    return server;
  }

  get address(): string {
    return `http://127.0.0.1:${(this.proxy.address() as AddressInfo).port}`;
  }

  /** Serves another file at the same address, as after a restore. */
  async switchTo(path: string): Promise<void> {
    await this.closeListener();
    await this.open(path);
  }

  async close(): Promise<void> {
    await this.closeProxy();
    await this.closeListener();
    rmSync(this.folder, { recursive: true, force: true });
  }

  /** Nothing answers at the address from here on. */
  async closeProxy(): Promise<void> {
    if (!this.proxy.listening) return;
    this.proxy.closeAllConnections();
    await new Promise((resolve) => this.proxy.close(resolve));
  }

  /** Pairs a device the first time. Its id is its name, as the simulator expects. */
  pair(name: string): DeviceCredential {
    const known = this.credentials.get(name);
    if (known !== undefined) return known;
    const { deviceId, deviceKey } = addDevice(this.db, name, new Date(START));
    this.db.prepare('UPDATE devices SET id = ? WHERE id = ?').run(name, deviceId);
    const credential = { deviceId: name, deviceKey };
    this.credentials.set(name, credential);
    return credential;
  }

  /** Lets in every device paired so far, on a file that does not know them yet. */
  pairAgain(): void {
    const at = new Date(START).toISOString();
    const add = this.db.prepare(
      'INSERT INTO devices (id, label, key_hash, created_at) VALUES (?, ?, ?, ?)',
    );
    for (const { deviceId, deviceKey } of this.credentials.values()) {
      add.run(deviceId, deviceId, hashSecret(deviceKey), at);
    }
  }

  /** What the server's owner reads from its screen. */
  issueCode(label: string): string {
    return issuePairCode(this.db, label, new Date(START)).code;
  }

  /** Writes the key file a paired computer would have. */
  keyFile(name: string): string {
    const path = join(this.folder, `${name}-key.json`);
    writeFileSync(path, JSON.stringify({ server: this.address, ...this.pair(name) }), {
      mode: 0o600,
    });
    return path;
  }

  /** The server through the real client, which is what a device uses. */
  client(name: string): SyncServer {
    return createHttpSyncServer({ origin: this.address, credential: this.pair(name) });
  }

  versions(): number {
    return Number(this.db.prepare('SELECT count(*) AS n FROM versions').get()!['n']);
  }

  private async open(path: string): Promise<void> {
    this.db = openVersionsDatabase(path);
    const now = (): Date => new Date(START + (this.ticks += 1) * 1000);
    const log = (): void => undefined;
    this.listener = await startListener({
      ...{ port: 0, proxy: { host: HOST, login: LOGIN }, db: this.db, now, log },
      versions: createVersionStore({ db: this.db, sha256, now, log, pageSize: PAGE_SIZE }),
      copyAges: () => ({ nightlyCopyAgeSec: null, nasCopyAgeSec: null }),
      firstCopy: createFirstCopyStore({ folder: `${path}.first-copy`, now }),
    });
  }

  private async closeListener(): Promise<void> {
    await this.listener.close();
    this.db.close();
  }

  private forward(req: IncomingMessage, res: ServerResponse): void {
    const name = `${req.method} ${req.url}`;
    this.requests.push(name);
    if (this.onRequest(name, res) === true) return;
    const { port } = this.listener;
    const { method, url: path, headers } = req;
    const onward = request(
      // One connection each, so that none outlives its listener.
      { host: '127.0.0.1', port, method, path, agent: false },
      (answer) => {
        res.writeHead(answer.statusCode!, answer.headers);
        answer.pipe(res);
      },
    );
    for (const [key, value] of Object.entries({ ...headers, ...PROXY_HEADERS })) {
      onward.setHeader(key, value as string);
    }
    onward.once('error', () => res.destroy());
    req.pipe(onward);
  }
}

/** The running server as the simulator and the engine's contract ask for one. */
export function versionServer(starting: RealServer | Promise<RealServer>): VersionServer {
  const as = async (name: string): Promise<SyncServer> => (await starting).client(name);
  return {
    push: async (name, push) => (await as(name)).push(push),
    changes: async (after) => (await as('reader')).changes(after),
    version: async (versionId) => (await as('reader')).version(versionId),
    documents: async () => (await as('reader')).documents(),
  };
}
