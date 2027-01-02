import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import mockPath from 'node:path';
import * as mockSqlite from 'node:sqlite';

import type * as RealUnits from '../../runtime/real-units';
import type * as Driver from '../../store/expo-driver';

// Practice units and real ones have a database each. The files are real, and only expo's own way to
// open one is stood in for.

let mockFolder: string;
const mockOpened = jest.fn();
jest.mock('expo-sqlite', () => ({
  openDatabaseAsync: async (name: string) => {
    mockOpened(name);
    const db = new mockSqlite.DatabaseSync(mockPath.join(mockFolder, name));
    return {
      execSync: (sql: string) => db.exec(sql),
      closeSync: () => db.close(),
      prepareSync: (sql: string) => {
        const statement = db.prepare(sql);
        const executeSync = (values: string[]) => {
          const rows = statement.all(...values);
          return { changes: 0, getAllSync: () => rows };
        };
        return { executeSync, finalizeSync: () => undefined };
      },
    };
  },
}));
jest.mock('../../store/reuse-result-memory', () => ({ reuseResultMemory: () => undefined }));

beforeEach(() => {
  mockFolder = mkdtempSync(mockPath.join(tmpdir(), 'two-databases-'));
  mockOpened.mockClear();
});
afterEach(() => rmSync(mockFolder, { recursive: true }));

/** The app started from a build with this level. */
function buildAt(level: string): typeof RealUnits & typeof Driver {
  let parts: (typeof RealUnits & typeof Driver) | undefined;
  jest.isolateModules(() => {
    jest.doMock('../../real-units.json', () => ({ level }));
    parts = {
      ...jest.requireActual<typeof RealUnits>('../../runtime/real-units'),
      ...jest.requireActual<typeof Driver>('../../store/expo-driver'),
    };
  });
  jest.dontMock('../../real-units.json');
  return parts!;
}

/** Opens the build's own database, stores one workout, and gives every workout in it. */
async function train(level: string, workout: string): Promise<unknown[]> {
  const { DATABASE_NAME, openAppDriver } = buildAt(level);
  const db = await openAppDriver(DATABASE_NAME);
  db.exec('CREATE TABLE IF NOT EXISTS workouts (name TEXT)');
  db.prepare('INSERT INTO workouts VALUES (?)').run(workout);
  const rows = db.prepare('SELECT name FROM workouts').all() as { name: string }[];
  db.close();
  return rows.map(({ name }) => name);
}

test('practice and real workouts stay apart through a switch and back', async () => {
  expect(await train('off', 'practice 1')).toEqual(['practice 1']);
  expect(await train('load', 'real 1')).toEqual(['real 1']);
  expect(await train('off', 'practice 2')).toEqual(['practice 1', 'practice 2']);
  expect(await train('workout', 'real 2')).toEqual(['real 1', 'real 2']);
});

test('the database from before the switch had two is the practice one', () => {
  expect(buildAt('off').DATABASE_NAME).toBe('workouts.sqlite');
});

test.each([
  ['load', 'off'],
  ['workout', 'off'],
  ['off', 'load'],
])('a build at %s cannot open the database of one at %s', async (level, other) => {
  const { DATABASE_NAME } = buildAt(other);
  await expect(buildAt(level).openAppDriver(DATABASE_NAME)).rejects.toThrow('not theirs');
  expect(mockOpened).not.toHaveBeenCalled();
});
