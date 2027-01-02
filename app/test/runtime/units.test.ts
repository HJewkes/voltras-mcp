import type { ConnectAnswer, Side, UnitsParts } from '../../runtime/units';
import { Units } from '../../runtime/units';
import { FakeUnit } from './fake-unit';

const START = 1_000_000;
const OK: ConnectAnswer = { outcome: 'ok' };

function setUp(change: Partial<UnitsParts> = {}, saved?: string) {
  const log: string[] = [];
  const left = new FakeUnit('unit-a', 'left', log);
  const right = new FakeUnit('unit-b', 'right', log);
  for (const unit of [left, right]) unit.device = { deviceId: unit.id, weightLbs: 40 };
  const slots: FakeUnit['slot'][] = [left.slot, right.slot];
  const sides: { deviceId: string; physicalSide: Side }[] = [
    { deviceId: 'unit-a', physicalSide: 'left' },
    { deviceId: 'unit-b', physicalSide: 'right' },
  ];
  const aside = new Set<string>();
  const file = { text: saved };
  const problems: string[] = [];
  const parts: UnitsParts = {
    slots: () => slots,
    sides: { list: () => sides },
    loadRecords: () => [],
    connect: jest.fn(async () => OK),
    lease: { borrow: async (body) => ({ ok: true, value: await body() }) },
    swapSlots: () => {
      log.push('swap');
      for (const one of sides) one.physicalSide = one.physicalSide === 'left' ? 'right' : 'left';
    },
    keepSet: async (slotId) => {
      log.push(`keep ${slotId}`);
      delete slots.find((slot) => slot.slotId === slotId)!.set;
    },
    setAside: {
      ids: () => aside,
      add: (id) => {
        if (slots.some(({ client }) => client.connectedDeviceId === id)) return false;
        aside.add(id);
        return true;
      },
    },
    saved: { read: () => file.text, write: (text) => void (file.text = text) },
    onProblem: (message) => void problems.push(message),
    ...change,
  };
  const units = new Units(parts);
  return {
    log,
    left,
    right,
    slots,
    sides,
    aside,
    file,
    problems,
    parts,
    units,
    connect: parts.connect as jest.Mock,
    unit: (id: string) => units.current().units.find(({ deviceId }) => deviceId === id),
  };
}

const wait = (ms: number) => jest.advanceTimersByTimeAsync(ms);

beforeEach(() => jest.useFakeTimers({ now: START }));
afterEach(() => jest.useRealTimers());

describe('the units', () => {
  test('are listed left first, with what each one reads', async () => {
    const app = setUp();
    app.slots.reverse();
    app.right.load();
    app.units.start();

    expect(app.units.current()).toEqual({
      units: [
        {
          deviceId: 'unit-a',
          side: 'left',
          slotId: 'left',
          link: 'connected',
          load: 'unloaded',
          lastSeen: null,
          isSetAside: false,
        },
        expect.objectContaining({ deviceId: 'unit-b', side: 'right', load: 'loaded' }),
      ],
      isConnecting: false,
      answer: null,
      question: null,
      isOnOneUnit: false,
    });
  });

  test('a unit that reports something else is shown at once', async () => {
    const app = setUp();
    app.units.start();

    app.left.report('engaged');
    await wait(0);

    expect(app.unit('unit-a')?.load).toBe('loaded');
  });

  test('a unit whose set is starting may be loaded', () => {
    const app = setUp();
    Object.assign(app.left.slot, { setStartInFlight: true });
    app.units.start();

    expect(app.unit('unit-a')?.load).toBe('unknown');
  });

  test('a unit nobody gave a side has none', () => {
    const app = setUp({ sides: { list: () => [] } });
    app.units.start();

    expect(app.units.current().units.map(({ side }) => side)).toEqual([null, null]);
  });

  test('a saved unit that is not connected is never called unloaded', () => {
    const app = setUp({
      loadRecords: () => [{ deviceId: 'unit-a', weightLbs: 55, at: '2026-01-01T00:00:00.000Z' }],
    });
    app.left.connected = false;
    app.right.connected = false;
    app.units.start();

    expect(app.unit('unit-a')).toMatchObject({
      link: 'off',
      load: 'unknown',
      lastSeen: { load: 'loaded', weightLbs: 55, atMs: Date.parse('2026-01-01T00:00:00.000Z') },
    });
    expect(app.unit('unit-b')).toMatchObject({ link: 'off', load: 'unknown', lastSeen: null });
  });

  test('a record with no readable time is not used', () => {
    const app = setUp({ loadRecords: () => [{ deviceId: 'unit-a', weightLbs: 55, at: 'x' }] });
    app.left.connected = false;
    app.units.start();

    expect(app.unit('unit-a')?.lastSeen).toBeNull();
  });
});

