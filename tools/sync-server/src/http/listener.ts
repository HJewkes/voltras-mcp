// The port devices reach through Tailscale Serve (VW-1304). It binds this computer's own address
// and nothing else; there is no setting for another one. It never moves to another port either:
// Serve would then pass requests to whatever took the first.

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { type AddressInfo } from 'node:net';
import { type DatabaseSync } from 'node:sqlite';

import { DEVICE_AUTH_HEADER, readDeviceAuth } from '../../../../src/sync/device-auth.js';
import {
  SYNC_ERROR_STATUS,
  type StatusReply,
  type SyncErrorCode,
  type SyncErrorReply,
} from '../../../../src/sync/protocol.js';
import { SyncRefusedError, type VersionServer } from '../../../../src/sync/version-server.js';
import { isPaired, noteSeen } from '../auth/devices.js';
import { redeemPairCode } from '../auth/pair-codes.js';
import { errorKind, type ServerLog } from '../log.js';
import { type FirstCopyStore } from '../first-copy/first-copy-store.js';
import { readEpoch } from '../versions/database.js';
import { readJson, type ReceivedJson } from './body.js';
import { FileReply } from './file-reply.js';
import { checkProxy, type ProxyProblem, type ProxyRules } from './gate.js';
import { findRoute, type Route, type RouteServices } from './routes.js';

const LOOPBACK = '127.0.0.1';
/** One line a minute for each check, so that a wrong setup cannot flood the log. */
const PROXY_LOG_INTERVAL_MS = 60_000;
/** How long requests in progress may take to finish once the server is told to stop. */
const STOP_GRACE_MS = 5000;
/** A first copy may be large and its way here slow. Node would cut a request off after 5 minutes. */
const REQUEST_TIMEOUT_MS = 60 * 60 * 1000;

export type CopyAges = Pick<StatusReply, 'nightlyCopyAgeSec' | 'nasCopyAgeSec'>;

export interface ListenerOptions {
  /** 0 lets the system pick, which only a test wants. */
  readonly port: number;
  readonly proxy: ProxyRules;
  readonly db: DatabaseSync;
  readonly versions: VersionServer;
  readonly firstCopy: FirstCopyStore;
  readonly copyAges: () => CopyAges;
  readonly now: () => Date;
  readonly log: ServerLog;
}

export interface Listener {
  readonly port: number;
  /** Resolves when the last request has been answered or cut off. The database can then close. */
  close(): Promise<void>;
}

/** @throws when the port is taken. */
export async function startListener(options: ListenerOptions): Promise<Listener> {
  const handle = requestHandler(options);
  const server = createServer((req, res) => void handle(req, res));
  server.requestTimeout = REQUEST_TIMEOUT_MS;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, LOOPBACK, resolve);
  });
  return {
    port: (server.address() as AddressInfo).port,
    close: async () => {
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      const cutOff = setTimeout(() => server.closeAllConnections(), STOP_GRACE_MS);
      await closed;
      clearTimeout(cutOff);
    },
  };
}

interface Exchange {
  route: Route | null;
  deviceId: string | null;
  receivedBytes: number;
}

