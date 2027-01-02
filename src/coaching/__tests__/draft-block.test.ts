import { describe, expect, it } from 'vitest';

import { selectReEntry } from '../../analytics/re-entry.js';
import { addDays } from '../../plan/block-calendar.js';
import { draftBlock } from '../draft-block.js';
import { movementsOf } from '../movements.js';
import type { BlockDraft, BlockDraftInput, Movement, PastBlock } from '../types.js';
import { draftInput, specialize } from './draft-input.js';
import { checkDraft } from './sim/checks/index.js';
import { fixedRules } from './sim/fixed-rules.js';
import type { MovementLookup } from './sim/lift-facts.js';
import { LIFTERS, type LifterName } from './sim/lifters.js';
import { runYear, type DraftAsked } from './sim/year.js';

const realRules = { ...fixedRules, draftBlock };

/** A lift may have several movements, and one avoided is enough, so that one is the answer. */
const lookupFor =
  (avoid: readonly Movement[] | null): MovementLookup =>
  (exerciseId) => {
    const movements = movementsOf(exerciseId) ?? [];
    return movements.find((movement) => avoid?.includes(movement)) ?? movements[0];
  };

function draftOf(input: BlockDraftInput): BlockDraft {
  const result = draftBlock(input);
  if (!result.ok) throw new Error(result.why.text);
  return result.draft;
}

function findingsIn(input: BlockDraftInput): string[] {
  const draftCase = { input, draft: draftOf(input), movementOf: lookupFor(input.avoid) };
  return checkDraft(draftCase).map(({ check, where, text }) => `${check} ${where}: ${text}`);
}

const idsIn = ({ weeks }: BlockDraft): string[] => [
  ...new Set(weeks.flatMap(({ days }) => days.flatMap((d) => d.lifts.map((l) => l.exerciseId)))),
];

const STARTS_ON = '2026-03-02';

/** A lifter whose last training day was `days` before the block. */
function afterBreak(days: number, facts: Partial<BlockDraftInput> = {}): BlockDraftInput {
  const trainingDays = [addDays(STARTS_ON, -days)];
  const returning = selectReEntry({ trainingDays, today: STARTS_ON });
  return draftInput({ today: STARTS_ON, trainingDays, returning, ...facts });
}

describe('the made-up lifters', () => {
  const draftsOf = (name: LifterName): readonly DraftAsked[] => {
    const lifter = LIFTERS.find((one) => one.name === name)!;
    return runYear(lifter, realRules, { seed: 1, weeks: 24 }).drafts;
  };

  it.each(LIFTERS.map(({ name }) => name))(
    'every block drafted for %s passes the nine checks',
    { timeout: 20_000 },
    (name) => {
      const drafts = draftsOf(name);
      expect(drafts.length).toBeGreaterThanOrEqual(3);
      expect(drafts.flatMap(({ input }) => findingsIn(input))).toEqual([]);
    },
  );

  const firstDraft = (name: LifterName): BlockDraft => draftOf(draftsOf(name)[0]!.input);

  it('gives a beginner with no history a weight to find, and no easy week', () => {
    const { weeks } = firstDraft('beginner');
    const loads = weeks[0]!.days.flatMap(({ lifts }) => lifts.map(({ load }) => load.kind));
    expect(new Set(loads)).toEqual(new Set(['find_it']));
    expect(weeks.some(({ easy }) => easy)).toBe(false);
  });

  it('gives an intermediate lifter three hard weeks and an easy one on four days', () => {
    const { weeks } = firstDraft('intermediate-four-days');
    expect(weeks.map(({ easy }) => easy)).toEqual([false, false, false, true]);
    expect(weeks[0]!.days).toHaveLength(4);
  });

  it('gives one unit no shared-bar lift', () => {
    expect(idsIn(firstDraft('one-unit')).filter((id) => id.startsWith('vts-'))).toEqual([]);
  });

  it('drafts no overhead press for a lifter who avoids one', () => {
    const overhead = idsIn(firstDraft('avoids-overhead-pressing')).filter((id) =>
      movementsOf(id)?.includes('press_overhead'),
    );
    expect(overhead).toEqual([]);
  });
});

