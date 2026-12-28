// @vitest-environment happy-dom
//
// The live page at phone width (VW-1118): the one-line strip and its sheet, the open set's
// fatigue line, and the same line on the rest screen. Mounted off the real store and mappers,
// so a line that reads the wrong set or a rep still in progress fails here.

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { addSampleToSet, createSet, MovementPhase, type Rep } from '@voltras/workout-analytics';

import {
  initialAccumulatorState,
  type Snapshot,
  type SnapshotDeviceEntry,
} from '../spa/adapter.js';
import type { LiveModel } from '../spa/live-stream.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Node 25 ships its own global `localStorage`, unusable without a file flag, and it
// shadows the DOM one; the store reads it at import, so this runs before any import.
vi.hoisted(() => {
  if (typeof globalThis.localStorage?.getItem === 'function') return;
  const items = new Map<string, string>();
  const storage = {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, String(value)),
    removeItem: (key: string) => void items.delete(key),
    clear: () => items.clear(),
  };
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
});

// Driven by a mock, not `matchMedia`: happy-dom lays nothing out.
vi.mock('../spa/use-viewport.js', () => ({
  useIsPhoneViewport: vi.fn(() => true),
  useIsNarrowViewport: vi.fn(() => true),
}));

const { useIsPhoneViewport } = await import('../spa/use-viewport.js');
const { LivePagePanel } = await import('../spa/panels/LivePagePanel.js');
const { dashboardStore } = await import('../spa/store.js');

const EXERCISE = 'Cable Row';
const CON = MovementPhase.CONCENTRIC;
const ECC = MovementPhase.ECCENTRIC;

type WaSet = ReturnType<typeof createSet>;

interface RepSpec {
  mps: number;
  rom?: number;
  eccMps?: number;
  /** Stops mid-pull: no lowering phase yet. */
  isPartial?: boolean;
}

function addRep(set: WaSet, spec: RepSpec, index: number): WaSet {
  const { mps, rom = 0.5, eccMps = 0.3, isPartial = false } = spec;
  const t = index * 4000;
  const points: [number, MovementPhase, number, number][] = [
    [0, CON, 0, mps],
    [500, CON, rom, mps],
    [600, ECC, rom, eccMps],
    [1600, ECC, 0, eccMps],
  ];
  return points.slice(0, isPartial ? 2 : 4).reduce(
    (acc, [dt, phase, position, velocity], i) =>
      addSampleToSet(acc, {
        sequence: index * 4 + i,
        timestamp: t + dt,
        phase,
        position,
        velocity,
        force: 100,
      }),
    set,
  );
}

const reps = (specs: RepSpec[]): Rep[] => [...specs.reduce(addRep, createSet()).reps];

const EVEN: RepSpec[] = [{ mps: 0.7 }, { mps: 0.69 }, { mps: 0.68 }, { mps: 0.67 }];
/** Same speed and range throughout; only the lowering speeds up. */
const FAST_LOWERING: RepSpec[] = EVEN.map((rep, i) => ({ ...rep, eccMps: 0.3 + i * 0.02 }));

const setOf = (specs: RepSpec[], setId: string) => ({
  setId,
  reps: reps(specs),
  repCount: specs.length,
});

function unit(slotId: string, open: RepSpec[] | null, done: RepSpec[][]): SnapshotDeviceEntry {
  const device = { connected: true, deviceId: `Unit ${slotId}`, weightLbs: 100 };
  return {
    slotId,
    device,
    sets: {
      active: open === null ? null : setOf(open, `${slotId}-open`),
      completed: done.map((specs, i) => ({
        set: setOf(specs, `${slotId}-${i}`),
        device,
        exerciseName: EXERCISE,
      })),
    },
  };
}

function snapshotOf(...devices: SnapshotDeviceEntry[]): Snapshot {
  const sets = devices[0].sets;
  return {
    session: { sessionId: 'sess-1', exerciseName: EXERCISE },
    devices,
    sets: { active: sets?.active ?? null, completed: sets?.completed ?? [] },
  };
}

const LIVE: LiveModel = {
  connected: true,
  phase: 'con',
  phaseElapsedMs: 0,
  velocity: 0.6,
  position: 0,
  force: 100,
  repInProgress: 5,
  lastRep: null,
  peakForce: 100,
};

let root: Root | null = null;

async function mount(snapshot: Snapshot): Promise<void> {
  document.body.innerHTML = '<div id="page"></div>';
  dashboardStore.setState({ accumulator: initialAccumulatorState(), snapshot: null });
  root = createRoot(document.getElementById('page')!);
  await act(async () => {
    dashboardStore.getState().applySnapshot(snapshot, Date.now());
    dashboardStore.getState().setLive(LIVE);
    root?.render(createElement(LivePagePanel));
  });
}