function requestHandler(options: ListenerOptions) {
  const { db, now, log } = options;
  const services = routeServices(options);
  const logProxy = proxyLogger(options);

  const answer = async (req: IncomingMessage, exchange: Exchange): Promise<unknown> => {
    const problem = checkProxy(req.headers, options.proxy);
    if (problem !== null) {
      logProxy(problem);
      throw new SyncRefusedError(...PROXY_REFUSALS[problem]);
    }
    const url = URL.parse(`http://server${req.url ?? ''}`);
    const route = url === null ? null : findRoute(req.method, url.pathname);
    exchange.route = route;
    const credential = readDeviceAuth(req.headers[DEVICE_AUTH_HEADER]);
    const mustBePaired = (): void => {
      if (route?.open || (credential !== null && isPaired(db, credential))) return;
      throw new SyncRefusedError('unauthorized', 'the device is not paired');
    };
    mustBePaired();
    if (url === null || route === null) throw new SyncRefusedError('not_found', 'no such request');
    const deviceId = route.open ? '' : credential!.deviceId;
    if (!route.open) {
      exchange.deviceId = deviceId;
      noteSeen(db, deviceId, now());
    }
    let received: ReceivedJson = { value: undefined, bytes: 0 };
    if (route.maxBytes > 0) {
      received = await readJson(req, route.maxBytes);
      exchange.receivedBytes = received.bytes;
      // A large body takes a while to arrive, and the owner may have revoked the device meanwhile.
      mustBePaired();
    }
    return route.answer(
      { deviceId, url, body: received.value, request: req, mustBePaired },
      services,
    );
  };

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const exchange: Exchange = { route: null, deviceId: null, receivedBytes: 0 };
    let status = 200;
    let reply: unknown;
    try {
      reply = await answer(req, exchange);
    } catch (error) {
      const routeName = exchange.route?.name ?? 'none';
      if (!(error instanceof SyncRefusedError)) {
        log({ event: 'request_failed', route: routeName, error: errorKind(error) });
      }
      const refusal = toRefusal(error);
      status = SYNC_ERROR_STATUS[refusal.error];
      reply = refusal;
    }
    const sentBytes =
      reply instanceof FileReply
        ? await reply.send(res, COMMON_HEADERS)
        : send(req, res, status, reply);
    // A request the proxy check refused has its own line, at most one a minute.
    if (exchange.route === null) return;
    const { route, ...rest } = exchange;
    log({ event: 'request', route: route.name, status, ...rest, sentBytes });
  };
}

function routeServices({
  db,
  versions,
  firstCopy,
  copyAges,
  now,
  log,
}: ListenerOptions): RouteServices {
  return {
    versions,
    firstCopy,
    epoch: () => readEpoch(db),
    pair: (code) => {
      const credential = redeemPairCode(db, code, now());
      if (credential !== null) log({ event: 'device_paired', deviceId: credential.deviceId });
      return credential;
    },
    status: () => ({ epoch: readEpoch(db), serverTime: now().toISOString(), ...copyAges() }),
  };
}

/**
 * A wrong setup is the server's fault, so a device is told to try again later and keeps its work.
 * Another person's login is refused like an unknown device.
 */
const SETUP: readonly [SyncErrorCode, string] = ['server_error', 'the server is not set up'];
const PROXY_REFUSALS: Readonly<Record<ProxyProblem, readonly [SyncErrorCode, string]>> = {
  funnel: SETUP,
  foreign_host: SETUP,
  not_https: SETUP,
  no_login: SETUP,
  other_login: ['unauthorized', 'the device is not paired'],
};

function toRefusal(error: unknown): SyncErrorReply {
  if (error instanceof SyncRefusedError) return { error: error.code, message: error.message };
  return { error: 'server_error', message: 'the server failed' };
}

const COMMON_HEADERS = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };

function send(req: IncomingMessage, res: ServerResponse, status: number, reply: unknown): number {
  const bytes = Buffer.from(JSON.stringify(reply), 'utf8');
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': bytes.byteLength,
    ...COMMON_HEADERS,
    // After a refusal the rest of a body may still be on its way, so the connection is not reused.
    ...(req.complete ? {} : { connection: 'close' }),
  });
  res.end(bytes);
  // Throws the rest away, so that a device still sending can finish and read the refusal.
  if (!req.complete) req.resume();
  return bytes.byteLength;
}

function proxyLogger({ log, now }: ListenerOptions): (check: ProxyProblem) => void {
  const loggedAt = new Map<ProxyProblem, number>();
  return (check) => {
    const at = now().getTime();
    if (Math.abs(at - (loggedAt.get(check) ?? -Infinity)) < PROXY_LOG_INTERVAL_MS) return;
    loggedAt.set(check, at);
    log({ event: 'proxy_refused', check });
  };
}
