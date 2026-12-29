// VW-1004: the server releases a lifter stuck under a loaded bar with no agent
// turn. Synthetic slots and clients; each client records its unload writes, and
// the speech and push paths record what they were given, so a test can see the
// release went out on every unit before anything spoke.

import type { Rep } from '@voltras/workout-analytics';
import { describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';

import { MAX_FRAME_GAP_MS } from '../cable-rest.js';
import type { ServerState, SlotState } from '../server-state.js';
import {
  STALL_RELEASE_RETRIES,
  describeStallCoverage,
  noteStallFrame,
  type StallReleaseDeps,
} from '../stall-release.js';
import { UNLOAD_ANSWER_MS } from '../unload-hold.js';
import { phaseFromVelocities } from './fixtures/bench-2026-07-26.js';
import {
  BOTTOM_M,
  LOAD_LBS,
  SEVENTY_PCT_M,
  TOP_M,
  Trace,
  stalledSet,
} from './fixtures/stall-traces.js';

const T0 = '2026-01-05T10:00:00.000Z';
const BENCH = 'vts-bench-press';

type Unload = 'confirms' | 'unconfirmed' | 'rejects' | 'hangs';

interface SideSpec {
  exerciseId?: string;
  startedAt?: string;
  finishedReps?: number;
  unload?: Unload;
  connected?: boolean;
  motorState?: string;
}

interface Rig {
  state: ServerState;
  slot: (id: string) => SlotState;
  events: string[];
  pushes: Array<{ slot: string; meta: Record<string, string>; content: string }>;
  deps: StallReleaseDeps & { speak: Mock<(text: string) => Promise<unknown>> };
}

function fullRep(repNumber: number): Rep {
  const at = { startTime: repNumber * 3000 };
  return {
    repNumber,
    concentric: phaseFromVelocities([400, 500], {
      ...at,
      startPosition: BOTTOM_M,
      endPosition: TOP_M,
    }),
    eccentric: phaseFromVelocities([-400, -500], {
      ...at,
      startPosition: TOP_M,
      endPosition: BOTTOM_M,
    }),
  };
}

function reps(finished: number): Rep[] {
  return Array.from({ length: finished + 1 }, (_, i) => fullRep(i + 1));
}

function makeClient(id: string, spec: SideSpec, events: string[]): Record<string, unknown> {
  let motorState = spec.motorState ?? 'engaged';
  return {
    isConnected: spec.connected ?? true,
    guidedLoadState: { phase: 'idle' },
    get motorState() {
      return motorState;
    },
    unloadDevice: vi.fn(async () => {
      events.push(`write:${id}`);
      await Promise.resolve();
      if (spec.unload === 'hangs') await new Promise(() => undefined);
      if (spec.unload === 'rejects') throw new Error('write failed');
      if (spec.unload !== 'unconfirmed') motorState = 'unloaded';
    }),
    exitGuidedLoad: vi.fn(async () => undefined),
  };
}

function makeRig(sides: Record<string, SideSpec>, speak?: () => Promise<unknown>): Rig {
  const events: string[] = [];
  const pushes: Rig['pushes'] = [];
  const slots = new Map<string, SlotState>();
  for (const [id, spec] of Object.entries(sides)) {
    const set = {
      setId: `set-${id}`,
      startedAt: spec.startedAt ?? T0,
      status: 'active',
      reps: reps(spec.finishedReps ?? 3),
      exerciseId: spec.exerciseId ?? BENCH,
    };
    const live = { set, snapshotDevice: () => ({ connected: true, weightLbs: LOAD_LBS }) };
    slots.set(id, { slotId: id, client: makeClient(id, spec, events), live } as never);
  }
  const channels = {
    forSlot: (slot: string) => ({
      publish: (event: { meta: Record<string, string>; content: string }) =>
        pushes.push({ slot, ...event }),
    }),
  };
  const speakMock = vi.fn(async (text: string) => {
    events.push(`speak:${text}`);
    return speak?.();
  });
  return {
    state: { slots, channels } as unknown as ServerState,
    slot: (id) => slots.get(id)!,
    events,
    pushes,
    deps: { speak: speakMock, sleep: async () => undefined },
  };
}

/** Feed a trace to `slotId`; a partner's cable reads as still unless `partnerMoving`. */
function feed(rig: Rig, trace: Trace, opts: { slotId?: string; partnerMoving?: boolean } = {}) {
  const slotId = opts.slotId ?? 'left';
  for (const { atMs, sample } of trace.frames) {
    for (const other of rig.state.slots.values()) {
      if (other.slotId === slotId) continue;
      other.cableRest = opts.partnerMoving
        ? { lastFrameAt: atMs }
        : { stillSince: other.cableRest?.stillSince ?? atMs, lastFrameAt: atMs };
    }
    noteStallFrame(rig.state, rig.slot(slotId), sample, atMs, rig.deps);
  }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

const writes = (rig: Rig): string[] => rig.events.filter((e) => e.startsWith('write:'));

const PAIR: Record<string, SideSpec> = {
  left: {},
  right: { startedAt: '2026-01-05T10:00:01.200Z' },
};

describe('stall release', () => {
  it('unloads both units once for a stall at 70% of range under force for 7.1 s', async () => {
    const rig = makeRig(PAIR);
    feed(rig, stalledSet(7100));
    await settle();
    expect(writes(rig).sort()).toEqual(['write:left', 'write:right']);
    expect(rig.pushes).toHaveLength(1);
    expect(rig.pushes[0].meta).toMatchObject({ event_type: 'stall_released', released: 'true' });
    expect(rig.deps.speak).toHaveBeenCalledTimes(1);
    expect(rig.deps.speak).toHaveBeenCalledWith('Released.');
  });

  it('writes to both units before it speaks', async () => {
    const rig = makeRig(PAIR);
    feed(rig, stalledSet(7100));
    await settle();
    expect(rig.events.findIndex((e) => e.startsWith('speak:'))).toBe(2);
  });

  it('does nothing for a 6.9 s stall that then moves on', async () => {
    const rig = makeRig(PAIR);
    feed(rig, stalledSet(6900).move(TOP_M, 1500).hold(300).move(BOTTOM_M, 1500));
    await settle();
    expect(rig.events).toEqual([]);
  });

  it('does nothing for a 5 s paused rep', async () => {
    const rig = makeRig(PAIR);
    feed(rig, new Trace().rep({ bottomPauseMs: 5000 }).rep());
    await settle();
    expect(rig.events).toEqual([]);
  });

  // VW-1026: the release reads frames, never the load verdict.
  it.each(['engaged', 'pending', 'unknown', 'unloaded'])(
    'releases a grinding rep that stalls for 7.1 s once, with the motor reported %s',
    async (motorState) => {
      const rig = makeRig({ primary: { motorState } });
      feed(rig, stalledSet(7100), { slotId: 'primary' });
      await settle();
      expect(writes(rig)).toEqual(['write:primary']);
    },
  );

  it('does nothing resting at lockout under load for 20 s', async () => {
    const rig = makeRig(PAIR);
    feed(rig, new Trace().move(TOP_M, 1000).hold(20_000));
    await settle();
    expect(rig.events).toEqual([]);
  });

  it('does nothing with a slack cable at the bottom', async () => {
    const rig = makeRig(PAIR);
    feed(rig, new Trace().rep().hold(20_000, 0));
    await settle();
    expect(rig.events).toEqual([]);
  });

  it('releases a lifter stuck at the bottom under force after a failed rep', async () => {
    const rig = makeRig(PAIR);
    feed(rig, new Trace().rep().move(0.2, 1500).move(BOTTOM_M, 800).hold(7500));
    await settle();
    expect(writes(rig).sort()).toEqual(['write:left', 'write:right']);
  });

  it('does nothing during rep 1, before any rep has given the range', async () => {
    const rig = makeRig({ left: { finishedReps: 0 }, right: { ...PAIR.right, finishedReps: 0 } });
    feed(rig, new Trace().move(SEVENTY_PCT_M, 1200).hold(20_000));
    await settle();
    expect(rig.events).toEqual([]);
  });

  it.each(['vts-row', 'cable-chest-press'])('does nothing on %s', async (exerciseId) => {
    const rig = makeRig({ left: { exerciseId }, right: { ...PAIR.right, exerciseId } });
    feed(rig, stalledSet(20_000));
    await settle();
    expect(rig.events).toEqual([]);
  });

  it('restarts the count across a gap in the stream', async () => {
    const rig = makeRig(PAIR);
    const trace = new Trace().move(SEVENTY_PCT_M, 1000).hold(4000);
    feed(rig, trace.gap(MAX_FRAME_GAP_MS + 100).hold(4000));
    await settle();
    expect(rig.events).toEqual([]);
  });

  it('still releases both units when the speech path throws', async () => {
    const rig = makeRig(PAIR, () => {
      throw new Error('speaker busy');
    });
    feed(rig, stalledSet(7100));
    await settle();
    expect(writes(rig).sort()).toEqual(['write:left', 'write:right']);
    expect(rig.pushes).toHaveLength(1);
  });

  it('fires once per stall, however long the lifter stays stuck', async () => {
    const rig = makeRig(PAIR);
    feed(rig, stalledSet(30_000));
    await settle();
    expect(writes(rig)).toHaveLength(2);
  });

  it('holds the release while the partner cable is moving on live frames', async () => {
    const rig = makeRig(PAIR);
    feed(rig, stalledSet(10_000), { partnerMoving: true });
    await settle();
    expect(rig.events).toEqual([]);
  });

  it('releases both when the partner side meets the rule', async () => {
    const rig = makeRig(PAIR);
    feed(rig, stalledSet(7100), { slotId: 'right' });
    await settle();
    expect(writes(rig).sort()).toEqual(['write:left', 'write:right']);
  });

  it('retries an unconfirmed side a bounded number of times and says so loudly', async () => {
    const rig = makeRig({ left: {}, right: { ...PAIR.right, unload: 'unconfirmed' } });
    feed(rig, stalledSet(7100));
    await settle();
    expect(writes(rig).filter((w) => w === 'write:right')).toHaveLength(1 + STALL_RELEASE_RETRIES);
    expect(writes(rig).filter((w) => w === 'write:left')).toHaveLength(1);
    expect(rig.pushes[0].meta.released).toBe('unconfirmed');
    expect(rig.pushes[0].content).toContain("unit's own controls");
    expect(rig.deps.speak).toHaveBeenCalledWith(expect.stringContaining("unit's own controls"));
  });

  it('reports a failed write without stopping the other side', async () => {
    const rig = makeRig({ left: { unload: 'rejects' }, right: PAIR.right });
    feed(rig, stalledSet(7100));
    await settle();
    expect(writes(rig).filter((w) => w === 'write:right')).toHaveLength(1);
    expect(rig.pushes[0].meta.released).toBe('unconfirmed');
  });

  it('says so in time, without retrying, when a write to one unit hangs', async () => {
    vi.useFakeTimers();
    const rig = makeRig({ left: { unload: 'hangs' }, right: PAIR.right });
    const sleep = vi.spyOn(rig.deps, 'sleep');
    feed(rig, stalledSet(7100));
    await vi.advanceTimersByTimeAsync(UNLOAD_ANSWER_MS);
    vi.useRealTimers();

    expect(writes(rig).sort()).toEqual(['write:left', 'write:right']);
    expect(rig.pushes[0].meta.released).toBe('unconfirmed');
    expect(rig.pushes[0].content).toContain('left');
    expect(sleep).not.toHaveBeenCalled();
    expect(rig.deps.speak).toHaveBeenCalledWith(expect.stringContaining("unit's own controls"));
  });

  // `device.disconnect` deletes the slot, and the advice for a hung unit is to disconnect it.
  it.each(['left', 'right'])(
    'still speaks and reports when %s is disconnected while the write to right hangs',
    async (gone) => {
      vi.useFakeTimers();
      const rig = makeRig({ left: {}, right: { ...PAIR.right, unload: 'hangs' } });
      feed(rig, stalledSet(7100));
      await vi.advanceTimersByTimeAsync(1000);
      rig.state.slots.delete(gone);
      await vi.advanceTimersByTimeAsync(UNLOAD_ANSWER_MS);
      vi.useRealTimers();

      expect(rig.pushes).toHaveLength(1);
      expect(rig.pushes[0].meta.released).toBe('unconfirmed');
      expect(rig.pushes[0].content).toContain('right');
      expect(rig.deps.speak).toHaveBeenCalledWith(expect.stringContaining("unit's own controls"));
    },
  );

  it('still speaks and reports when an unconfirmed side is disconnected before its retry', async () => {
    const rig = makeRig({ left: {}, right: { ...PAIR.right, unload: 'unconfirmed' } });
    rig.deps.sleep = async () => void rig.state.slots.delete('right');
    feed(rig, stalledSet(7100));
    await settle();

    expect(writes(rig).sort()).toEqual(['write:left', 'write:right']);
    expect(rig.pushes).toHaveLength(1);
    expect(rig.pushes[0].meta.released).toBe('unconfirmed');
    expect(rig.deps.speak).toHaveBeenCalledWith(expect.stringContaining("unit's own controls"));
  });

  it('releases a single unit on its own', async () => {
    const rig = makeRig({ primary: {} });
    feed(rig, stalledSet(7100), { slotId: 'primary' });
    await settle();
    expect(writes(rig)).toEqual(['write:primary']);
  });
});

describe('describeStallCoverage', () => {
  it('says the release is armed for a bar lift over the lifter', () => {
    expect(describeStallCoverage(BENCH)).toMatch(/^armed from rep 2/);
  });

  it.each([
    ['vts-romanian-deadlift', /^off: .* not over the lifter/],
    ['cable-chest-press', /^off: cable-chest-press is not a bar lift/],
    [undefined, /^off: no exercise is set/],
  ])('says why it is off for %s', (exerciseId, expected) => {
    expect(describeStallCoverage(exerciseId)).toMatch(expected);
  });
});
