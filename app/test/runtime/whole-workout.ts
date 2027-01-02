// A whole workout with no screen, on two practice units and the app's own database.

import { deleteDatabaseAsync } from 'expo-sqlite';

import { readFreshness } from '../../../src/control/freshness';
import { buildSessionSummary } from '../../../src/dashboard/read-models/session-summary';
import { readSlotLoadState } from '../../../src/state/load-state';
import type { ServerState } from '../../../src/state/server-state';
import { defaultStallReleaseDeps } from '../../../src/state/stall-release';
import { LOCAL_USER_ID } from '../../../src/store/types';
import { delay } from '../../host/timers';
import type { AppSignal, KeptSet } from '../../runtime/leaving';
import { startRuntime, stopRuntime, type Runtime, type RuntimeSync } from '../../runtime/runtime';
import { openAppDriver } from '../../store/expo-driver';
import type { Kit } from '../kit';
import type { PracticePair } from '../../runtime/practice-units';
import type { Side } from '../../runtime/units';

const SIDES = ['left', 'right'] as const;
const unitId = (side: Side): string => `practice-${side}`;
const QUICK = { pull: 0.4, lower: 0.4, rest: 0.1 };

const DATABASE = 'made-up-workout.sqlite';
const PRESS = 'cable-chest-press';
const FLY = 'cable-chest-fly';
/** One rep apart, so a set filed under the wrong unit shows. */
const REPS: Record<Side, number> = { left: 3, right: 4 };
const PLAN = [
  { exerciseId: PRESS, targetSets: 1, perUnitLbs: 40 },
  { exerciseId: FLY, targetSets: 2, perUnitLbs: 25 },
];
const WAIT_MS = 10_000;

/** The app in front of the lifter, or not. Listeners are told in the order they came. */
const phone = {
  isFront: true,
  listeners: new Set<(isInFront: boolean) => void>(),
  show(isFront: boolean): void {
    this.isFront = isFront;
    for (const listener of [...this.listeners]) listener(isFront);
  },
};
const app: AppSignal = {
  isInFront: () => phone.isFront,
  onChange(listener) {
    phone.listeners.add(listener);
    return () => phone.listeners.delete(listener);
  },
};

/** The units of the app that was started last. */
let practice: PracticePair;
let units: Runtime['units'];

const spoken: string[] = [];
const PARTS = {
  databaseName: DATABASE,
  speak: (text: string) => Promise.resolve(spoken.push(text)),
  app,
};

async function seedPlan({ store }: ServerState): Promise<void> {
  const createdAt = new Date().toISOString();
  await store.putTrainingProgram({ id: 'prog', name: 'Plan', createdAt });
  const block = { id: 'block', programId: 'prog', orderIndex: 0, name: 'Block', weeksCount: 1 };
  await store.putTrainingBlock(block);
  await store.putTrainingWeek({ id: 'week', blockId: 'block', orderIndex: 0, isDeload: false });
  await store.putWorkoutTemplate({ id: 'day', weekId: 'week', name: 'Day', orderIndex: 0 });
  for (const [orderIndex, { exerciseId, targetSets, perUnitLbs }] of PLAN.entries()) {
    await store.putPlannedExercise({
      id: `row-${orderIndex}`,
      workoutTemplateId: 'day',
      exerciseId,
      orderIndex,
      targetSets,
      targetWeightLbs: perUnitLbs,
      targetWeightScale: 'each_unit',
    });
    await store.putExerciseSetup({
      id: `setup-${orderIndex}`,
      userId: LOCAL_USER_ID,
      exerciseId,
      label: 'setup 1',
      detectedAt: createdAt,
      confirmedAt: createdAt,
      card: { anchor: 'low', units: 2, coupling: 'independent' },
    });
  }
}

async function startApp(sync?: RuntimeSync): Promise<Runtime> {
  const runtime = await startRuntime(sync === undefined ? PARTS : { ...PARTS, sync });
  if (runtime === null) throw new Error('the runtime was stopped while it started');
  practice = runtime.practice!;
  units = runtime.units;
  for (const unit of practice.units) unit.pace = QUICK;
  return runtime;
}

const start = async (): Promise<ServerState> => (await startApp()).state;

let taps = 0;

