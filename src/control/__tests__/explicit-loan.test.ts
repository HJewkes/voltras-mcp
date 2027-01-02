// A command reaches the units only through its own loan (VW-1301), on a fake clock.
//
// The lint rule `loan/units-from-the-loan` keeps any other way out of a command's reach. These
// tests are for a handler that got out all the same: it changes nothing.
//
// MUTATION CONTROL: `explicit-loan.test.mutations.json`.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { log } from '../../logger.js';
import { LOAN_LIMIT_MS } from '../../state/write-lease.js';
import { bindUnits, CONTROL_TOOLS } from '../capture-device-handlers.js';
import { releaseLoad } from '../release-load.js';
import { controlCommand, type CommandResult } from '../run-command.js';
import type { WorkoutDeps } from '../workout-sessions.js';
import { END, ENDINGS, PHONE_ENDINGS, sleep } from './fixtures/loan-world.js';
import { setUpBench, type Bench } from './fixtures/workout-bench.js';

const CASCADE = { mode: 'WeightTraining', weightLbs: 40, eccentricOverloadLbs: 0, chainsLbs: 0 };
/** Arguments that each handler accepts, so that only the loan can stop it. */
const ARGS = {
  'bilateral.cascade': CASCADE,
  'session.start': { slot: 'left', exerciseId: 'cable-chest-press' },
  'session.end': { slot: 'left' },
  'session.set_exercise': { slot: 'left', exerciseId: 'cable-chest-press' },
  'plan.attach_to_session': { sessionId: 'any', workoutTemplateId: 'day-a' },
  'plan.complete_workout': { workoutTemplateId: 'day-a' },
} as const;
type Guarded = keyof typeof ARGS;
const GUARDED = Object.keys(ARGS) as Guarded[];
const RUN_MS = 30_000;

let bench: Bench;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.spyOn(log, 'warn').mockImplementation(() => undefined);
  bench = await setUpBench();
  bench.connect('left', 'right');
  bench.state.lease.tryAcquire('coach');
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await bench.state.store.close();
});

const command = (run: (units: WorkoutDeps) => Promise<CommandResult>) =>
  controlCommand({
    name: 'control.test',
    path: '/api/control/t',
    level: 'load',
    input: {},
    run: (_input, units) => run(units),
  });

async function callAll({ handlers }: WorkoutDeps): Promise<unknown[]> {
  const errors: unknown[] = [];
  for (const name of GUARDED) {
    const answer = await handlers[name](ARGS[name]);
    errors.push(answer.outcome === 'ok' ? 'ok' : answer.error);
  }
  return errors;
}

/** Nothing reached a unit, a session or the store. */
async function expectUntouched(): Promise<void> {
  expect(bench.writes).toEqual([]);
  expect(bench.live('left').session).toBeUndefined();
  expect(await bench.openRows()).toEqual([]);
  expect(await bench.linked()).toEqual([]);
}

const all = (error: string) => GUARDED.map(() => error);

describe("a handler from the server's own state", () => {
  it('covers every handler but the two that connect', () => {
    const connecting = ['device.scan', 'device.connect'];
    expect(CONTROL_TOOLS.filter((name) => !connecting.includes(name))).toEqual(GUARDED);
  });

  it('refuses with no loan out', async () => {
    expect(await callAll(bindUnits(bench.state))).toEqual(all('NO_LOAN'));
    await expectUntouched();
  });

  it('refuses inside a command, whose own handlers work', async () => {
    const outside = bindUnits(bench.state);
    let errors: unknown[] = [];
    let own: CommandResult | undefined;
    const report = await bench.tap(
      command(async ({ handlers }) => {
        errors = await callAll(outside);
        await expectUntouched();
        own = await handlers['session.start'](ARGS['session.start']);
        return { outcome: 'ok', result: null };
      }),
    );
    expect(report).toMatchObject({ outcome: 'ok' });
    expect(errors).toEqual(all('NO_LOAN'));
    expect(own).toMatchObject({ outcome: 'ok' });
  });

  it('refuses after the command has lost the units', async () => {
    const outside = bindUnits(bench.state);
    let errors: unknown[] = [];
    await bench.tap(
      command(async () => {
        bench.state.lease.beginTransfer();
        bench.state.lease.abortTransfer();
        errors = await callAll(outside);
        return { outcome: 'ok', result: null };
      }),
    );
    expect(errors).toEqual(all('NO_LOAN'));
    await expectUntouched();
  });
});

describe('units kept from a command that is over', () => {
  it('change nothing, with no loan out or in a later command', async () => {
    let kept: WorkoutDeps | undefined;
    const keep = command(async (units) => {
      kept = units;
      return { outcome: 'ok', result: null };
    });
    expect(await bench.tap(keep)).toMatchObject({ outcome: 'ok' });
    expect(await callAll(kept!)).toEqual(all('LEASE_LOST'));
    let errors: unknown[] = [];
    await bench.tap(
      command(async () => {
        errors = await callAll(kept!);
        return { outcome: 'ok', result: null };
      }),
    );
    expect(errors).toEqual(all('LEASE_LOST'));
    await expectUntouched();
  });
});

describe('"Release load"', () => {
  const both = [
    { slot: 'left', verdict: 'confirmed' },
    { slot: 'right', verdict: 'confirmed' },
  ];
  const release = async () => {
    const answer = releaseLoad(bench.state);
    await vi.advanceTimersByTimeAsync(1000);
    return (await answer).sides;
  };

  it.each([...ENDINGS, ...PHONE_ENDINGS])(
    'works on a loan, and when it was lost: %s',
    async (ending) => {
      const { lease } = bench.state;
      let isOver = (): boolean => false;
      const tap = bench.tap(
        command(async ({ state }) => {
          isOver = () => state.lease.isLoanOver();
          await sleep(RUN_MS);
          return { outcome: 'ok', result: null };
        }),
      );
      await vi.advanceTimersByTimeAsync(10);
      expect([lease.isLent(), isOver()]).toEqual([true, false]);
      expect(await release()).toMatchObject(both);
      if (ending === 'time limit') await vi.advanceTimersByTimeAsync(LOAN_LIMIT_MS);
      else END[ending](lease);
      expect(isOver()).toBe(true);
      expect(await release()).toMatchObject(both);
      await vi.advanceTimersByTimeAsync(RUN_MS);
      expect(await tap).toMatchObject({ outcome: 'failed' });
      expect(await release()).toMatchObject(both);
      expect(bench.writes.filter((write) => write === 'write:left')).toHaveLength(3);
    },
  );
});
