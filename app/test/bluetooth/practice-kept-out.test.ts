import path from 'node:path';

import type * as Practice from '../../runtime/practice-units';

// Practice units are for a practice build only. Three things keep them there: the bundler, the
// units themselves, and `openUnitManager`, which real-units.test.ts covers.

interface Found {
  type: string;
  filePath: string;
}
type Resolve = (context: { originModulePath: string }, name: string, platform: string) => Found;

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { withRealUnits } = require('../../bundler/real-units') as {
  withRealUnits: (level: unknown, resolve: Resolve) => Resolve;
};

const RUNTIME = path.resolve(__dirname, '../../runtime');
const PRACTICE = path.join(RUNTIME, 'practice-units.ts');

const gets = (level: unknown, filePath: string) =>
  withRealUnits(level, () => ({ type: 'sourceFile', filePath }))(
    { originModulePath: path.join(RUNTIME, 'runtime.ts') },
    './practice-units',
    'ios',
  ).filePath;

test.each(['workout', 'load'])('a build at %s holds no practice units', (level) => {
  expect(path.basename(gets(level, PRACTICE))).toBe('no-practice-units.js');
  const other = path.join(RUNTIME, 'units.ts');
  expect(gets(level, other)).toBe(other);
});

test.each(['off', 'on', undefined])('a build at %p holds them', (level) => {
  expect(gets(level, PRACTICE)).toBe(PRACTICE);
});

test('what stands in for them cannot be built', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { PracticePair } = require('../../bundler/no-practice-units') as typeof Practice;
  expect(() => new PracticePair()).toThrow('for real units');
});

test.each(['workout', 'load'])('at %s they refuse to be built even if they are there', (level) => {
  jest.isolateModules(() => {
    jest.doMock('../../real-units.json', () => ({ level }));
    const { PracticePair } = jest.requireActual<typeof Practice>('../../runtime/practice-units');
    expect(() => new PracticePair()).toThrow('for a practice build only');
  });
  jest.dontMock('../../real-units.json');
});