/** One tap, from a screen that has just refreshed. Throws unless it was done. */
async function tap(state: ServerState, name: string, input: object = {}): Promise<unknown> {
  const { commands, bootId } = state.control!;
  const freshness = readFreshness(state.slots.values(), bootId, Date.now());
  const body = { actionId: `${bootId}-${(taps += 1)}`, freshness, ...input };
  const command = commands.commandAt(`/api/control/${name}`)!;
  const sent = await commands.submit(command, body, { surface: 'wall' });
  if (sent.kind === 'report' && sent.report.outcome === 'ok') return sent.report.result;
  throw new Error(`${name}: ${JSON.stringify(sent)}`);
}

/** Why a tap was not done, or null when it was. */
const refusal = (state: ServerState, name: string, input: object): Promise<string | null> =>
  tap(state, name, input).then(
    () => null,
    (error: Error) => /"error":"(\w+)"/.exec(error.message)?.[1] ?? error.message,
  );

const isKept = ({ slotId, status }: KeptSet, side: Side): boolean =>
  slotId === side && status === 'saved';

async function until(what: string, check: () => boolean): Promise<void> {
  const end = Date.now() + WAIT_MS;
  while (!check()) {
    if (Date.now() > end) throw new Error(`waited too long until ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const liveOf = (state: ServerState, side: Side) => state.slots.get(side)!.live;

/** Says which unit is which, one at a time, as a lifter does the first time. */
async function connectBoth(state: ServerState): Promise<void> {
  for (const side of SIDES) {
    await units.connect(side);
    if (state.slots.get(side)?.client.connectedDeviceId !== unitId(side)) {
      throw new Error(`${side}: ${JSON.stringify(units.current().answer)}`);
    }
  }
}

async function applyOffer(state: ServerState): Promise<void> {
  const offer = await state.control!.offeredLoad();
  if (offer?.kind !== 'offer') throw new Error(`no load was offered: ${JSON.stringify(offer)}`);
  await tap(state, 'apply-offered-load', { offerId: offer.id, shownLbs: offer.perUnitLbs });
}

/** Lifts on both units. Their own reps open the sets, which stay open. */
async function liftBoth(state: ServerState): Promise<void> {
  if (SIDES.some((side) => liveOf(state, side).set)) throw new Error('a set was open already');
  await Promise.all(SIDES.map((side) => practice[side].lift(REPS[side])));
}

/**
 * What the lifter does on the unit itself: the app has no command that switches a load on. The
 * record made when the unit reports it is dropped, to see what the runtime records by itself.
 */
async function loadUnrecorded(state: ServerState, side: Side): Promise<void> {
  const slot = state.slots.get(side)!;
  practice[side].load();
  await until(`the ${side} unit is loaded`, () => readSlotLoadState(slot) === 'loaded');
  state.loadMemory!.records.delete(unitId(side));
  await state.store.removeLoadRecord(unitId(side));
}

/** Whole sets, each loaded and ended on the unit itself. */
async function trainBoth(state: ServerState): Promise<void> {
  const done = SIDES.map((side) => liveOf(state, side).snapshotCompletedSets().length);
  await Promise.all(SIDES.map((side) => practice[side].doSet(REPS[side])));
  await until('both sets closed', () =>
    SIDES.every((side, i) => liveOf(state, side).snapshotCompletedSets().length > done[i]!),
  );
}

const sessionIds = (state: ServerState): string[] =>
  SIDES.map((side) => liveOf(state, side).session!.sessionId);

/** Each stored set as the history has it, with the unit that recorded it. */
async function storedSets({ store }: ServerState, ids: readonly string[]) {
  const sets = await Promise.all(ids.map((id) => store.getSetsForSession(id)));
  return sets.map((own) =>
    own.map((set) => ({
      unit: set.deviceId,
      side: set.side,
      lift: set.exerciseId,
      lbs: set.weightLbs,
      counted: set.reps.length,
    })),
  );
}

/** Why each stored set is incomplete. Undefined for a whole one. */
async function reasons({ store }: ServerState, ids: readonly string[]) {
  const sets = await Promise.all(ids.map((id) => store.getSetsForSession(id)));
  return sets.map((own) => own.map(({ partialReason }) => partialReason));
}

const expectedSet = (side: Side, { exerciseId, perUnitLbs }: (typeof PLAN)[number]) => ({
  unit: unitId(side),
  side,
  lift: exerciseId,
  lbs: perUnitLbs,
  counted: REPS[side],
});

/** Connect, start, load, and one set of the press. */
async function trainFirstLift(state: ServerState): Promise<void> {
  await connectBoth(state);
  await tap(state, 'start-workout', { workoutId: (await state.control!.workoutOffer())!.id });
  await applyOffer(state);
  await trainBoth(state);
}

export function wholeWorkout({ describe, it, expect }: Kit): void {
  /** A new database, and units nobody has named. */
  async function inNewApp(
    body: (state: ServerState, runtime: Runtime) => Promise<void>,
    sync?: RuntimeSync,
  ): Promise<void> {
    const runtime = await startApp(sync);
    const { state } = runtime;
    for (const { deviceId } of state.slotBindings.list()) state.slotBindings.remove(deviceId);
    await seedPlan(state);
    try {
      await body(state, runtime);
    } finally {
      phone.isFront = true;
      await stopRuntime();
      await deleteDatabaseAsync(DATABASE);
    }
  }

  describe('a whole workout with no screen', () => {
    it('goes from connect to summary, each unit with its own sets', () =>
      inNewApp(async (state) => {
        await trainFirstLift(state);
        const ids = sessionIds(state);

        const { control } = state;
        const next = await control!.nextExercise();
        expect(next).toMatchObject({ id: FLY });
        expect(await control!.restNext(next)).toMatchObject({
          exerciseId: FLY,
          setNumber: 1,
          move: 'next_exercise',
        });
        await tap(state, 'next-exercise', { exerciseId: FLY });
        await applyOffer(state);
        await trainBoth(state);
        expect(await control!.restNext(await control!.nextExercise())).toMatchObject({
          exerciseId: FLY,
          setNumber: 2,
          move: 'stay',
        });
        await tap(state, 'end-workout');

        expect(await storedSets(state, ids)).toEqual(
          SIDES.map((side) => PLAN.map((row) => expectedSet(side, row))),
        );
        expect(await state.store.listOpenSessions()).toEqual([]);
        const nameOf = (id: string) => state.exercises.getById(id)?.name;
        const deps = { store: state.store, nameOf, units: state };
        const summary = await buildSessionSummary(deps, ids[0]!);
        expect(summary!.exercises.map((one) => [one.exerciseId, one.sets.length])).toEqual([
          [PRESS, 1],
          [FLY, 1],
        ]);
      }));

    it('has the history, the open workout and the sides after a restart in a set', () =>
      inNewApp(async (state) => {
        await trainFirstLift(state);
        const ids = sessionIds(state);
        await tap(state, 'next-exercise', { exerciseId: FLY });
        await applyOffer(state);
        await liftBoth(state);
        await loadUnrecorded(state, 'left');
        // Kept as it goes: a phone can end the app without a stop.
        await until('the load is on record', () => state.loadMemory!.records.size === 1);
        await loadUnrecorded(state, 'right');
        await stopRuntime();
        expect(practice.units.map(({ isConnected }) => isConnected)).toEqual([false, false]);

        const again = await start();

        expect(again).not.toBe(state);
        expect(await storedSets(again, ids)).toEqual(
          SIDES.map((side) => PLAN.map((row) => expectedSet(side, row))),
        );
        expect(await reasons(again, ids)).toEqual([
          [undefined, 'app_left'],
          [undefined, 'app_left'],
        ]);
        const open = await again.store.listOpenSessions();
        expect(open.map(({ id }) => id).sort()).toEqual([...ids].sort());
        for (const id of ids) {
          expect(await again.store.getAssignmentsForSession(id)).toMatchObject([
            { workoutTemplateId: 'day' },
          ]);
        }
        expect(again.rememberedLoads!()).toMatchObject(
          SIDES.map((side) => ({ side, weightLbs: 25 })),
        );

        expect(practice.units.map(({ isConnected }) => isConnected)).toEqual([false, false]);
        await tap(again, 'connect');
        for (const side of SIDES) {
          expect(again.slots.get(side)!.client.connectedDeviceId).toBe(unitId(side));
        }
      }));
  });

  describe('what happens to the units in a workout', () => {
    it('keeps the sets when the app is left, and takes commands again once the units answered', () =>
      inNewApp(async (state, { leaving }) => {
        await trainFirstLift(state);
        await liftBoth(state);
        const ids = sessionIds(state);
        phone.show(false);
        await until('the sets are kept', () =>
          SIDES.every((side) => leaving.current()!.sets.some((set) => isKept(set, side))),
        );

        expect(await reasons(state, ids)).toEqual([
          [undefined, 'app_left'],
          [undefined, 'app_left'],
        ]);
        expect(await refusal(state, 'next-exercise', { exerciseId: FLY })).not.toBe(null);

        phone.show(true);
        await until('the units answered', () => !leaving.current()!.areCommandsHeld);
        expect(leaving.current()!.units.map(({ load }) => load)).toEqual(['unloaded', 'unloaded']);
        expect(await refusal(state, 'next-exercise', { exerciseId: FLY })).toBe(null);
      }));

    it('keeps the sets when the app is stopped right after it is left', () =>
      inNewApp(async (state) => {
        await trainFirstLift(state);
        await liftBoth(state);
        const ids = sessionIds(state);
        phone.show(false);
        await stopRuntime();
        phone.show(true);

        expect(await reasons(await start(), ids)).toEqual([
          [undefined, 'app_left'],
          [undefined, 'app_left'],
        ]);
      }));

    it('goes on without a unit that dropped, also after a restart', () =>
      inNewApp(async (state) => {
        await connectBoth(state);
        const workoutId = (await state.control!.workoutOffer())!.id;
        await loadUnrecorded(state, 'left');
        practice.left.turnOff();
        expect(await refusal(state, 'start-workout', { workoutId })).toBe('engaged');

        expect(await units.goOnWithout(unitId('left'))).toMatchObject({ outcome: 'ok' });
        await stopRuntime();
        const again = await startApp();
        expect(again.units.current().units[0]).toMatchObject({ side: 'left', isSetAside: true });
        practice.left.turnOff();
        expect(await again.units.connect()).toMatchObject({ error: 'connect_incomplete' });
        expect(await refusal(again.state, 'start-workout', { workoutId })).toBe(null);
      }));
  });

  describe('the place for a sync', () => {
    it('has the engine, the ended sessions, the app signal and an open store until it stops', async () => {
      const seen: unknown[] = [];
      let engine: ServerState;
      const sync: RuntimeSync = {
        afterSessionEnd: (_state, id) => Promise.resolve(void seen.push(id)),
        started: (state) => void seen.push(typeof (engine = state).control),
        left: () => Promise.resolve(void seen.push(['left', engine.lease.isAppLeft()])),
        returned: () => void seen.push('returned'),
        async stopping() {
          await delay(50);
          seen.push((await engine.store.listTrainingPrograms()).length);
        },
      };
      let ids: string[] = [];
      await inNewApp(async (state) => {
        await connectBoth(state);
        await tap(state, 'start-workout', { workoutId: (await state.control!.workoutOffer())!.id });
        ids = sessionIds(state);
        await tap(state, 'end-workout');
        phone.show(false);
        phone.show(true);
      }, sync);
      phone.show(false);
      phone.show(true);

      expect(seen).toEqual(['object', ...ids, ['left', true], 'returned', 1]);
    });
  });

  describe('starting and stopping the app', () => {
    it('gives one engine to two starts, and speaks for its safety stops', () =>
      inNewApp(async (state) => {
        const [one, two] = await Promise.all([start(), start()]);
        expect([one === state, two === state]).toEqual([true, true]);

        await defaultStallReleaseDeps(state).speak('made-up line');
        expect(spoken).toEqual(['made-up line']);
      }));

    it('closes everything when it is stopped during a start', async () => {
      const starting = startRuntime(PARTS);
      await Promise.all([stopRuntime(), stopRuntime()]);

      expect(await starting).toBe(null);
      // Fails while anything has the database open.
      await deleteDatabaseAsync(DATABASE);
    });

    it('waits for a stop before it starts again, and never uses the closed store', () =>
      inNewApp(async (state) => {
        const { store } = state;
        const closeStore = store.close.bind(store);
        store.close = () => delay(300).then(closeStore);
        let isStopped = false;
        void stopRuntime().then(() => (isStopped = true));
        const again = await start();
        expect(isStopped).toBe(true);

        expect(await again.store.listTrainingPrograms()).toHaveLength(1);
        const late = state.store.listTrainingPrograms().catch(() => 'closed');
        expect(await late).toBe('closed');
      }));

    it('tries again after a start that failed, and leaves nothing open', async () => {
      const newer = await openAppDriver(DATABASE);
      newer.exec('PRAGMA user_version = 9999');
      newer.close();

      let message = '';
      await startRuntime(PARTS).catch((error: Error) => (message = error.message));
      expect(message).toContain('9999');
      await deleteDatabaseAsync(DATABASE);

      await inNewApp(async ({ store }) => expect(await store.listOpenSessions()).toEqual([]));
    });
  });
}
