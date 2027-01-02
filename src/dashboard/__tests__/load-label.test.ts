// Whether the waiting page may say that a cable is loaded (VW-1143): from the unit, through the
// snapshot, to the words beside the weight. The weight setting alone says nothing about it.
//
// MUTATION CONTROL: `load-label.test.mutations.json`.

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { loadConfig } from '../../config.js';
import { addUnit, dropWhileLoaded } from '../../control/__tests__/fixtures/release-units.js';
import { bootstrapState } from '../../state/bootstrap-state.js';
import type { ServerState } from '../../state/server-state.js';
import { startDashboardServer } from '../server.js';
import type { Snapshot, SnapshotDeviceEntry } from '../spa/adapter.js';
import { initialAccumulatorState } from '../spa/adapter.js';
import { EmptyLiveView } from '../spa/live-page/EmptyLiveView.js';
import { deriveBarView } from '../spa/bar-lane.js';
import { snapshotOf, unit } from '../spa/live-page/__tests__/bar-snapshot-fixture.js';
import { mapStoreToDashboardModel } from '../spa/panels/live-view.js';

describe('the load state in the snapshot', () => {
  let state: ServerState;
  beforeEach(async () => {
    state = await bootstrapState(loadConfig({ VOLTRA_ADAPTER: 'mock', VMCP_DB_PATH: ':memory:' }));
  });
  afterEach(() => state.store.close());

  async function readStates(): Promise<Record<string, unknown>> {
    const server = await startDashboardServer({ port: 0, state });
    try {
      const response = await fetch(`http://127.0.0.1:${server.port}/api/snapshot`);
      const { devices } = (await response.json()) as Snapshot;
      return Object.fromEntries(devices.map(({ slotId, loadState }) => [slotId, loadState]));
    } finally {
      await server.close();
    }
  }

  it('is each unit’s own, with the page buttons switched off', async () => {
    addUnit(state, 'left', [], { motorState: 'engaged' });
    addUnit(state, 'right', [], { motorState: 'unloaded' });
    expect(await readStates()).toMatchObject({ left: 'loaded', right: 'unloaded' });
  });

  it('is unknown while the unit has not said, and after a drop under load', async () => {
    addUnit(state, 'left', [], { motorState: 'unknown' });
    addUnit(state, 'right', [], { connected: false });
    dropWhileLoaded(state, 'right');
    expect(await readStates()).toMatchObject({ left: 'unknown', right: 'unknown' });
  });
});

type LoadState = SnapshotDeviceEntry['loadState'];

function pageText(
  devices: SnapshotDeviceEntry[],
  unitCoupling: 'rigid' | null,
  pollStatus: 'ok' | 'error' = 'ok',
): string {
  const snapshot: Snapshot = { ...snapshotOf(devices), unitCoupling };
  const accumulator = initialAccumulatorState();
  const sources = { snapshot, accumulator, live: null, prescription: null, pollStatus };
  const model = mapStoreToDashboardModel(sources)!;
  const barLoad = deriveBarView(snapshot, 'lbs')?.load ?? null;
  const page = renderToStaticMarkup(createElement(EmptyLiveView, { model, barLoad }));
  return page.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
}
const at = (slotId: string, loadState: LoadState, weightLbs: number | null = 40) => ({
  ...unit(slotId, null, { connected: true, ...(weightLbs === null ? {} : { weightLbs }) }),
  ...(loadState === undefined ? {} : { loadState }),
});

describe('the words beside the weight', () => {
  it.each<[LoadState, LoadState, string]>([
    ['unloaded', 'unloaded', 'Set to 80 lbs'],
    ['unloaded', 'loaded', '80 lbs Loaded'],
    ['unknown', 'loaded', '80 lbs Loaded'],
    ['unloaded', 'unknown', '80 lbs May be loaded'],
    ['unloaded', undefined, '80 lbs May be loaded'],
  ])('on a bar are for the worse of the two units: %s and %s', (left, right, words) => {
    expect(pageText([at('left', left), at('right', right)], 'rigid')).toContain(words);
  });

  it('never call a bar free while one unit has no weight setting', () => {
    const text = pageText([at('left', 'unloaded'), at('right', 'unloaded', null)], 'rigid');
    expect(text).toContain('— May be loaded');
    expect(text).toContain('treat the bar as loaded');
  });

  it('never call a cable free on an old answer', () => {
    const units = [at('left', 'unloaded'), at('right', 'unloaded')];
    expect(pageText(units, 'rigid', 'error')).toContain('80 lbs May be loaded');
  });

  it('are about the one unit whose weight is shown', () => {
    const idle = { ...unit('primary', null, { connected: false }), loadState: 'unknown' as const };
    expect(pageText([idle, at('left', 'unloaded')], null)).toContain('Set to 40 lbs');
    expect(pageText([idle, at('left', 'loaded')], null)).toContain('40 lbs Loaded');
  });
});
