import type { VoltraClient } from '@voltras/node-sdk';

import {
  ANSWER_LIMIT_MS,
  ASK_AGAIN_MS,
  Leaving,
  type LeavingParts,
  type LeavingUnit,
} from '../../runtime/leaving';
import { readSlotLoadState } from '../../../src/state/load-state';

const START = 1_000_000;
type Motor = VoltraClient['motorState'];
type SettingsListener = Parameters<VoltraClient['onSettingsUpdate']>[0];
type LinkListener = Parameters<VoltraClient['onConnectionStateChange']>[0];

/** A made-up unit that behaves as the SDK's client does, with every call it gets written down. */
class FakeUnit {
  connected = true;
  motorState: Motor = 'unloaded';
  /** What the unit itself holds, which the client learns only from a report. */
  holds: 'engaged' | 'released' = 'released';
  /** The client repeats it to each new listener, however old it is. */
  lastReport: 'engaged' | 'released' = 'released';
  isSilent = false;
  isRecording = false;
  device: ReturnType<LeavingUnit['live']['snapshotDevice']> = { weightLbs: 40 };
  askError: Error | null = null;
  onAsk: () => Promise<void> = async () => undefined;
  readonly settings = new Set<SettingsListener>();
  readonly links = new Set<LinkListener>();
  readonly slot: LeavingUnit & { set?: object };

  constructor(
    public id: string,
    readonly slotId: string,
    readonly log: string[],
  ) {
    const client = fakeClient(this);
    this.slot = {
      slotId,
      // Any other call to a unit is written down, so a test can say that none was made.
      client: new Proxy(client, {
        get: (target, key) =>
          key in target
            ? Reflect.get(target, key)
            : () => void log.push(`${slotId} ${String(key)}`),
      }) as unknown as LeavingUnit['client'],
      live: {
        snapshotDevice: () => this.device,
        snapshotSet: () => this.slot.set,
      },
    };
  }

  /** As the SDK: this ends with the write. What the unit says comes by itself, a little later. */
  async ask(): Promise<void> {
    this.log.push(`${this.slotId} asked`);
    if (this.askError !== null) throw this.askError;
    await this.onAsk();
    if (!this.isSilent) setTimeout(() => this.connected && this.report(this.holds), 20);
  }

  report(motorState: 'engaged' | 'released'): void {
    for (const listener of [...this.settings]) listener({ motorState });
    this.motorState = motorState === 'released' ? 'unloaded' : 'engaged';
  }

  load(): void {
    this.holds = 'engaged';
    this.motorState = 'engaged';
  }

  drop(): void {
    this.connected = false;
    this.motorState = 'unknown';
    for (const listener of [...this.links]) listener('disconnected');
  }
}

function fakeClient(unit: FakeUnit) {
  return {
    isRowingActive: false,
    get isRecording() {
      return unit.isRecording;
    },
    guidedLoadState: { phase: 'idle' },
    get isConnected() {
      return unit.connected;
    },
    get connectedDeviceId() {
      return unit.connected ? unit.id : null;
    },
    get motorState() {
      return unit.motorState;
    },
    refreshDeviceState: () => unit.ask(),
    onSettingsUpdate: (listener: SettingsListener) => {
      unit.settings.add(listener);
      listener({ motorState: unit.lastReport });
      return () => unit.settings.delete(listener);
    },
    onConnectionStateChange: (listener: LinkListener) => {
      unit.links.add(listener);
      return () => unit.links.delete(listener);
    },
  };
}

