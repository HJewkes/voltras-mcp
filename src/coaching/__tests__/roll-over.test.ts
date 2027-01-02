// One ended block rolled into the next. Every number is made up.
//
// PLANNED BREAK: start at the peak load (take the heaviest week in `openingLoad`). "opens at the
// load of week 2" must fail.

import { describe, expect, it } from 'vitest';

import { addDays } from '../../plan/block-calendar.js';
import { rollOverBlock } from '../roll-over.js';
import type {
  LiftSession,
  LifterReport,
  PastBlock,
  PlannedWeek,
  RolloverInput,
  RolloverResult,
  ScaledLbs,
} from '../types.js';
import { draftInput, specialize } from './draft-input.js';

const SQUAT = 'cable-squat';
const PRESS = 'cable-chest-press';
const CURL = 'cable-bicep-curl';
const BLOCK_STARTS = '2026-03-02';
const NEXT_STARTS = '2026-03-30';

/** One lift on a Monday, another on a Thursday. */
const SPLIT = { Monday: [SQUAT, CURL], Thursday: [PRESS] } as const;
const OFFSETS = { Monday: 0, Thursday: 3 } as const;

/** Three hard weeks and an easy one. */
const plan = (sets = [2, 2, 3, 1]): PlannedWeek[] =>
  sets.map((count, at) => ({
    index: at + 1,
    startsOn: addDays(BLOCK_STARTS, at * 7),
    easy: at === 3,
    days: (['Monday', 'Thursday'] as const).map((weekday) => ({
      dayId: `w${at + 1}-${weekday}`,
      weekday,
      name: weekday,
      lifts: SPLIT[weekday].map((exerciseId) => ({
        rowId: `w${at + 1}-${exerciseId}`,
        exerciseId,
        sets: count,
        repsLow: 5,
        repsHigh: 10,
        rir: 2,
        restSec: 90,
        weight: null,
      })),
    })),
  }));

const BOTH = ['Monday', 'Thursday'] as const;

/** `null` is a week the lift was not done in. */
function history(
  exerciseId: string,
  weekday: keyof typeof OFFSETS,
  loads: readonly (number | null)[],
  scale: ScaledLbs['scale'] = 'each_unit',
) {
  const sessions = loads.flatMap((lbs, at): LiftSession[] => {
    if (lbs === null) return [];
    const on = addDays(BLOCK_STARTS, at * 7 + OFFSETS[weekday]);
    const set = { id: `${on}-${exerciseId}`, weightLbs: lbs, loggedReps: 10 };
    return [{ sessionId: `s-${on}`, on, top: { lbs, scale }, sets: [set as never] }];
  });
  const trend = { trend: 'progressing', slopeLbsPerWeek: 5, windowDays: 21 } as const;
  return { exerciseId, units: 'separate' as const, sessions, trend };
}

const LIFTS = [
  history(SQUAT, 'Monday', [80, 85, 95, 45]),
  history(CURL, 'Monday', [20, 20, 20, 10]),
  history(PRESS, 'Thursday', [50, 55, 60, 30]),
];

const pastBlock = (facts: Partial<PastBlock> = {}): PastBlock => ({
  blockId: 'ended',
  trainingDays: 2,
  hardWeeks: 3,
  hadEasyWeek: true,
  light: false,
  plannedDays: 8,
  doneDays: 8,
  exerciseIds: [SQUAT, CURL, PRESS],
  ...facts,
});

/** An intermediate lifter who did every day of a four-week block that ended yesterday. */
function ended(facts: Partial<RolloverInput> = {}): RolloverInput {
  const { startsOn: _, goal, ...coach } = draftInput({ today: NEXT_STARTS, daysReliable: 2 });
  const days = [0, 1, 2, 3].flatMap((week) =>
    BOTH.map((weekday) => ({
      dayId: `w${week + 1}-${weekday}`,
      sessionId: `s-${addDays(BLOCK_STARTS, week * 7 + OFFSETS[weekday])}`,
      on: addDays(BLOCK_STARTS, week * 7 + OFFSETS[weekday]),
    })),
  );
  return {
    ...coach,
    goal,
    blockId: 'ended',
    plan: plan(),
    done: days,
    trainingDays: days.map(({ on }) => on),
    lifts: LIFTS,
    pastBlocks: [pastBlock()],
    reports: [],
    goals: [],
    answered: [],
    nextStartsOn: NEXT_STARTS,
    ...facts,
  };
}

const carried = ({ next }: RolloverResult, exerciseId: string) =>
  next.carry!.lifts.find((lift) => lift.exerciseId === exerciseId);

const loadOf = (input: RolloverInput, exerciseId = SQUAT) =>
  carried(rollOverBlock(input), exerciseId)!.load;

