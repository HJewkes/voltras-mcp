import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { type DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { madeUpVersion } from '../../../../../src/sync/__tests__/version-server-contract.js';
import { sha256 } from '../../../../../src/sync/__tests__/sha256.js';
import { type DocumentVersion } from '../../../../../src/sync/document/version.js';
import { type VersionServer } from '../../../../../src/sync/version-server.js';
import { addDevice, isPaired, revokeDevice } from '../../auth/devices.js';
import { issuePairCode, redeemPairCode } from '../../auth/pair-codes.js';
import { type ServerLogEvent } from '../../log.js';
import { openVersionsDatabase } from '../../versions/database.js';
import { createVersionStore } from '../../versions/version-store.js';
import { keepCopies, makeDueCopies } from '../due-copies.js';
import { NAS_MARKER, nasCopyAgeSec, noteNasCopy, sendToNas } from '../nas.js';
import { checkCopy, listCopies, makeNightlyCopy, nightlyCopyAgeSec } from '../nightly.js';
import { restoreCopy } from '../restore.js';
import { hashSealed, makeKeyFile, readKeyFile, sealFile } from '../sealed-file.js';

const NOW = new Date('2026-03-02T12:00:00.000Z');
const PAGE_BYTES = 4096;
const DAY_MS = 24 * 60 * 60 * 1000;
const daysLater = (days: number): Date => new Date(NOW.getTime() + days * DAY_MS);

let root: string;
let file: string;
let folder: string;
let nas: { folder: string; keyPath: string };
let db: DatabaseSync;
let open: DatabaseSync[];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'sync-backup-'));
  file = join(root, 'sync.sqlite');
  folder = join(root, 'copies');
  nas = { folder: join(root, 'nas'), keyPath: join(root, 'keys', 'copy.key') };
  mkdirSync(nas.folder);
  mkdirSync(dirname(nas.keyPath));
  writeFileSync(join(nas.folder, NAS_MARKER), '');
  open = [];
  db = openDb(file);
});

afterEach(() => {
  for (const each of open) if (each.isOpen) each.close();
  rmSync(root, { recursive: true, force: true });
});

function openDb(path: string): DatabaseSync {
  const opened = openVersionsDatabase(path);
  open.push(opened);
  return opened;
}

const serverOn = (on: DatabaseSync): VersionServer =>
  createVersionStore({ db: on, sha256, now: () => NOW, log: () => undefined });

async function pushNew(...numbers: number[]): Promise<DocumentVersion[]> {
  const versions = await Promise.all(
    numbers.map((n) => madeUpVersion({ docId: `doc-${n}`, body: { n, note: 'grip slipped' } })),
  );
  for (const version of versions) await serverOn(db).push('ipad', { version });
  return versions;
}

const copyNow = (now = NOW) => makeNightlyCopy({ db, folder, now });
const sent = (): string[] => readdirSync(nas.folder).filter((name) => name !== NAS_MARKER);
const code = (expected: string) => expect.objectContaining({ code: expected });

/** Turns over one byte near the middle of a file. */
function spoil(path: string): void {
  const bytes = readFileSync(path);
  const middle = Math.floor(bytes.length / 2);
  bytes[middle] = bytes[middle]! ^ 255;
  writeFileSync(path, bytes);
}