function setUp(change: Partial<LeavingParts> = {}) {
  const log: string[] = [];
  const left = new FakeUnit('unit-a', 'left', log);
  const right = new FakeUnit('unit-b', 'right', log);
  const slots: LeavingUnit[] = [left.slot, right.slot];
  let isInFront = true;
  let tell: (isInFront: boolean) => void = () => undefined;
  const parts: LeavingParts = {
    app: {
      isInFront: () => isInFront,
      onChange: (listener) => {
        tell = listener;
        return () => (tell = () => undefined);
      },
    },
    lease: {
      appLeft: () => void log.push('appLeft'),
      appReturned: () => void log.push('appReturned'),
    },
    units: () => slots,
    keepSet: async (slotId) => {
      log.push(`keep ${slotId}`);
      delete (slots.find((slot) => slot.slotId === slotId) as FakeUnit['slot']).set;
    },
    recordLoads: () => undefined,
    runningConnect: () => undefined,
    ...change,
  };
  const leaving = new Leaving(parts);
  const go = (next: boolean) => {
    isInFront = next;
    tell(next);
  };
  return {
    log,
    left,
    right,
    slots,
    leaving,
    leave: () => go(false),
    comeBack: () => go(true),
    setInFront: (next: boolean) => (isInFront = next),
    count: (entry: string) => log.filter((one) => one === entry).length,
    unit: (slotId: string) =>
      leaving.current()?.units.find((candidate) => candidate.slotId === slotId),
  };
}

const wait = (ms: number) => jest.advanceTimersByTimeAsync(ms);

beforeEach(() => jest.useFakeTimers({ now: START }));
afterEach(() => jest.useRealTimers());

describe('leaving', () => {
  test('ends the command and sends nothing to a unit, not even a release', async () => {
    const app = setUp();
    app.left.load();
    app.leaving.start();

    app.leave();
    await wait(60_000);

    expect(app.log).toEqual(['appLeft']);
    expect(app.left.motorState).toBe('engaged');
  });

  test('keeps an open set as incomplete, and only that one', async () => {
    const app = setUp();
    app.left.slot.set = {};
    app.leaving.start();

    app.leave();
    expect(app.leaving.current()?.sets).toEqual([
      { slotId: 'left', isIncomplete: true, status: 'saving' },
    ]);
    await wait(0);

    expect(app.log).toEqual(['appLeft', 'keep left']);
    expect(app.leaving.current()?.sets[0]?.status).toBe('saved');
  });

  test('a set that cannot be stored is said to have failed, and the app goes on', async () => {
    const onProblem = jest.fn();
    const app = setUp({ keepSet: () => Promise.reject(new Error('full')), onProblem });
    app.left.slot.set = {};
    app.leaving.start();

    app.leave();
    await wait(0);
    delete app.left.slot.set;
    app.comeBack();
    await wait(ANSWER_LIMIT_MS);

    expect(app.leaving.current()?.sets[0]?.status).toBe('failed');
    expect(onProblem).toHaveBeenCalledTimes(1);
    expect(app.count('appReturned')).toBe(1);
  });

  test('a load record that fails does not stop the rest', () => {
    const app = setUp({
      recordLoads: () => {
        throw new Error('full');
      },
    });
    app.left.slot.set = {};
    app.leaving.start();

    app.leave();

    expect(app.log).toEqual(['appLeft', 'keep left']);
    expect(app.unit('left')?.load).toBe('unknown');
  });

  test('the loads are recorded as last seen, then again as unknown', () => {
    const readings: string[] = [];
    const app = setUp({ recordLoads: () => void readings.push(readSlotLoadState(app.left.slot)) });
    app.leaving.start();

    app.leave();

    expect(readings).toEqual(['unloaded', 'unknown']);
  });

  test('an app that starts in the background counts as left', async () => {
    const app = setUp();
    app.setInFront(false);

    app.leaving.start();

    expect(app.log).toEqual(['appLeft']);
  });
});

