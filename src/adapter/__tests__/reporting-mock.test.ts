// The practice unit that reports its cable (VW-1280), through the SDK's own client.
//
// MUTATION CONTROL: `reporting-mock.test.mutations.json`.

import { afterEach, expect, it } from 'vitest';
import { TrainingMode, type VoltraManager, type VoltraClient } from '@voltras/node-sdk';

import { loadConfig } from '../../config.js';
import { readSlotLoadState } from '../../state/load-state.js';
import { selectAdapter } from '../select.js';

let manager: VoltraManager;

afterEach(() => manager.dispose());

async function connect(reportsLoad: string): Promise<VoltraClient> {
  manager = selectAdapter(
    loadConfig({ VOLTRA_ADAPTER: 'mock', VMCP_MOCK_REPORTS_LOAD: reportsLoad }),
  );
  const [device] = await manager.scan();
  return manager.connect(device!);
}

it('reads unloaded once connected, loaded in a set and unloaded after it', async () => {
  const client = await connect('on');
  expect(readSlotLoadState({ client })).toBe('unloaded');

  await client.setMode(TrainingMode.ResistanceBand);
  await client.startRecording();
  await expect.poll(() => readSlotLoadState({ client })).toBe('loaded');
  await client.unloadDevice();
  expect(readSlotLoadState({ client })).toBe('unloaded');
  expect(client.confirmedSettings.mode).toBe(TrainingMode.ResistanceBand);
}, 20_000);

it('leaves the plain mock as it was: never unloaded after a connect', async () => {
  const client = await connect('off');
  expect(readSlotLoadState({ client })).not.toBe('unloaded');
}, 20_000);
