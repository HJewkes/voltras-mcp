import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const APP_DIR = path.resolve(__dirname, '../..');
const SHARED_DIR = path.resolve(APP_DIR, '../src');
const NOT_OURS = ['node_modules', 'dist', 'ios', 'android', '.expo', 'photos'];
/** The rule that keeps the library out of a build has to name it. */
const KEEPS_IT_OUT = ['bundler/real-units.js', 'bundler/no-bluetooth-library.js'];
const LIBRARY_HOME = ['bluetooth', 'test/bluetooth'].map(
  (dir) => path.join(APP_DIR, dir) + path.sep,
);
/** The library itself, and the SDK's own adapter on it, which connects again by itself. */
const LIBRARY = /['"]react-native-ble-plx['"]|['"]@voltras\/node-sdk\/native['"]|NativeBLEAdapter/;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return NOT_OURS.includes(entry.name) ? [] : sourceFiles(file);
    return /\.[cm]?[jt]sx?$/.test(entry.name) ? [file] : [];
  });
}

test('only the bluetooth folder uses the Bluetooth library', () => {
  const users = [...sourceFiles(APP_DIR), ...sourceFiles(SHARED_DIR)]
    .filter((file) => LIBRARY.test(readFileSync(file, 'utf8')))
    .map((file) => path.relative(APP_DIR, file));

  const isHome = (file: string) =>
    LIBRARY_HOME.some((home) => path.join(APP_DIR, file).startsWith(home));
  expect(users).toContain('bluetooth/library.ts');
  expect(users.filter((file) => !isHome(file) && !KEEPS_IT_OUT.includes(file))).toEqual([]);
});
