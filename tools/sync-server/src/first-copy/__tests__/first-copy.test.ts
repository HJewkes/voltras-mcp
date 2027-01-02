import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { sha256 } from '../../../../../src/sync/__tests__/sha256.js';
import { DEVICE_AUTH_HEADER, writeDeviceAuth } from '../../../../../src/sync/device-auth.js';
import {
  FIRST_COPY_EPOCH_HEADER,
  FIRST_COPY_MANIFEST_HEADER,
  FIRST_COPY_TYPE,
  firstCopyDone,
  readManifest,
  writeManifest,
} from '../../../../../src/sync/first-copy.js';
import { SYNC_PATHS, type FirstCopyManifest } from '../../../../../src/sync/protocol.js';
import { addDevice, revokeDevice } from '../../auth/devices.js';
import { call, HOST, LOGIN, PROXY_HEADERS, type Call } from '../../http/__tests__/http-client.js';
import { startListener } from '../../http/listener.js';
import { type ServerLogEvent } from '../../log.js';
import { openVersionsDatabase, readEpoch } from '../../versions/database.js';
import { createVersionStore } from '../../versions/version-store.js';
import {
  createFirstCopyStore,
  MAX_FIRST_COPY_BYTES,
  type FirstCopyStore,
} from '../first-copy-store.js';

const HOUR_MS = 60 * 60 * 1000;

let root: string;
let folder: string;
let now: Date;
let store: FirstCopyStore;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'first-copy-'));
  folder = join(root, 'held');
  now = new Date('2026-03-02T12:00:00.000Z');
  store = createFirstCopyStore({ folder, now: () => now });
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

const fileOf = (text: string): { bytes: string; manifest: FirstCopyManifest } => ({
  bytes: text,
  manifest: {
    ...{ sha256: sha256(text), bytes: Buffer.byteLength(text), storeSchema: 57 },
    rowCounts: { sessions: 2, sets: 9 },
  },
});
const first = fileOf('a made-up file'.repeat(10_000));
const second = fileOf('another made-up file'.repeat(10_000));
const code = (expected: string) => expect.objectContaining({ code: expected });
const held = (): string[] =>
  statSync(folder, { throwIfNoEntry: false }) ? readdirSync(folder) : [];
const receive = ({ manifest, bytes }: typeof first, mayKeep = (): void => undefined) =>
  store.receive(manifest, Readable.from([Buffer.from(bytes)]), mayKeep);

describe('the manifest header', () => {
  it('reads back what was written, and nothing of another shape', () => {
    const { manifest } = first;
    expect(readManifest(writeManifest(manifest))).toEqual(manifest);
    for (const wrong of [
      undefined,
      '',
      '[]',
      JSON.stringify({ ...manifest, sha256: 'x' }),
      JSON.stringify({ ...manifest, bytes: 0 }),
      JSON.stringify({ ...manifest, bytes: -1 }),
      JSON.stringify({ ...manifest, rowCounts: { 'a table; drop': 1 } }),
      JSON.stringify({ ...manifest, rowCounts: { sets: '9' } }),
      JSON.stringify({ ...manifest, more: 1 }),
    ]) {
      expect(readManifest(wrong)).toBeNull();
    }
  });
});