const draftOf = ({ draft }: RolloverResult) => {
  if (!draft.ok) throw new Error(draft.why.text);
  return draft.draft;
};

const verdictOn = (input: RolloverInput, exerciseId: string) =>
  rollOverBlock(input).lifts.find((lift) => lift.exerciseId === exerciseId)!;

describe('goals', () => {
  it('gives each goal its verdict, and calls neither kind of missing data a miss', () => {
    const verdicts = ['met', 'missed', 'too_little_data', 'not_measurable'] as const;
    const { goals } = rollOverBlock(
      ended({ goals: verdicts.map((verdict) => ({ ref: verdict, verdict })) }),
    );

    expect(goals.map(({ reason }) => reason.code)).toEqual(verdicts.map((v) => `goal_${v}`));
    expect(goals.slice(2).map(({ reason }) => reason.text)).toEqual([
      expect.stringContaining('not a miss'),
      expect.stringContaining('not a miss'),
    ]);
  });

  it('drafts the same block whether a goal was missed or could not be judged', () => {
    const missed = rollOverBlock(ended({ goals: [{ ref: SQUAT, verdict: 'missed' }] }));
    const unknown = rollOverBlock(ended({ goals: [{ ref: SQUAT, verdict: 'too_little_data' }] }));

    expect(draftOf(unknown)).toEqual(draftOf(missed));
    expect(unknown.offers).toEqual(missed.offers);
  });
});

describe('the load a kept lift opens at', () => {
  it('opens at the load of week 2 for an intermediate lifter', () => {
    const load = loadOf(ended());

    expect(load).toEqual({
      kind: 'known',
      lbs: 85,
      scale: 'each_unit',
      from: { rule: 'last_block', on: '2026-03-09', liftedLbs: 85 },
    });
  });

  it('puts that load in week 1 of the draft', () => {
    const [week] = draftOf(rollOverBlock(ended())).weeks;
    const squats = week!.days.flatMap(({ lifts }) => lifts).filter((l) => l.exerciseId === SQUAT);

    expect(squats.length).toBeGreaterThan(0);
    for (const { load } of squats) expect(load).toMatchObject({ kind: 'known', lbs: 85 });
  });

  it('opens one step over week 2 for an advanced lifter', () => {
    expect(loadOf(ended({ tier: 'advanced' }))).toMatchObject({ lbs: 90, from: { liftedLbs: 85 } });
  });

  it('takes no step that is a big share of a light load', () => {
    expect(loadOf(ended({ tier: 'advanced' }), CURL)).toMatchObject({ lbs: 20 });
  });

  it('opens at the last hard week, not the easy one, for a beginner', () => {
    expect(loadOf(ended({ tier: 'beginner' }))).toMatchObject({ lbs: 95 });
  });

  it('goes back to week 1 when week 2 was missed', () => {
    const lifts = [history(SQUAT, 'Monday', [80, null, 95, 45])];

    expect(loadOf(ended({ lifts }))).toMatchObject({ lbs: 80, from: { on: '2026-03-02' } });
  });

  it('leaves the weight to be found when the lift was in no early week', () => {
    const lifts = [history(SQUAT, 'Monday', [null, null, 95, 45]), ...LIFTS.slice(1)];
    const result = rollOverBlock(ended({ lifts }));

    expect(carried(result, SQUAT)!.load.kind).toBe('find_it');
    const why = Object.entries(draftOf(result).reasons).filter(([path]) =>
      path.endsWith(`${SQUAT}/load`),
    );
    expect(why.map(([, { code }]) => code)).toContain('load_no_early_week');
  });

  it('opens no higher than where the lift came down to', () => {
    const lifts = [history(SQUAT, 'Monday', [80, 85, 75, 40])];

    expect(loadOf(ended({ lifts, tier: 'advanced' }))).toMatchObject({ lbs: 75 });
  });

  it('does not read a week the lifter agreed to ease', () => {
    const answered = [{ key: 'easy/2026-03-09/week', response: 'accepted' as const }];

    expect(loadOf(ended({ answered }))).toMatchObject({ lbs: 95 });
  });

  it('says that the same load for fewer reps is light on purpose', () => {
    const highReps = plan().map((week) => ({
      ...week,
      days: week.days.map((day) => ({
        ...day,
        lifts: day.lifts.map((lift) => ({ ...lift, repsHigh: 30 })),
      })),
    }));
    const result = rollOverBlock(ended({ plan: highReps }));
    const { reasons, weeks } = draftOf(result);
    const weekday = weeks[0]!.days.find(({ lifts }) =>
      lifts.some(({ exerciseId }) => exerciseId === SQUAT),
    )!.weekday;

    expect(carried(result, SQUAT)!.load).toMatchObject({ lbs: 85 });
    expect(reasons[`lift/${weekday}/${SQUAT}/load`]).toMatchObject({
      code: 'load_light_for_fewer_reps',
      text: expect.stringContaining('light on purpose'),
    });
  });

  it('lets the return rules replace it after a break', () => {
    const nextStartsOn = addDays(NEXT_STARTS, 21);
    const [week] = draftOf(rollOverBlock(ended({ today: nextStartsOn, nextStartsOn }))).weeks;
    const loads = week!.days
      .flatMap(({ lifts }) => lifts)
      .filter(({ exerciseId }) => exerciseId === SQUAT)
      .map(({ load }) => load);

    expect(loads.length).toBeGreaterThan(0);
    for (const load of loads) {
      expect(load).toMatchObject({ kind: 'known', from: { rule: 'return_window' } });
    }
  });
});