describe('the nightly copy', () => {
  it('holds every version, is private, and keeps its versions unchangeable', async () => {
    const versions = await pushNew(1, 2, 3);

    expect(await copyNow()).toMatchObject({ versions: 3, removed: 0 });

    expect(readdirSync(folder)).toEqual(['2026-03-02.sqlite']);
    const path = join(folder, '2026-03-02.sqlite');
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(statSync(folder).mode & 0o777).toBe(0o700);
    const copy = openDb(path);
    for (const version of versions) {
      expect((await serverOn(copy).version(version.versionId)).version).toEqual(version);
    }
    expect(() => copy.exec('DELETE FROM versions')).toThrow('never deleted');
  });

  it('is made once a day, and made late when a night was missed', async () => {
    expect(await copyNow()).not.toBeNull();
    expect(await copyNow(new Date(NOW.getTime() + 3_600_000))).toBeNull();
    expect(await copyNow(daysLater(3))).not.toBeNull();
    expect(listCopies(folder)).toEqual(['2026-03-02.sqlite', '2026-03-05.sqlite']);
  });

  it('is still made when a wrong clock once made one for a later year', async () => {
    await copyNow(new Date('2090-01-01T12:00:00.000Z'));
    expect(await copyNow()).not.toBeNull();
  });

  it('keeps 30, and the first of every month for good', async () => {
    for (let day = 0; day < 99; day += 1) makeDated(day);
    expect(await copyNow(daysLater(99))).toMatchObject({ removed: 67 });

    const kept = listCopies(folder);
    expect(kept.slice(0, 3)).toEqual([
      '2026-03-02.sqlite',
      '2026-04-01.sqlite',
      '2026-05-01.sqlite',
    ]);
    expect(kept).toHaveLength(3 + 30);
    expect(kept.at(-1)).toBe('2026-06-09.sqlite');
  });

  it.each([
    ['fails its check', { epoch: 'made-up', versions: Number.NaN }],
    ['holds too few versions', { epoch: 'made-up', versions: 0 }],
  ])('removes nothing and gets no name when it %s', async (how, outcome) => {
    await pushNew(1);
    for (let day = 0; day < 35; day += 1) makeDated(day);
    const before = listCopies(folder);
    const check = async (): Promise<typeof outcome> => {
      if (how === 'fails its check') throw new Error('damaged');
      return outcome;
    };

    await expect(makeNightlyCopy({ db, folder, now: daysLater(35), check })).rejects.toThrow();
    expect(readdirSync(folder).sort()).toEqual(before);

    await copyNow(daysLater(35));
    expect(listCopies(folder).length).toBeLessThan(before.length);
  });

  /** Stands for an older copy, which is only ever looked at by name here. */
  function makeDated(day: number): void {
    mkdirSync(folder, { recursive: true });
    const name = daysLater(day).toISOString().slice(0, 10);
    writeFileSync(join(folder, `${name}.sqlite`), '');
  }

  it('touches no file that is not a copy, and clears what an old crash left', async () => {
    mkdirSync(folder);
    const id = '00000000-0000-4000-8000-000000000000';
    const stale = `.2026-03-01.sqlite.${id}.tmp`;
    const fresh = `.2026-03-02.sqlite.${id}.tmp`;
    for (const name of ['notes.txt', 'mine.sqlite', stale, fresh]) {
      writeFileSync(join(folder, name), '');
      utimesSync(join(folder, name), NOW, name === fresh ? NOW : daysLater(-2));
    }
    await copyNow();
    expect(readdirSync(folder).sort()).toEqual(
      [fresh, '2026-03-02.sqlite', 'mine.sqlite', 'notes.txt'].sort(),
    );
  });

  it('fails its check when it is damaged, cut short or another database', async () => {
    await pushNew(...Array.from({ length: 40 }, (_, n) => n));
    await copyNow();
    const path = join(folder, '2026-03-02.sqlite');
    expect((await checkCopy(path)).versions).toBe(40);
    const whole = readFileSync(path);

    writeFileSync(path, whole.subarray(0, whole.length / 2));
    await expect(checkCopy(path)).rejects.toThrow();
    const pages = whole.length / PAGE_BYTES;
    expect(pages).toBeGreaterThan(8);
    for (let page = 1; page < pages; page += 1) {
      const bytes = Buffer.from(whole);
      bytes.fill(7, page * PAGE_BYTES, (page + 1) * PAGE_BYTES);
      writeFileSync(path, bytes);
      await expect(checkCopy(path), `page ${page}`).rejects.toThrow();
    }
    writeFileSync(path, '');
    await expect(checkCopy(path)).rejects.toThrow('not a sync database');
  });

  it('has an age, which is unknown without a copy or with one from the future', async () => {
    expect(nightlyCopyAgeSec(folder, NOW)).toBeNull();
    await copyNow();
    utimesSync(join(folder, '2026-03-02.sqlite'), NOW, NOW);
    expect(nightlyCopyAgeSec(folder, daysLater(2))).toBe(2 * 86_400);
    expect(nightlyCopyAgeSec(folder, daysLater(-1))).toBeNull();
  });
});