describe('the held file', () => {
  it('is private, survives a restart, and gives way to a newer one', async () => {
    await receive(first);
    expect(statSync(folder).mode & 0o777).toBe(0o700);
    const restarted = createFirstCopyStore({ folder, now: () => now });
    await restarted.tidy();
    const current = await restarted.current();
    expect(current?.manifest).toEqual(first.manifest);
    expect(statSync(current!.path).mode & 0o777).toBe(0o600);

    await receive(second);
    expect((await store.current())?.manifest).toEqual(second.manifest);
    expect(held()).toHaveLength(2);
  });

  it('stays when a later upload is wrong, too long, cut off or no longer allowed', async () => {
    await receive(first);
    const { manifest, bytes } = second;
    const revoked = (): never => {
      throw new Error('revoked');
    };
    const cutOff = Readable.from(
      (async function* () {
        yield Buffer.from(bytes.slice(0, 100));
        throw new Error('cut off');
      })(),
    );
    const wrong = { manifest, bytes: bytes.replace('a', 'b') };
    await expect(receive(wrong)).rejects.toEqual(code('hash_mismatch'));
    await expect(receive({ manifest, bytes: `${bytes}!` })).rejects.toEqual(code('hash_mismatch'));
    await expect(receive({ manifest, bytes: '' })).rejects.toEqual(code('hash_mismatch'));
    await expect(store.receive(manifest, cutOff, () => undefined)).rejects.toThrow('cut off');
    await expect(receive(second, revoked)).rejects.toThrow('revoked');

    expect((await store.current())?.manifest).toEqual(first.manifest);
    expect(held()).toHaveLength(2);
  });

  it('is removed once it is confirmed, by its own name only', async () => {
    await receive(second);
    expect(await store.remove(first.manifest.sha256)).toBe(false);
    expect(await store.current()).not.toBeNull();
    expect(await store.remove(second.manifest.sha256)).toBe(true);
    expect(await store.current()).toBeNull();
    expect(held()).toEqual([]);
  });

  it.each([
    ['after a day', 24 * HOUR_MS],
    ['when the clock has gone back by more than one', -25 * HOUR_MS],
  ])('is not given out %s, and is removed', async (_when, later) => {
    await receive(first);
    now = new Date(now.getTime() + 24 * HOUR_MS - 1);
    expect(await store.tidy()).toBe(0);
    expect(await store.current()).not.toBeNull();

    now = new Date(now.getTime() - 24 * HOUR_MS + 1 + later);
    expect(await store.current()).toBeNull();
    expect(await store.tidy()).toBe(1);
    expect(held()).toEqual([]);
  });

  it('leaves one whole file when two arrive at once, and clears what a crash left', async () => {
    await receive(first);
    writeFileSync(join(folder, 'left-by-a-crash.sqlite'), 'part');
    await Promise.all([receive(first), receive(second)]);
    const current = await store.current();
    expect(statSync(current!.path).size).toBe(current!.manifest.bytes);
    expect(held()).toHaveLength(2);
  });

  it('is refused when it is too large, or would fill the disk', async () => {
    const huge = { ...first.manifest, bytes: MAX_FIRST_COPY_BYTES + 1 };
    await expect(receive({ ...first, manifest: huge })).rejects.toEqual(code('too_large'));
    store = createFirstCopyStore({ folder, now: () => now, freeBytes: async () => 1024 ** 3 });
    await expect(receive(first)).rejects.toEqual(code('too_large'));
    expect(held()).toEqual([]);
  });
});

