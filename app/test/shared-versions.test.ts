import { readFileSync } from 'node:fs';
import path from 'node:path';

/** Runtime packages that the app and the root take in different versions, on purpose. */
const DIFFERENT_ON_PURPOSE = [
  // The app runs on Expo's React and React Native; the web dashboard is still on React 18.
  'react',
  'react-dom',
  'react-native',
  'react-native-web',
  // Runs inside the app, but only builds styles for the dashboard.
  'nativewind',
];

interface Manifest {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}
interface Lockfile {
  packages: Record<string, { version: string }>;
}

const APP_DIR = path.resolve(__dirname, '..');
const ROOT_DIR = path.resolve(APP_DIR, '..');

function readJson<T>(dir: string, file: string): T {
  return JSON.parse(readFileSync(path.join(dir, file), 'utf8')) as T;
}

function versionsIn(dir: string, names: string[]): Record<string, string> {
  const manifest = readJson<Manifest>(dir, 'package.json');
  const { packages } = readJson<Lockfile>(dir, 'package-lock.json');
  const ranges = { ...manifest.devDependencies, ...manifest.dependencies };
  return Object.fromEntries(
    names.map((name) => [name, `${ranges[name]} at ${packages[`node_modules/${name}`]?.version}`]),
  );
}

test('packages the app shares with the root have the same range and locked version', () => {
  const root = readJson<Manifest>(ROOT_DIR, 'package.json');
  const inRoot = { ...root.devDependencies, ...root.dependencies };
  const shared = Object.keys(readJson<Manifest>(APP_DIR, 'package.json').dependencies ?? {})
    .filter((name) => name in inRoot)
    .filter((name) => !DIFFERENT_ON_PURPOSE.includes(name));

  expect(shared).toEqual(expect.arrayContaining(['@titan-design/react-ui', 'zod', 'zustand']));
  expect(versionsIn(APP_DIR, shared)).toEqual(versionsIn(ROOT_DIR, shared));
});