describe('coming back', () => {
  test('asks both units before commands may run', async () => {
    const app = setUp();
    app.right.load();
    app.leaving.start();
    app.leave();

    app.comeBack();
    expect(app.unit('left')).toMatchObject({ answer: 'asking', load: 'unknown' });
    expect(readSlotLoadState(app.left.slot)).toBe('unknown');
    await wait(2_000);

    expect(app.log.at(-1)).toBe('appReturned');
    expect(app.count('left asked')).toBe(2);
    expect(app.count('right asked')).toBe(2);
    expect(app.unit('left')).toMatchObject({ answer: 'answered', load: 'unloaded' });
    expect(app.unit('right')).toMatchObject({ answer: 'answered', load: 'loaded' });
    expect(readSlotLoadState(app.left.slot)).toBe('unloaded');
    expect(app.leaving.current()).toMatchObject({ areCommandsHeld: false, leftAtMs: START });
  });

  test('commands wait for the slower unit', async () => {
    const app = setUp();
    app.right.isSilent = true;
    app.leaving.start();
    app.leave();

    app.comeBack();
    await wait(ANSWER_LIMIT_MS - 1);
    expect(app.unit('left')?.answer).toBe('answered');
    expect(app.count('appReturned')).toBe(0);
    await wait(1);

    expect(app.count('appReturned')).toBe(1);
  });

  test('a report from before the questions is not an answer', async () => {
    const app = setUp();
    app.left.load();
    app.left.isSilent = true;
    app.leaving.start();
    app.leave();

    app.comeBack();
    app.left.report('released');
    await wait(ANSWER_LIMIT_MS);

    expect(app.unit('left')).toMatchObject({ answer: 'silent', load: 'unknown' });
  });

  test('a report without the motor is not an answer', async () => {
    const app = setUp();
    app.left.isSilent = true;
    app.leaving.start();
    app.leave();
    app.comeBack();
    await wait(100);

    for (const listener of [...app.left.settings]) listener({ baseWeight: 40 });
    await wait(ANSWER_LIMIT_MS);

    expect(app.unit('left')?.answer).toBe('silent');
  });

  test('a silent unit is load unknown, as last seen, until it answers late', async () => {
    const app = setUp();
    app.left.isSilent = true;
    app.leaving.start();
    app.leave();
    await wait(5_000);

    app.comeBack();
    await wait(ANSWER_LIMIT_MS);
    expect(app.unit('left')).toEqual({
      slotId: 'left',
      deviceId: 'unit-a',
      answer: 'silent',
      load: 'unknown',
      lastSeen: { load: 'unloaded', weightLbs: 40, atMs: START },
    });
    expect(readSlotLoadState(app.left.slot)).toBe('unknown');
    const asked = app.count('left asked');
    await wait(ANSWER_LIMIT_MS);
    expect(app.count('left asked')).toBe(asked);

    app.left.report('released');
    await wait(0);

    expect(app.unit('left')).toMatchObject({ answer: 'answered', load: 'unloaded' });
  });

  test('a unit whose write hangs is asked once, so a release does not wait behind more', async () => {
    const app = setUp();
    app.left.onAsk = () => new Promise(() => undefined);
    app.leaving.start();
    app.leave();

    app.comeBack();
    await wait(ANSWER_LIMIT_MS);

    expect(app.count('left asked')).toBe(1);
    expect(app.unit('left')?.answer).toBe('silent');
    expect(app.count('appReturned')).toBe(1);
  });

  test('a question that fails is asked again', async () => {
    const app = setUp();
    app.left.askError = new Error('busy');
    app.leaving.start();
    app.leave();

    app.comeBack();
    await wait(ASK_AGAIN_MS / 2);
    app.left.askError = null;
    await wait(ASK_AGAIN_MS);

    expect(app.unit('left')?.answer).toBe('answered');
  });

  test.each([
    ['while away', (app: ReturnType<typeof setUp>) => app.left.drop(), () => undefined],
    ['during the questions', () => undefined, (app: ReturnType<typeof setUp>) => app.left.drop()],
  ])('a link lost %s gives load unknown with the last seen load', async (_when, away, asking) => {
    const app = setUp();
    app.left.load();
    app.leaving.start();
    app.leave();
    away(app);

    app.comeBack();
    asking(app);
    await wait(100);

    expect(app.unit('left')).toMatchObject({
      answer: 'lost',
      load: 'unknown',
      lastSeen: { load: 'loaded', weightLbs: 40, atMs: START },
    });
    expect(readSlotLoadState(app.left.slot)).toBe('unknown');
    expect(app.count('appReturned')).toBe(1);
    expect(app.log.filter((entry) => !/asked|app/.test(entry))).toEqual([]);
  });

  test('a lost unit that held nothing does not hold up the other unit', async () => {
    const app = setUp();
    app.leaving.start();
    app.leave();
    app.left.drop();

    app.comeBack();
    await wait(100);

    expect(app.unit('left')).toMatchObject({ answer: 'lost', load: 'unknown' });
    expect(app.left.slot.loadUncertainty).toBeUndefined();
  });

  test.each<[string, (unit: FakeUnit) => void, (unit: FakeUnit) => void]>([
    ['was seen loaded while away', () => undefined, (unit) => unit.report('engaged')],
    [
      'had a set starting',
      (unit) => Object.assign(unit.slot, { setStartInFlight: true }),
      () => {},
    ],
  ])('a lost unit that %s still counts as loaded', async (_what, before, away) => {
    const app = setUp();
    app.leaving.start();
    before(app.left);
    app.leave();
    away(app.left);
    app.left.drop();

    app.comeBack();
    await wait(100);

    expect(readSlotLoadState(app.left.slot)).toBe('unknown');
  });

  test('a lost unit that was recording still counts as loaded', async () => {
    const app = setUp();
    app.left.isRecording = true;
    app.leaving.start();
    app.leave();
    app.left.drop();

    app.comeBack();
    await wait(100);

    expect(readSlotLoadState(app.left.slot)).toBe('unknown');
  });

  test('an old report repeated by the client says nothing new', async () => {
    const app = setUp();
    app.left.lastReport = 'engaged';
    app.leaving.start();
    app.leave();
    app.left.drop();

    app.comeBack();
    await wait(100);

    expect(app.left.slot.loadUncertainty).toBeUndefined();
  });

  test('another unit on the slot does not answer for the one that was there', async () => {
    const app = setUp();
    app.leaving.start();
    app.leave();
    app.left.id = 'unit-c';

    app.comeBack();
    await wait(2_000);

    expect(app.leaving.current()?.units).toMatchObject([
      { deviceId: 'unit-a', answer: 'lost', load: 'unknown' },
      { deviceId: 'unit-b', answer: 'answered' },
      { deviceId: 'unit-c', answer: 'answered', lastSeen: null },
    ]);
  });

  test.each([
    ['its mode does not load by weight', { weightLbs: 40, trainingMode: 'Damper' }, null],
    ['its settings are from an earlier link', { weightLbs: 40, isStale: true }, null],
    ['it never said', {}, null],
    ['it trains with a weight', { weightLbs: 40, trainingMode: 'Weight Training' }, 40],
  ])('the last seen weight when %s', (_when, device, weightLbs) => {
    const app = setUp();
    app.left.device = device;
    app.leaving.start();

    app.leave();

    expect(app.unit('left')?.lastSeen?.weightLbs).toBe(weightLbs);
  });

  test('an older doubt about the load is left for the engine to settle', async () => {
    const app = setUp();
    const older = {
      reason: 'guided_load_timeout',
      since: 1,
      motorStateAtTimeout: 'unloaded',
      flowMayRun: true,
    } as const;
    app.left.slot.loadUncertainty = { ...older };
    app.leaving.start();
    app.leave();

    app.comeBack();
    await wait(2_000);

    expect(app.left.slot.loadUncertainty).toEqual(older);
    expect(app.unit('left')).toMatchObject({ answer: 'answered', load: 'unknown' });
  });

  test('a set opened after leaving is kept too', async () => {
    const app = setUp();
    app.leaving.start();
    app.leave();
    app.left.slot.set = {};

    app.comeBack();

    expect(app.leaving.current()?.sets).toHaveLength(1);
    expect(app.count('keep left')).toBe(1);
  });

  test('with no unit, commands run again at once', async () => {
    const app = setUp({ units: () => [] });
    app.leaving.start();
    app.leave();

    app.comeBack();
    await wait(0);

    expect(app.log).toEqual(['appLeft', 'appReturned']);
  });
});

