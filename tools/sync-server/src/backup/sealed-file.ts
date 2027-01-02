// A copy encrypted for a place others can read (VW-1304): AES-256-GCM, with a new random nonce for
// every file. The cipher also proves that the whole file is unchanged.
//
//   8 bytes  what this is, and its format number
//   8 bytes  which key it needs, as the start of a hash of the key
//  12 bytes  nonce
//   ...      the contents
//  16 bytes  the cipher's own check
//
// The key is one line of 64 hex digits in a file of its own. It must not be kept beside the
// copies, where whoever takes one takes both.

import { createCipheriv, createDecipheriv, createHash, randomBytes, type Hash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { open, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';
import { pipeline } from 'node:stream/promises';

import { CopyRefusedError } from './refused.js';

const MAGIC = new TextEncoder().encode('VSYNCOP1');
const KEY_BYTES = 32;
const KEY_ID_BYTES = 8;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const HEADER_BYTES = MAGIC.length + KEY_ID_BYTES + NONCE_BYTES;
const OTHER_ACCOUNTS = 0o077;
const CIPHER = 'aes-256-gcm';

/** Opaque, so that the key itself is not passed about or printed by accident. */
export class CopyKey {
  readonly #key: Uint8Array;
  readonly id: Uint8Array;

  constructor(key: Uint8Array) {
    this.#key = key;
    const hash = createHash('sha256').update('copy key id\n').update(key).digest();
    this.id = hash.subarray(0, KEY_ID_BYTES);
  }

  cipher(nonce: Uint8Array) {
    return createCipheriv(CIPHER, this.#key, nonce, { authTagLength: TAG_BYTES });
  }

  decipher(nonce: Uint8Array) {
    return createDecipheriv(CIPHER, this.#key, nonce, { authTagLength: TAG_BYTES });
  }
}

/** Makes a key file that only its owner can read. Never replaces one. */
export async function makeKeyFile(path: string, copyFolders: readonly string[]): Promise<void> {
  await refuseBesideCopies(path, copyFolders);
  const key = randomBytes(KEY_BYTES).toString('hex');
  await writeFile(path, `${key}\n`, { flag: 'wx', mode: 0o600, flush: true });
}

/** @throws {CopyRefusedError} when the key is missing, open to others, or kept with the copies. */
export async function readKeyFile(path: string, copyFolders: readonly string[]): Promise<CopyKey> {
  const stats = await stat(path).catch((error: NodeJS.ErrnoException) => {
    throw new CopyRefusedError('key_missing', `the key file cannot be read (${error.code})`);
  });
  await refuseBesideCopies(path, copyFolders);
  if (!stats.isFile() || (stats.mode & OTHER_ACCOUNTS) !== 0) {
    throw new CopyRefusedError('key_unsafe', 'the key file must be readable by its owner only');
  }
  const text = (await readFile(path, 'utf8')).trim();
  if (!/^[0-9a-f]{64}$/.test(text)) {
    throw new CopyRefusedError('key_missing', 'the key file does not hold a key');
  }
  return new CopyKey(Buffer.from(text, 'hex'));
}

/** Encrypts `from` into the new file `to`. Returns the SHA-256 of what it read. */
export async function sealFile(
  from: string,
  to: string,
  key: CopyKey,
  signal?: AbortSignal,
): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(
    createReadStream(from),
    (source: AsyncIterable<Uint8Array>) => sealed(source, key, hash),
    createWriteStream(to, { flags: 'wx', mode: 0o600, flush: true }),
    { signal },
  );
  return hash.digest('hex');
}

async function* sealed(source: AsyncIterable<Uint8Array>, key: CopyKey, hash: Hash) {
  const nonce = randomBytes(NONCE_BYTES);
  const header = Buffer.concat([MAGIC, key.id, nonce]);
  const cipher = key.cipher(nonce).setAAD(header);
  yield header;
  for await (const chunk of source) {
    hash.update(chunk);
    yield cipher.update(chunk);
  }
  yield Buffer.concat([cipher.final(), cipher.getAuthTag()]);
}

/**
 * The contents of a sealed file, piece by piece. Do not use any of it until the last piece has
 * come: only then is the whole known to be unchanged.
 *
 * @throws {CopyRefusedError} `other_key` or `damaged`.
 */
export async function* openSealed(path: string, key: CopyKey): AsyncGenerator<Uint8Array> {
  const { header, tag, end } = await readEnds(path);
  const nonceAt = HEADER_BYTES - NONCE_BYTES;
  if (!MAGIC.every((byte, i) => header[i] === byte)) throw damaged();
  if (!key.id.every((byte, i) => header[MAGIC.length + i] === byte)) {
    throw new CopyRefusedError('other_key', 'the copy was made with another key');
  }
  const decipher = key.decipher(header.subarray(nonceAt)).setAAD(header).setAuthTag(tag);
  for await (const chunk of createReadStream(path, { start: HEADER_BYTES, end })) {
    yield decipher.update(chunk as Uint8Array);
  }
  let last: Uint8Array;
  try {
    last = decipher.final();
  } catch {
    throw damaged();
  }
  yield last;
}

export async function hashSealed(path: string, key: CopyKey): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of openSealed(path, key)) hash.update(chunk);
  return hash.digest('hex');
}

/** True when a file begins as a sealed one does. */
export async function isSealed(path: string): Promise<boolean> {
  const file = await open(path, 'r');
  try {
    const { buffer } = await file.read(new Uint8Array(MAGIC.length), 0, MAGIC.length, 0);
    return MAGIC.every((byte, i) => buffer[i] === byte);
  } finally {
    await file.close();
  }
}

async function readEnds(path: string) {
  const file = await open(path, 'r');
  try {
    const { size } = await file.stat();
    if (size <= HEADER_BYTES + TAG_BYTES) throw damaged();
    const header = new Uint8Array(HEADER_BYTES);
    const tag = new Uint8Array(TAG_BYTES);
    await file.read(header, 0, HEADER_BYTES, 0);
    await file.read(tag, 0, TAG_BYTES, size - TAG_BYTES);
    return { header, tag, end: size - TAG_BYTES - 1 };
  } finally {
    await file.close();
  }
}

const damaged = (): CopyRefusedError =>
  new CopyRefusedError('damaged', 'the encrypted copy is damaged or cut short');

async function refuseBesideCopies(path: string, folders: readonly string[]): Promise<void> {
  const key = await realPath(path);
  for (const folder of folders) {
    const inside = relative(await realPath(folder), key);
    if (inside.startsWith('..') || isAbsolute(inside)) continue;
    throw new CopyRefusedError(
      'key_beside_copies',
      'the key file is kept with the copies; move it to a folder of its own',
    );
  }
}

/** Follows links, so that none can hide where a file is. The file itself need not exist. */
async function realPath(path: string): Promise<string> {
  return realpath(path).catch(async () => join(await realpath(dirname(path)), basename(path)));
}
