// What the store needs from any `SqlDriver`. A driver's own test file passes in its `open` and
// its test framework, so this file loads nothing at run time and works in a browser too.

import type { expect as Expect } from 'vitest';

import type { SqlDriver } from '../driver.js';

export interface ContractKit {
  readonly describe: (name: string, body: () => void) => void;
  readonly it: (name: string, body: () => void) => void;
  readonly expect: typeof Expect;
}

/** Runs every rule against `open`, which must give a new, empty database each time. */
export function sqlDriverContract(kit: ContractKit, label: string, open: () => SqlDriver): void {
  const { describe } = kit;
  const inNotes = (body: (db: SqlDriver) => void) => (): void => withNotes(open, body);
  describe(`${label}: the SqlDriver contract`, () => {
    describe('reading and writing', () => readingAndWriting(kit, inNotes));
    describe('values', () => values(kit, inNotes));
    describe('statements', () => statements(kit, inNotes, open));
    describe('inTransaction', () => transactions(kit, inNotes));
    describe('nested inTransaction', () => nesting(kit, inNotes));
    describe('SQL the schema relies on', () => sqlFeatures(kit, inNotes));
  });
}

type InNotes = (body: (db: SqlDriver) => void) => () => void;

function withNotes(open: () => SqlDriver, body: (db: SqlDriver) => void): void {
  const db = open();
  try {
    db.exec('CREATE TABLE notes (id INTEGER PRIMARY KEY, label TEXT NOT NULL UNIQUE, extra)');
    body(db);
  } finally {
    db.close();
  }
}

function add(db: SqlDriver, label: string): void {
  db.prepare('INSERT INTO notes (label) VALUES (?)').run(label);
}

function labels(db: SqlDriver): string[] {
  const rows = db.prepare('SELECT label FROM notes ORDER BY id').all() as { label: string }[];
  return rows.map((row) => row.label);
}

function addThenFail(db: SqlDriver, label: string, failure: Error): () => never {
  return () => {
    add(db, label);
    throw failure;
  };
}

/** What `fn` threw, so a test can check it is the very same error. */
function thrownBy(fn: () => unknown): unknown {
  try {
    fn();
  } catch (err) {
    return err;
  }
  return undefined;
}

function readingAndWriting({ it, expect }: ContractKit, inNotes: InNotes): void {
  it(
    'gives undefined, not null, when get finds no row',
    inNotes((db) => {
      expect(db.prepare('SELECT * FROM notes WHERE id = ?').get(99)).toBe(undefined);
    }),
  );

  it(
    'gives an empty list when all finds no row',
    inNotes((db) => {
      expect(db.prepare('SELECT * FROM notes').all()).toEqual([]);
    }),
  );

  it(
    'counts the changed rows as a plain number',
    inNotes((db) => {
      add(db, 'a');
      add(db, 'b');
      const update = db.prepare('UPDATE notes SET extra = 1 WHERE label <> ?');

      expect(update.run('none').changes).toBe(2);
      expect(db.prepare('DELETE FROM notes WHERE id = 99').run().changes).toBe(0);
    }),
  );

  it(
    'runs every statement in one exec',
    inNotes((db) => {
      db.exec("INSERT INTO notes (label) VALUES ('a'); INSERT INTO notes (label) VALUES ('b')");

      expect(labels(db)).toEqual(['a', 'b']);
    }),
  );
}

function values({ it, expect }: ContractKit, inNotes: InNotes): void {
  it(
    'refuses undefined with a TypeError, in run, get and all, and writes nothing',
    inNotes((db) => {
      const missing = undefined as unknown as null;
      const insert = db.prepare("INSERT INTO notes (label, extra) VALUES ('a', ?)");
      const select = db.prepare('SELECT ? AS value');

      expect(() => insert.run(missing)).toThrow(TypeError);
      expect(() => select.get(missing)).toThrow(TypeError);
      expect(() => select.all(missing)).toThrow(TypeError);
      expect(labels(db)).toEqual([]);
    }),
  );

  for (const value of [null, 0, -7, 2.5, '', 'Zoë 💪', "it's"]) {
    it(
      `gives back ${JSON.stringify(value)} as it was stored`,
      inNotes((db) => {
        db.prepare("INSERT INTO notes (label, extra) VALUES ('a', ?)").run(value);

        const row = db.prepare('SELECT extra FROM notes').get() as { extra: unknown };
        expect(row.extra).toBe(value);
      }),
    );
  }
}

function statements({ it, expect }: ContractKit, inNotes: InNotes, open: () => SqlDriver): void {
  it(
    'runs one prepared statement again with new values',
    inNotes((db) => {
      const insert = db.prepare('INSERT INTO notes (label) VALUES (?)');
      insert.run('a');
      insert.run('b');

      expect(labels(db)).toEqual(['a', 'b']);
    }),
  );

  it(
    'can use a statement again after it failed',
    inNotes((db) => {
      const insert = db.prepare('INSERT INTO notes (label) VALUES (?)');
      insert.run('a');
      expect(() => insert.run('a')).toThrow();
      insert.run('b');

      expect(labels(db)).toEqual(['a', 'b']);
    }),
  );

  it(
    'lets go of the table after get read only the first of many rows',
    inNotes((db) => {
      add(db, 'a');
      add(db, 'b');
      const first = db.prepare('SELECT label FROM notes ORDER BY id');
      expect(first.get()).toMatchObject({ label: 'a' });

      expect(() => db.exec('DROP TABLE notes')).not.toThrow();
    }),
  );

  // The store prepares on every call and never releases by hand, so `close` must cope.
  it('closes with many statements still unreleased, and refuses work afterwards', () => {
    const db = open();
    db.exec('CREATE TABLE notes (label TEXT)');
    const held = Array.from({ length: 500 }, () => db.prepare('SELECT * FROM notes'));
    for (const statement of held) statement.get();
    db.close();

    expect(() => held[0]!.all()).toThrow();
    expect(() => db.prepare('SELECT 1')).toThrow();
  });
}