describe('a lost link', () => {
  test.each<['loaded' | 'unloaded', (unit: FakeUnit) => void]>([
    ['loaded', (unit) => unit.load()],
    ['unloaded', () => undefined],
  ])('of a unit last seen %s says it may be loaded', async (load, before) => {
    const app = setUp();
    before(app.left);
    app.units.start();
    await wait(5_000);

    app.left.drop();
    await wait(60_000);

    expect(app.unit('unit-a')).toMatchObject({
      link: 'lost',
      load: 'unknown',
      lastSeen: { load, weightLbs: 40, atMs: START + 5_000 },
    });
  });

  test('stays so after the unit is connected again, until it reports', async () => {
    const app = setUp();
    app.units.start();
    app.left.drop();
    await wait(1_000);

    app.left.connected = true;
    await wait(5_000);
    expect(app.unit('unit-a')).toMatchObject({ link: 'connected', load: 'unknown' });
    app.left.report('released');
    await wait(0);

    expect(app.unit('unit-a')?.load).toBe('unloaded');
  });

  test('keeps what was last seen while the load was not known', async () => {
    const app = setUp();
    app.left.load();
    app.units.start();
    app.left.motorState = 'unknown';
    await wait(5_000);

    app.left.drop();
    await wait(0);

    expect(app.unit('unit-a')?.lastSeen).toMatchObject({ load: 'loaded', atMs: START });
  });

  test('connects nothing, and neither does a start', async () => {
    const app = setUp();
    app.units.start();
    app.left.drop();
    await wait(600_000);

    expect(app.connect).not.toHaveBeenCalled();
    expect(app.log).toEqual([]);
  });
});

describe('connect', () => {
  test('one tap is one try, and a second tap meanwhile is refused', async () => {
    let end: (answer: ConnectAnswer) => void = () => undefined;
    const connect = jest.fn(() => new Promise<ConnectAnswer>((resolve) => (end = resolve)));
    const app = setUp({ connect });
    app.units.start();

    const tap = app.units.connect();
    expect(app.units.current().isConnecting).toBe(true);
    expect(app.units.runningConnect()).toBeDefined();
    expect(await app.units.connect()).toEqual({ outcome: 'refused', error: 'connecting' });
    expect(await app.units.swapSides()).toEqual({ outcome: 'refused', error: 'connecting' });
    end({ outcome: 'failed', error: 'connect_incomplete' });
    await tap;
    await wait(60_000);

    expect(connect).toHaveBeenCalledTimes(1);
    expect(app.units.runningConnect()).toBeUndefined();
    expect(app.units.current()).toMatchObject({
      isConnecting: false,
      answer: { error: 'connect_incomplete' },
    });
  });

  test('one that throws is over, and the next tap works', async () => {
    const connect = jest.fn(async () => OK);
    connect.mockRejectedValueOnce(new Error('gone'));
    const app = setUp({ connect });
    app.units.start();

    expect(await app.units.connect()).toEqual({ outcome: 'failed', error: 'connect_failed' });
    expect(await app.units.connect()).toBe(OK);
  });

  test('an unknown unit asks for its side, and nothing is guessed', async () => {
    const result = {
      sides: [
        { side: 'left', result: 'side_unknown' },
        { side: 'right', result: 'connected' },
      ],
      unknownUnits: 1,
    };
    const app = setUp();
    app.connect.mockResolvedValue({ outcome: 'failed', error: 'connect_incomplete', result });
    app.units.start();

    await app.units.connect();
    await wait(60_000);
    expect(app.units.current().question).toEqual({ sides: ['left'], unknownUnits: 1 });
    expect(app.connect.mock.calls).toEqual([[undefined]]);
    await app.units.connect();
    expect(app.connect.mock.calls).toEqual([[undefined], [undefined]]);

    app.connect.mockResolvedValue(OK);
    await app.units.connect('left');
    expect(app.connect.mock.calls.at(-1)).toEqual(['left']);
    expect(app.units.current().question).toBeNull();
  });
});