describe('sets', () => {
  it('goes back to the count of week 1', () => {
    expect(carried(rollOverBlock(ended()), SQUAT)!.sets).toBe(2);
  });

  const recovered = (value: 'recovered_on_time' | 'still_sore'): LifterReport[] =>
    (['quads', 'glutes', 'biceps', 'chest'] as const).map((muscle) => ({
      kind: 'recovery',
      on: '2026-03-16',
      muscle,
      value,
    }));

  it('opens a beginner who finished the block and recovered at three', () => {
    const input = ended({ tier: 'beginner', reports: recovered('recovered_on_time') });

    expect(carried(rollOverBlock(input), CURL)!.sets).toBe(3);
  });

  it.each<[string, Partial<RolloverInput>]>([
    ['was still sore', { reports: recovered('still_sore') }],
    ['said nothing about recovery', {}],
    [
      'missed half the days',
      { reports: recovered('recovered_on_time'), done: ended().done.slice(0, 4) },
    ],
  ])('keeps a beginner who %s at two', (_why, facts) => {
    expect(carried(rollOverBlock(ended({ tier: 'beginner', ...facts })), CURL)!.sets).toBe(2);
  });
});

describe('lifts', () => {
  const level = LIFTS.map((lift) => ({
    ...lift,
    trend: { trend: 'flat' as const, slopeLbsPerWeek: 0, windowDays: 21 },
  }));
  const on = '2026-03-20';

  it('keeps every lift by default, a level one too', () => {
    const { lifts, next } = rollOverBlock(ended({ lifts: level }));

    expect(lifts.map(({ keep }) => keep)).toEqual([true, true, true]);
    expect(next.carry!.leftOut).toBeUndefined();
  });

  it('swaps a lift the lifter asked to change for one with the same muscles', () => {
    const reports: LifterReport[] = [{ kind: 'swap_request', on, exerciseId: CURL }];
    const result = rollOverBlock(ended({ reports }));

    expect(carried(result, CURL)).toBeUndefined();
    const taker = result.next.carry!.lifts.find(({ insteadOf }) => insteadOf === CURL)!;
    const ids = draftOf(result).weeks[0]!.days.flatMap((day) => day.lifts.map((l) => l.exerciseId));
    expect(ids).toContain(taker.exerciseId);
    expect(ids).not.toContain(CURL);
  });

  it('swaps at most a third for taste, and says why the rest stay', () => {
    const reports = [SQUAT, CURL, PRESS].map(
      (exerciseId): LifterReport => ({ kind: 'dislike', on, exerciseId }),
    );
    const { lifts } = rollOverBlock(ended({ reports }));

    expect(lifts.filter(({ keep }) => !keep)).toHaveLength(1);
    expect(lifts.some(({ reason }) => reason.code === 'swap_limit')).toBe(true);
  });

  it('drops a lift that hurt whatever the count, and drafts no like movement for it', () => {
    const reports = [SQUAT, CURL, PRESS].map(
      (exerciseId): LifterReport => ({ kind: 'joint', on, exerciseId, sharp: true }),
    );
    const result = rollOverBlock(ended({ reports }));
    const ids = draftOf(result).weeks[0]!.days.flatMap((day) => day.lifts.map((l) => l.exerciseId));

    expect(result.lifts.map(({ keep }) => keep)).toEqual([false, false, false]);
    expect(ids).not.toContain(PRESS);
    expect(ids).not.toContain('cable-single-arm-chest-press');
  });

  it('counts no report from an earlier block', () => {
    const reports: LifterReport[] = [
      { kind: 'joint', on: '2026-02-20', exerciseId: PRESS, sharp: true },
    ];

    expect(verdictOn(ended({ reports }), PRESS).keep).toBe(true);
  });
});