function transactions({ it, expect }: ContractKit, inNotes: InNotes): void {
  it(
    'keeps the writes and returns the result',
    inNotes((db) => {
      const result = db.inTransaction(() => {
        add(db, 'a');
        return 'done';
      });

      expect(result).toBe('done');
      expect(labels(db)).toEqual(['a']);
    }),
  );

  it(
    'undoes every write on a throw and rethrows the same error',
    inNotes((db) => {
      add(db, 'before');
      const failure = new Error('stopped');

      expect(thrownBy(() => db.inTransaction(addThenFail(db, 'lost', failure)))).toBe(failure);
      expect(labels(db)).toEqual(['before']);
    }),
  );

  it(
    'has ended after a throw, so the next one starts cleanly',
    inNotes((db) => {
      thrownBy(() => db.inTransaction(addThenFail(db, 'lost', new Error('stopped'))));
      db.inTransaction(() => add(db, 'next'));

      expect(labels(db)).toEqual(['next']);
      expect(() => db.exec('BEGIN; ROLLBACK')).not.toThrow();
    }),
  );

  it(
    'rethrows the first error when SQLite has already ended the transaction',
    inNotes((db) => {
      const failure = new Error('disk full');
      const run = (): void =>
        db.inTransaction(() => {
          db.exec('ROLLBACK');
          throw failure;
        });

      expect(thrownBy(run)).toBe(failure);
    }),
  );

  it(
    'undoes the writes when the commit itself is refused',
    inNotes((db) => {
      db.exec(`PRAGMA foreign_keys = ON;
        CREATE TABLE tags (note_id INTEGER REFERENCES notes(id) DEFERRABLE INITIALLY DEFERRED)`);

      expect(() =>
        db.inTransaction(() => {
          add(db, 'lost');
          db.exec('INSERT INTO tags (note_id) VALUES (99)');
        }),
      ).toThrow();
      expect(labels(db)).toEqual([]);
    }),
  );

  it(
    'refuses a callback that returns a promise, and undoes its writes',
    inNotes((db) => {
      const run = (): unknown =>
        db.inTransaction(() => {
          add(db, 'lost');
          return Promise.resolve();
        });

      expect(run).toThrow(TypeError);
      expect(labels(db)).toEqual([]);
    }),
  );
}

function nesting({ it, expect }: ContractKit, inNotes: InNotes): void {
  const failure = new Error('inner stopped');

  it(
    'keeps the inner and outer writes together',
    inNotes((db) => {
      db.inTransaction(() => {
        add(db, 'outer');
        db.inTransaction(() => add(db, 'inner'));
      });

      expect(labels(db)).toEqual(['outer', 'inner']);
    }),
  );

  it(
    'undoes only the inner writes when the outer one catches the throw',
    inNotes((db) => {
      db.inTransaction(() => {
        add(db, 'outer');
        expect(thrownBy(() => db.inTransaction(addThenFail(db, 'lost', failure)))).toBe(failure);
        add(db, 'after');
      });

      expect(labels(db)).toEqual(['outer', 'after']);
    }),
  );

  it(
    'undoes an inner one that finished when the outer one throws',
    inNotes((db) => {
      const run = (): void =>
        db.inTransaction(() => {
          db.inTransaction(() => add(db, 'inner'));
          throw failure;
        });

      expect(thrownBy(run)).toBe(failure);
      expect(labels(db)).toEqual([]);
    }),
  );

  it(
    'nests three deep and two in a row',
    inNotes((db) => {
      db.inTransaction(() => {
        db.inTransaction(() => {
          add(db, 'second');
          thrownBy(() => db.inTransaction(addThenFail(db, 'lost', failure)));
        });
        db.inTransaction(() => add(db, 'sibling'));
      });

      expect(labels(db)).toEqual(['second', 'sibling']);
    }),
  );
}

function sqlFeatures({ it, expect }: ContractKit, inNotes: InNotes): void {
  it(
    'finishes an INSERT ... RETURNING read with get',
    inNotes((db) => {
      const insert = db.prepare('INSERT INTO notes (label) VALUES (?) RETURNING id, label');

      expect(insert.get('a')).toMatchObject({ id: 1, label: 'a' });
      expect(labels(db)).toEqual(['a']);
    }),
  );

  it(
    'has generated columns built with the JSON functions',
    inNotes((db) => {
      db.exec(`CREATE TABLE docs (
        body TEXT, size INTEGER GENERATED ALWAYS AS (json_extract(body, '$.size')) VIRTUAL)`);
      db.prepare('INSERT INTO docs (body) VALUES (?)').run('{"size":3}');

      expect(db.prepare('SELECT size FROM docs').get()).toMatchObject({ size: 3 });
    }),
  );

  it(
    'lets a trigger refuse a write, with its message',
    inNotes((db) => {
      db.exec(`CREATE TRIGGER notes_kept BEFORE DELETE ON notes
        BEGIN SELECT RAISE(ABORT, 'notes are kept'); END`);
      add(db, 'a');

      expect(() => db.prepare('DELETE FROM notes').run()).toThrow(/notes are kept/);
      expect(labels(db)).toEqual(['a']);
    }),
  );
}
