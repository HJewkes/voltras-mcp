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

const spawned = vi.hoisted(() => ({ lines: [] as string[] }));

// A `say` stand-in that records the line and exits at once, so the speech queue keeps moving.
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof ChildProcessModule>();
  return {
    ...actual,
    spawn: (_command: string, args: readonly string[]) => {
      spawned.lines.push(args[args.length - 1] ?? '');
      const child = Object.assign(new EventEmitter(), { kill: () => true });
      setImmediate(() => child.emit('exit', 0));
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
): ChannelPublisher {
  const state = {
    config: { cueDelivery },
    store,
    slots,
  };
  return installCueLayer(silentPublisher(), state, {
    settings: makeCueSettings({ cues: 'on', cuesMidSet: 'on' }),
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
  // The legacy tee reads the host platform itself, so pin it for both layers alike.
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  store = openTestStore();
  spokenSources = [];
  spawned.lines = [];
});

afterEach(async () => {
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
