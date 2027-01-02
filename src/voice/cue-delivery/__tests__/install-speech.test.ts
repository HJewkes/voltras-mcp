// Behind VMCP_CUE_DELIVERY, only one cue layer ever reaches the speaker.

import type * as ChildProcessModule from 'node:child_process';
import { EventEmitter } from 'node:events';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ChannelEvent, ChannelPublisher } from '../../../state/channel-publisher.js';
import { LiveState } from '../../../state/live-state.js';
import type { LoadStateSlot } from '../../../state/load-state.js';
import { buildUiActionPayload } from '../../../state/ui-action-event.js';
import { openTestStore, type SessionStore } from '../../../store/__tests__/open-test-store.js';
import { makeCueSettings } from '../../cue-settings.js';
import { FOCUS_LINE_SOURCE } from '../delivery-emitter.js';
import { READ_BACK_WAIT_MS } from '../../set-read-back.js';
import { installCueLayer, type CueLayerState } from '../install.js';
import { focusPhrase, nextSetPhrase } from '../focus-phrases.js';
import {
  ended,
  reps,
  SHRINKING_RANGE_REPS,
  slowdown,
  started,
  targetReached,
} from './delivery-fixtures.js';

const spawned = vi.hoisted(() => ({
  lines: [] as string[],
  isHeld: false,
  finishLine: [] as (() => void)[],
}));

// A `say` stand-in that records the line and exits at once, unless the test holds the speaker.
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof ChildProcessModule>();
  return {
    ...actual,
    spawn: (_command: string, args: readonly string[]) => {
      spawned.lines.push(args[args.length - 1] ?? '');
      const child = Object.assign(new EventEmitter(), { kill: () => true });
      const exit = (): void => void child.emit('exit', 0);
      if (spawned.isHeld) spawned.finishLine.push(exit);
      else setImmediate(exit);
      return child;
    },
  };
});

const SET_ID = 'set-speech';
const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;

let store: SessionStore;
let spokenSources: string[];

function silentPublisher(): ChannelPublisher {
  const publisher: ChannelPublisher = { publish: () => undefined, forSlot: () => publisher };
  return publisher;
}

type MotorState = LoadStateSlot['client']['motorState'];

function slotReading(motorState: MotorState, live = new LiveState()) {
  const client: LoadStateSlot['client'] = {
    isConnected: true,
    guidedLoadState: { phase: 'idle', countdownRemainingMs: null, fitnessModeRaw: null },
    isRowingActive: false,
    motorState,
  };
  return { live, client };
}

function install(
  cueDelivery: 'off' | 'on',
  slots: CueLayerState['slots'] = new Map([['primary', slotReading('engaged')]]),
  settings = makeCueSettings({ cues: 'on', cuesMidSet: 'on' }),
): ChannelPublisher {
  const state = {
    config: { cueDelivery },
    store,
    slots,
  };
  return installCueLayer(silentPublisher(), state, {
    settings,
    voiceListenerRef: null,
    coachLine: (line) => spokenSources.push(line.source),
    platform: 'darwin',
  });
}

/**
 * One set: its start, two reps, then a third rep on which the rep target and the slowdown
 * both fire. The legacy tee speaks every category once; the delivery layer speaks one line
 * per moment and ranks slowdown first, so the two layers say different things.
 */
async function liftOneSet(tee: ChannelPublisher): Promise<void> {
  for (const event of [started(SET_ID), ...reps(SET_ID, 2)]) {
    tee.publish(event);
    await settle();
  }
  const sameRep: ChannelEvent[] = [
    ...reps(SET_ID, 1, 3),
    targetReached(SET_ID, 3),
    slowdown(SET_ID, 3),
  ];
  for (const event of sameRep) tee.publish(event);
  await settle();
}

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
}

beforeEach(() => {
  // A read-back still waiting when its test ends must not speak in the next one.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  // The legacy tee reads the host platform itself, so pin it for both layers alike.
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  store = openTestStore();
  spokenSources = [];
  spawned.lines = [];
  spawned.isHeld = false;
  spawned.finishLine = [];
});

afterEach(async () => {
  vi.useRealTimers();
  Object.defineProperty(process, 'platform', realPlatform);
  await store.close();
});

describe('the line that names the next focus after a set', () => {
  /** End a set whose range shrank, with the two units reading `left` and `right`. */
  async function spokenAfterSet(left: MotorState, right: MotorState): Promise<string[]> {
    const live = new LiveState();
    live.startSession({
      sessionId: 'sess-speech',
      startedAt: '2026-01-01T00:00:00.000Z',
      exerciseId: 'row',
      setIds: [],
      status: 'active',
    });
    live.startSet({
      setId: SET_ID,
      sessionId: 'sess-speech',
      startedAt: '2026-01-01T00:00:00.000Z',
      exerciseId: 'row',
      reps: [...SHRINKING_RANGE_REPS],
      status: 'active',
    });
    const slots = new Map([
      ['primary', slotReading(left, live)],
      ['right', slotReading(right)],
    ]);
    const tee = install('on', slots);
    tee.publish(started(SET_ID));
    live.endSet();
    tee.publish(ended(SET_ID, SHRINKING_RANGE_REPS));
    await settle();
    return spawned.lines;
  }

  it('is a full sentence when both units read unloaded', async () => {
    expect(await spokenAfterSet('unloaded', 'unloaded')).toContain(nextSetPhrase('full_range'));
  });

  it.each(['engaged', 'pending', 'unknown'] as const)(
    'is the short line while the other unit reads %s',
    async (motorState) => {
      const lines = await spokenAfterSet('unloaded', motorState);
      expect(lines).toContain(focusPhrase('full_range', 'affirming'));
      expect(lines).not.toContain(nextSetPhrase('full_range'));
    },
  );
});

