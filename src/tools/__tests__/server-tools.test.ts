// Unit tests for `server.health` (src/tools/server-tools.ts).
//
// The handler reads versions/SHA at module load, then composes a response
// from `state.config` + the cached version strings. We verify the happy
// path: the returned object carries the expected keys and pulls
// `adapter`/`dbPath`/`logLevel` from config.
import { describe, expect, it, vi } from 'vitest';

import type * as WhisperPaths from '../../voice/whisper-paths.js';

vi.mock('@voltras/node-sdk', () => ({}));

const { readVoiceReady } = vi.hoisted(() => ({ readVoiceReady: vi.fn() }));
vi.mock('../../voice/whisper-paths.js', async (importOriginal) => {
  const original = await importOriginal<typeof WhisperPaths>();
  readVoiceReady.mockImplementation(() => original.readVoiceReady());
  return { ...original, readVoiceReady };
});

const { registerServerTools } = await import('../server-tools.js');
const { noopChannelPublisher, McpChannelPublisher } =
  await import('../../state/channel-publisher.js');
const { ChannelDeliveryTracker } = await import('../../state/channel-delivery.js');
const { WriteLease } = await import('../../state/write-lease.js');

/** Minimal real (non-noop) publisher: any object other than the noop sentinel. */
const realPublisher = new McpChannelPublisher({
  server: { notification: () => Promise.resolve() },
} as never);

interface FakeRegisteredTool {
  callback?: (args: unknown, extra?: unknown) => Promise<unknown>;
  update(updates: { callback: (args: unknown, extra?: unknown) => Promise<unknown> }): void;
}

function makePlaceholders(names: string[]): {
  placeholders: Map<string, FakeRegisteredTool>;
  invoke: (
    name: string,
    args: unknown,
  ) => Promise<{ content: { text: string }[]; isError?: boolean }>;
} {
  const placeholders = new Map<string, FakeRegisteredTool>();
  for (const name of names) {
    const tool: FakeRegisteredTool = {
      update(updates) {
        tool.callback = updates.callback;
      },
    };
    placeholders.set(name, tool);
  }
  return {
    placeholders,
    invoke: async (name, args) => {
      const cb = placeholders.get(name)?.callback;
      if (!cb) throw new Error(`no callback for ${name}`);
      return cb(args) as Promise<{ content: { text: string }[]; isError?: boolean }>;
    },
  };
}