describe('the network copy', () => {
  const send = (more: Partial<Parameters<typeof sendToNas>[0]> = {}) =>
    sendToNas({ nas, copiesFolder: folder, ...more });
  const makeKey = () => makeKeyFile(nas.keyPath, [folder, nas.folder]);

  beforeEach(async () => {
    await pushNew(1, 2);
    await copyNow();
  });

  it('is the newest nightly copy, and unreadable without the key', async () => {
    await makeKey();
    expect(await send()).toMatchObject({ versions: 2 });

    const [name] = sent();
    expect(name).toMatch(/^2026-03-02\.sqlite\.[0-9a-f]{8}\.enc$/);
    const key = await readKeyFile(nas.keyPath, []);
    const nightly = readFileSync(join(folder, '2026-03-02.sqlite'));
    expect(await hashSealed(join(nas.folder, name!), key)).toBe(sha256Of(nightly));
    const sealed = readFileSync(join(nas.folder, name!)).toString('latin1');
    for (const plain of ['SQLite format', 'CREATE TABLE', 'doc-1', 'ipad']) {
      expect(nightly.toString('latin1')).toContain(plain);
      expect(sealed).not.toContain(plain);
    }
  });

  it.each(['missing', 'a folder'])('is not written when the marker is %s', async (how) => {
    await makeKey();
    rmSync(join(nas.folder, NAS_MARKER));
    if (how === 'a folder') mkdirSync(join(nas.folder, NAS_MARKER));
    await expect(send()).rejects.toEqual(code('no_marker'));
    expect(sent()).toEqual([]);
  });

  it('is not written, and makes no folder, when the network folder is gone', async () => {
    await makeKey();
    rmSync(nas.folder, { recursive: true });
    await expect(send()).rejects.toThrow();
    expect(existsSync(nas.folder)).toBe(false);
  });

  it('is not written without a key, and never in the clear', async () => {
    await expect(send()).rejects.toEqual(code('key_missing'));
    writeFileSync(nas.keyPath, 'not a key\n', { mode: 0o600 });
    await expect(send()).rejects.toEqual(code('key_missing'));
    expect(sent()).toEqual([]);
  });

  it('is not written with a key that others can read', async () => {
    await makeKey();
    chmodSync(nas.keyPath, 0o640);
    await expect(send()).rejects.toEqual(code('key_unsafe'));
    expect(sent()).toEqual([]);
  });

  it('is not written with a key kept beside either kind of copy, or linked from there', async () => {
    await makeKey();
    const linked = join(root, 'keys', 'linked.key');
    for (const beside of [folder, nas.folder]) {
      const keyPath = join(beside, 'copy.key');
      await expect(makeKeyFile(keyPath, [folder, nas.folder])).rejects.toEqual(
        code('key_beside_copies'),
      );
      writeFileSync(keyPath, readFileSync(nas.keyPath), { mode: 0o600 });
      symlinkSync(keyPath, linked);
      for (const path of [keyPath, linked]) {
        await expect(send({ nas: { ...nas, keyPath: path } })).rejects.toEqual(
          code('key_beside_copies'),
        );
      }
      rmSync(keyPath);
      rmSync(linked);
    }
    expect(sent()).toEqual([]);
  });

  it('gets no name when reading it back gives something else', async () => {
    await makeKey();
    const spoiled: typeof hashSealed = (path, key) => {
      spoil(path);
      return hashSealed(path, key);
    };
    await expect(send({ readBack: spoiled })).rejects.toEqual(code('damaged'));
    await expect(send({ readBack: async () => 'other' })).rejects.toEqual(
      code('read_back_differs'),
    );
    expect(sent()).toEqual([]);
  });

  it('is not sent from a nightly copy that has gone bad', async () => {
    await makeKey();
    const path = join(folder, '2026-03-02.sqlite');
    writeFileSync(path, readFileSync(path).subarray(0, 5000));
    await expect(send()).rejects.toThrow();
    expect(sent()).toEqual([]);
  });

  it('needs its own key, whole and unchanged, to be opened', async () => {
    await makeKey();
    const key = await readKeyFile(nas.keyPath, []);
    const sealed = join(root, 'sealed');
    await sealFile(file, sealed, key);
    const whole = readFileSync(sealed);

    const otherPath = join(root, 'keys', 'other.key');
    await makeKeyFile(otherPath, []);
    const other = await readKeyFile(otherPath, []);
    await expect(hashSealed(sealed, other)).rejects.toEqual(code('other_key'));
    for (const [at, length] of [
      [20, whole.length],
      [whole.length - 1, whole.length],
      [0, whole.length],
      [-1, whole.length - 100],
      [-1, 30],
    ] as const) {
      const bytes = Buffer.from(whole.subarray(0, length));
      if (at >= 0) bytes[at] = bytes[at]! ^ 1;
      writeFileSync(sealed, bytes);
      await expect(hashSealed(sealed, key)).rejects.toEqual(code('damaged'));
    }
  });
});

