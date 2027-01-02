// Lending the device without moving the lease (VW-1143, slice C3).
//
// Real tools on the mock adapter, with a loan body standing in for the command
// runner that will call it.
//
// MUTATION CONTROL. A loan that advances the counter, a gate that stays busy
// after a throw, and the other mutants in the sibling `.mutations.json` each
// fail a test here.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TrainingMode } from '@voltras/node-sdk';

import { createClientConnection, type ClientConnection } from '../client-connection.js';
import { loadConfig } from '../config.js';
import { LEASE_EXEMPT_TOOLS } from '../lease-guard.js';
import { DEVICE_COMMANDS, isDeviceCommand } from '../state/device-command-gate.js';
import { fence } from '../state/lease-fence.js';
import { onLoan, type Loan } from '../state/loan-scope.js';
import { bootstrapState } from '../state/bootstrap-state.js';
import type { ServerState, SlotState } from '../state/server-state.js';
import { WriteLease } from '../state/write-lease.js';
import { TOOL_ACCESS, type ToolName } from '../tool-registry.js';
import { registerDeviceTools } from '../tools/device-tools.js';
import type { ToolResult } from '../tools/helpers.js';

type Handler = (args: unknown, extra?: unknown) => Promise<ToolResult> | ToolResult;
type Payload = Record<string, unknown>;

const CASCADE = { mode: 'WeightTraining', weightLbs: 40, eccentricOverloadLbs: 0, chainsLbs: 0 };

let dbDir: string;
let state: ServerState;
let slot: SlotState;
let a: ClientConnection;
let b: ClientConnection;
const savedEnv = { ...process.env };

function payloadOf(result: ToolResult): Payload {
  return JSON.parse((result.content[0] as { text: string }).text) as Payload;
}

async function call(from: ClientConnection, name: string, args: unknown = {}): Promise<Payload> {
  const handler = from.placeholders.get(name)!.handler as unknown as Handler;
  return payloadOf(await handler(args, {}));
}

/** The cascade handler with no lease guard on it, on the units of `loan`, as a command has it. */
function unguardedCascade(loan: Loan): Promise<Payload> {
  const handlers = new Map<string, Handler>();
  const recorder = {
    get: (name: string) => ({
      update: (updates: { callback: Handler }) => handlers.set(name, updates.callback),
    }),
  };
  registerDeviceTools({} as never, onLoan(state, loan), recorder as never);
  return Promise.resolve(handlers.get('bilateral.cascade')!(CASCADE)).then(payloadOf);
}

function stubClient(target: SlotState, fields: Record<string, unknown>): void {
  for (const [name, value] of Object.entries(fields)) {
    Object.defineProperty(target.client, name, { value, configurable: true, writable: true });
  }
}

/** A unit whose link dropped while its cable may have been loaded. */
function dropWhileLoaded(target: SlotState): void {
  stubClient(target, { isConnected: false });
  target.loadUncertainty = { reason: 'disconnect', since: 0, motorStateAtTimeout: 'unknown' };
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve = (): void => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** Take a loan and keep it out until `end` is called. */
async function holdLoan(): Promise<{ end: () => Promise<void> }> {
  const gate = deferred();
  const loan = state.lease.borrow(() => gate.promise);
  expect(state.lease.isLent()).toBe(true);
  return {
    end: async () => {
      gate.resolve();
      expect((await loan).ok).toBe(true);
    },
  };
}

const setters = {
  setMode: vi.fn(() => Promise.resolve()),
  setWeight: vi.fn(() => Promise.resolve()),
  setEccentric: vi.fn(() => Promise.resolve()),
  setChains: vi.fn(() => Promise.resolve()),
};

beforeEach(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'vmcp-loan-'));
  process.env.VOLTRA_ADAPTER = 'mock';
  process.env.VMCP_DB_PATH = join(dbDir, 'loan.sqlite');
  process.env.VMCP_SLOT_BINDINGS_PATH = join(dbDir, 'slot-bindings.json');
  state = await bootstrapState(loadConfig());
  a = createClientConnection('client-a');
  b = createClientConnection('client-b');
  a.activate(state);
  b.activate(state);
  slot = state.slots.get('primary')!;
  for (const setter of Object.values(setters)) setter.mockReset().mockResolvedValue(undefined);
  stubClient(slot, {
    isConnected: true,
    guidedLoadState: { phase: 'idle' },
    isRowingActive: false,
    motorState: 'unloaded',
    unloadDevice: () => Promise.resolve(),
    ...setters,
  });
  // The mode is already live, so the cascade has no echo to wait for.
  vi.spyOn(slot.modeRevertGuard, 'echoedMode').mockReturnValue(TrainingMode.WeightTraining);
});