describe('length', () => {
  const hardWeeks = (facts: Partial<RolloverInput>) =>
    draftOf(rollOverBlock(ended(facts))).weeks.filter(({ easy }) => !easy).length;

  it('adds a hard week when most loads still rose in the last one', () => {
    expect(hardWeeks({})).toBe(4);
  });

  it('adds none when they did not', () => {
    expect(hardWeeks({ lifts: [history(SQUAT, 'Monday', [80, 85, 85, 45])] })).toBe(3);
  });

  it('never goes past the range for the training age', () => {
    const past = pastBlock({ hardWeeks: 3 });
    const long = { ...ended(), tier: 'beginner' as const, pastBlocks: [past] };

    expect(draftOf(rollOverBlock(long)).weeks).toHaveLength(6);
  });
});

describe('offers', () => {
  const offers = (facts: Partial<RolloverInput>) => rollOverBlock(ended(facts)).offers;
  const blocks = (count: number, facts: Partial<PastBlock> = {}) =>
    Array.from({ length: count }, () => pastBlock(facts));

  it('offers one day fewer under three days in four, and drafts the same days meanwhile', () => {
    const result = rollOverBlock(ended({ done: ended().done.slice(0, 5) }));

    expect(result.attendance).toEqual({ planned: 8, done: 5 });
    expect(result.offers).toMatchObject([{ kind: 'days', from: 2, to: 1 }]);
    expect(draftOf(result).weeks[0]!.days).toHaveLength(2);
  });

  it('offers no fewer days when a break explains the gap', () => {
    const done = ended().done.filter(({ on }) => on < '2026-03-09' || on >= '2026-03-26');
    const trainingDays = done.map(({ on }) => on);

    expect(offers({ done, trainingDays })).toEqual([]);
  });

  it('offers a day more after two steady blocks, and not before', () => {
    expect(offers({ daysReliable: 3, pastBlocks: blocks(1) })).toEqual([]);
    expect(offers({ daysReliable: 3, pastBlocks: blocks(2) })).toMatchObject([
      { kind: 'days', from: 2, to: 3 },
    ]);
  });

  it('drafts the extra day once it is chosen', () => {
    const facts = { daysReliable: 3, pastBlocks: blocks(2), chosen: { days: 3 } };

    expect(draftOf(rollOverBlock(ended(facts))).weeks[0]!.days).toHaveLength(3);
    expect(offers(facts)).toEqual([]);
  });

  it('offers a light block after six hard ones, and drafts a hard one meanwhile', () => {
    expect(offers({ pastBlocks: blocks(5) })).toEqual([]);
    const result = rollOverBlock(ended({ pastBlocks: blocks(6) }));

    expect(result.offers).toMatchObject([{ kind: 'light_block', weeks: 3 }]);
    expect(result.next.carry!.light).toBe(false);
  });

  it('counts hard blocks from the last light one, and spares a beginner', () => {
    const rested = [...blocks(4), pastBlock({ light: true }), ...blocks(3)];

    expect(offers({ pastBlocks: rested })).toEqual([]);
    expect(offers({ pastBlocks: blocks(8), tier: 'beginner' })).toEqual([]);
  });

  it('drafts a chosen light block: three weeks, about half the sets, no easy week', () => {
    const { weeks } = draftOf(
      rollOverBlock(ended({ pastBlocks: blocks(6), chosen: { lightBlock: true } })),
    );

    expect(weeks.map(({ easy }) => easy)).toEqual([false, false, false]);
    expect(weeks[0]!.days[0]!.lifts.find((l) => l.exerciseId === SQUAT)!.sets).toBe(1);
  });

  it('does not build on the few sets and weeks of a light block', () => {
    const pastBlocks = [pastBlock({ blockId: 'before', hardWeeks: 5 }), pastBlock({ light: true })];
    const { next } = rollOverBlock(ended({ plan: plan([1, 1, 1, 1]), pastBlocks }));

    expect(next.carry!.hardWeeks).toBe(5);
    expect(next.carry!.lifts.map(({ sets }) => sets)).toEqual([undefined, undefined, undefined]);
  });

  it('offers to change a priority held for two blocks', () => {
    const [chest] = specialize('chest');
    const held = (blocksHeld: number) => offers({ priorities: [{ ...chest!, blocksHeld }] });

    expect(held(1)).toEqual([]);
    expect(held(2)).toMatchObject([{ kind: 'change_priority', ref: 'chest', held: 2 }]);
  });
});

describe('what was not asked', () => {
  it('refuses the draft and asks for the gear, and still says how the block went', () => {
    const { draft, lifts } = rollOverBlock(ended({ gear: null }));

    expect(draft).toMatchObject({ ok: false, needs: [{ field: 'gear' }] });
    expect(lifts).toHaveLength(3);
  });
});