describe('the copies that are due', () => {
  let logged: ServerLogEvent[];
  let now: Date;
  const options = () => ({
    ...{ db, copies: { folder, nas }, now: () => now },
    log: (event: ServerLogEvent): void => void logged.push(event),
  });
  const made = (): string[] => logged.map((e) => `${e.event} ${'copy' in e ? e.copy : ''}`.trim());

  beforeEach(async () => {
    logged = [];
    now = NOW;
    await makeKeyFile(nas.keyPath, [folder, nas.folder]);
  });

  it('are one a day here and one a week on the network', async () => {
    for (let day = 0; day <= 8; day += 1) {
      now = daysLater(day);
      await makeDueCopies(options());
    }
    expect(made().filter((line) => line === 'copy_made nightly')).toHaveLength(9);
    expect(
      sent()
        .map((name) => name.slice(0, 10))
        .sort(),
    ).toEqual(['2026-03-02', '2026-03-09']);
    expect(nasCopyAgeSec(db, now)).toBe(86_400);
  });

  it('go on here when the network one fails, which is tried again the next time', async () => {
    rmSync(join(nas.folder, NAS_MARKER));
    expect(await makeDueCopies(options())).toEqual([code('no_marker')]);
    expect(logged).toContainEqual({ event: 'copy_failed', copy: 'nas', error: 'no_marker' });
    expect(nasCopyAgeSec(db, now)).toBeNull();

    writeFileSync(join(nas.folder, NAS_MARKER), '');
    logged = [];
    expect(await makeDueCopies(options())).toEqual([]);
    expect(made()).toEqual(['copy_made nas']);
  });

  it('are made at the start', async () => {
    const stop = keepCopies({ ...options(), copies: { folder, nas: null } });
    await expect.poll(made).toEqual(['copy_made nightly']);
    await stop();
  });

  it('are given up when the server stops, without a fault or a file', async () => {
    await pushNew(...Array.from({ length: 200 }, (_, n) => n));
    const stop = keepCopies(options());
    await stop();
    expect(logged).toEqual([]);
    expect(readdirSync(folder)).toEqual([]);
    expect(sent()).toEqual([]);
  });
});