describe('swapping the sides', () => {
  test('exchanges them, on a loan', async () => {
    const borrowed = jest.fn();
    const app = setUp({
      lease: {
        borrow: async (body) => {
          borrowed();
          return { ok: true, value: await body() };
        },
      },
    });
    app.units.start();

    expect(await app.units.swapSides()).toEqual({ outcome: 'ok' });

    expect(borrowed).toHaveBeenCalledTimes(1);
    expect(app.units.current().units).toMatchObject([
      { deviceId: 'unit-b', side: 'left' },
      { deviceId: 'unit-a', side: 'right' },
    ]);
  });

  test.each<[string, string, (unit: FakeUnit) => void]>([
    ['is loaded', 'may_be_loaded', (unit) => unit.load()],
    ['has not said', 'may_be_loaded', (unit) => (unit.motorState = 'unknown')],
    [
      'has a set starting',
      'may_be_loaded',
      (unit) => Object.assign(unit.slot, { setStartInFlight: true }),
    ],
    ['has a set open', 'set_open', (unit) => (unit.slot.set = {})],
    ['has lost its link', 'unit_missing', (unit) => unit.drop()],
  ])('is refused while either unit %s', async (_what, error, change) => {
    for (const side of ['left', 'right'] as const) {
      const app = setUp();
      app.units.start();
      change(app[side]);

      expect(await app.units.swapSides()).toEqual({ outcome: 'refused', error });
      expect(app.log).not.toContain('swap');
    }
  });

  test('is refused when a unit is on no side', async () => {
    const app = setUp();
    Object.assign(app.left.slot, { slotId: 'primary' });
    app.units.start();

    expect(await app.units.swapSides()).toMatchObject({ error: 'side_unknown' });
  });

  test('is refused when there is no loan, with its reason', async () => {
    const app = setUp({ lease: { borrow: async () => ({ ok: false, reason: 'app_left' }) } });
    app.units.start();

    expect(await app.units.swapSides()).toEqual({ outcome: 'refused', error: 'app_left' });
  });

  test('that fails is said to have failed', async () => {
    const app = setUp({
      swapSlots: () => {
        throw new Error('full');
      },
    });
    app.units.start();

    expect(await app.units.swapSides()).toEqual({ outcome: 'failed', error: 'swap_failed' });
    expect(app.problems).toEqual(['the sides could not be swapped']);
    expect(app.unit('unit-a')?.side).toBe('left');
  });
});

