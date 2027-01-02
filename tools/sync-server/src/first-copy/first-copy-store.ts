// Holds one file for a short while: the store that fills a new device (VW-1304). Unlike a version it
// is a whole training history in the clear, so it is kept in a private folder, never copied at
// night, and removed once it has been used or after a day.

import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, statfs, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { readManifest, writeManifest } from '../../../../src/sync/first-copy.js';
import { type FirstCopyManifest } from '../../../../src/sync/protocol.js';
import { SyncRefusedError } from '../../../../src/sync/version-server.js';

/** A made-up two-year history of one unit is about 0.3 GB. */
export const MAX_FIRST_COPY_BYTES = 4 * 1024 ** 3;
/** Left free for the versions, which matter more than this file. */
const SPARE_BYTES = 1024 ** 3;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Names the file in use. Written last, so that it never names one that is not whole. */
const CURRENT = 'current.json';

export interface HeldFile {
  readonly manifest: FirstCopyManifest;
  readonly path: string;
}

export interface FirstCopyStoreOptions {
  /** A folder of its own: whatever else is in it is removed. */
  readonly folder: string;
  readonly now: () => Date;
  readonly freeBytes?: (folder: string) => Promise<number>;
}

export interface FirstCopyStore {
  /**
   * Keeps a file in place of any earlier one. `mayKeep` is asked once all of it has come.
   *
   * @throws {SyncRefusedError} `too_large`, `hash_mismatch` or `bad_request`. An earlier file stays.
   */
  receive(manifest: FirstCopyManifest, file: Readable, mayKeep: () => void): Promise<void>;
  /** The file held now, or `null`. Never one over a day old. */
  current(): Promise<HeldFile | null>;
  /** Removes that file, and no other. False when it is not held. */
  remove(sha256: string): Promise<boolean>;
  /** Removes a file over a day old, and what a broken upload left. Gives the number removed. */
  tidy(): Promise<number>;
}

export function createFirstCopyStore(options: FirstCopyStoreOptions): FirstCopyStore {
  const { folder, now, freeBytes = readFreeBytes } = options;
  const uploads = new Set<string>();
  // One change at a time, so that two uploads ending together cannot remove each other's file.
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(change: () => Promise<T>): Promise<T> => {
    const mine = last.then(change, change);
    last = mine.catch(() => undefined);
    return mine;
  };

  const held = async (): Promise<(HeldFile & { name: string }) | null> => {
    const text = await readFile(join(folder, CURRENT), 'utf8').catch(() => null);
    if (text === null) return null;
    const { receivedAt, name, manifest } = JSON.parse(text) as Record<string, unknown>;
    const known = readManifest(typeof manifest === 'string' ? manifest : undefined);
    // A clock set back must not keep the file for longer, so its distance counts either way.
    const age = Math.abs(now().getTime() - Number(receivedAt));
    if (known === null || typeof name !== 'string' || !(age < DAY_MS)) return null;
    return { manifest: known, name, path: join(folder, name) };
  };

  /** Removes everything but the named file and uploads still arriving. */
  const clear = async (kept: string | null): Promise<number> => {
    const names = await readdir(folder).catch((): string[] => []);
    const keep = new Set([...uploads, ...(kept === null ? [] : [kept, CURRENT])]);
    const old = names.filter((name) => !keep.has(name));
    for (const name of old) await rm(join(folder, name), { force: true });
    return old.filter((name) => name !== CURRENT).length;
  };

  return {
    async receive(manifest, file, mayKeep) {
      await mkdir(folder, { recursive: true, mode: 0o700 });
      await needRoom(manifest.bytes, await freeBytes(folder));
      const name = `${randomUUID()}.sqlite`;
      uploads.add(name);
      try {
        await writeChecked(file, join(folder, name), manifest);
        await inTurn(async () => {
          mayKeep();
          const receivedAt = now().getTime();
          const text = JSON.stringify({ name, receivedAt, manifest: writeManifest(manifest) });
          const draft = join(folder, `${name}.json`);
          await writeFile(draft, text, { mode: 0o600, flush: true });
          await rename(draft, join(folder, CURRENT));
          uploads.delete(name);
          await clear(name);
        });
      } catch (error) {
        await rm(join(folder, name), { force: true });
        throw error;
      } finally {
        uploads.delete(name);
      }
    },
    current: held,
    remove: (sha256) =>
      inTurn(async () => {
        if ((await held())?.manifest.sha256 !== sha256) return false;
        await clear(null);
        return true;
      }),
    tidy: () => inTurn(async () => clear((await held())?.name ?? null)),
  };
}

async function needRoom(bytes: number, free: number): Promise<void> {
  if (bytes > MAX_FIRST_COPY_BYTES)
    throw new SyncRefusedError('too_large', 'the file is too large');
  if (bytes + SPARE_BYTES > free) {
    throw new SyncRefusedError('too_large', 'the server has no room for the file');
  }
}

/** Writes no more than the manifest says, and nothing that does not match it is kept. */
async function writeChecked(
  file: Readable,
  path: string,
  { bytes, sha256 }: FirstCopyManifest,
): Promise<void> {
  const hash = createHash('sha256');
  let size = 0;
  const differs = (): SyncRefusedError =>
    new SyncRefusedError('hash_mismatch', 'the file is not the one its manifest describes');
  await pipeline(
    file,
    async function* (source: AsyncIterable<Uint8Array>) {
      for await (const chunk of source) {
        size += chunk.byteLength;
        if (size > bytes) throw differs();
        hash.update(chunk);
        yield chunk;
      }
      if (size !== bytes || hash.digest('hex') !== sha256) throw differs();
    },
    createWriteStream(path, { flags: 'wx', mode: 0o600, flush: true }),
  );
}

async function readFreeBytes(folder: string): Promise<number> {
  const { bavail, bsize } = await statfs(folder);
  return bavail * bsize;
}