describe('restoring', () => {
  const target = (): string => join(root, 'restored.sqlite');
  const nightly = (): string => join(folder, '2026-03-02.sqlite');
  const restore = (copy = nightly(), current = file) => {
    const readKey = () => readKeyFile(nas.keyPath, []);
    return restoreCopy({ copy, target: target(), current, readKey });
  };

  it('gives a new epoch, and takes back every version the devices still hold', async () => {
    const early = await pushNew(1, 2);
    noteNasCopy(db, NOW);
    await copyNow();
    const bytes = readFileSync(nightly());
    const edit = await madeUpVersion({ docId: 'doc-1', body: { n: 9 }, parents: [early[0]!] });
    await serverOn(db).push('mac', { version: edit });
    const all = [...early, edit, ...(await pushNew(3))];
    const before = await serverOn(db).changes(0);

    expect(await restore()).toEqual({ versions: 2, revokedAgain: 0 });

    const restoredDb = openDb(target());
    const server = serverOn(restoredDb);
    const restored = await server.changes(0);
    expect(nasCopyAgeSec(restoredDb, NOW)).toBeNull();
    expect(restored.epoch).not.toBe(before.epoch);
    expect(restored.versions).toEqual(before.versions.slice(0, 2));
    // A device that sees another epoch sends everything it has, in any order.
    for (const version of [...all].reverse()) await server.push('ipad', { version });
    for (const version of all) {
      expect((await server.version(version.versionId)).version).toEqual(version);
    }
    const heads = (documents: Awaited<ReturnType<VersionServer['documents']>>['documents']) =>
      documents.map((doc) => [doc.docId, doc.heads.map((head) => head.versionId)]);
    expect(heads((await server.documents()).documents)).toEqual(
      heads((await serverOn(db).documents()).documents),
    );
    expect(readFileSync(nightly())).toEqual(bytes);
    expect((await serverOn(db).changes(0)).epoch).toBe(before.epoch);
  });

  it('works from the network copy alone, with its key', async () => {
    const versions = await pushNew(1, 2);
    await makeKeyFile(nas.keyPath, []);
    await copyNow();
    await sendToNas({ nas, copiesFolder: folder });
    db.close();
    rmSync(file);
    rmSync(folder, { recursive: true });
    const copy = join(nas.folder, sent()[0]!);
    const key = readFileSync(nas.keyPath);

    rmSync(nas.keyPath);
    await expect(restore(copy)).rejects.toEqual(code('key_missing'));
    expect(existsSync(target())).toBe(false);
    writeFileSync(nas.keyPath, key, { mode: 0o600 });
    expect(await restore(copy)).toEqual({ versions: 2, revokedAgain: 0 });

    const server = serverOn(openDb(target()));
    for (const version of versions) {
      expect((await server.version(version.versionId)).version).toEqual(version);
    }
    expect(statSync(target()).mode & 0o777).toBe(0o600);
  });

  it('never writes over a file, the one in use included', async () => {
    await pushNew(1);
    await copyNow();
    await pushNew(2);
    const readKey = () => readKeyFile(nas.keyPath, []);
    const onto = restoreCopy({ copy: nightly(), target: file, current: file, readKey });
    await expect(onto).rejects.toEqual(code('target_exists'));
    expect((await serverOn(db).changes(0)).versions).toHaveLength(2);
  });

  it('leaves nothing behind when the copy is damaged or is something else', async () => {
    await pushNew(1);
    await copyNow();
    writeFileSync(nightly(), readFileSync(nightly()).subarray(0, 6000));
    await expect(restore()).rejects.toThrow();
    writeFileSync(nightly(), 'made-up text that is no database'.repeat(40));
    await expect(restore()).rejects.toThrow();
    expect(readdirSync(root).sort()).toEqual(['copies', 'keys', 'nas', 'sync.sqlite']);
  });

  it('lets in no device revoked since the copy, and no old pairing code', async () => {
    const ipad = addDevice(db, 'iPad', NOW);
    const mac = addDevice(db, 'Mac', NOW);
    const { code: pairCode } = issuePairCode(db, 'Phone', NOW);
    await copyNow();
    revokeDevice(db, ipad.deviceId, daysLater(1));

    expect(await restore()).toMatchObject({ revokedAgain: 1 });

    const restored = openDb(target());
    expect(isPaired(restored, ipad)).toBe(false);
    expect(isPaired(restored, mac)).toBe(true);
    expect(redeemPairCode(restored, pairCode, NOW)).toBeNull();
  });

  it('says so when the file in use cannot tell who was revoked', async () => {
    addDevice(db, 'iPad', NOW);
    await copyNow();
    const fresh = join(root, 'fresh.sqlite');
    openDb(fresh);

    for (const current of [join(root, 'gone.sqlite'), fresh]) {
      expect(await restore(nightly(), current)).toMatchObject({ revokedAgain: null });
      rmSync(target());
    }
  });
});

const sha256Of = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
