// A state built from parts, as an app builds it (VW-1301), on a practice unit: nothing from
// `bootstrap-state.ts` or `server.ts`. And the one part the server adds of its own, the outbox.

import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { setCatalog } from '@voltras/workout-analytics';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { captureTools } from '../../actions/capture-handlers.js';
import { reportingMockManager } from '../../adapter/reporting-mock.js';
import { loadConfig } from '../../config.js';
import { readFreshness } from '../../control/freshness.js';
import { installDashboardControl } from '../../control/install.js';
import { openTestStore } from '../../store/__tests__/open-test-store.js';
import type { SessionStore } from '../../store/types.js';
import { registerSessionTools } from '../../tools/session-tools.js';
import { runAfterSessionEnd } from '../after-session-end.js';
import { bootstrapState } from '../bootstrap-state.js';
import { buildState, type StateParts } from '../build-state.js';
import { wireEventBridge } from '../event-bridge.js';
import { EventHub } from '../event-hub.js';
import type { ServerState } from '../server-state.js';
import { SlotBindingsStore } from '../slot-bindings.js';

const UNIT = 'mock-voltra-001';

let dir: string;
let store: SessionStore;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'vmcp-build-state-'));
  store = openTestStore();
});

afterEach(async () => {
  await store.close();
  rmSync(dir, { recursive: true, force: true });
});

/** What an app passes in. */
function parts(): StateParts {
  const env = { HOME: dir, VOLTRA_ADAPTER: 'mock', VMCP_DASHBOARD_CONTROL: 'load' };
  const config = loadConfig(env);
  const slotBindings = SlotBindingsStore.open(config.slotBindingsPath);
  return { config, manager: reportingMockManager(), store, slotBindings };
}

function wire(state: ServerState): void {
  const events = new EventHub(state.clients);
  state.channels = events;
  state.server = events;
  state.control = installDashboardControl(state);
  wireEventBridge(state);
}

async function tapConnect(state: ServerState) {
  const { commands, bootId } = state.control!;
  const freshness = readFreshness(state.slots.values(), bootId, Date.now());
  const command = commands.commandAt('/api/control/connect')!;
  return commands.submit(command, { actionId: 'tap-1', freshness }, { surface: 'wall' });
}

it('uses the very parts it was given, and claims no units', async () => {
  const given = parts();

  const state = await buildState(given);

  expect(state.unitOwner).toBeUndefined();
  expect(state.store).toBe(given.store);
  expect(state.manager).toBe(given.manager);
  expect(state.slotBindings).toBe(given.slotBindings);
  expect(state.config).toBe(given.config);
  expect(existsSync(join(dir, '.voltras'))).toBe(false);
});

it('loads the exercise list into the analytics library, which plans and goals look lifts up in', async () => {
  setCatalog([]);

  const { exercises } = await buildState(parts());

  expect(exercises.getById('cable-chest-press')).toBeDefined();
});

it('connects a saved unit from a tap, and ends a workout with its own last steps', async () => {
  const given = parts();
  given.slotBindings.bind(UNIT, 'left');
  const ended: unknown[] = [];
  const state = await buildState({
    ...given,
    afterSessionEnd: [
      () => Promise.reject(new Error('synthetic failure')),
      async (on, id) => void ended.push([id, (await on.store.getSession(id))?.closedBy]),
    ],
  });
  wire(state);

  expect(await tapConnect(state)).toMatchObject({ kind: 'report', report: { outcome: 'ok' } });
  expect(state.slots.get('left')!.client.connectedDeviceId).toBe(UNIT);

  const tools = captureTools(state, [registerSessionTools]);
  await tools.get('session.start')!.handler({ exerciseName: 'Cable Row', slot: 'left' });
  const { sessionId } = state.slots.get('left')!.live.session!;
  const answer = await tools.get('session.end')!.handler({ slot: 'left' });

  expect(answer.isError).toBeFalsy();
  expect(ended).toEqual([[sessionId, 'manual']]);
}, 20_000);

it('has the coach-results outbox among the last steps on this server', async () => {
  const outbox = join(dir, 'outbox');
  const state = await bootstrapState(
    loadConfig({
      HOME: dir,
      VOLTRA_ADAPTER: 'mock',
      VMCP_DB_PATH: ':memory:',
      VMCP_TRUECOACH_OUTBOX: 'on',
      VMCP_TRUECOACH_OUTBOX_DIR: outbox,
    }),
  );
  const at = '2026-09-20T18:00:00.000Z';
  await state.store.putSession({ id: 's-1', startedAt: at, endedAt: at });
  await state.store.putSet({
    id: 'set-1',
    sessionId: 's-1',
    exerciseId: 'cable-chest-press',
    startedAt: at,
    endedAt: at,
    partial: false,
    weightLbs: 40,
    firmwareRepCount: 8,
    reps: [],
  });

  await runAfterSessionEnd(state, 's-1');

  expect(existsSync(join(outbox, 'pending', 's-1.json'))).toBe(true);
  await state.store.close();
});
