import { type IncomingMessage } from 'node:http';

import { SyncRefusedError } from '../../../../src/sync/version-server.js';

export interface ReceivedJson {
  readonly value: unknown;
  readonly bytes: number;
}

/**
 * Reads a JSON body of at most `limit` bytes, and never holds more than that.
 *
 * @throws {SyncRefusedError} `too_large` or `bad_request`.
 */
export async function readJson(req: IncomingMessage, limit: number): Promise<ReceivedJson> {
  // Also makes a browser ask first, which this server never allows.
  const type = req.headers['content-type']?.split(';')[0]?.trim().toLowerCase();
  if (type !== 'application/json') refuse('bad_request', 'the request is not JSON');
  if (Number(req.headers['content-length'] ?? 0) > limit) refuse('too_large', TOO_LARGE);
  const bytes = await readUpTo(req, limit);
  try {
    return { value: JSON.parse(UTF8.decode(bytes)), bytes: bytes.byteLength };
  } catch {
    // The parser's own message can quote the body, so it is dropped.
    return refuse('bad_request', 'the request is not JSON');
  }
}

const TOO_LARGE = 'the request is too large';
/** Refuses broken text rather than changing it. */
const UTF8 = new TextDecoder('utf-8', { fatal: true });

// Listeners rather than `for await`, which would close the connection before the refusal is sent.
function readUpTo(req: IncomingMessage, limit: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    let size = 0;
    const onData = (chunk: Uint8Array): void => {
      size += chunk.byteLength;
      if (size <= limit) return void chunks.push(chunk);
      req.off('data', onData);
      chunks.length = 0;
      reject(new SyncRefusedError('too_large', TOO_LARGE));
    };
    req.on('data', onData);
    req.once('end', () => resolve(concat(chunks, size)));
    req.once('error', reject);
    req.once('close', () => reject(new SyncRefusedError('bad_request', 'the request was cut off')));
  });
}

function concat(chunks: readonly Uint8Array[], size: number): Uint8Array {
  const all = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.byteLength;
  }
  return all;
}

function refuse(code: 'bad_request' | 'too_large', message: string): never {
  throw new SyncRefusedError(code, message);
}
