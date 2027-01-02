import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { VoltraManager } from '@voltras/node-sdk';
import type * as RealUnits from '../../runtime/real-units';

// The switch at each level, with a made-up library. No radio.

const mockLibraryLoaded = jest.fn();
const mockRadioOpened = jest.fn();
jest.mock('react-native-ble-plx', () => {
  mockLibraryLoaded();
  return { BleManager: mockRadioOpened, State: {} };
});

let logged: string[];
beforeEach(() => {
  logged = [];
  jest.resetModules();
  mockLibraryLoaded.mockClear();
  mockRadioOpened.mockClear();
  jest.spyOn(console, 'warn').mockImplementation((...words) => void logged.push(words.join(' ')));
});
afterEach(() => jest.restoreAllMocks());

/** The app started from a build that says this. */
function startedWith(setting: object): typeof RealUnits {
  let started: typeof RealUnits | undefined;
  jest.isolateModules(() => {
    jest.doMock('../../real-units.json', () => setting);
    started = jest.requireActual<typeof RealUnits>('../../runtime/real-units');
  });
  jest.dontMock('../../real-units.json');
  return started!;
}

function practice() {
  const guidedLoads: jest.Mock[] = [];
  const connect = async () => {
    const startGuidedLoad = jest.fn(async () => undefined);
    guidedLoads.push(startGuidedLoad);
    return { startGuidedLoad };
  };
  return { guidedLoads, open: jest.fn(() => ({ connect }) as unknown as VoltraManager) };
}

const UNIT = { id: 'made-up', name: null, rssi: null };

test('what is committed says off', () => {
  const file = path.resolve(__dirname, '../../real-units.json');
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ level: 'off' });
});

describe('off', () => {
  test('uses practice units and never loads the library', async () => {
    const { REAL_UNITS_LEVEL, UNIT_CONTROLS, UNIT_SETTINGS, openUnitManager } = startedWith({
      level: 'off',
    });
    const { open } = practice();
    await openUnitManager(open).connect(UNIT);
    expect(REAL_UNITS_LEVEL).toBe('off');
    expect(UNIT_SETTINGS.VOLTRA_ADAPTER).toBe('mock');
    expect(UNIT_CONTROLS.units).toBe('practice');
    expect(UNIT_CONTROLS.label).toBe('Practice units');
    expect(open).toHaveBeenCalledTimes(1);
    expect(mockLibraryLoaded).not.toHaveBeenCalled();
  });

  test.each([
    ['another word', { level: 'on' }],
    ['a level of the web dashboard', { level: 'release' }],
    ['capitals', { level: 'LOAD' }],
    ['a list', { level: ['load'] }],
    ['true', { level: true }],
    ['nothing', {}],
  ])('is what %s counts as', (_name, setting) => {
    const { REAL_UNITS_LEVEL, UNIT_SETTINGS, openUnitManager } = startedWith(setting);
    const { open } = practice();
    openUnitManager(open);
    expect(REAL_UNITS_LEVEL).toBe('off');
    expect(UNIT_SETTINGS.VOLTRA_ADAPTER).toBe('mock');
    expect(mockLibraryLoaded).not.toHaveBeenCalled();
    expect(logged).toEqual([
      '[WARN] real units: the build names no known level',
      '[INFO] Practice units in use, real units: off',
    ]);
  });

  test('no environment variable changes it', () => {
    const names = [
      'REAL_UNITS',
      'EXPO_PUBLIC_REAL_UNITS',
      'VOLTRA_ADAPTER',
      'VMCP_DASHBOARD_CONTROL',
    ];
    const before = { ...process.env };
    try {
      for (const name of names) process.env[name] = 'load';
      const { REAL_UNITS_LEVEL, UNIT_SETTINGS } = startedWith({ level: 'off' });
      expect(REAL_UNITS_LEVEL).toBe('off');
      expect(UNIT_SETTINGS.VOLTRA_ADAPTER).toBe('mock');
    } finally {
      process.env = before;
    }
  });
});

describe.each(['workout', 'load'] as const)('%s', (level) => {
  test("uses the app's own Bluetooth part, and starts no radio before a search", () => {
    const { UNIT_CONTROLS, UNIT_SETTINGS, openUnitManager } = startedWith({ level });
    expect(mockLibraryLoaded).not.toHaveBeenCalled();
    const { open } = practice();
    openUnitManager(open);
    expect(open).not.toHaveBeenCalled();
    expect(mockLibraryLoaded).toHaveBeenCalledTimes(1);
    expect(mockRadioOpened).not.toHaveBeenCalled();
    expect(UNIT_CONTROLS.units).toBe('real');
    expect(UNIT_CONTROLS.label).toBe('Real units');
    expect(UNIT_SETTINGS).toMatchObject({
      VOLTRA_ADAPTER: 'node',
      VMCP_DASHBOARD_CONTROL: level,
    });
  });

  test('stays as it was when the app started, and is in the log', () => {
    const setting = { level: level as string };
    const started = startedWith(setting);
    setting.level = 'off';
    started.openUnitManager(practice().open);
    expect(started.REAL_UNITS_LEVEL).toBe(level);
    expect(logged).toEqual([`[INFO] Real units in use, real units: ${level}`]);
    expect(() => Object.assign(started.UNIT_SETTINGS, { VOLTRA_ADAPTER: 'mock' })).toThrow();
    expect(() => Object.assign(started.UNIT_CONTROLS, { groups: [] })).toThrow();
  });
});

test.each([
  ['off', ['release', 'workout', 'load']],
  ['workout', ['release', 'workout']],
  ['load', ['release', 'workout', 'load']],
])('at %s a screen has these groups of buttons, and no others', (level, groups) => {
  expect(startedWith({ level }).UNIT_CONTROLS.groups).toEqual(groups);
});

test('no client starts a guided load, on one unit or on two', async () => {
  const { guidedLoads, open } = practice();
  const manager = startedWith({ level: 'off' }).openUnitManager(open);
  const clients = [await manager.connect(UNIT), await manager.connect(UNIT)];
  for (const client of clients) {
    const started = client.startGuidedLoad({ targetWeightLbs: 20 });
    await expect(started).rejects.toThrow('no guided load');
  }
  expect(guidedLoads).toHaveLength(2);
  for (const sent of guidedLoads) expect(sent).not.toHaveBeenCalled();
});
