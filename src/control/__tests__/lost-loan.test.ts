// What each command still does once it has lost the units (VW-1301), on a fake clock.
//
// Each command runs once to find its waits, and then once more for every wait and every way a loan
// can end, with the loan ended in that wait. `recordings/lost-loan/` holds all that reached a unit
// or the store afterwards, what the screen then showed, and the answer.
//
// The recordings are what the code did before the loan was made explicit. A change to how a command
// learns that its loan is over must leave every line as it is. Do not update them to make that pass.
//
// MUTATION CONTROL: `lost-loan.test.mutations.json`, one for each check that stops a command.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { log } from '../../logger.js';
import { installDashboardControl } from '../install.js';
import type { ControlCommand } from '../run-command.js';
import { SCENARIOS, tapPath, type Scenario } from './fixtures/loan-scenarios.js';
import {
  ENDINGS,
  NOTHING_SENT,
  PHONE_ENDINGS,
  LoanWorld,
  type Ending,
  type Moment,
} from './fixtures/loan-world.js';
import { setUpBench } from './fixtures/workout-bench.js';

const NOON = Date.parse('2026-03-20T12:00:00.000Z');
/** Longer than the time limit and every wait after it. */
const RUN_MS = 30_000;

beforeEach(() => void vi.spyOn(log, 'warn').mockImplementation(() => undefined));
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

interface Run {
  world: LoanWorld;
  answer: string;
}

async function runOnce(scenario: Scenario, at?: Moment, ending?: Ending): Promise<Run> {
  vi.useFakeTimers({ now: NOON });
  const bench = await setUpBench();
  const { store } = bench.state;
  bench.state.lease.tryAcquire('coach');
  const watched = {} as { world: LoanWorld };
  const input = (await scenario.prepare(bench, () => watched.world)) ?? {};
  const world = (watched.world = new LoanWorld(bench.state, at && ending && { at, ending }));
  scenario.arrange?.(bench, world);
  const ran = scenario.run?.(bench, world) ?? tapPath(bench, scenario.path!, input);
  await vi.advanceTimersByTimeAsync(RUN_MS);
  const answer = wordsOf(await ran);
  await store.close();
  return { world, answer };
}

interface Report {
  outcome: string;
  error?: string;
  message?: string;
  result?: { endedAt?: number } | null;
}

/** What reached a unit or the store once the loan was over, or changed on a screen. */
const writesAfter = ({ world }: Run) =>
  world.afterLoss()!.filter((line) => /^(left|right|store) /.test(line));

/** Only what a screen acts on. The rest of a message may be reworded. */
function wordsOf(report: unknown): string {
  const { outcome, error, message, result } = report as Report;
  const isWarned = /do not lift/i.test(message ?? '');
  const isOver = result?.endedAt !== undefined;
  const words = [outcome, error, isWarned && '"do not lift"', isOver && 'says the writes are over'];
  return words.filter(Boolean).join(', ');
}

/** Every ending at every wait, as `phase -> ending -> what happened`, each distinct result once. */
async function loseEverywhere(scenario: Scenario, moments: readonly Moment[]) {
  const phases = new Map<string, Map<Ending, Set<string>>>();
  const seen = new Set<number>();
  for (const at of moments) {
    // Reads that start together are one moment.
    if (seen.has(at.atMs)) continue;
    seen.add(at.atMs);
    const phase = phases.get(at.phase) ?? new Map<Ending, Set<string>>();
    phases.set(at.phase, phase);
    for (const ending of ENDINGS) {
      const { world, answer } = await runOnce(scenario, at, ending);
      const after = world.afterLoss();
      if (after === undefined) throw new Error(`${scenario.name}: "${ending}" did not happen`);
      // Otherwise the run took another path than the first one, and ended the loan elsewhere.
      expect(world.written.at(-1) ?? NOTHING_SENT).toBe(at.phase);
      const lines = [...(after.length === 0 ? ['nothing more'] : after), `answer: ${answer}`];
      phase.set(ending, (phase.get(ending) ?? new Set()).add(lines.join('\n')));
    }
  }
  return phases;
}

const indent = (text: string, by: string) => text.replaceAll(/^/gm, by);

/** Endings with the same results share a paragraph. */
function phaseText(phase: string, results: ReadonlyMap<Ending, ReadonlySet<string>>): string {
  const groups = new Map<string, Ending[]>();
  for (const [ending, distinct] of results) {
    const text = [...distinct]
      .map((one) => indent(one, '    '))
      .join('\n    or, at a later wait\n');
    groups.set(text, [...(groups.get(text) ?? []), ending]);
  }
  const paragraphs = [...groups].map(([text, endings]) => {
    const who = endings.length === ENDINGS.length ? 'any ending' : endings.join(', ');
    return `  ${who}:\n${text}`;
  });
  const when = phase === NOTHING_SENT ? 'before the first write' : `once "${phase}" had gone out`;
  return [`Lost ${when}`, ...paragraphs].join('\n');
}

async function record(scenario: Scenario): Promise<string> {
  const kept = await runOnce(scenario);
  const phases = await loseEverywhere(scenario, kept.world.moments);
  const whole = [...kept.world.written, `answer: ${kept.answer}`].join('\n');
  const parts = [...phases].map(([phase, results]) => phaseText(phase, results));
  return [`${scenario.name}`, `Loan kept\n${indent(whole, '    ')}`, ...parts].join('\n\n') + '\n';
}

describe('a command that loses the units', () => {
  it.each(SCENARIOS.map((scenario) => [scenario.name, scenario] as const))(
    '%s',
    async (name, scenario) => {
      const file = name.replaceAll(/[^a-z]+/g, '-');
      await expect(await record(scenario)).toMatchFileSnapshot(`recordings/lost-loan/${file}.txt`);
    },
    60_000,
  );

  // The recording has no lines for these two, so they are held to an ending that it has.
  it.each(SCENARIOS.map((scenario) => [scenario.name, scenario] as const))(
    'sends no more after the app is left or its timers freeze: %s',
    async (_name, scenario) => {
      const { world } = await runOnce(scenario);
      const moments = new Map(world.moments.map((moment) => [moment.atMs, moment]));
      for (const at of moments.values()) {
        const handover = await runOnce(scenario, at, 'handover given up');
        for (const ending of PHONE_ENDINGS) {
          const lost = await runOnce(scenario, at, ending);
          expect(writesAfter(lost), `${ending} at ${String(at.atMs)}`).toEqual(
            writesAfter(handover),
          );
          // With the timers frozen, a command may fail by itself before anything asks.
          expect(lost.answer).toMatch(ending === 'app left' ? /^failed, APP_LEFT/ : /^failed, /);
        }
      }
    },
    60_000,
  );

  it('leaves out no command that runs on a loan', async () => {
    const bench = await setUpBench();
    const { commands } = installDashboardControl(bench.state);
    const all = Reflect.get(commands, 'commands') as readonly ControlCommand[];
    const onLoan = all.filter(({ withoutLoan }) => withoutLoan !== true).map(({ path }) => path);
    const recorded = SCENARIOS.flatMap(({ path }) => path ?? []);
    expect(new Set(recorded)).toEqual(new Set(onLoan));
    await bench.state.store.close();
  });
});