afterEach(async () => {
  process.env = { ...savedEnv };
  await state.store.close();
  rmSync(dbDir, { recursive: true, force: true });
});

describe('a loan leaves the lease alone', () => {
  it('keeps the holder and the counter, during it and after it', async () => {
    state.lease.tryAcquire('client-a');
    const holder = state.lease.peek();
    const counter = state.lease.generation();

    const loan = await holdLoan();
    expect(state.lease.peek()).toEqual(holder);
    expect(state.lease.generation()).toBe(counter);

    await loan.end();
    expect(state.lease.peek()).toEqual(holder);
    expect(state.lease.generation()).toBe(counter);
    expect(state.lease.isLent()).toBe(false);
  });

  it('leaves nobody holding a free lease', async () => {
    const result = await state.lease.borrow(() => Promise.resolve('done'));

    expect(result).toEqual({ ok: true, value: 'done' });
    expect(state.lease.peek()).toBeNull();
  });

  it("does not cut the coach's running timer.wait short", async () => {
    const rest = call(a, 'timer.wait', { durationMs: 80 });
    await vi.waitFor(() => expect(state.lease.isHeldBy('client-a')).toBe(true));

    expect((await state.lease.borrow(() => Promise.resolve())).ok).toBe(true);

    expect((await rest).status).toBe('completed');
  });

  it('does not expire an idle holder while it is out', async () => {
    let now = 0;
    const lease = new WriteLease({ now: () => now, idleTimeoutMs: 10, mayBeLoaded: () => false });
    lease.tryAcquire('client-a');
    now = 11;
    const counter = lease.generation();

    await lease.borrow(() => {
      expect(lease.tryAcquire('client-b').ok).toBe(false);
      return Promise.resolve();
    });

    expect(lease.generation()).toBe(counter);
    expect(lease.tryAcquire('client-b').ok).toBe(true);
  });
});

describe('a loan is refused', () => {
  const refusal = async (): Promise<unknown> => {
    const body = vi.fn(() => Promise.resolve());
    const result = await state.lease.borrow(body);
    expect(body).not.toHaveBeenCalled();
    return result;
  };

  it.each(['engaged', 'pending', 'unknown'])('while a motor reads %s', async (motorState) => {
    stubClient(slot, { motorState });
    expect(await refusal()).toEqual({ ok: false, reason: 'engaged' });
  });

  it('while an offline unit may still hold a load', async () => {
    dropWhileLoaded(slot);
    expect(await refusal()).toEqual({ ok: false, reason: 'engaged' });
  });

  it('while a set is being started', async () => {
    slot.setStartInFlight = true;
    expect(await refusal()).toEqual({ ok: false, reason: 'engaged' });
  });

  it('when the lease was never told how to read the load', async () => {
    const lease = new WriteLease();
    expect(await lease.borrow(() => Promise.resolve())).toEqual({ ok: false, reason: 'engaged' });
  });

  it('during a handover', async () => {
    state.lease.beginTransfer();
    expect(await refusal()).toEqual({ ok: false, reason: 'transferring' });
  });

  it('while another loan is out', async () => {
    const loan = await holdLoan();
    expect(await refusal()).toEqual({ ok: false, reason: 'already_lent' });
    await loan.end();
  });

  it("while the coach's device command is running, and not after it", async () => {
    const write = deferred();
    setters.setWeight.mockReturnValue(write.promise);
    const command = call(a, 'device.set_weight', { lbs: 30 });
    await vi.waitFor(() => expect(setters.setWeight).toHaveBeenCalled());

    expect(await refusal()).toEqual({ ok: false, reason: 'command_in_flight' });

    write.resolve();
    await command;
    expect((await state.lease.borrow(() => Promise.resolve())).ok).toBe(true);
  });

  it('while an unload is still being read back', async () => {
    const unload = deferred();
    const unloadDevice = vi.fn(() => unload.promise);
    stubClient(slot, { unloadDevice });
    const command = call(b, 'device.unload');
    await vi.waitFor(() => expect(unloadDevice).toHaveBeenCalled());

    expect(await refusal()).toEqual({ ok: false, reason: 'command_in_flight' });

    unload.resolve();
    await command;
  });
});