describe('the final checks', () => {
  it('reports a priority with one lift, beside a gap that names it', () => {
    const input = draftInput({
      priorities: specialize('chest'),
      avoid: ['press_flat', 'press_overhead'],
      gear: { units: 0, bar: false, freeWeights: ['machine'] },
    });
    const { warnings, gaps } = draftOf(input);
    expect(warnings.map(({ code }) => code)).toContain('specialized_muscle_single_exercise');
    expect(gaps.map(({ muscle }) => muscle)).toContain('chest');
  });

  it.each([30, 45, 60, 90])('passes with %i minutes a day, for every tier', (sessionMinutes) => {
    for (const tier of ['beginner', 'intermediate', 'advanced'] as const) {
      const input = draftInput({ tier, sessionMinutes, priorities: specialize('back', 'quads') });
      expect(findingsIn(input)).toEqual([]);
    }
  });

  const lastBlock = (exerciseIds: readonly string[]): PastBlock => ({
    blockId: 'made-up',
    trainingDays: 3,
    hardWeeks: 6,
    hadEasyWeek: false,
    light: false,
    plannedDays: 18,
    doneDays: 18,
    exerciseIds,
  });

  it('keeps a beginner on last block’s lifts, where the picker alone would change them', () => {
    const before = idsIn(draftOf(draftInput({ tier: 'beginner' })));
    const swapped = before.map((id) => (id === 'cable-chest-press' ? 'cable-high-to-low-fly' : id));
    const input = draftInput({ tier: 'beginner', pastBlocks: [lastBlock(swapped)] });
    expect(idsIn(draftOf(input))).toContain('cable-high-to-low-fly');
  });

  it('says so when new gear forces a beginner off most of their lifts', () => {
    const barbells = ['barbell-back-squat', 'barbell-row', 'barbell-bench-press'];
    const input = draftInput({ tier: 'beginner', pastBlocks: [lastBlock(barbells)] });
    expect(draftOf(input).warnings.map(({ code }) => code)).toEqual([
      'beginner_rotation_over_quarter',
    ]);
  });
});

describe('a block that starts inside a return window', () => {
  const MIXED = { units: 2, bar: false, freeWeights: ['barbell', 'dumbbell'] } as const;

  it('leaves out free weights', () => {
    const ids = idsIn(draftOf(afterBreak(42, { gear: MIXED })));
    expect(ids.filter((id) => !id.startsWith('cable-'))).toEqual([]);
  });

  it('gives each muscle one set, a priority too, and names that as a gap', () => {
    const input = afterBreak(42, { priorities: specialize('chest') });
    expect(findingsIn(input)).toEqual([]);
    expect(draftOf(input).gaps.map(({ muscle }) => muscle)).toContain('chest');
  });

  it.each([20, 42, 100, 200])('passes the checks after %i days away', (days) => {
    for (const tier of ['beginner', 'intermediate', 'advanced'] as const) {
      expect(findingsIn(afterBreak(days, { tier, priorities: specialize('back') }))).toEqual([]);
    }
  });

  it('refuses, and says why, when there is no unit to use', () => {
    const gear = { units: 0, bar: false, freeWeights: ['barbell'] } as const;
    expect(draftBlock(afterBreak(42, { gear }))).toMatchObject({
      ok: false,
      why: { code: 'return_needs_a_unit' },
    });
  });
});

describe('what a draft refuses or asks', () => {
  it('refuses before the gear is known, and asks for it', () => {
    const result = draftBlock(draftInput({ gear: null }));
    expect(result).toMatchObject({ ok: false, needs: [{ field: 'gear' }] });
  });

  it('drafts before the movements to avoid are known, and asks for them', () => {
    expect(draftOf(draftInput({ avoid: null })).unknowns.map(({ field }) => field)).toEqual([
      'avoid',
      'attachments',
    ]);
  });

  it.each<[string, Partial<BlockDraftInput>]>([
    ['not_a_monday', { startsOn: '2026-03-03' }],
    ['too_short', { endsBy: '2026-03-10' }],
    ['no_lift_allowed', { gear: { units: 0, bar: false, freeWeights: [] } }],
  ])('refuses with %s', (code, facts) => {
    expect(draftBlock(draftInput(facts))).toMatchObject({ ok: false, why: { code } });
  });

  it('gives the same draft for the same input', () => {
    const input = draftInput({ priorities: specialize('glutes') });
    expect(draftBlock(input)).toEqual(draftBlock(input));
  });
});