describe('over HTTP', () => {
  let db: DatabaseSync;
  let logged: ServerLogEvent[];
  let listener: Awaited<ReturnType<typeof startListener>>;

  beforeEach(async () => {
    db = openVersionsDatabase(':memory:');
    logged = [];
    const log = (event: ServerLogEvent): void => void logged.push(event);
    const clock = (): Date => now;
    listener = await startListener({
      ...{ port: 0, proxy: { host: HOST, login: LOGIN }, db, firstCopy: store, now: clock, log },
      versions: createVersionStore({ db, sha256, now: clock, log }),
      copyAges: () => ({ nightlyCopyAgeSec: null, nasCopyAgeSec: null }),
    });
  });

  afterEach(async () => {
    await listener.close();
    db.close();
  });

  const path = SYNC_PATHS.firstCopy;
  const ask = (what: Call) => call(listener.port, what);
  const put = ({ manifest, bytes }: typeof first, more: Partial<Call> = {}): Call => ({
    ...{ method: 'PUT', path, body: bytes, ...more },
    headers: {
      'content-type': FIRST_COPY_TYPE,
      [FIRST_COPY_MANIFEST_HEADER]: writeManifest(manifest),
      ...more.headers,
    },
  });

  it('takes the file from one device, gives it to another, and drops it when told', async () => {
    const mac = addDevice(db, 'Mac', now);
    const ipad = addDevice(db, 'iPad', now);
    const reply = { epoch: readEpoch(db), sha256: first.manifest.sha256 };

    expect(await ask(put(first, { as: mac }))).toMatchObject({ status: 200, json: reply });
    const got = await fetchFile(ipad);
    expect(got.body).toBe(first.bytes);
    expect(readManifest(got.headers[FIRST_COPY_MANIFEST_HEADER] as string)).toEqual(first.manifest);
    expect(got.headers[FIRST_COPY_EPOCH_HEADER]).toBe(reply.epoch);

    const done = { method: 'DELETE', path: firstCopyDone(reply.sha256), as: ipad };
    for (let n = 0; n < 2; n += 1) {
      expect(await ask(done)).toMatchObject({ status: 200, json: reply });
    }
    expect(await ask({ path, as: ipad })).toMatchObject({ status: 404 });
    expect(JSON.stringify(logged)).not.toContain('made-up file');
    expect(logged.filter(({ event }) => event === 'request')).toHaveLength(5);
  });

  it('wants a paired device for each of the three', async () => {
    await receive(first);
    const done = firstCopyDone(first.manifest.sha256);
    for (const what of [put(second), { path }, { method: 'DELETE', path: done }]) {
      expect((await ask(what)).status).toBe(401);
    }
    expect((await store.current())?.manifest).toEqual(first.manifest);
  });

  it('keeps nothing from a device revoked while it was sending', async () => {
    const mac = addDevice(db, 'Mac', now);
    const taken = store.receive.bind(store);
    store.receive = (manifest, file, mayKeep) => {
      revokeDevice(db, mac.deviceId, now);
      return taken(manifest, file, mayKeep);
    };
    expect((await ask(put(first, { as: mac }))).status).toBe(401);
    expect(held()).toEqual([]);
  });

  it.each([
    ['no manifest', { [FIRST_COPY_MANIFEST_HEADER]: [] }, 400],
    ['a broken manifest', { [FIRST_COPY_MANIFEST_HEADER]: '{' }, 400],
    ['another type', { 'content-type': 'text/plain' }, 400],
    [
      'the manifest of another file',
      { [FIRST_COPY_MANIFEST_HEADER]: writeManifest(second.manifest) },
      422,
    ],
  ])('refuses a file with %s, and says so', async (_what, headers, status) => {
    const as = addDevice(db, 'Mac', now);
    expect((await ask(put(first, { as, headers }))).status).toBe(status);
    expect(held()).toEqual([]);
  });

  it('can still say why when it refuses a file that is only partly here', async () => {
    const as = addDevice(db, 'Mac', now);
    const tooLong = { ...first, bytes: 'x'.repeat(20_000_000) };
    expect(await ask(put(tooLong, { as }))).toMatchObject({
      status: 422,
      json: { error: 'hash_mismatch' },
    });
    expect(held()).toEqual([]);
  });

  it('refuses a confirmation that names no file', async () => {
    const as = addDevice(db, 'iPad', now);
    expect((await ask({ method: 'DELETE', path, as })).status).toBe(400);
  });

  /** `call` reads JSON, and this answer is a file. */
  function fetchFile(as: Parameters<typeof writeDeviceAuth>[0]) {
    const headers = { ...PROXY_HEADERS, [DEVICE_AUTH_HEADER]: writeDeviceAuth(as) };
    return new Promise<{ headers: Record<string, unknown>; body: string }>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port: listener.port, path, headers }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () =>
          resolve({ headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }),
        );
      });
      req.once('error', reject);
      req.end();
    });
  }
});