const byId = (id: string): HTMLElement | null => document.querySelector(`[data-testid="${id}"]`);
const text = (id: string): string => byId(id)?.textContent ?? '';
const press = (el: HTMLElement | null): Promise<void> => act(async () => el?.click());

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  vi.mocked(useIsPhoneViewport).mockReturnValue(true);
  vi.restoreAllMocks();
});

describe('the session strip', () => {
  it('stands in for the rail until it is tapped, then opens the whole rail', async () => {
    await mount(snapshotOf(unit('primary', EVEN, [EVEN, EVEN])));

    expect(byId('session-rail')).toBeNull();
    expect(text('session-strip')).toContain('2 sets');

    await press(byId('session-strip'));
    expect(byId('phone-sheet')?.querySelector('[data-testid="session-rail"]')).not.toBeNull();
    expect(text('phone-sheet')).toContain('LBS');

    await press(document.querySelector('[aria-label="Close"]'));
    expect(byId('session-rail')).toBeNull();
  });

  it('leaves everything above the strip bright while the sheet is open', async () => {
    await mount(snapshotOf(unit('primary', EVEN, [])));
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      top: 88,
    } as DOMRect);

    await press(byId('session-strip'));

    expect(byId('phone-sheet-scrim')?.style.top).toBe('88px');
    expect(byId('phone-sheet-scrim')?.style.backgroundColor).toBe('rgba(0, 0, 0, 0.50)');
  });
});

describe('the open set on a phone', () => {
  it('shows one line under the bars and no RPE', async () => {
    await mount(snapshotOf(unit('primary', EVEN, [])));

    expect(text('fatigue-line')).toBe('Good4% slower · Full range on every rep');
    expect(document.body.textContent).not.toContain('RPE');
  });

  it('names tempo when the lowering alone changed the word', async () => {
    await mount(snapshotOf(unit('primary', FAST_LOWERING, [])));

    expect(text('fatigue-line')).toBe('SlowingTempo off · 4% slower · full range');
  });

  it('does not call the rep in progress a short one', async () => {
    const midRep = [...EVEN, { mps: 0.6, rom: 0.1, isPartial: true }];
    await mount(snapshotOf(unit('primary', midRep, [])));

    expect(text('fatigue-line')).toContain('Full range on every rep');
  });

  it('gives two handles the same line, without the other arm’s rep in progress', async () => {
    const midRep = [...EVEN, { mps: 0.6, rom: 0.1, isPartial: true }];
    const aheadByOne = [...EVEN, { mps: 0.66 }];
    await mount(snapshotOf(unit('left', aheadByOne, []), unit('right', midRep, [])));

    expect(text('fatigue-line')).toBe('Good6% slower · Full range on every rep');
  });
});

describe('the rest screen on a phone', () => {
  it('reads the set just finished and opens its charts on a tap', async () => {
    await mount(snapshotOf(unit('primary', null, [FAST_LOWERING, EVEN])));

    expect(text('last-set')).toBe(
      'Set 2 done: 4 reps at 100 lbsGood4% slower · Full range on every rep',
    );
    expect(document.body.textContent).not.toContain('Range of each rep');

    await press(byId('last-set'));
    expect(text('phone-sheet')).toContain('Range of each rep');
    expect(document.body.textContent).not.toContain('RPE');
  });

  it('leaves the line out when the set’s reps never arrived', async () => {
    const snapshot = snapshotOf(unit('primary', null, [EVEN, EVEN]));
    snapshot.sets.completed![1].set.reps = [];
    await mount(snapshot);

    expect(byId('last-set')).toBeNull();
    expect(document.body.textContent).toContain('SET VERDICT');
  });
});

describe('the live page on anything wider', () => {
  it('keeps the rail, the fatigue card and the recap table', async () => {
    vi.mocked(useIsPhoneViewport).mockReturnValue(false);

    await mount(snapshotOf(unit('primary', EVEN, [])));
    expect(byId('session-rail')).not.toBeNull();
    expect(byId('session-strip')).toBeNull();
    expect(byId('fatigue-line')).toBeNull();
    expect(byId('verdict-hero')).not.toBeNull();
    await act(async () => root?.unmount());

    await mount(snapshotOf(unit('primary', null, [EVEN])));
    expect(byId('table-header')).not.toBeNull();
    expect(byId('last-set')).toBeNull();
  });
});
