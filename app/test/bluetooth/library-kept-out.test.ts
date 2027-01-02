import path from 'node:path';

interface Found {
  type: string;
  filePath: string;
}
type Resolve = (context: { originModulePath: string }, name: string, platform: string) => Found;

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { withRealUnits } = require('../../bundler/real-units') as {
  withRealUnits: (level: unknown, resolve: Resolve) => Resolve;
};

const APP_DIR = path.resolve(__dirname, '../..');
const OURS = path.join(APP_DIR, 'bluetooth/library.ts');
const SDK = path.join(
  APP_DIR,
  'node_modules/@voltras/node-sdk/dist/cjs/bluetooth/adapters/native.js',
);
const real: Resolve = (_context, name) => ({ type: 'sourceFile', filePath: `real ${name}` });

const gets = (level: unknown, originModulePath: string, name = 'react-native-ble-plx') =>
  withRealUnits(level, real)({ originModulePath }, name, 'ios').filePath;

test.each(['off', 'on', 'release', undefined, ['load']])(
  'a build with real units at %p gives the library to nobody',
  (level) => {
    expect(path.basename(gets(level, OURS))).toBe('no-bluetooth-library.js');
    expect(path.basename(gets(level, SDK))).toBe('no-bluetooth-library.js');
  },
);

test.each(['workout', 'load'])("at %s only the app's own Bluetooth part gets it", (level) => {
  expect(gets(level, OURS)).toBe('real react-native-ble-plx');
  expect(path.basename(gets(level, SDK))).toBe('no-bluetooth-library.js');
});

test('every other package is found as before', () => {
  expect(gets('off', OURS, 'react-native')).toBe('real react-native');
});

test('what stands in for the library opens no radio', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { BleManager } = require('../../bundler/no-bluetooth-library') as {
    BleManager: new () => unknown;
  };
  expect(() => new BleManager()).toThrow('switched off in this build');
});
