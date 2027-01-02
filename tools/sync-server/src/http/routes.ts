import {
  type PairRequest,
  type PushRequest,
  type StatusReply,
  SYNC_PATHS,
} from '../../../../src/sync/protocol.js';
import { SyncRefusedError, type VersionServer } from '../../../../src/sync/version-server.js';
import { type DeviceCredential } from '../../../../src/sync/device-auth.js';

/**
 * The largest push. A long two-unit workout is expected to stay well under it. A document over it
 * can never sync, so raise this rather than let that happen.
 */
export const MAX_PUSH_BYTES = 32 * 1024 * 1024;
export const MAX_PAIR_BYTES = 1024;

export interface RouteServices {
  readonly versions: VersionServer;
  readonly pair: (code: unknown) => DeviceCredential | null;
  readonly status: () => StatusReply;
}

export interface Route {
  /** For the log: a fixed word, so that no id or query from a path reaches it unread. */
  readonly name: string;
  readonly method: 'GET' | 'POST';
  /** True for pairing alone. */
  readonly open: boolean;
  /** The most bytes of JSON it reads; 0 when it takes no body. */
  readonly maxBytes: number;
  readonly answer: (input: RouteInput, services: RouteServices) => unknown;
}

export interface RouteInput {
  /** Empty for pairing. */
  readonly deviceId: string;
  readonly url: URL;
  readonly body: unknown;
}

const VERSION_PREFIX = SYNC_PATHS.version('');

const get = (name: string, answer: Route['answer']): Route => ({
  ...{ name, method: 'GET', open: false, maxBytes: 0 },
  answer,
});

const ROUTES: ReadonlyMap<string, Route> = new Map([
  [
    `POST ${SYNC_PATHS.pair}`,
    { name: 'pair', method: 'POST', open: true, maxBytes: MAX_PAIR_BYTES, answer: pair },
  ],
  [
    `POST ${SYNC_PATHS.versions}`,
    { name: 'push', method: 'POST', open: false, maxBytes: MAX_PUSH_BYTES, answer: push },
  ],
  [
    `GET ${new URL(SYNC_PATHS.changes(0), 'http://server').pathname}`,
    get('changes', ({ url }, { versions }) => versions.changes(readPosition(url))),
  ],
  [`GET ${SYNC_PATHS.documents}`, get('documents', (_, { versions }) => versions.documents())],
  [`GET ${SYNC_PATHS.status}`, get('status', (_, { status }) => status())],
]);

const VERSION_ROUTE = get('version', ({ url }, { versions }) =>
  versions.version(url.pathname.slice(VERSION_PREFIX.length)),
);

export function findRoute(method: string | undefined, pathname: string): Route | null {
  if (method === 'GET' && pathname.startsWith(VERSION_PREFIX)) return VERSION_ROUTE;
  return ROUTES.get(`${method} ${pathname}`) ?? null;
}

function pair({ body }: RouteInput, services: RouteServices): DeviceCredential {
  const credential = services.pair((body as Partial<PairRequest> | null)?.code);
  if (credential === null) throw new SyncRefusedError('pairing_refused', 'that code did not work');
  return credential;
}

function push({ deviceId, body }: RouteInput, { versions }: RouteServices): unknown {
  // Unchecked here: the store checks the whole version, and refuses one that is missing.
  const { version } = (body ?? {}) as PushRequest;
  return versions.push(deviceId, { version });
}

/** Strict, because `Number` would read an empty or missing position as 0: a full download. */
function readPosition(url: URL): number {
  const after = url.searchParams.get('after') ?? '';
  return /^\d+$/.test(after) ? Number(after) : Number.NaN;
}