describe('returning the loan', () => {
  it('returns it after the body throws', async () => {
    const failing = state.lease.borrow(() => Promise.reject(new Error('write failed')));
    await expect(failing).rejects.toThrow('write failed');

    expect(state.lease.isLent()).toBe(false);
    expect((await state.lease.borrow(() => Promise.resolve())).ok).toBe(true);
  });

  it.each([
    [
      'throws',
      (): Promise<void> => {
        throw new Error('failed');
      },
    ],
    ['rejects', (): Promise<void> => Promise.reject(new Error('failed'))],
  ])('stops counting a device command that %s', async (_how, command) => {
    await expect(state.lease.commands.run(command)).rejects.toThrow('failed');

    expect(state.lease.commands.isBusy()).toBe(false);
  });

  it('trips a fence the body left running', async () => {
    const later = deferred();
    let intact: Promise<boolean> | undefined;
    await state.lease.borrow((own) => {
      const left = fence(onLoan(state, own), 'test');
      intact = later.promise.then(() => left.intact());
      return Promise.resolve();
    });

    later.resolve();

    expect(await intact).toBe(false);
  });
});

describe('while the loan is out', () => {
  it("refuses the coach's device command as busy, without writing", async () => {
    state.lease.tryAcquire('client-a');
    const loan = await holdLoan();

    const refused = await call(a, 'device.set_weight', { lbs: 30 });

    expect(refused.code).toBe('BUSY');
    expect(String(refused.message)).toContain('Retry');
    expect(setters.setWeight).not.toHaveBeenCalled();

    await loan.end();
    expect((await call(a, 'device.set_weight', { lbs: 30 })).code).toBeUndefined();
    expect(setters.setWeight).toHaveBeenCalledWith(30);
  });

  it('refuses every gated device command and no other tool', async () => {
    state.lease.tryAcquire('client-a');
    const loan = await holdLoan();

    for (const name of Object.keys(DEVICE_COMMANDS) as Array<keyof typeof DEVICE_COMMANDS>) {
      if (LEASE_EXEMPT_TOOLS.has(name) || !a.placeholders.has(name)) continue;
      // Invalid on purpose: a refused tool never reaches its own validation.
      const { code } = await call(a, name, { durationMs: 'probe', __probe__: true });
      expect(code === 'BUSY', name).toBe(isDeviceCommand(name));
    }
    await loan.end();
  });

  it.each(['device.unload', 'device.exit_guided_load', 'bilateral.unload'])(
    'still runs %s for any client',
    async (name) => {
      state.lease.tryAcquire('client-a');
      const loan = await holdLoan();

      const { code } = await call(b, name);

      expect(code).not.toBe('BUSY');
      expect(String(code)).not.toContain('LEASE_');
      await loan.end();
    },
  );

  it('does not let a refused command take a free lease', async () => {
    const loan = await holdLoan();

    await call(a, 'device.set_weight', { lbs: 30 });

    expect(state.lease.peek()).toBeNull();
    await loan.end();
  });
});

