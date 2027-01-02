// When a dashboard write tells the coach (VW-1129): the real handlers over real HTTP, and
// the same tool over an MCP connection. Mock adapter, in-memory store, synthetic values.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { captureActionHandlers } from '../../actions/capture-handlers.js';
import { createClientConnection } from '../../client-connection.js';
import { loadConfig } from '../../config.js';
import { log } from '../../logger.js';
import type { ChannelEvent, ChannelPublisher } from '../../state/channel-publisher.js';
import { bootstrapState } from '../../state/bootstrap-state.js';
import type { ServerState } from '../../state/server-state.js';
import { startDashboardServer, type DashboardServerHandle } from '../server.js';
import { WRITE_TOKEN_HEADER } from '../write-guard.js';

const savedEnv = { ...process.env };
let state: ServerState;
let handle: DashboardServerHandle;
let events: ChannelEvent[];

beforeEach(async () => {
  process.env.VOLTRA_ADAPTER = 'mock';
  process.env.VMCP_DB_PATH = ':memory:';
  process.env.VMCP_DASHBOARD_PORT = 'off';
  state = await bootstrapState(loadConfig());
  state.actionTools = captureActionHandlers(state);
  events = [];
  const channels: ChannelPublisher = {
    publish: (event) => events.push(event),
    forSlot: () => channels,
  };
  state.channels = channels;
  handle = await startDashboardServer({ port: 0, state });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await handle.close();
  await state.store.close();
  process.env = { ...savedEnv };
});

async function post(path: string, body: unknown): Promise<number> {
  const origin = `http://127.0.0.1:${String(handle.port)}`;
  const res = await fetch(`${origin}${path}`, {
    method: 'POST',
    headers: {
      origin,
      'content-type': 'application/json',
      [WRITE_TOKEN_HEADER]: handle.writeToken,
    },
    body: JSON.stringify(body),
  });
  await res.text();
  return res.status;
}

const logBodyweight = (actionId: string, bodyweightLbs = 187.3): Promise<number> =>
  post('/api/actions/profile.log_bodyweight', {
    actionId,
    surface: 'phone',
    input: { bodyweightLbs },
  });

async function seedSession(): Promise<void> {
  await state.store.putSession({
    id: 'sess-1',
    startedAt: '2026-09-18T12:00:00.000Z',
    endedAt: '2026-09-18T13:00:00.000Z',
    exerciseId: 'row',
  });
}

describe('a dashboard write tells the coach', () => {
  it('sends one event for a saved action, without the value entered', async () => {
    expect(await logBodyweight('a1')).toBe(200);

    expect(events).toHaveLength(1);
    expect(events[0].meta).toMatchObject({
      event_type: 'ui_action',
      action: 'profile.log_bodyweight',
      surface: 'phone',
    });
    expect(JSON.parse(events[0].content)).toEqual({ summary: 'Bodyweight logged from the phone' });
    expect(JSON.stringify(events)).not.toContain('187');
  });

  it('sends one event for a plan edit, without the name typed', async () => {
    expect(await post('/api/plan/programs', { actionId: 'p1', name: 'Synthetic' })).toBe(201);

    expect(events.map((event) => event.meta.action)).toEqual(['plan.program.create']);
    expect(JSON.stringify(events)).not.toContain('Synthetic');
  });

  it('sends nothing more for a replay', async () => {
    await logBodyweight('a1');
    expect(await logBodyweight('a1')).toBe(200);
    await post('/api/plan/programs', { actionId: 'p1', name: 'Synthetic' });
    await post('/api/plan/programs', { actionId: 'p1', name: 'Synthetic' });

    expect(events).toHaveLength(2);
  });

  it('sends nothing for a refused or failed write', async () => {
    expect(await post('/api/actions/device.unload', { actionId: 'a1', input: {} })).toBe(403);
    expect(await logBodyweight('a2', -1)).toBe(400);
    const missing = { sessionId: 'no-such-session', kind: 'test' };
    expect(await post('/api/actions/session.mark_kind', { actionId: 'a3', input: missing })).toBe(
      400,
    );
    expect(await post('/api/plan/programs', { actionId: 'p1' })).toBe(400);

    expect(events).toEqual([]);
  });

  it('sends nothing for a dry run, and one event for the real write after it', async () => {
    await seedSession();
    const input = { sessionId: 'sess-1', kind: 'test' };
    const path = '/api/actions/session.mark_kind';

    expect(await post(path, { actionId: 'a1', input: { ...input, dryRun: true } })).toBe(200);
    expect(events).toEqual([]);
    expect(await post(path, { actionId: 'a2', input })).toBe(200);
    expect(events).toHaveLength(1);
  });

  it('sends nothing for the same tool called over MCP', async () => {
    const connection = createClientConnection('client-ui-action');
    connection.activate(state);
    const tool = connection.placeholders.get('profile.log_bodyweight');
    const call = tool?.handler as (args: unknown, extra: unknown) => Promise<{ isError?: boolean }>;

    const result = await call({ bodyweightLbs: 187.3 }, {});

    expect(result.isError ?? false).toBe(false);
    expect(events).toEqual([]);
  });

  it('logs a publish failure and still answers the tap', async () => {
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => undefined);
    vi.spyOn(state.channels, 'publish').mockImplementation(() => {
      throw new Error('closed');
    });

    expect(await logBodyweight('a1')).toBe(200);

    expect(warn).toHaveBeenCalledOnce();
  });
});
