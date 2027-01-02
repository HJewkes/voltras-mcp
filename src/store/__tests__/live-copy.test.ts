import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { copyLive, runOffThread } from '../live-copy.js';

let folder: string;
let open: DatabaseSync[];

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'live-copy-'));
  open = [];
});

afterEach(() => {
  for (const db of open) if (db.isOpen) db.close();
  rmSync(folder, { recursive: true, force: true });
});

const target = (): string => join(folder, 'copy.sqlite');

function openDb(name: string): DatabaseSync {
  const db = new DatabaseSync(join(folder, name));
  // As the store and the server set it: a step and a write may meet.
  db.exec('PRAGMA busy_timeout = 5000');
  open.push(db);
  return db;
}

/** About 8 MB, so that it takes many steps. */
function largeSource(): DatabaseSync {
  const db = openDb('source.sqlite');
  db.exec(`CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT);
    WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2000)
    INSERT INTO notes SELECT i, hex(zeroblob(2000)) FROM n`);
  return db;
}

const countIn = (db: DatabaseSync): unknown =>
  db.prepare('SELECT count(*) AS n FROM notes').get()?.['n'];

describe('copyLive', () => {
  it('lets other work go on, and carries what the source writes meanwhile', async () => {
    const source = largeSource();
    let turns = 0;
    let copying = true;
    const count = (): void => {
      turns += 1;
      if (copying) setImmediate(count);
    };
    setImmediate(count);

    const copied = copyLive(source, target());
    source.exec(`INSERT INTO notes (body) VALUES ('late')`);
    await copied;
    copying = false;

    expect(turns).toBeGreaterThan(5);
    expect(countIn(openDb('copy.sqlite'))).toBe(2001);
  });

  it('begins again when another connection writes, so the copy is whole', async () => {
    largeSource();
    const reader = openDb('source.sqlite');
    const copied = copyLive(reader, target());
    openDb('source.sqlite').exec(`INSERT INTO notes (body) VALUES ('late')`);
    await copied;
    expect(countIn(openDb('copy.sqlite'))).toBe(2001);
  });

  it('gives up on a database that is never left alone', async () => {
    largeSource();
    const reader = openDb('source.sqlite');
    const writer = openDb('source.sqlite');
    let done = false;
    const write = (): void => {
      if (done) return;
      writer.exec('PRAGMA synchronous = OFF; UPDATE notes SET id = id WHERE id = 1');
      setImmediate(write);
    };
    write();
    await expect(copyLive(reader, target()).finally(() => (done = true))).rejects.toThrow(
      'written to too often',
    );
  });

  it('stops when told to', async () => {
    const stop = new AbortController();
    const copied = copyLive(largeSource(), target(), { signal: stop.signal });
    stop.abort(new Error('stopped'));
    await expect(copied).rejects.toThrow('stopped');
  });
});

describe('runOffThread', () => {
  it('gives the rows of each statement', async () => {
    openDb('small.sqlite').exec('CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT)');
    const rows = await runOffThread(join(folder, 'small.sqlite'), [
      ['INSERT INTO notes (body) VALUES (?)', 'made up'],
      ['SELECT body FROM notes'],
    ]);
    expect(rows).toEqual([[], [{ body: 'made up' }]]);
  });

  it('rejects when a statement fails', async () => {
    openDb('small.sqlite');
    await expect(
      runOffThread(join(folder, 'small.sqlite'), [['SELECT * FROM missing']]),
    ).rejects.toThrow('no such table');
  });
});