describe('a handover during a loan', () => {
  /** A loaned cascade held open on its first write, and `finish` to let it go on. */
  async function cascadeOnLoan(
    holder: string | null = 'client-a',
  ): Promise<{ finish: () => Promise<unknown> }> {
    if (holder !== null) state.lease.tryAcquire(holder);
    const modeWrite = deferred();
    setters.setMode.mockReturnValue(modeWrite.promise);
    const loan = state.lease.borrow(unguardedCascade);
    await vi.waitFor(() => expect(setters.setMode).toHaveBeenCalled());
    return {
      finish: async () => {
        modeWrite.resolve();
        const result = await loan;
        return result.ok ? result.value.code : result.reason;
      },
    };
  }

  function expectNoFurtherWrites(): void {
    expect(setters.setWeight).not.toHaveBeenCalled();
    expect(setters.setEccentric).not.toHaveBeenCalled();
    expect(setters.setChains).not.toHaveBeenCalled();
  }

  it('with no handover, the loaned cascade writes everything', async () => {
    const cascade = await cascadeOnLoan();

    expect(await cascade.finish()).toBeUndefined();
    expect(setters.setWeight).toHaveBeenCalledWith(40);
    expect(setters.setChains).toHaveBeenCalledWith(0);
  });

  it('stops the remaining writes, and the new holder can drive at once', async () => {
    const cascade = await cascadeOnLoan();

    expect((await call(b, 'system.lease_acquire', { force: true })).acquired).toBe(true);
    expect(state.lease.isLent()).toBe(false);

    expect(await cascade.finish()).toBe('LEASE_LOST');
    expectNoFurtherWrites();
  });

  it('stops the remaining writes even when the handover is abandoned', async () => {
    const cascade = await cascadeOnLoan();
    stubClient(slot, { unloadDevice: () => Promise.reject(new Error('no answer')) });
    const counter = state.lease.generation();

    expect((await call(b, 'system.lease_acquire', { force: true })).acquired).toBe(false);
    // The counter reads as if nothing happened, which is why it is not enough.
    expect(state.lease.generation()).toBe(counter);

    expect(await cascade.finish()).toBe('LEASE_LOST');
    expectNoFurtherWrites();
  });

  it('stops a loan whose handler had not started when the handover finished', async () => {
    state.lease.tryAcquire('client-a');
    const checks = deferred();
    const loan = state.lease.borrow((own) => checks.promise.then(() => unguardedCascade(own)));

    await call(b, 'system.lease_acquire', { force: true });
    checks.resolve();

    expect(await loan).toMatchObject({ ok: true, value: { code: 'LEASE_LOST' } });
    expect(setters.setMode).not.toHaveBeenCalled();
    expectNoFurtherWrites();
  });

  it('stops the remaining writes when the holder lets go', async () => {
    const cascade = await cascadeOnLoan();

    expect((await call(a, 'system.lease_release')).released).toBe(true);

    expect(await cascade.finish()).toBe('LEASE_LOST');
    expectNoFurtherWrites();
  });

  it('stops the remaining writes when another client takes a free lease', async () => {
    const cascade = await cascadeOnLoan(null);

    await call(b, 'timer.start', { durationMs: 1000, label: 'rest' });
    expect(state.lease.isHeldBy('client-b')).toBe(true);

    expect(await cascade.finish()).toBe('LEASE_LOST');
    expectNoFurtherWrites();
    await call(b, 'timer.cancel');
  });

  it("does not trip the new holder's own fence while the old loan winds down", async () => {
    const cascade = await cascadeOnLoan();
    await call(b, 'system.lease_acquire', { force: true });

    expect(fence(state, 'test').intact()).toBe(true);

    await cascade.finish();
  });
});

describe('which tools are device commands', () => {
  const DEVICE_NAMESPACES = ['device', 'slot', 'bilateral', 'isometric', 'session'];

  it('classifies every write tool and nothing else', () => {
    const writes = (Object.keys(TOOL_ACCESS) as ToolName[]).filter(
      (name) => TOOL_ACCESS[name] === 'write',
    );
    expect(Object.keys(DEVICE_COMMANDS).sort()).toEqual([...writes].sort());
  });

  it('counts the device namespaces plus set.start and set.end, never a rest or speech', () => {
    const expected = Object.keys(DEVICE_COMMANDS).filter(
      (name) =>
        DEVICE_NAMESPACES.includes(name.split('.')[0]!) ||
        name === 'set.start' ||
        name === 'set.end',
    );
    const counted = Object.entries(DEVICE_COMMANDS).filter(([, counts]) => counts);
    expect(counted.map(([name]) => name).sort()).toEqual(expected.sort());
    expect(isDeviceCommand('timer.wait')).toBe(false);
    expect(isDeviceCommand('system.speak')).toBe(false);
  });
});
