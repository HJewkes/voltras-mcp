import { describe, expect, it } from 'vitest';

import { HiddenBody } from './hidden-body.js';
import { fixedRules } from './fixed-rules.js';
import { lifterNamed, type LifterName } from './lifters.js';
import { runYear, type YearRun } from './year.js';

const yearOf = (name: LifterName, seed = 1, weeks = 52): YearRun =>
  runYear(lifterNamed(name), fixedRules, { seed, weeks });

/** One whole year, run once and read by several tests. */
const missesDays = yearOf('misses-one-day-in-four');

describe('a seeded year', () => {
  it('repeats exactly for the same seed', () => {
    expect(yearOf('misses-one-day-in-four')).toEqual(missesDays);
  });

  it('differs for another seed', () => {
    const [one, other] = [yearOf('beginner', 1, 8), yearOf('beginner', 2, 8)];
    expect(one.trained).not.toEqual(other.trained);
  });

  it('covers 52 weeks', () => {
    expect(missesDays.weeks).toHaveLength(52);
  });
});

describe('missed days', () => {
  it('happen about one day in four for the lifter who misses that many', () => {
    const { missed, trained } = missesDays;
    const share = missed.length / (missed.length + trained.length);

    expect(share).toBeGreaterThan(0.15);
    expect(share).toBeLessThan(0.35);
  });

  it('leave no workout behind, so a missed day cannot read as a failed one', () => {
    const { missed, trained, proposals } = missesDays;
    const trainedIds = new Set(trained.map(({ dayId }) => dayId));
    const last = proposals.at(-1)?.input;

    expect(missed.length).toBeGreaterThan(0);
    expect(missed.filter(({ dayId }) => trainedIds.has(dayId))).toEqual([]);
    expect(last?.done.filter(({ dayId }) => missed.some((m) => m.dayId === dayId))).toEqual([]);
    const empty = last?.lifts.flatMap(({ sessions }) =>
      sessions.filter((s) => s.sets.length === 0),
    );
    expect(empty).toEqual([]);
  });
});

describe('a six-week break', () => {
  const run = yearOf('returns-after-six-weeks', 1, 24);

  it('has six weeks away and no workout in them', () => {
    const away = run.weeks.filter(({ kind }) => kind === 'away');
    const [first, last] = [away[0].startsOn, away[5].startsOn];

    expect(away).toHaveLength(6);
    expect(run.trained.filter(({ on }) => on >= first && on <= last)).toEqual([]);
  });

  it('reaches the next draft as an open medium break', () => {
    const phases = run.drafts.map(({ input }) => input.returning?.phase);
    const back = run.drafts.find(({ input }) => input.returning?.phase === 'in_gap');

    expect(phases).toContain('in_gap');
    expect(back?.input.returning?.band).toBe('medium');
  });

  it('marks the weeks after it as a return, so they do not read as fatigue', () => {
    const flags = run.proposals.map(({ input }) => input.fatigue.reEntryActive);

    expect(flags.slice(0, 3)).toEqual([false, false, false]);
    expect(flags).toContain(true);
  });
});

describe('each lifter shows what they are for', () => {
  const openingLoads = ({ drafts }: YearRun, at: number) => {
    const { result } = drafts[at];
    if (!result.ok) throw new Error('the fixed plan refused to draft');
    return result.draft.weeks[0].days.flatMap(({ lifts }) => lifts.map(({ load }) => load));
  };

  it('a beginner with no history has to find every weight', () => {
    const kinds = openingLoads(yearOf('beginner', 1, 1), 0).map(({ kind }) => kind);
    expect(new Set(kinds)).toEqual(new Set(['find_it']));
  });

  it('the stalled lift stops rising while another keeps on', () => {
    const { proposals } = yearOf('stalls-on-one-lift', 1, 30);
    const gainOf = (exerciseId: string): number => {
      const sessions = proposals.at(-1)?.input.lifts.find((l) => l.exerciseId === exerciseId);
      const loads = sessions?.sessions.map(({ top }) => top?.lbs ?? 0) ?? [];
      return Math.max(...loads) / loads[0];
    };

    expect(gainOf('cable-chest-press')).toBeLessThan(1.1);
    expect(gainOf('cable-bicep-curl')).toBeGreaterThan(1.1);
  });

  it('a shared bar is always an even total', () => {
    const { proposals } = yearOf('shared-bar', 1, 12);
    const tops = proposals
      .at(-1)
      ?.input.lifts.filter(({ units }) => units === 'shared_bar')
      .flatMap(({ sessions }) => sessions.map(({ top }) => top));

    expect(tops?.length).toBeGreaterThan(0);
    expect(tops?.every((top) => top?.scale === 'bar_total' && top.lbs % 2 === 0)).toBe(true);
  });

  it('one unit never reads as two', () => {
    const { proposals } = yearOf('one-unit', 1, 6);
    const units = proposals.at(-1)?.input.lifts.map((lift) => lift.units);
    expect(new Set(units)).toEqual(new Set(['one_unit']));
  });
});

describe('hidden strength', () => {
  // `hidden-values.ts` proves the same for the types.
  it('has nothing to read at run time, by name, by listing or by copying', () => {
    const body = lifterNamed('beginner').newBody(1);

    expect(body).toBeInstanceOf(HiddenBody);
    expect(Reflect.ownKeys(body)).toEqual([]);
    expect(structuredClone(body)).toEqual({});
  });
});