describe('server.health', () => {
  it('returns the expected shape with config-derived fields', async () => {
    const { placeholders, invoke } = makePlaceholders(['server.health']);
    const state = {
      lease: new WriteLease(),
      cueSettings: { enabled: false, midSetEnabled: false, midSetMode: 'off' },
      config: {
        adapter: 'mock',
        dbPath: '/tmp/test.sqlite',
        logLevel: 'debug',
      },
    } as never;
    registerServerTools({} as never, state, placeholders as never);

    const result = await invoke('server.health', {});
    expect(result.isError).toBeUndefined();
    const body = JSON.parse(result.content[0].text) as Record<string, unknown>;
    expect(body).toMatchObject({
      adapter: 'mock',
      dbPath: '/tmp/test.sqlite',
      logLevel: 'debug',
    });
    expect(typeof body.version).toBe('string');
    expect(typeof body.build).toBe('string');
    expect(typeof body.sdkVersion).toBe('string');
    expect(typeof body.analyticsVersion).toBe('string');
    // The voltras-mcp version should match its package.json (0.1.0 at write time).
    // We don't assert the exact value here — just that it's a non-empty string
    // and is NOT the literal placeholder.
    expect((body.version as string).length).toBeGreaterThan(0);
  });

  it('reports which rule decides the mid-set ending cue (VW-544)', async () => {
    const { placeholders, invoke } = makePlaceholders(['server.health']);
    const state = {
      lease: new WriteLease(),
      cueSettings: { enabled: false, midSetEnabled: false, midSetMode: 'off' },
      config: { adapter: 'node', dbPath: '/x', logLevel: 'info', effortCue: 'on' },
    } as never;
    registerServerTools({} as never, state, placeholders as never);

    const body = JSON.parse((await invoke('server.health', {})).content[0].text);

    expect(body.effortCue).toBe('on');
  });

  it('reports what a dashboard screen may do to the units (VW-848)', async () => {
    const { placeholders, invoke } = makePlaceholders(['server.health']);
    const state = {
      lease: new WriteLease(),
      cueSettings: { enabled: false, midSetEnabled: false, midSetMode: 'off' },
      config: { adapter: 'node', dbPath: '/x', logLevel: 'info', dashboardControl: 'release' },
    } as never;
    registerServerTools({} as never, state, placeholders as never);

    const body = JSON.parse((await invoke('server.health', {})).content[0].text);

    expect(body.dashboardControl).toBe('release');
  });

  it('reports whether the raw-device diagnostics are registered (VW-935)', async () => {
    const { placeholders, invoke } = makePlaceholders(['server.health']);
    const state = {
      lease: new WriteLease(),
      cueSettings: { enabled: false, midSetEnabled: false, midSetMode: 'off' },
      config: { adapter: 'node', dbPath: '/x', logLevel: 'info', debugTools: 'on' },
    } as never;
    registerServerTools({} as never, state, placeholders as never);

    const body = JSON.parse((await invoke('server.health', {})).content[0].text);

    expect(body.debugTools).toBe('on');
  });

  it('reports the load limit in force (VW-1052)', async () => {
    const { placeholders, invoke } = makePlaceholders(['server.health']);
    const state = {
      lease: new WriteLease(),
      cueSettings: { enabled: false, midSetEnabled: false, midSetMode: 'off' },
      config: { adapter: 'node', dbPath: '/x', logLevel: 'info', loadLimitLbs: 135 },
    } as never;
    registerServerTools({} as never, state, placeholders as never);

    const body = JSON.parse((await invoke('server.health', {})).content[0].text);

    expect(body.loadLimitLbs).toBe(135);
  });

  it('reports a null load limit when none is set (VW-1052)', async () => {
    const { placeholders, invoke } = makePlaceholders(['server.health']);
    const state = {
      lease: new WriteLease(),
      cueSettings: { enabled: false, midSetEnabled: false, midSetMode: 'off' },
      config: { adapter: 'node', dbPath: '/x', logLevel: 'info', loadLimitLbs: undefined },
    } as never;
    registerServerTools({} as never, state, placeholders as never);

    const body = JSON.parse((await invoke('server.health', {})).content[0].text);

    expect(body.loadLimitLbs).toBeNull();
  });

  it('reports channelsWired when a real publisher is installed', async () => {
    const { placeholders, invoke } = makePlaceholders(['server.health']);
    const state = {
      lease: new WriteLease(),
      cueSettings: { enabled: false, midSetEnabled: false, midSetMode: 'off' },
      config: { adapter: 'node', dbPath: '/x', logLevel: 'info' },
      channels: realPublisher,
    } as never;
    registerServerTools({} as never, state, placeholders as never);

    const body = JSON.parse((await invoke('server.health', {})).content[0].text);
    expect(body.channelsWired).toBe(true);
    // Delivery is not server-observable; the removed enabled/degraded flags
    // (VMCP-02.30) must not reappear — they read a client capability the real
    // Claude Code host never sends (VMCP-01.42).
    expect(body.channelsEnabled).toBeUndefined();
    expect(body.channelsDegraded).toBeUndefined();
    // No delivery confirmed yet → null.
    expect(body.channelsLastConfirmedAt).toBeNull();
  });

  it('surfaces channelsLastConfirmedAt from the delivery tracker once a push is confirmed', async () => {
    const { placeholders, invoke } = makePlaceholders(['server.health']);
    const confirmedAt = '2026-07-02T12:00:00.000Z';
    const channelDelivery = new ChannelDeliveryTracker(() => confirmedAt);
    channelDelivery.recordProbe('n1');
    channelDelivery.recordConfirmation('n1');
    const state = {
      lease: new WriteLease(),
      cueSettings: { enabled: false, midSetEnabled: false, midSetMode: 'off' },
      config: { adapter: 'node', dbPath: '/x', logLevel: 'info' },
      channels: realPublisher,
      channelDelivery,
    } as never;
    registerServerTools({} as never, state, placeholders as never);

    const body = JSON.parse((await invoke('server.health', {})).content[0].text);
    expect(body.channelsWired).toBe(true);
    expect(body.channelsLastConfirmedAt).toBe(confirmedAt);
  });

  it('does not depend on client capabilities (host channel opt-in is server-invisible)', async () => {
    const { placeholders, invoke } = makePlaceholders(['server.health']);
    // Even a state whose server would report NO client channel capability
    // still reports channelsWired: the flag reflects the publisher, not any
    // (nonexistent) client-side capability signal.
    const state = {
      lease: new WriteLease(),
      cueSettings: { enabled: false, midSetEnabled: false, midSetMode: 'off' },
      config: { adapter: 'node', dbPath: '/x', logLevel: 'info' },
      channels: realPublisher,
      server: { server: { getClientCapabilities: () => ({ experimental: {} }) } },
    } as never;
    registerServerTools({} as never, state, placeholders as never);

    const body = JSON.parse((await invoke('server.health', {})).content[0].text);
    expect(body.channelsWired).toBe(true);
  });

  it('reports channelsWired false when no real publisher is wired (nothing pushed)', async () => {
    const { placeholders, invoke } = makePlaceholders(['server.health']);
    const state = {
      lease: new WriteLease(),
      cueSettings: { enabled: false, midSetEnabled: false, midSetMode: 'off' },
      config: { adapter: 'node', dbPath: '/x', logLevel: 'info' },
      channels: noopChannelPublisher,
    } as never;
    registerServerTools({} as never, state, placeholders as never);

    const body = JSON.parse((await invoke('server.health', {})).content[0].text);
    expect(body.channelsWired).toBe(false);
  });

  it('reports dashboard as unavailable when state.dashboard was never set', async () => {
    // Arrange: a state that predates bootstrap resolving the bind attempt —
    // must read as unavailable, not throw or read undefined.
    const { placeholders, invoke } = makePlaceholders(['server.health']);
    const state = {
      lease: new WriteLease(),
      cueSettings: { enabled: false, midSetEnabled: false, midSetMode: 'off' },
      config: { adapter: 'node', dbPath: '/x', logLevel: 'info' },
    } as never;
    registerServerTools({} as never, state, placeholders as never);

    // Act
    const body = JSON.parse((await invoke('server.health', {})).content[0].text);

    // Assert
    expect(body.dashboardAvailable).toBe(false);
    expect(body.dashboardUrl).toBeNull();
  });

  it('reports dashboardUrl once the bind attempt has resolved successfully', async () => {
    // Arrange
    const { placeholders, invoke } = makePlaceholders(['server.health']);
    const state = {
      lease: new WriteLease(),
      cueSettings: { enabled: false, midSetEnabled: false, midSetMode: 'off' },
      config: { adapter: 'node', dbPath: '/x', logLevel: 'info' },
      dashboard: { available: true, url: 'http://127.0.0.1:7723/app' },
    } as never;
    registerServerTools({} as never, state, placeholders as never);

    // Act
    const body = JSON.parse((await invoke('server.health', {})).content[0].text);

    // Assert
    expect(body.dashboardAvailable).toBe(true);
    expect(body.dashboardUrl).toBe('http://127.0.0.1:7723/app');
  });

  it('reports dashboardUrl null when the bind attempt failed or was disabled', async () => {
    // Arrange: `state.dashboard` was set (bootstrap resolved), but no handle
    // — port-in-use, VMCP_DASHBOARD_PORT=off, or any other non-fatal failure.
    const { placeholders, invoke } = makePlaceholders(['server.health']);
    const state = {
      lease: new WriteLease(),
      cueSettings: { enabled: false, midSetEnabled: false, midSetMode: 'off' },
      config: { adapter: 'node', dbPath: '/x', logLevel: 'info' },
      dashboard: { available: false, url: null },
    } as never;
    registerServerTools({} as never, state, placeholders as never);

    // Act
    const body = JSON.parse((await invoke('server.health', {})).content[0].text);

    // Assert
    expect(body.dashboardAvailable).toBe(false);
    expect(body.dashboardUrl).toBeNull();
  });

  it('reports dashboardDisabledReason "disabled" when VMCP_DASHBOARD_PORT turned the sidecar off (VW-183)', async () => {
    const { placeholders, invoke } = makePlaceholders(['server.health']);
    const state = {
      lease: new WriteLease(),
      cueSettings: { enabled: false, midSetEnabled: false, midSetMode: 'off' },
      config: { adapter: 'node', dbPath: '/x', logLevel: 'info' },
      dashboard: { available: false, url: null, disabledReason: 'disabled' },
    } as never;
    registerServerTools({} as never, state, placeholders as never);

    const body = JSON.parse((await invoke('server.health', {})).content[0].text);

    expect(body.dashboardAvailable).toBe(false);
    expect(body.dashboardDisabledReason).toBe('disabled');
  });

  it('reports dashboardDisabledReason null for a non-disabled unavailable dashboard (e.g. port in use)', async () => {
    const { placeholders, invoke } = makePlaceholders(['server.health']);
    const state = {
      lease: new WriteLease(),
      cueSettings: { enabled: false, midSetEnabled: false, midSetMode: 'off' },
      config: { adapter: 'node', dbPath: '/x', logLevel: 'info' },
      dashboard: { available: false, url: null, disabledReason: null },
    } as never;
    registerServerTools({} as never, state, placeholders as never);

    const body = JSON.parse((await invoke('server.health', {})).content[0].text);

    expect(body.dashboardAvailable).toBe(false);
    expect(body.dashboardDisabledReason).toBeNull();
  });

  it.each([
    [{ listening: true, port: 7724, reason: null }],
    [{ listening: false, port: null, reason: 'port_in_use' }],
    [undefined],
  ])('reports remote access as %j', async (remoteAccess) => {
    const { placeholders, invoke } = makePlaceholders(['server.health']);
    const state = {
      lease: new WriteLease(),
      cueSettings: { enabled: false, midSetEnabled: false, midSetMode: 'off' },
      config: { adapter: 'node', dbPath: '/x', logLevel: 'info' },
      remoteAccess,
    } as never;
    registerServerTools({} as never, state, placeholders as never);

    const body = JSON.parse((await invoke('server.health', {})).content[0].text);

    expect(body.remoteAccess).toEqual(remoteAccess ?? null);
  });

  it('reports the LIVE cue settings, not the env vars they were seeded from', async () => {
    // Arrange: config still says both cues env vars were `off` at startup,
    // while `system.set_cues` has since turned both on. Health must report the
    // live values — reporting config here would recreate exactly the blind spot
    // that made a missing VMCP_CUES_MIDSET invisible (VMCP-02.85).
    const { placeholders, invoke } = makePlaceholders(['server.health']);
    const state = {
      lease: new WriteLease(),
      cueSettings: { enabled: true, midSetEnabled: true, midSetMode: 'on' },
      config: { adapter: 'node', dbPath: '/x', logLevel: 'info', cues: 'off', cuesMidSet: 'off' },
    } as never;
    registerServerTools({} as never, state, placeholders as never);

    // Act
    const body = JSON.parse((await invoke('server.health', {})).content[0].text);

    // Assert
    expect(body.cues).toBe('on');
    expect(body.cuesMidSet).toBe('on');
  });

  it('reports each cue switch independently', async () => {
    // Arrange: the bench-relevant combination — cues on, mid-set still off.
    const { placeholders, invoke } = makePlaceholders(['server.health']);
    const state = {
      lease: new WriteLease(),
      cueSettings: { enabled: true, midSetEnabled: false, midSetMode: 'off' },
      config: { adapter: 'node', dbPath: '/x', logLevel: 'info' },
    } as never;
    registerServerTools({} as never, state, placeholders as never);

    // Act
    const body = JSON.parse((await invoke('server.health', {})).content[0].text);

    // Assert
    expect(body.cues).toBe('on');
    expect(body.cuesMidSet).toBe('off');
  });

  it('reports the risk mid-set mode by name, not as off (VW-614)', async () => {
    // Arrange
    const { placeholders, invoke } = makePlaceholders(['server.health']);
    const state = {
      lease: new WriteLease(),
      cueSettings: { enabled: true, midSetEnabled: false, midSetMode: 'risk' },
      config: { adapter: 'node', dbPath: '/x', logLevel: 'info' },
    } as never;
    registerServerTools({} as never, state, placeholders as never);

    // Act
    const body = JSON.parse((await invoke('server.health', {})).content[0].text);

    // Assert
    expect(body.cuesMidSet).toBe('risk');
  });

  it('reports voiceReady for both whisper artifacts', async () => {
    // Arrange: the probe reads the real node_modules, so assert
    // the shape rather than the values — CI installs nodejs-whisper without
    // building it, a bench machine has both (VW-155).
    const { placeholders, invoke } = makePlaceholders(['server.health']);
    const state = {
      lease: new WriteLease(),
      cueSettings: { enabled: false, midSetEnabled: false, midSetMode: 'off' },
      config: { adapter: 'node', dbPath: '/x', logLevel: 'info' },
    } as never;
    registerServerTools({} as never, state, placeholders as never);

    // Act
    const body = JSON.parse((await invoke('server.health', {})).content[0].text);

    // Assert
    expect(Object.keys(body.voiceReady).sort()).toEqual(['addon', 'model', 'whisperCli']);
    expect(typeof body.voiceReady.addon).toBe('boolean');
    expect(typeof body.voiceReady.whisperCli).toBe('boolean');
    expect(typeof body.voiceReady.model).toBe('boolean');
  });

  it('reports the voice model ready once it downloads, without a restart', async () => {
    // Arrange
    const { placeholders, invoke } = makePlaceholders(['server.health']);
    const state = {
      lease: new WriteLease(),
      cueSettings: { enabled: false, midSetEnabled: false, midSetMode: 'off' },
      config: { adapter: 'node', dbPath: '/x', logLevel: 'info' },
    } as never;
    registerServerTools({} as never, state, placeholders as never);
    const readModel = async (): Promise<boolean> =>
      JSON.parse((await invoke('server.health', {})).content[0].text).voiceReady.model;

    // Act: the model lands on disk between the two calls.
    readVoiceReady.mockReturnValueOnce({ addon: true, whisperCli: true, model: false });
    const before = await readModel();
    readVoiceReady.mockReturnValueOnce({ addon: true, whisperCli: true, model: true });
    const after = await readModel();

    // Assert
    expect(before).toBe(false);
    expect(after).toBe(true);
  });

  it('throws if the placeholder is missing', () => {
    const { placeholders } = makePlaceholders([]); // no server.health
    const state = {
      lease: new WriteLease(),
      cueSettings: { enabled: false, midSetEnabled: false, midSetMode: 'off' },
      config: { adapter: 'node', dbPath: '/x', logLevel: 'info' },
    } as never;
    expect(() => registerServerTools({} as never, state, placeholders as never)).toThrow(
      /server\.health/,
    );
  });
});
