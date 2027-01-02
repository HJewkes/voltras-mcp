import { copyFileSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  describeVersionServer,
  madeUpVersion,
} from '../../../../../src/sync/__tests__/version-server-contract.js';
import { sha256 } from '../../../../../src/sync/__tests__/sha256.js';
import { type DocumentVersion } from '../../../../../src/sync/document/version.js';
import { type VersionServer } from '../../../../../src/sync/version-server.js';
import { openVersionsDatabase } from '../database.js';
import { createVersionStore, type VersionLogEvent } from '../version-store.js';

const NOW = '2026-03-02T12:00:00.000Z';

let folder: string;
let file: string;
let open: DatabaseSync[];
let logged: VersionLogEvent[];

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'sync-server-'));
  file = join(folder, 'sync.sqlite');
  open = [];
  logged = [];
});

afterEach(() => {
  for (const db of open) if (db.isOpen) db.close();
  rmSync(folder, { recursive: true, force: true });
});

function openDb(path = file): DatabaseSync {
  const db = openVersionsDatabase(path);
  open.push(db);
  return db;
}

function serve(db: DatabaseSync, pageSize?: number): VersionServer {
  const log = (event: VersionLogEvent): void => void logged.push(event);
  const size = pageSize === undefined ? {} : { pageSize };
  return createVersionStore({ db, sha256, now: () => new Date(NOW), log, ...size });
}

/** A connection with none of this program's settings, as another tool would open the file. */
function openPlainly(path = file): DatabaseSync {
  const db = new DatabaseSync(path);
  open.push(db);
  return db;
}

describeVersionServer('SQLite server', () => serve(openDb(':memory:')));
// Small pages, so that every listing in the contract also crosses page boundaries.
describeVersionServer('SQLite server, two versions a page', () => serve(openDb(':memory:'), 2));

