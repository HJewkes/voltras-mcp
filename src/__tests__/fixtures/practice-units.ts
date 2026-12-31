// Two practice units for one test server: the SDK's own client and mock device, with the motor
// reports the mock never sends (VW-1281).

import { MockBLEAdapter, VoltraManager } from '@voltras/node-sdk';
import { expect, vi } from 'vitest';

import { captureTools } from '../../actions/capture-handlers.js';
import type { ServerState } from '../../state/server-state.js';
import { registerDeviceTools } from '../../tools/device-tools.js';

export type Side = 'left' | 'right';

export const unitId = (side: Side): string => `practice-${side}`;

/** Call before the server boots. `vi.restoreAllMocks` undoes it. */
export function offerTwoUnits(): void {
  const units = (['left', 'right'] as const).map((side) => ({
    id: unitId(side),
    name: `VTR-${side}`,
    rssi: -50,
  }));
  const makeAdapter = () => {
    const adapter = new MockBLEAdapter();
    vi.spyOn(adapter, 'scan').mockResolvedValue(units);
    return adapter;
  };
  const make = () => new VoltraManager({ platform: 'mock', adapterFactory: makeAdapter });
  vi.spyOn(VoltraManager, 'forMock').mockImplementation(make);
}

export async function connectUnit(state: ServerState, side: Side): Promise<void> {
  const tools = captureTools(state, [registerDeviceTools]);
  await inTime(tools.get('device.scan')!.handler({ timeoutMs: 1000 }));
  const connecting = tools.get('device.connect')!.handler({ deviceId: unitId(side), slot: side });
  const answer = await inTime(connecting);
  expect(answer.isError, JSON.stringify(answer.content)).toBeFalsy();
}

/** What the unit says of its own motor, and the weight it shows. */
export function report(
  state: ServerState,
  side: Side,
  motor: 'engaged' | 'released',
  weightLbs?: number,
): void {
  const slot = state.slots.get(side)!;
  if (weightLbs !== undefined) slot.live.applySettings({ weightLbs });
  const client = slot.client as unknown as { recordMotorReport(report: string): void };
  client.recordMotorReport(motor);
}

/** With fake timers, the SDK's waits pass at once. */
async function inTime<T>(answer: T | Promise<T>): Promise<T> {
  if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(30_000);
  return answer;
}
