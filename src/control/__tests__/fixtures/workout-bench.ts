// A plan, synthetic units and a tapping screen for the workout command tests (VW-1143).

import { randomUUID } from 'node:crypto';
import { vi } from 'vitest';

import { loadConfig } from '../../../config.js';
import { bootstrapState } from '../../../state/bootstrap-state.js';
import type { ServerState } from '../../../state/server-state.js';
import { readFreshness } from '../../freshness.js';
import { CommandRunner, type ControlCommand } from '../../run-command.js';
import { coachTools } from './coach-tools.js';
import { addUnit } from './release-units.js';

const BOOT = 'boot-1';

export type Bench = Awaited<ReturnType<typeof setUpBench>>;

/**
 * Two planned workouts, `day-a` first. Its first lift is a free-weight one. On a `dbPath` that
 * has the plan already, this is the server after a restart.
 */
export async function setUpBench(dbPath = ':memory:') {
  const config = loadConfig({ VOLTRA_ADAPTER: 'mock', VMCP_DB_PATH: dbPath });
  const state = await bootstrapState(config);
  /** The same tools with no loan, as the coach runs them. */
  const deps = { state, handlers: coachTools(state) };
  if ((await state.store.getTrainingProgram('prog')) === undefined) await seedPlan(state);
  /** Every write that reached a synthetic unit. */
  const writes: string[] = [];
  /** An id is never run twice, so a server on a used store needs ids of its own. */
  const boot = dbPath === ':memory:' ? 'tap' : randomUUID();
  let taps = 0;
  return {
    state,
    deps,
    writes,
    connect: (...slotIds: string[]) => slotIds.forEach((id) => connect(state, id, writes)),
    /** One new tap from a screen that has just refreshed. */
    tap: async (command: ControlCommand, input: object = {}) => {
      const freshness = readFreshness(state.slots.values(), BOOT, Date.now());
      const body = { actionId: `${boot}-${String((taps += 1))}`, freshness, ...input };
      const runner = new CommandRunner(state, BOOT, 'load', [command]);
      const submission = await runner.submit(command, body, { surface: 'wall' });
      return submission.kind === 'report' ? submission.report : submission;
    },
    live: (slotId: string) => state.slots.get(slotId)!.live,
    /** Close a set on the unit. Like a real one it is on its way to the store, not in it. */
    closeSet: (slotId: string) => {
      const { live } = state.slots.get(slotId)!;
      const startedAt = new Date().toISOString();
      live.startSet({ setId: 'set-1', startedAt, reps: [], status: 'active' } as never);
      live.endSet();
    },
    linked: () => state.store.getAssignmentsForTemplate('day-a'),
    openRows: () => state.store.listOpenSessions(),
  };
}

async function seedPlan(state: ServerState): Promise<void> {
  const { store } = state;
  const createdAt = '2026-01-01T00:00:00Z';
  await store.putTrainingProgram({ id: 'prog', name: 'Plan', createdAt });
  const block = { id: 'block', programId: 'prog', orderIndex: 0, name: 'Block', weeksCount: 1 };
  await store.putTrainingBlock(block);
  await store.putTrainingWeek({ id: 'week', blockId: 'block', orderIndex: 0, isDeload: false });
  for (const [orderIndex, id] of ['day-a', 'day-b'].entries()) {
    await store.putWorkoutTemplate({ id, weekId: 'week', name: id, orderIndex });
  }
  await planLift(state, 'day-a', 'barbell-row', 0);
  await planLift(state, 'day-a', 'cable-chest-press', 1);
}

export const planLift = (
  state: ServerState,
  workoutTemplateId: string,
  exerciseId: string,
  orderIndex: number,
) =>
  state.store.putPlannedExercise({
    id: `${workoutTemplateId}-${orderIndex}`,
    workoutTemplateId,
    exerciseId,
    orderIndex,
    targetSets: 3,
  });

function connect(state: ServerState, slotId: string, writes: string[]): void {
  addUnit(state, slotId, writes, { motorState: 'unloaded' });
  const spies = ['startRecording', 'startGuidedLoad', 'setWeight', 'setMode'].map((name) => [
    name,
    () => Promise.resolve(void writes.push(`${name}:${slotId}`)),
  ]);
  Object.assign(state.slots.get(slotId)!.client, Object.fromEntries(spies));
}

export const units = (left: boolean, right: boolean) => [
  { slot: 'left', sessionOpen: left },
  { slot: 'right', sessionOpen: right },
];

/** Fail `count` store calls of this name in a row, starting with the `nth` from now. */
export function failStore(
  { store }: ServerState,
  method:
    | 'putSession'
    | 'putProgramAssignmentIfAbsent'
    | 'removeUnusedAssignments'
    | 'getAssignmentsForSession',
  nth: number,
  count = 1,
): void {
  const real = store[method].bind(store) as (...args: unknown[]) => Promise<unknown>;
  let calls = 0;
  const fake = (...args: unknown[]) => {
    calls += 1;
    const fails = calls >= nth && calls < nth + count;
    return fails ? Promise.reject(new Error('synthetic failure')) : real(...args);
  };
  vi.spyOn(store, method).mockImplementation(fake as never);
}
