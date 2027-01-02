// Synthetic units that are on and waiting to be connected (VW-1280). No adapter and no protocol:
// the manager is replaced before any command is built, so nothing here can reach a radio.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { vi } from 'vitest';
import type { VoltraManager } from '@voltras/node-sdk';

import { loadConfig } from '../../../config.js';
import { bootstrapState } from '../../../state/bootstrap-state.js';
import type { PhysicalSide } from '../../../state/slot-bindings.js';
import { UserFacingError } from '../../../user-facing-error.js';
import type { ConnectResult } from '../../connect-units.js';
import { readFreshness, type Freshness } from '../../freshness.js';
import { installDashboardControl } from '../../install.js';

export type ConnectBench = Awaited<ReturnType<typeof setUpConnectBench>>;

/** An error with a code, as the SDK and the server's own checks throw. */
export const coded = (code: string, message = `synthetic ${code}`): Error =>
  Object.assign(new UserFacingError(message), { code });

/** A wait that ends when the test says so. */
export function gate(): { wait: Promise<void>; open: () => void; fail: (err: Error) => void } {
  let open = (): void => undefined;
  let fail: (err: Error) => void = () => undefined;
  const wait = new Promise<void>((resolve, reject) => {
    open = resolve;
    fail = reject;
  });
  return { wait, open, fail };
}

export async function setUpConnectBench() {
  const dir = mkdtempSync(join(tmpdir(), 'vmcp-connect-'));
  const env = {
    VOLTRA_ADAPTER: 'mock',
    VMCP_DB_PATH: ':memory:',
    VMCP_SLOT_BINDINGS_PATH: join(dir, 'slot-bindings.json'),
    VMCP_DASHBOARD_CONTROL: 'load',
  };
  const state = await bootstrapState(loadConfig(env));
  /** Every scan, connect and write, in order. */
  const calls: string[] = [];
  /** The ids that a scan finds, in this order. */
  let on: string[] = [];
  /** Runs while a unit is being connected: it can wait, or throw. */
  const answers = new Map<string, () => Promise<void>>();
  const clients = new Map<string, ReturnType<typeof fakeClient>>();
  const scan = vi.fn(async () => {
    calls.push('scan');
    return Promise.resolve(on.map((id) => ({ id, name: id, rssi: -50 })));
  });
  const connect = vi.fn(async ({ id }: { id: string }) => {
    calls.push(`connect:${id}`);
    await answers.get(id)?.();
    const client = fakeClient(id, calls);
    clients.set(id, client);
    return client;
  });
  const devices = () => on.map((id) => ({ id, name: id, rssi: -50 }));
  const manager = Object.defineProperty({ scan, connect }, 'devices', { get: devices });
  state.manager = manager as unknown as VoltraManager;
  const control = installDashboardControl(state);
  state.control = control;
  let taps = 0;
  const tap = async (name: string, fields: object = {}, shown: Partial<Freshness> = {}) => {
    const freshness = readFreshness(state.slots.values(), control.bootId, Date.now());
    const body = {
      actionId: `tap-${String((taps += 1))}`,
      freshness: { ...freshness, ...shown },
      ...fields,
    };
    const command = control.commands.commandAt(`/api/control/${name}`)!;
    const submission = await control.commands.submit(command, body, { surface: 'wall' });
    if (submission.kind !== 'report') throw new Error(JSON.stringify(submission));
    return submission.report as { outcome: string; error?: string; result?: ConnectResult };
  };
  return {
    state,
    control,
    calls,
    answers,
    clients,
    manager: { scan, connect },
    turnOn: (...ids: string[]) => void (on = ids),
    save: (saved: Partial<Record<string, PhysicalSide>>) => {
      for (const [id, side] of Object.entries(saved)) state.slotBindings.bind(id, side!);
    },
    tap,
    /** Which unit each side has. */
    units: () =>
      Object.fromEntries(
        [...state.slots.values()]
          .filter(({ client }) => client.isConnected)
          .map(({ slotId, client }) => [slotId, client.connectedDeviceId]),
      ),
    close: async () => {
      await state.store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** Everything but a read is recorded, so a load command cannot go unseen. */
function fakeClient(id: string, calls: string[]) {
  const client = {
    isConnected: true,
    connectionState: 'connected',
    connectedDeviceId: id,
    connectedDeviceName: id,
    hasConfirmedState: false,
    isRecording: false,
    isRowingActive: false,
    guidedLoadState: { phase: 'idle' },
    motorState: 'unknown',
    settings: {},
    confirmedSettings: {},
    dispose: () => undefined,
    unloadDevice: async () => {
      calls.push(`release:${id}`);
      client.motorState = 'unloaded';
      return Promise.resolve();
    },
  };
  return new Proxy(client, {
    get: (target, key) => {
      if (key in target || typeof key === 'symbol' || key === 'then') {
        return Reflect.get(target, key) as unknown;
      }
      if (key.startsWith('on') || key === 'subscribe') return () => () => undefined;
      return () => void calls.push(`${key}:${id}`);
    },
  });
}