describe('a connect that was running', () => {
  function connecting() {
    let settle: { resolve: () => void; reject: (error: Error) => void } | undefined;
    const running = new Promise<void>((resolve, reject) => (settle = { resolve, reject }));
    const app = setUp({ runningConnect: () => running });
    app.left.connected = false;
    app.left.motorState = 'unknown';
    const stop = app.leaving.start();
    return { app: { ...app, stop }, settle: settle! };
  }

  test('does not hold up the other unit, and is asked before it is shown', async () => {
    const { app, settle } = connecting();
    app.leave();
    app.comeBack();
    await wait(2_000);
    expect(app.count('appReturned')).toBe(1);
    expect(app.leaving.current()?.connect).toBe('running');
    expect(app.unit('left')).toBeUndefined();

    app.left.connected = true;
    settle.resolve();
    await wait(0);
    expect(app.unit('left')).toMatchObject({ answer: 'asking', load: 'unknown', lastSeen: null });
    await wait(2_000);

    expect(app.leaving.current()?.connect).toBe('ended');
    expect(app.unit('left')).toMatchObject({ answer: 'answered', load: 'unloaded' });
  });

  test('a unit it connected while away is asked on return', async () => {
    const { app, settle } = connecting();
    app.leave();
    app.left.connected = true;
    settle.resolve();
    await wait(2_000);
    expect(app.count('left asked')).toBe(0);

    app.comeBack();
    expect(app.unit('left')).toMatchObject({ answer: 'asking', lastSeen: null });
    await wait(2_000);

    expect(app.unit('left')?.answer).toBe('answered');
  });

  test('one that ends after the app part was stopped is not followed', async () => {
    const { app, settle } = connecting();
    app.leave();
    app.comeBack();
    await wait(2_000);
    app.stop();

    app.left.connected = true;
    settle.resolve();
    await wait(2_000);

    expect(app.count('left asked')).toBe(0);
  });

  test('one that failed leaves the unit out', async () => {
    const { app, settle } = connecting();
    app.leave();
    settle.reject(new Error('gone'));

    app.comeBack();
    await wait(2_000);

    expect(app.leaving.current()?.connect).toBe('ended');
    expect(app.unit('left')).toBeUndefined();
  });
});