describe('the server file', () => {
  it('keeps versions, stamps and the epoch when it is closed and opened again', async () => {
    const version = await madeUpVersion({ body: { load: 40 } });
    const db = openDb();
    const pushed = await serve(db).push('ipad', { version });
    db.close();

    const reopened = serve(openDb());

    expect(await reopened.version(version.versionId)).toEqual({
      epoch: pushed.epoch,
      version,
      stamp: pushed.stamp,
    });
    expect(await reopened.push('mac', { version })).toEqual(pushed);
  });

  it('gives each new file its own epoch', async () => {
    const [a, b] = [openDb(':memory:'), openDb(':memory:')];
    expect((await serve(a).changes(0)).epoch).not.toBe((await serve(b).changes(0)).epoch);
  });

  it('can be read by its owner only', () => {
    openDb();
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it('refuses a database that is not its own, and leaves it unchanged', () => {
    const other = openPlainly();
    other.exec('CREATE TABLE sessions (id TEXT); PRAGMA user_version = 56');
    other.close();
    const before = readFileSync(file);

    expect(() => openVersionsDatabase(file)).toThrow('not a sync database');
    expect(readFileSync(file)).toEqual(before);
  });

  it('refuses a file made by a newer server', () => {
    openDb().exec('PRAGMA user_version = 2');
    expect(() => openVersionsDatabase(file)).toThrow('schema 2');
  });
});

describe('a stored version', () => {
  it.each([
    ['updated', `UPDATE versions SET rank = 99`],
    ['deleted', `DELETE FROM versions`],
    ['replaced', `INSERT OR REPLACE INTO versions SELECT * FROM versions`],
    [
      'replaced under another position',
      `INSERT OR REPLACE INTO versions
       SELECT 99, version_id, kind, doc_id, schema, body_hash, parent_a, parent_b, rank,
         'intruder', received_at, content FROM versions`,
    ],
  ])('cannot be %s, even from a plain connection', async (_how, sql) => {
    const version = await madeUpVersion();
    const server = serve(openDb());
    const { stamp } = await server.push('ipad', { version });

    expect(() => openPlainly().exec(sql)).toThrow(/a stored version/);
    expect(await server.version(version.versionId)).toMatchObject({ version, stamp });
  });
});

describe('a crash in the middle of a write', () => {
  /** Noise, so that it does not compress away and the write outgrows SQLite's small cache. */
  const largeBody = (): { noise: string } => ({
    noise: Array.from({ length: 4000 }, (_, i) => sha256(String(i))).join(''),
  });

  /** Calls `crash` after the row is written and before the transaction commits. */
  function crashDuringWrite(db: DatabaseSync, crash: () => void): void {
    db.exec('PRAGMA cache_size = 5');
    db.function('crash', () => {
      crash();
      throw new Error('crashed');
    });
    db.exec('CREATE TEMP TRIGGER crash AFTER INSERT ON versions BEGIN SELECT crash(); END');
  }

  async function serverWithOneVersion(): Promise<{ db: DatabaseSync; stored: DocumentVersion }> {
    const stored = await madeUpVersion({ body: { load: 40 } });
    const db = openDb();
    await serve(db).push('ipad', { version: stored });
    return { db, stored };
  }

  it('leaves the earlier versions whole, and the lost push works when sent again', async () => {
    const { db, stored } = await serverWithOneVersion();
    const edit = await madeUpVersion({ body: largeBody(), parents: [stored] });
    const crashed = join(folder, 'crashed.sqlite');
    const before = readFileSync(file);
    crashDuringWrite(db, () => {
      copyFileSync(file, crashed);
      copyFileSync(`${file}-journal`, `${crashed}-journal`);
    });

    await expect(serve(db).push('ipad', { version: edit })).rejects.toThrow('crashed');
    // Otherwise the copy was taken before anything reached the disk and proves nothing.
    expect(readFileSync(crashed).equals(before)).toBe(false);

    const server = serve(openDb(crashed));
    expect((await server.changes(0)).versions.map((v) => v.versionId)).toEqual([stored.versionId]);
    expect((await server.version(stored.versionId)).version).toEqual(stored);

    const { stamp } = await server.push('ipad', { version: edit });
    expect(stamp.seq).toBe(2);
    expect((await server.version(edit.versionId)).version).toEqual(edit);
  });

  it('confirms and logs nothing when the write fails, and goes on working', async () => {
    const { db, stored } = await serverWithOneVersion();
    const edit = await madeUpVersion({ body: largeBody(), parents: [stored] });
    crashDuringWrite(db, () => undefined);
    const server = serve(db);
    logged = [];

    await expect(server.push('ipad', { version: edit })).rejects.toThrow('crashed');
    expect(logged).toEqual([]);
    db.exec('DROP TRIGGER temp.crash');

    expect((await server.push('ipad', { version: edit })).stamp.seq).toBe(2);
  });

  it('answers with the first stamp when it stored the version but the reply was lost', async () => {
    const version = await madeUpVersion();
    const db = openDb();
    const unheard = await serve(db).push('ipad', { version });
    db.close();

    const server = serve(openDb());

    expect(await server.push('ipad', { version })).toEqual(unheard);
    expect((await server.changes(0)).versions).toHaveLength(1);
  });
});

describe('the log', () => {
  it('holds ids, counts and sizes, and nothing from a body or a note', async () => {
    const server = serve(openDb(':memory:'));
    const secret = 'grip slipped';
    const version = await madeUpVersion({ body: { [secret]: secret } });

    await server.push('ipad', { version });
    await server.push('mac', { version });
    const altered = { ...version, body: { [secret]: `${secret}!` } };
    const unreadable = { ...version, body: { [secret]: Number.NaN } };
    const messages: string[] = [];
    for (const bad of [altered, unreadable]) {
      await server.push('mac', { version: bad }).catch((e: Error) => messages.push(e.message));
    }

    const stored = { versionId: version.versionId, seq: 1, parents: 0 };
    expect(logged).toEqual([
      { event: 'version_stored', deviceId: 'ipad', storedBytes: expect.any(Number), ...stored },
      { event: 'version_repeated', deviceId: 'mac', storedBytes: expect.any(Number), ...stored },
      { event: 'version_refused', deviceId: 'mac', code: 'hash_mismatch', problems: 1 },
      { event: 'version_refused', deviceId: 'mac', code: 'bad_request', problems: 1 },
    ]);
    expect(messages).toHaveLength(2);
    expect(JSON.stringify([logged, messages])).not.toContain(secret);
  });
});
