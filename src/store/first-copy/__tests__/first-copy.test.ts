import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { type FirstCopyManifest } from '../../../sync/protocol.js';
import { seedEveryTable } from '../../__tests__/fixtures/every-table-store.js';
import { openTestStore } from '../../__tests__/open-test-store.js';
import { SCHEMA_VERSION } from '../../sqlite-store.js';
import { digestStore } from '../../portable/snapshot.js';
import { needReadableSchema } from '../check.js';
import { installFirstCopy } from '../install.js';
import { makeFirstCopy } from '../make.js';
import { FIRST_COPY_TABLES, STAYING_TABLES } from '../tables.js';

let folder: string;
let storePath: string;
let target: string;
let devicePath: string;

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), 'first-copy-'));
  storePath = join(folder, 'mac.sqlite');
  target = join(folder, 'first-copy.sqlite');
  devicePath = join(folder, 'device.sqlite');
  await makeSource(storePath);
});

afterEach(() => rmSync(folder, { recursive: true, force: true }));

async function makeSource(path: string): Promise<void> {
  await seedEveryTable(path);
}

function inDb<T>(path: string, work: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(path);
  try {
    return work(db);
  } finally {
    db.close();
  }
}

const make = (): Promise<FirstCopyManifest> => makeFirstCopy({ storePath, target });
const code = (expected: string) => expect.objectContaining({ code: expected });
const schemaOf = (path: string) =>
  inDb(path, (db) => db.prepare('SELECT type, name, sql FROM sqlite_master ORDER BY name').all());
/** Every row of every table, and nothing about the order of columns. */
const contentsOf = (path: string, tables = Object.keys(FIRST_COPY_TABLES)) => {
  const all = digestStore(path).tables;
  return tables.map((name) => [name, all.get(name)]);
};
const travelling = Object.keys(FIRST_COPY_TABLES).filter((name) => !STAYING_TABLES.includes(name));

describe('the list of tables', () => {
  it('names every table a store has, and no other', () => {
    expect(Object.keys(FIRST_COPY_TABLES).sort()).toEqual([
      ...digestStore(storePath).tables.keys(),
    ]);
  });
});

describe('making a first copy', () => {
  it('equals the store in every table but the emptied ones', async () => {
    for (const [name, digest] of contentsOf(storePath)) {
      expect(digest, `${String(name)} holds a row to begin with`).not.toMatchObject({
        rowCount: 0,
      });
    }

    const manifest = await make();

    expect(contentsOf(target, travelling)).toEqual(contentsOf(storePath, travelling));
    for (const name of STAYING_TABLES) expect(manifest.rowCounts[name]).toBe(0);
    expect(contentsOf(target, ['device_events', 'device_bindings', 'ui_actions'])).toEqual(
      ['device_events', 'device_bindings', 'ui_actions'].map((name) => [
        name,
        expect.objectContaining({ rowCount: 0 }),
      ]),
    );
  });

  it('leaves no trace of the emptied rows in the file', async () => {
    const marker = 'made-up-unit-that-stays';
    inDb(storePath, (db) => db.prepare('UPDATE device_events SET device_id = ?').run(marker));
    await make();
    expect(readFileSync(storePath).includes(marker)).toBe(true);
    expect(readFileSync(target).includes(marker)).toBe(false);
  });

  it('keeps the schema word for word, and the button trail still refuses deletes', async () => {
    await make();
    expect(schemaOf(target)).toEqual(schemaOf(storePath));
    inDb(target, (db) => {
      db.exec(`INSERT INTO ui_actions ${inDb(storePath, selectOneAction)}`);
      expect(() => db.exec('DELETE FROM ui_actions')).toThrow('never deleted');
    });
  });

  it('describes the file it made, which only its owner can read', async () => {
    const manifest = await make();
    expect(manifest).toMatchObject({ storeSchema: SCHEMA_VERSION, bytes: statSync(target).size });
    expect(Object.keys(manifest.rowCounts).sort()).toEqual(Object.keys(FIRST_COPY_TABLES).sort());
    expect(statSync(target).mode & 0o777).toBe(0o600);
  });

  it('does not change a byte of the store', async () => {
    const before = readFileSync(storePath);
    await make();
    expect(readFileSync(storePath).equals(before)).toBe(true);
    expect(readdirSync(folder).sort()).toEqual(['first-copy.sqlite', 'mac.sqlite']);
  });

  it('is refused while a workout is being recorded', async () => {
    inDb(storePath, (db) => db.exec('UPDATE sessions SET ended_at = NULL'));
    await expect(make()).rejects.toEqual(code('workout_open'));
    expect(readdirSync(folder)).toEqual(['mac.sqlite']);
  });

  it('never replaces a file', async () => {
    writeFileSync(target, 'mine');
    await expect(make()).rejects.toEqual(code('target_exists'));
    expect(readFileSync(target, 'utf8')).toBe('mine');
  });
});