describe('leaving and coming back quickly', () => {
  test('a second signal of the same kind does nothing', async () => {
    const app = setUp();
    app.leaving.start();
    app.leave();
    app.leave();
    app.comeBack();
    app.comeBack();
    await wait(2_000);

    expect(app.count('appLeft')).toBe(1);
    expect(app.count('left asked')).toBe(2);
    expect(app.count('appReturned')).toBe(1);
  });

  test('leaving during the questions stops them, and commands stay refused', async () => {
    const app = setUp();
    app.left.isSilent = true;
    app.leaving.start();
    app.leave();
    app.comeBack();
    await wait(1_500);

    app.leave();
    const asked = app.count('left asked');
    await wait(60_000);

    expect(app.count('left asked')).toBe(asked);
    expect(app.count('appReturned')).toBe(0);
    expect(app.unit('left')).toMatchObject({ answer: 'unseen', load: 'unknown' });
  });

  test('a question from before the second leaving does not count after it', async () => {
    const app = setUp();
    const writes: (() => void)[] = [];
    app.left.isSilent = true;
    app.left.onAsk = () => new Promise((resolve) => writes.push(resolve));
    app.leaving.start();
    app.leave();
    app.comeBack();
    await wait(0);
    app.leave();
    app.comeBack();
    await wait(0);

    writes[0]!();
    await wait(0);
    app.left.report('released');
    await wait(0);
    expect(app.unit('left')?.answer).toBe('asking');
    await wait(1_000);
    expect(app.count('appReturned')).toBe(0);
    writes[1]!();
    await wait(0);
    app.left.report('released');
    await wait(0);

    expect(app.unit('left')?.answer).toBe('answered');
  });

  test('a queued report after the second return does not count', async () => {
    const app = setUp();
    app.left.isSilent = true;
    app.leaving.start();
    app.leave();
    app.comeBack();
    await wait(100);
    app.left.onAsk = () => new Promise(() => undefined);
    app.leave();
    app.comeBack();

    app.left.report('released');
    await wait(0);

    expect(app.unit('left')?.answer).toBe('asking');
  });

  test('a report taken in just as the app goes and returns does not count', async () => {
    const app = setUp();
    app.left.isSilent = true;
    app.leaving.start();
    app.leave();
    app.comeBack();
    await wait(100);

    app.left.report('released');
    app.leave();
    app.comeBack();
    await wait(10);

    expect(app.unit('left')?.answer).toBe('asking');
  });

  test('what was last seen is from the first leaving, while the unit has not answered', async () => {
    const app = setUp();
    app.left.load();
    app.left.isSilent = true;
    app.leaving.start();
    app.leave();
    await wait(1_000);
    app.comeBack();
    await wait(1_000);
    app.leave();
    app.comeBack();
    await wait(ANSWER_LIMIT_MS);

    expect(app.unit('left')?.lastSeen).toMatchObject({ load: 'loaded', atMs: START });
    expect(app.unit('right')?.lastSeen?.atMs).toBe(START + 2_000);
  });

  test('a lost unit stays in the report until the lifter has seen it', async () => {
    const app = setUp();
    app.leaving.start();
    app.leave();
    app.left.drop();
    app.comeBack();
    await wait(2_000);
    app.leave();
    app.comeBack();
    await wait(2_000);
    expect(app.unit('left')?.answer).toBe('lost');

    app.leaving.clear();
    expect(app.leaving.current()).toBeNull();
    app.leave();

    expect(app.unit('left')).toBeUndefined();
  });

  test('a lost unit that was connected again is asked like any other', async () => {
    const app = setUp();
    app.leaving.start();
    app.leave();
    app.left.drop();
    app.comeBack();
    await wait(2_000);
    app.left.connected = true;
    app.left.motorState = 'unloaded';

    app.leave();
    app.comeBack();
    await wait(2_000);

    expect(app.unit('left')).toMatchObject({ answer: 'answered', load: 'unloaded' });
  });

  test('left again before the signal says so, commands stay refused until the next return', async () => {
    const app = setUp();
    app.leaving.start();
    app.leave();
    app.comeBack();
    app.setInFront(false);
    await wait(2_000);
    expect(app.count('appReturned')).toBe(0);

    app.comeBack();
    await wait(2_000);

    expect(app.count('appReturned')).toBe(1);
  });
});

describe('the report', () => {
  test('is the same object until something changes, and tells its listeners', async () => {
    const app = setUp();
    const listener = jest.fn();
    app.leaving.subscribe(() => {
      throw new Error('a broken screen');
    });
    const stop = app.leaving.subscribe(listener);
    app.leaving.start();
    expect(app.leaving.current()).toBeNull();

    app.leave();
    const first = app.leaving.current();
    expect(app.leaving.current()).toBe(first);
    expect(listener).toHaveBeenCalledTimes(1);
    stop();
    app.comeBack();
    await wait(2_000);

    expect(app.leaving.current()).not.toBe(first);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  test('once stopped, nothing follows the units or lets commands run', async () => {
    const app = setUp();
    app.left.isSilent = true;
    const stop = app.leaving.start();
    app.leave();
    app.comeBack();

    stop();
    await wait(ANSWER_LIMIT_MS);

    expect(app.left.settings.size + app.left.links.size).toBe(0);
    expect(app.count('appReturned')).toBe(0);
  });
});
