// The sync server over HTTPS, as one paired device sees it (VW-1304).
//
// Nothing thrown here quotes the key, a request or what the other end answered, so every error is
// safe to log.

import { writeDeviceAuth, DEVICE_AUTH_HEADER, type DeviceCredential } from '../device-auth.js';
import { SyncUnreachableError, type SyncServer } from '../engine/ports.js';
import {
  SYNC_ERROR_STATUS,
  SYNC_PATHS,
  type ChangesReply,
  type DocumentsReply,
  type PairRequest,
  type PushReply,
  type SyncErrorCode,
  type VersionReply,
} from '../protocol.js';
import { SyncRefusedError } from '../version-server.js';
import { isCredential } from './key.js';

/** For a whole request. The largest push is 32 MB. */
const TIMEOUT_MS = 60_000;
/** Someone is waiting at the command line. */
const PAIR_TIMEOUT_MS = 15_000;

const LOOPBACK_HOSTS = ['127.0.0.1', 'localhost'];

/**
 * The origin to send to, or `null` for an address sync must not use. Only this computer itself may
 * be reached without encryption.
 */
export function readServerAddress(text: string): string | null {
  const url = parseUrl(text);
  if (url === null || url.username !== '' || url.password !== '') return null;
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '') return null;
  const isPrivate = url.protocol === 'http:' && LOOPBACK_HOSTS.includes(url.hostname);
  return url.protocol === 'https:' || isPrivate ? url.origin : null;
}

/** `URL.parse`, which the app's engine lacks. */
function parseUrl(text: string): URL | null {
  try {
    return new URL(text);
  } catch {
    return null;
  }
}

/** The host's own, which must refuse a redirect when asked to. */
export type Fetch = (
  url: string,
  init: {
    readonly method?: string;
    readonly headers: Record<string, string>;
    readonly body?: string;
    readonly redirect: 'error';
    readonly signal: AbortSignal;
  },
) => Promise<Pick<Response, 'status' | 'json'>>;

export interface HttpSyncServerOptions {
  /** From `readServerAddress`. */
  readonly origin: string;
  readonly credential: DeviceCredential;
  readonly timeoutMs?: number;
  /** Ends every request in progress when it aborts. */
  readonly signal?: AbortSignal;
  readonly fetch?: Fetch;
}

export function createHttpSyncServer(options: HttpSyncServerOptions): SyncServer {
  const ask = async <Reply extends { epoch: string }>(
    path: string,
    isReply: (reply: Partial<Reply>) => boolean,
    body?: unknown,
  ): Promise<Reply> => {
    const { status, json } = await request(options, path, body);
    const reply = (typeof json === 'object' && json !== null ? json : {}) as Partial<Reply>;
    if (status !== 200) throw refusalIn(json);
    if (typeof reply.epoch !== 'string' || !isReply(reply)) throw new SyncUnreachableError();
    return reply as Reply;
  };
  return {
    deviceId: options.credential.deviceId,
    push: (push) =>
      ask<PushReply>(
        SYNC_PATHS.versions,
        ({ versionId }) => versionId === push.version.versionId,
        push,
      ),
    changes: (after) =>
      ask<ChangesReply>(
        SYNC_PATHS.changes(after),
        ({ documents, next, more }) =>
          Array.isArray(documents) && Number.isSafeInteger(next) && typeof more === 'boolean',
      ),
    version: (versionId) =>
      ask<VersionReply>(
        SYNC_PATHS.version(versionId),
        ({ version, stamp }) => typeof version === 'object' && typeof stamp === 'object',
      ),
    documents: () =>
      ask<DocumentsReply>(SYNC_PATHS.documents, ({ documents }) => Array.isArray(documents)),
  };
}

/**
 * Swaps the code from the server's screen for a key.
 *
 * @throws {SyncRefusedError} `pairing_refused` when the code does not work.
 * @throws {SyncUnreachableError} when nothing usable came back. The code may have been used up.
 */
export async function redeemCode(
  origin: string,
  code: string,
  fetch?: Fetch,
): Promise<DeviceCredential> {
  const body: PairRequest = { code };
  const target = { origin, timeoutMs: PAIR_TIMEOUT_MS, ...(fetch && { fetch }) };
  const { status, json } = await request(target, SYNC_PATHS.pair, body);
  if (status !== 200) throw refusalIn(json);
  if (typeof json !== 'object' || !isCredential(json)) throw new SyncUnreachableError();
  return { deviceId: json.deviceId, deviceKey: json.deviceKey };
}

/** Why `redeemCode` threw. */
export function pairFailure(error: unknown): 'code_refused' | 'server_refused' | 'no_answer' {
  if (!(error instanceof SyncRefusedError)) return 'no_answer';
  return error.code === 'pairing_refused' ? 'code_refused' : 'server_refused';
}

type Target = Omit<HttpSyncServerOptions, 'credential'> & { credential?: DeviceCredential };

async function request(
  { origin, credential, timeoutMs = TIMEOUT_MS, signal, fetch = globalThis.fetch }: Target,
  path: string,
  body: unknown,
): Promise<{ status: number; json: unknown }> {
  try {
    const response = await fetch(origin + path, {
      headers: {
        ...(credential && { [DEVICE_AUTH_HEADER]: writeDeviceAuth(credential) }),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
      // A redirect could carry the key to another computer.
      redirect: 'error',
      signal: AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])]),
    });
    return { status: response.status, json: await response.json() };
  } catch {
    // The error itself is dropped: one about a header quotes it.
    throw new SyncUnreachableError();
  }
}

/** Anything but a refusal this protocol knows came from something else on the way. */
function refusalIn(json: unknown): Error {
  const error = (json as { error?: unknown } | null)?.error;
  const isKnown = typeof error === 'string' && Object.hasOwn(SYNC_ERROR_STATUS, error);
  return isKnown
    ? new SyncRefusedError(error as SyncErrorCode, `the sync server answered ${error}`)
    : new SyncUnreachableError();
}