describe('using a first copy', () => {
  const install = (manifest: FirstCopyManifest) =>
    installFirstCopy({ received: target, manifest, storePath: devicePath });

  it('gives a new device the same store, ready to open', async () => {
    const manifest = await make();
    expect(await install(manifest)).toEqual({ previous: null });
    await openTestStore({ path: devicePath }).close();
    expect(contentsOf(devicePath, travelling)).toEqual(contentsOf(storePath, travelling));
    expect(existsSync(target)).toBe(true);
  });

  it('replaces a store without workouts, and keeps it aside', async () => {
    await openTestStore({ path: devicePath }).close();
    const { previous } = await install(await make());
    expect(digestStore(previous!).tables.get('sessions')?.rowCount).toBe(0);
    expect(digestStore(devicePath).tables.get('sessions')?.rowCount).toBe(1);
  });

  it('refuses to replace a store that has workouts', async () => {
    await makeSource(devicePath);
    const before = readFileSync(devicePath);
    await expect(install(await make())).rejects.toEqual(code('has_workouts'));
    expect(readFileSync(devicePath).equals(before)).toBe(true);
  });

  it('asks an older app to update first, and changes nothing', async () => {
    const manifest = await make();
    expect(() => needReadableSchema(manifest, manifest.storeSchema - 1)).toThrow(
      expect.objectContaining({ code: 'update_app' }),
    );
    const newer = { ...manifest, storeSchema: SCHEMA_VERSION + 1 };
    await expect(install(newer)).rejects.toEqual(code('update_app'));
    expect(existsSync(devicePath)).toBe(false);
  });

  it('upgrades a copy made by an older build', async () => {
    // Every step back from 57 is one table set and its triggers, which the upgrade makes again.
    inDb(storePath, (db) => db.exec('PRAGMA user_version = 56'));
    const manifest = await make();
    expect(manifest.storeSchema).toBe(56);
    await install(manifest);
    expect(digestStore(devicePath).schemaVersion).toBe(SCHEMA_VERSION);
  });

  it('refuses a file that is not the one described, and leaves nothing behind', async () => {
    const manifest = await make();
    const whole = readFileSync(target);
    const wrong: [FirstCopyManifest, Uint8Array][] = [
      [manifest, whole.subarray(0, whole.length - 4096)],
      [manifest, Buffer.concat([whole.subarray(0, -1), Buffer.from([1])])],
      [{ ...manifest, rowCounts: { ...manifest.rowCounts, sets: 7 } }, whole],
      [{ ...manifest, rowCounts: { ...manifest.rowCounts, extra: 0 } }, whole],
      [{ ...manifest, storeSchema: SCHEMA_VERSION - 1 }, whole],
    ];
    for (const [described, bytes] of wrong) {
      writeFileSync(target, bytes);
      await expect(install(described)).rejects.toEqual(code('damaged'));
    }
    expect(readdirSync(folder).sort()).toEqual(['first-copy.sqlite', 'mac.sqlite']);
  });
});

/** The one action row of the fixture, as the values of an insert. */
function selectOneAction(db: DatabaseSync): string {
  const row = db.prepare('SELECT * FROM ui_actions LIMIT 1').get()!;
  const quote = db.prepare('SELECT quote(?) AS q');
  const values = Object.values(row).map((value) => String(quote.get(value)?.['q']));
  return `(${Object.keys(row).join(', ')}) VALUES (${values.join(', ')})`;
}
