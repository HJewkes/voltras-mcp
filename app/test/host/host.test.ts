import { createHash } from 'node:crypto';
import { readdirSync } from 'node:fs';
import path from 'node:path';

import { sha256Hex } from '../../host/hash';
import { TEXTS_TO_HASH } from './host-contract';

const APP_HOST = path.resolve(__dirname, '../../host');
const NODE_HOST = path.resolve(__dirname, '../../../src/host');

jest.mock('expo-crypto', () => ({ randomUUID: () => 'made-up' }));
jest.mock('expo-sqlite/kv-store', () => ({ Storage: {} }));

const filesIn = (dir: string): string[] =>
  readdirSync(dir)
    .filter((name) => name.endsWith('.ts'))
    .sort();
const exportsOf = (file: string): string[] => Object.keys(jest.requireActual<object>(file)).sort();

test('the app has its own version of every host file', () => {
  expect(filesIn(APP_HOST)).toEqual(filesIn(NODE_HOST));
});

test.each(filesIn(NODE_HOST))('%s has the same exports as on Node', (name) => {
  const expected = exportsOf(path.join(NODE_HOST, name));

  expect(expected).not.toEqual([]);
  expect(exportsOf(path.join(APP_HOST, name))).toEqual(expected);
});

test.each(TEXTS_TO_HASH)("gives Node's digest of %j", (text) => {
  expect(sha256Hex(text)).toBe(createHash('sha256').update(text, 'utf8').digest('hex'));
});

test("shared code gets the app's version", () => {
  const { appHostFile } = jest.requireActual<{
    appHostFile: (origin: string, file: string) => string;
  }>('../../bundler/shared-code');
  const sharedFile = path.resolve(NODE_HOST, '../control/run-command.ts');

  expect(appHostFile(sharedFile, path.join(NODE_HOST, 'hash.ts'))).toBe(
    path.join(APP_HOST, 'hash.ts'),
  );
  expect(appHostFile(sharedFile, sharedFile)).toBe(sharedFile);
  expect(() => appHostFile(sharedFile, path.join(NODE_HOST, 'new.ts'))).toThrow('app/host/');
});