describe.each(['off', 'on'] as const)('the line that reads back a set, flag %s', (flag) => {
  const COUNT = '5 reps.';

  /** End a five-rep set over two units, and keep hold of both. */
  async function endSet(left: MotorState, right: MotorState) {
    const units = {
      primary: { ...slotReading(left), setStartInFlight: false },
      right: slotReading(right),
    };
    const settings = makeCueSettings({ cues: 'on', cuesMidSet: 'on' });
    const tee = install(flag, new Map(Object.entries(units)), settings);
    tee.publish(started(SET_ID));
    await settle();
    tee.publish(ended(SET_ID, SHRINKING_RANGE_REPS));
    await settle();
    return { units, settings, tee };
  }

  async function wait(ms: number): Promise<void> {
    await vi.advanceTimersByTimeAsync(ms);
    await settle();
  }

  /** Each read-back spoken: `full`, or the count itself. */
  function readBacks(): string[] {
    return spawned.lines
      .filter((_line, i) => spokenSources[i] === 'set_complete')
      .map((line) => (line === COUNT ? COUNT : 'full'));
  }

  it('is the full line once both units read unloaded, and no count follows', async () => {
    const { units } = await endSet('engaged', 'engaged');
    await wait(1000);
    units.primary.client.motorState = 'unloaded';
    await wait(500);
    expect(readBacks()).toEqual([]);

    units.right.client.motorState = 'unloaded';
    await wait(200);
    expect(readBacks()).toEqual(['full']);
    await wait(60_000);
    expect(readBacks()).toEqual(['full']);
  });

  it.each(['engaged', 'pending', 'unknown'] as const)(
    'is only the count while one unit still reads %s',
    async (motorState) => {
      const { units } = await endSet('unloaded', motorState);
      await wait(READ_BACK_WAIT_MS - 100);
      expect(readBacks()).toEqual([]);
      await wait(200);
      expect(readBacks()).toEqual([COUNT]);

      units.right.client.motorState = 'unloaded';
      await wait(60_000);
      expect(readBacks()).toEqual([COUNT]);
    },
  );

  it('is not said when the next set begins first', async () => {
    const { units, tee } = await endSet('engaged', 'engaged');
    await wait(1000);
    tee.publish(started('set-next'));
    units.primary.client.motorState = 'unloaded';
    units.right.client.motorState = 'unloaded';
    await wait(60_000);
    expect(readBacks()).toEqual([]);
  });

  it('is not said while the next set is being started', async () => {
    const { units } = await endSet('engaged', 'engaged');
    units.primary.setStartInFlight = true;
    await wait(60_000);
    expect(readBacks()).toEqual([]);
  });

  it('is not said when cues are switched off during the wait', async () => {
    const { settings } = await endSet('engaged', 'engaged');
    settings.enabled = false;
    await wait(60_000);
    expect(readBacks()).toEqual([]);
  });

  it.each([
    [
      'is only the count when another line held it past the wait',
      READ_BACK_WAIT_MS,
      false,
      [COUNT],
    ],
    ['is not said when the next set began behind another line', 500, true, []],
  ])('%s', async (_name, heldMs, isNextSetStarted, expected) => {
    spawned.isHeld = true;
    const { tee } = await endSet('unloaded', 'unloaded');
    await wait(heldMs);
    if (isNextSetStarted) tee.publish(started('set-next'));
    spawned.isHeld = false;
    for (const finish of spawned.finishLine) finish();
    await wait(60_000);
    expect(readBacks()).toEqual(expected);
  });
});

describe('installCueLayer speech', () => {
  it('flag off: only the legacy tee speaks, every category once', async () => {
    // Arrange
    const tee = install('off');

    // Act
    await liftOneSet(tee);

    // Assert
    expect(spokenSources).toEqual(['set_intro', 'target_hit', 'slowdown']);
    expect(spokenSources).not.toContain(FOCUS_LINE_SOURCE);
    expect(spawned.lines).toHaveLength(3);
  });

  it('flag on: only the delivery layer speaks, one line per moment, and the legacy tee never does', async () => {
    // Arrange
    const tee = install('on');

    // Act
    await liftOneSet(tee);

    // Assert
    expect(spokenSources).toEqual(['set_intro', 'slowdown']);
    expect(spawned.lines).toHaveLength(2);
  });

  it.each(['off', 'on'] as const)(
    'flag %s: a dashboard tap mid-set says nothing (VW-1129)',
    async (flag) => {
      const tee = install(flag);
      tee.publish(started(SET_ID));
      await settle();
      const before = [...spawned.lines];

      tee.publish(
        buildUiActionPayload({ action: 'rest.skip', surface: 'phone', restRemainingS: 0 }),
      );
      await settle();

      expect(before).toHaveLength(1);
      expect(spawned.lines).toEqual(before);
    },
  );
});
