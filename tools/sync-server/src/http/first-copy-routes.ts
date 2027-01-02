import { open } from 'node:fs/promises';
import { type IncomingMessage } from 'node:http';

import {
  FIRST_COPY_EPOCH_HEADER,
  FIRST_COPY_MANIFEST_HEADER,
  FIRST_COPY_TYPE,
  isSha256,
  readManifest,
  writeManifest,
  type FirstCopyReply,
} from '../../../../src/sync/first-copy.js';
import { SYNC_PATHS } from '../../../../src/sync/protocol.js';
import { SyncRefusedError } from '../../../../src/sync/version-server.js';
import { FileReply } from './file-reply.js';
import { type Route, type RouteInput, type RouteServices } from './routes.js';

const route = (name: string, method: Route['method'], answer: Route['answer']): Route => ({
  ...{ name, method, open: false, maxBytes: 0 },
  answer,
});

export const FIRST_COPY_ROUTES: readonly [string, Route][] = [
  [`PUT ${SYNC_PATHS.firstCopy}`, route('first_copy_put', 'PUT', put)],
  [`GET ${SYNC_PATHS.firstCopy}`, route('first_copy_get', 'GET', get)],
  [`DELETE ${SYNC_PATHS.firstCopy}`, route('first_copy_done', 'DELETE', done)],
];

async function put(input: RouteInput, services: RouteServices): Promise<FirstCopyReply> {
  const { request, mustBePaired } = input;
  const manifest = readManifest(headerOf(request));
  if (manifest === null || request.headers['content-type'] !== FIRST_COPY_TYPE) {
    throw new SyncRefusedError('bad_request', 'the file has no manifest or another type');
  }
  try {
    await services.firstCopy.receive(manifest, request, mustBePaired);
  } catch (error) {
    if (!request.complete && request.destroyed && !(error instanceof SyncRefusedError)) {
      throw new SyncRefusedError('bad_request', 'the file was cut off');
    }
    throw error;
  }
  return { epoch: services.epoch(), sha256: manifest.sha256 };
}

async function get(_input: RouteInput, services: RouteServices): Promise<FileReply> {
  const held = await services.firstCopy.current();
  // Opened before the reply begins: the file may be removed while it is being sent.
  const file = held === null ? null : await open(held.path, 'r').catch(() => null);
  if (held === null || file === null) throw new SyncRefusedError('not_found', 'no file is waiting');
  return new FileReply(file, held.manifest.bytes, {
    'content-type': FIRST_COPY_TYPE,
    [FIRST_COPY_MANIFEST_HEADER]: writeManifest(held.manifest),
    [FIRST_COPY_EPOCH_HEADER]: services.epoch(),
  });
}

async function done({ url }: RouteInput, services: RouteServices): Promise<FirstCopyReply> {
  const sha256 = url.searchParams.get('sha256');
  if (!isSha256(sha256)) throw new SyncRefusedError('bad_request', 'the file is not named');
  // Saying so twice is fine: the first reply may have been lost.
  await services.firstCopy.remove(sha256);
  return { epoch: services.epoch(), sha256 };
}

function headerOf({ headers }: IncomingMessage): string | undefined {
  const value = headers[FIRST_COPY_MANIFEST_HEADER];
  return typeof value === 'string' ? value : undefined;
}
