// One owner of the real units (VW-1279), through the real bootstrap and the real tool handlers.
// The adapter is always the SDK's practice one, also where the config says `node`: no radio here.
//
// MUTATION CONTROL: `unit-owner.test.mutations.json`.

import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { captureTools, type CapturedTools } from '../../actions/capture-handlers.js';
import { loadConfig, type AdapterKind } from '../../config.js';
import { registerDeviceTools } from '../../tools/device-tools.js';
import { stopPassiveScan } from '../passive-scanner.js';
import { bootstrapState } from '../bootstrap-state.js';
import type { ServerState } from '../server-state.js';
import { UnitOwner, type OwnerKind } from '../unit-owner.js';

vi.mock('../../adapter/select.js', async () => {
  const { VoltraManager } = await import('@voltras/node-sdk');
  return { selectAdapter: () => VoltraManager.forMock({ scanDelayMs: 0, connectDelayMs: 0 }) };
});

let dir: string;
let lockPath: string;
let owners: UnitOwner[];
let states: ServerState[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'vmcp-unit-owner-'));
  lockPath = join(dir, '.voltras', 'unit-owner.lock');
  owners = [];
  states = [];
});

afterEach(async () => {
  for (const state of states) {
    stopPassiveScan(state.passiveScan);
    await state.store.close();
  }
  for (const owner of owners) owner.release();
  rmSync(dir, { recursive: true, force: true });
});

function newOwner(kind: OwnerKind): UnitOwner {
  const owner = new UnitOwner(lockPath, kind);
  owners.push(owner);
  return owner;
}

/** A server as an MCP client starts it, and a way to call its device tools. */
async function session(adapter: AdapterKind = 'node') {
  const env = { VOLTRA_ADAPTER: adapter, VMCP_DB_PATH: ':memory:', HOME: dir };
  const state = await bootstrapState(loadConfig(env), newOwner('session'));
  states.push(state);
  const tools: CapturedTools = captureTools(state, [registerDeviceTools]);
  const call = async (name: string, args: object = {}) => {
    const answer = await tools.get(name)!.handler(args);
    return JSON.parse(answer.content[0].text) as Record<string, unknown>;
  };
  return { state, call };
}

describe('two owners', () => {
  it('never hold the units together, and the first keeps them', () => {
    const first = newOwner('serve');
    const second = newOwner('serve');
    first.claim();
    expect(() => second.claim()).toThrow('The units are in use by');
    expect(() => second.claim()).toThrow('The units are in use by');

    first.release();
    second.claim();
    expect(() => first.claim()).toThrow('The units are in use by');
  });

  it('claim once: a second claim by the holder is no refusal', () => {
    const owner = newOwner('session');
    owner.claim();
    expect(() => owner.claim()).not.toThrow();
  });

  it.each([
    ['serve', '`voltras-mcp serve`'],
    ['session', 'a Voltras server that a Claude session runs'],
  ] as const)('are told that %s has them, and its process', (kind, name) => {
    newOwner(kind).claim();
    const refused = newOwner('session');
    expect(() => refused.claim()).toThrow(`${name} (process ${String(process.pid)}, since `);
  });

  it('are refused in plain words when the holder cannot be read', () => {
    newOwner('serve').claim();
    writeFileSync(`${lockPath}.holder.json`, 'not json');
    expect(() => newOwner('session').claim()).toThrow('another Voltras server on this computer');
  });

  it('do not block on a name left behind by a server that is gone', () => {
    const gone = newOwner('serve');
    gone.claim();
    gone.release();
    expect(existsSync(`${lockPath}.holder.json`)).toBe(true);
    expect(() => newOwner('session').claim()).not.toThrow();
  });
});

describe('a server that a client started', () => {
  it('takes no lock until its first scan, then holds it', async () => {
    const { state, call } = await session();
    await call('device.get_state');
    await state.store.listSessions({ limit: 1 });
    expect(existsSync(lockPath)).toBe(false);

    expect(await call('device.scan', { timeoutMs: 1000 })).toHaveProperty('devices');
    expect(() => newOwner('serve').claim()).toThrow('The units are in use by');
  });

  it('is refused a scan, a connect and a passive scan while serve has the units', async () => {
    newOwner('serve').claim();
    const { state, call } = await session();
    const adapterScan = vi.spyOn(state.manager, 'devices', 'get');
    adapterScan.mockReturnValue([{ id: 'unit-1', name: 'VTR-1' } as never]);
    const refusal = { code: 'UNITS_IN_USE', message: expect.stringContaining('voltras-mcp serve') };

    expect(await call('device.scan', { timeoutMs: 1000 })).toEqual(refusal);
    expect(await call('device.connect', { deviceId: 'unit-1' })).toEqual(refusal);
    expect(await call('device.set_passive_scan', { enabled: true })).toEqual(refusal);
    expect(state.passiveScan.enabled).toBe(false);
    expect(state.manager.connectedCount).toBe(0);
  });

  it('can still turn a passive scan off while serve has the units', async () => {
    newOwner('serve').claim();
    const { call } = await session();
    expect(await call('device.set_passive_scan', { enabled: false })).toMatchObject({ ok: true });
  });

  it('gets the units by asking again once serve has stopped', async () => {
    const serve = newOwner('serve');
    serve.claim();
    const { call } = await session();
    expect(await call('device.scan', { timeoutMs: 1000 })).toMatchObject({ code: 'UNITS_IN_USE' });
    serve.release();
    expect(await call('device.scan', { timeoutMs: 1000 })).toHaveProperty('devices');
  });

  it('takes no lock for a practice unit', async () => {
    const { call } = await session('mock');
    expect(await call('device.scan', { timeoutMs: 1000 })).toHaveProperty('devices');
    expect(existsSync(lockPath)).toBe(false);
  });
});