describe('going on without a unit', () => {
  test('leaves it out, still as a unit that may be loaded, and saves that', async () => {
    const app = setUp();
    app.left.load();
    app.units.start();
    app.left.drop();
    await wait(0);
    expect(app.units.current()).toMatchObject({
      units: [{ link: 'lost' }, {}],
      isOnOneUnit: false,
    });

    expect(await app.units.goOnWithout('unit-a')).toEqual({ outcome: 'ok', openSet: 'none' });

    expect(app.unit('unit-a')).toMatchObject({
      link: 'lost',
      load: 'unknown',
      lastSeen: { load: 'loaded' },
      isSetAside: true,
    });
    expect(app.units.current().isOnOneUnit).toBe(true);
    expect(app.file.text).toBe('["unit-a"]');
  });

  test('keeps the set that was open on it, and sends nothing', async () => {
    const app = setUp();
    app.left.slot.set = {};
    app.right.slot.set = {};
    app.units.start();
    app.left.drop();

    expect(await app.units.goOnWithout('unit-a')).toMatchObject({ openSet: 'saved' });

    expect(app.log).toEqual(['keep left']);
  });

  test('a set that cannot be stored is said so, and the unit is left out', async () => {
    const app = setUp({ keepSet: () => Promise.reject(new Error('full')) });
    app.left.slot.set = {};
    app.units.start();
    app.left.drop();

    expect(await app.units.goOnWithout('unit-a')).toEqual({ outcome: 'ok', openSet: 'failed' });
    expect(app.unit('unit-a')?.isSetAside).toBe(true);
  });

  test('another unit on that slot keeps its set', async () => {
    const app = setUp();
    app.units.start();
    app.left.drop();
    await wait(0);
    app.left.device = { deviceId: 'unit-c' };
    app.left.slot.set = {};

    expect(await app.units.goOnWithout('unit-a')).toMatchObject({ openSet: 'none' });
  });

  test('is refused for a unit that is connected, or that nobody knows', async () => {
    const app = setUp();
    app.units.start();

    expect(await app.units.goOnWithout('unit-a')).toMatchObject({ error: 'still_connected' });
    expect(await app.units.goOnWithout('unit-x')).toMatchObject({ error: 'unknown_unit' });
    expect(app.aside.size).toBe(0);
  });

  test('ends when the engine says so, and that is saved too', async () => {
    const app = setUp();
    app.units.start();
    app.left.drop();
    await app.units.goOnWithout('unit-a');

    app.left.connected = true;
    app.aside.clear();
    await wait(1_000);

    expect(app.unit('unit-a')?.isSetAside).toBe(false);
    expect(app.units.current().isOnOneUnit).toBe(false);
    expect(app.file.text).toBe('[]');
  });

  test('is still so after the app starts again', () => {
    const app = setUp({}, '["unit-a"]');
    app.left.connected = false;

    app.units.start();

    expect(app.unit('unit-a')).toMatchObject({ link: 'off', load: 'unknown', isSetAside: true });
    expect(app.problems).toEqual([]);
  });

  test('a text that cannot be read does not stop the start, and is not written over', async () => {
    const app = setUp({}, 'not a list');

    app.units.start();
    await wait(1_000);

    expect(app.units.current().units).toHaveLength(2);
    expect(app.problems).toEqual(['the units that were left out could not be read']);
    expect(app.file.text).toBe('not a list');
  });

  test('a save that fails is told once, and tried again', async () => {
    const write = jest.fn<void, [string]>(() => {
      throw new Error('full');
    });
    const app = setUp({ saved: { read: () => undefined, write } });
    app.units.start();
    app.left.drop();
    await app.units.goOnWithout('unit-a');
    await wait(5_000);
    expect(app.problems).toEqual(['the unit that was left out could not be saved']);

    write.mockImplementation(() => undefined);
    write.mockClear();
    await wait(5_000);

    expect(write.mock.calls).toEqual([['["unit-a"]']]);
  });
});

describe('the state', () => {
  test('is the same object until something changes', async () => {
    const app = setUp();
    const listener = jest.fn();
    app.units.subscribe(listener);
    app.units.start();
    const first = app.units.current();
    listener.mockClear();

    await wait(10_000);
    expect(app.units.current()).toBe(first);
    expect(listener).not.toHaveBeenCalled();
    app.left.drop();
    await wait(0);

    expect(listener).toHaveBeenCalledTimes(1);
  });

  test('once stopped, no unit is followed', async () => {
    const app = setUp();
    const stop = app.units.start();

    stop();
    app.left.drop();
    await wait(5_000);

    expect(app.left.settings.size + app.left.links.size).toBe(0);
    expect(jest.getTimerCount()).toBe(0);
    expect(app.unit('unit-a')?.link).toBe('connected');
  });
});
