import { loadConfig } from '../../../src/config';
import type { ServerState } from '../../../src/state/server-state';
import type * as Bindings from '../../../src/state/slot-bindings';
import type * as RealUnits from '../../runtime/real-units';
import type * as UnitParts from '../../runtime/unit-parts';

// The app started again and again on one phone, from builds with real units off and on.

const mockTexts = new Map<string, string>();
jest.mock('expo-sqlite/kv-store', () => ({
  Storage: {
    getItemSync: (key: string) => mockTexts.get(key) ?? null,
    setItemSync: (key: string, text: string) => mockTexts.set(key, text),
  },
}));
// Engine parts that no test here reaches. They need a package that Jest cannot read.
jest.mock('../../../src/state/slot-manager', () => ({}));
jest.mock('../../../src/tools/set-tools', () => ({}));
beforeEach(() => mockTexts.clear());

/** What is saved of the units, as an app at this level reads it, and a way to add to it. */
async function inApp(level: string, add?: { left: string; leftOut: string }) {
  let parts!: typeof UnitParts;
  let bindings!: typeof Bindings;
  let real!: typeof RealUnits;
  jest.isolateModules(() => {
    jest.doMock('../../real-units.json', () => ({ level }));
    real = jest.requireActual('../../runtime/real-units');
    parts = jest.requireActual('../../runtime/unit-parts');
    bindings = jest.requireActual('../../../src/state/slot-bindings');
  });
  const { slotBindingsPath } = loadConfig(real.UNIT_SETTINGS);
  const slotBindings = bindings.SlotBindingsStore.open(slotBindingsPath);
  const state = { slots: new Map(), slotBindings } as unknown as ServerState;
  const units = parts.makeUnits(state, new parts.OpenSets(state));
  const stop = units.start();
  if (add !== undefined) {
    slotBindings.bind(add.left, 'left');
    slotBindings.bind(add.leftOut, 'right');
    expect(await units.goOnWithout(add.leftOut)).toMatchObject({ outcome: 'ok' });
  }
  const saved = units.current().units.map(({ deviceId, side, isSetAside }) => ({
    deviceId,
    side,
    isSetAside,
  }));
  stop();
  return saved;
}

const saved = ({ left, leftOut }: { left: string; leftOut: string }) => [
  { deviceId: left, side: 'left', isSetAside: false },
  { deviceId: leftOut, side: 'right', isSetAside: true },
];
const PRACTICE = { left: 'practice-left', leftOut: 'practice-right' };
const REAL = { left: 'made-up-a', leftOut: 'made-up-b' };

test.each(['workout', 'load'])(
  'practice units and real ones at %s share nothing',
  async (level) => {
    expect(await inApp('off', PRACTICE)).toEqual(saved(PRACTICE));
    expect(await inApp(level)).toEqual([]);
    expect(await inApp(level, REAL)).toEqual(saved(REAL));
    expect(await inApp('off')).toEqual(saved(PRACTICE));
    expect(await inApp(level)).toEqual(saved(REAL));
  },
);

test('what was saved before counts as practice', async () => {
  const at = '2027-01-01T00:00:00.000Z';
  const bindings = [{ deviceId: 'practice-left', physicalSide: 'left', boundAt: at }];
  mockTexts.set(loadConfig({}).slotBindingsPath, JSON.stringify({ version: 1, bindings }));
  mockTexts.set('app/set-aside-units.json', '["practice-left"]');

  expect(await inApp('load')).toEqual([]);
  expect(await inApp('off')).toEqual([
    { deviceId: 'practice-left', side: 'left', isSetAside: true },
  ]);
});
