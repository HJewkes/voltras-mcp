// A device's side of the listener, for tests. It sends what Tailscale Serve would add.

import { request, type IncomingHttpHeaders, type OutgoingHttpHeaders } from 'node:http';
import { text } from 'node:stream/consumers';

import {
  DEVICE_AUTH_HEADER,
  writeDeviceAuth,
  type DeviceCredential,
} from '../../../../../src/sync/device-auth.js';
import { SYNC_PATHS, type SyncErrorReply } from '../../../../../src/sync/protocol.js';
import { SyncRefusedError, type VersionServer } from '../../../../../src/sync/version-server.js';

export const HOST = 'server.example.ts.net';
export const LOGIN = 'owner@example.com';

export const PROXY_HEADERS: OutgoingHttpHeaders = {
  host: HOST,
  'x-forwarded-host': HOST,
  'x-forwarded-proto': 'https',
  'tailscale-user-login': LOGIN,
};

export interface Call {
  readonly method?: string;
  readonly path: string;
  readonly as?: DeviceCredential;
  readonly headers?: OutgoingHttpHeaders;
  /** Text or bytes are sent as they are, anything else as JSON. */
  readonly body?: unknown;
}

export interface Answer {
  readonly status: number;
  readonly headers: IncomingHttpHeaders;
  readonly text: string;
  readonly json: unknown;
}

export function call(port: number, { method, path, as, headers, body }: Call): Promise<Answer> {
  const sent = typeof body === 'string' || body instanceof Uint8Array ? body : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = request({
      ...{ host: '127.0.0.1', port, path, agent: false },
      method: method ?? (body === undefined ? 'GET' : 'POST'),
      headers: {
        ...PROXY_HEADERS,
        ...(as && { [DEVICE_AUTH_HEADER]: writeDeviceAuth(as) }),
        ...(body !== undefined && { 'content-type': 'application/json' }),
        ...headers,
      },
    });
    req.once('error', reject);
    req.once('response', (res) => {
      text(res).then((raw) => {
        const { statusCode = 0, headers: received } = res;
        resolve({ status: statusCode, headers: received, text: raw, json: JSON.parse(raw) });
      }, reject);
    });
    req.end(sent);
  });
}

/** The whole server as devices see it. `credentialFor` pairs a name the first time it is used. */
export function remoteServer(
  port: number,
  credentialFor: (name: string) => DeviceCredential,
): VersionServer {
  const ask = async <Reply>(name: string, path: string, body?: unknown): Promise<Reply> => {
    const { status, json } = await call(port, { path, as: credentialFor(name), body });
    if (status === 200) return json as Reply;
    const { error, message } = json as SyncErrorReply;
    throw new SyncRefusedError(error, message);
  };
  return {
    push: (name, request) => ask(name, SYNC_PATHS.versions, request),
    changes: (after) => ask('reader', SYNC_PATHS.changes(after)),
    version: (versionId) => ask('reader', SYNC_PATHS.version(versionId)),
    documents: () => ask('reader', SYNC_PATHS.documents),
  };
}
