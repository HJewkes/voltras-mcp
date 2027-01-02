import { describe, expect, it } from 'vitest';

import { TITAN_MUSCLE_GROUPS, type TitanMuscleGroup } from '../../exercises/muscle-map.js';
import { LIFT_MOVEMENTS } from '../movements.js';
import { COACH_CATALOG, pickLifts, priorityMuscles, rankLifts } from '../pick-lifts.js';
import type { PickInput, PickResult, SplitDay } from '../pick-lifts.js';
import { MOVEMENTS } from '../types.js';
import type { CoachPriority, Gear, LiftHistory } from '../types.js';

const TWO_UNITS: Gear = { units: 2, bar: false, freeWeights: [] };
const ONE_UNIT: Gear = { units: 1, bar: false, freeWeights: [] };
const WITH_BAR: Gear = { units: 2, bar: true, freeWeights: [] };
const ALL_FREE: Gear = {
  units: 0,
  bar: false,
  freeWeights: ['barbell', 'safety_squat_bar', 'dumbbell', 'machine'],
};
const DUMBBELLS: Gear = { units: 0, bar: false, freeWeights: ['dumbbell'] };
const EVERYTHING: Gear = { ...ALL_FREE, units: 2, bar: true };

const INPUT = {
  today: '2026-03-16',
  tier: 'intermediate',
  priorities: [],
  gear: TWO_UNITS,
  avoid: [],
  lifts: [],
} as const satisfies PickInput;

const day = (...muscles: TitanMuscleGroup[]): SplitDay => ({
  weekday: 'Monday',
  name: 'Day one',
  muscles,
});
const WHOLE_BODY = day(...TITAN_MUSCLE_GROUPS);

const first = (ref: string, kind: CoachPriority['kind'] = 'muscle'): CoachPriority => ({
  kind,
  ref,
  level: 'specialize',
  blocksHeld: 0,
});

/** A made-up lift history with one day's work. */
const lifted = (
  exerciseId: string,
  on: string,
  rest: Partial<Pick<LiftHistory, 'units'>> = {},
): LiftHistory => ({
  exerciseId,
  units: 'separate',
  sessions: [
    {
      sessionId: 'made-up',
      on,
      top: { lbs: 40, scale: 'each_unit' },
      sets: [{} as LiftHistory['sessions'][number]['sets'][number]],
    },
  ],
  trend: { trend: 'too_little_history', slopeLbsPerWeek: null, windowDays: null },
  ...rest,
});

function accepted(result: PickResult) {
  if (!result.ok) throw new Error(result.why.text);
  return result;
}

const pick = (change: Partial<PickInput>, ...days: SplitDay[]) =>
  accepted(pickLifts({ ...INPUT, ...change }, days.length > 0 ? days : [WHOLE_BODY]));

const idsOf = (result: ReturnType<typeof pick>): string[] =>
  result.days.flatMap(({ lifts }) => lifts.map(({ exerciseId }) => exerciseId));

const gapMuscles = (result: ReturnType<typeof pick>): string[] =>
  result.gaps.map(({ muscle }) => muscle);

describe('gear', () => {
  it('refuses to pick before the gear is known, and asks', () => {
    const result = pickLifts({ ...INPUT, gear: null }, [WHOLE_BODY]);
    expect(result).toMatchObject({ ok: false, needs: [{ field: 'gear' }] });
  });

  it('gives one unit no shared-bar lift and no free weight', () => {
    const ids = idsOf(pick({ gear: ONE_UNIT }));
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.filter((id) => !id.startsWith('cable-'))).toEqual([]);
  });

  it('offers a shared-bar lift only with the bar', () => {
    const recent = { lifts: [lifted('vts-squat', '2026-03-12', { units: 'shared_bar' })] };
    expect(idsOf(pick({ ...recent, gear: WITH_BAR }, day('quads')))).toEqual(['vts-squat']);
    expect(idsOf(pick({ ...recent, gear: TWO_UNITS }, day('quads')))).toEqual(['cable-squat']);
  });

  it('picks only the kinds of free weight the lifter has', () => {
    const ids = idsOf(pick({ gear: DUMBBELLS }));
    expect(ids.filter((id) => !id.startsWith('dumbbell-'))).toEqual([]);
    const safetyBar: Gear = { units: 0, bar: false, freeWeights: ['safety_squat_bar'] };
    expect(idsOf(pick({ gear: safetyBar }, day('quads')))).toEqual(['safety-squat-bar-squat']);
  });
});

describe('attachments', () => {
  it('leaves out a lift the lifter has no attachment for, and keeps one nobody asked about', () => {
    expect(idsOf(pick({}, day('hamstrings')))).toEqual(['cable-romanian-deadlift']);
    const noBar = { attachments: { straight_bar: false } };
    expect(idsOf(pick(noBar, day('hamstrings')))).toEqual(['cable-leg-curl']);
  });

  it('names a muscle that is left without a lift', () => {
    const attachments = { straight_bar: false, ankle_strap: false };
    expect(pick({ attachments }, day('hamstrings')).gaps).toEqual([
      { muscle: 'hamstrings', text: 'No lift trains hamstrings with the gear you have.' },
    ]);
  });
});

describe('movements to avoid', () => {
  it('fills front delts another way when overhead pressing is avoided', () => {
    const result = pick({ avoid: ['press_overhead'] }, day('front_delts'));
    expect(result.gaps).toEqual([]);
    expect(result.days[0]!.lifts[0]).toMatchObject({
      exerciseId: 'cable-front-raise',
      reason: { code: 'pick_around_avoided', numbers: ['avoidedMovement'] },
    });
  });

  it('leaves out a lift when only its second movement is avoided', () => {
    const upright = {
      gear: ALL_FREE,
      lifts: [lifted('dumbbell-bent-over-upright-row', '2026-03-12')],
    };
    const target = day('side_delts');
    expect(idsOf(pick(upright, target))).toEqual(['dumbbell-bent-over-upright-row']);
    expect(idsOf(pick({ ...upright, avoid: ['elbow_bend'] }, target))).toEqual([
      'dumbbell-lateral-raise',
    ]);
  });

  it('names the muscle and the cause when no lift is left', () => {
    const result = pick({ avoid: ['squat', 'knee_straighten'] }, day('quads'));
    expect(idsOf(result)).toEqual([]);
    expect(result.gaps).toEqual([
      { muscle: 'quads', text: 'No lift trains quads without a movement you avoid.' },
    ]);
  });

  it('does not bring back a kept, recent or priority lift that is avoided', () => {
    const result = pick(
      {
        avoid: ['squat'],
        priorities: [first('cable-squat', 'lift')],
        lifts: [lifted('cable-squat', '2026-03-12')],
        carry: {
          fromBlockId: 'made-up',
          hardWeeks: 3,
          light: false,
          lifts: [
            { exerciseId: 'cable-squat', sets: 2, load: { kind: 'held', why: 'not_cleared' } },
          ],
        },
      },
      day('quads'),
    );
    expect(idsOf(result)).toEqual(['cable-leg-extension']);
    expect(result.gaps.map(({ text }) => text)).toContain(
      'Cable Squat is a priority, but it uses a movement you avoid (squat).',
    );
  });

  it('still picks when nobody was asked, and says so', () => {
    const result = pick({ avoid: null });
    expect(idsOf(result).length).toBeGreaterThan(0);
    expect(result.unknowns).toMatchObject([{ field: 'avoid' }]);
    expect(pick({ avoid: [] }).unknowns).toEqual([]);
  });

  it('refuses a lift nobody has tagged', () => {
    const untagged = COACH_CATALOG.filter(({ id }) => id === 'cable-squat').map((lift) => ({
      ...lift,
      id: 'made-up-squat',
    }));
    expect(rankLifts({ ...INPUT }, 'quads', untagged)).toEqual([]);
  });
});

describe('gaps', () => {
  it('says the gear is the cause when no dumbbell lift trains calves', () => {
    expect(pick({ gear: DUMBBELLS }, day('calves')).gaps).toEqual([
      { muscle: 'calves', text: 'No lift trains calves with the gear you have.' },
    ]);
  });

  it('never uses hip adduction as the quad lift', () => {
    const adduction = { lifts: [lifted('cable-hip-adduction', '2026-03-12')] };
    expect(idsOf(pick(adduction, day('quads')))).toEqual(['cable-squat']);
  });

  it('names a lift that would train a muscle from another day instead of using it', () => {
    const result = pick({}, day('upper_back'));
    expect(idsOf(result)).toEqual([]);
    expect(result.gaps[0]!.text).toContain('that fits on Day one');
  });

  it('says a gap once when two days share it', () => {
    expect(gapMuscles(pick({ gear: DUMBBELLS }, day('calves'), day('calves')))).toEqual(['calves']);
  });
});

describe('the order of the picks', () => {
  it('takes a compound first, and lets a recent load outrank it', () => {
    const chest = day('chest');
    expect(idsOf(pick({}, chest))).toEqual(['cable-chest-press']);
    const recent = { lifts: [lifted('cable-chest-fly', '2026-03-02')] };
    expect(idsOf(pick(recent, chest))).toEqual(['cable-chest-fly']);
  });

  it.each([
    ['15 days old', lifted('cable-chest-fly', '2026-03-01')],
    ['later than today', lifted('cable-chest-fly', '2026-03-17')],
    ['unreadable', lifted('cable-chest-fly', '2026-03-12', { units: 'unreadable' })],
    ['a bar total with no bar', lifted('cable-chest-fly', '2026-03-12', { units: 'shared_bar' })],
  ])('gives no credit for a load that is %s', (_name, history) => {
    expect(idsOf(pick({ lifts: [history] }, day('chest')))).toEqual(['cable-chest-press']);
  });

  it('keeps last block’s lift ahead of a recent one', () => {
    const result = pick(
      {
        lifts: [lifted('cable-chest-press', '2026-03-12')],
        carry: {
          fromBlockId: 'made-up',
          hardWeeks: 3,
          light: false,
          lifts: [
            {
              exerciseId: 'cable-chest-fly',
              sets: 2,
              load: { kind: 'find_it', start: null, topSetRir: 3 },
            },
          ],
        },
      },
      day('chest'),
    );
    expect(result.days[0]!.lifts[0]).toMatchObject({
      exerciseId: 'cable-chest-fly',
      reason: { code: 'pick_kept' },
    });
  });

  it('takes the cable lift over a free weight on a tie', () => {
    const order = rankLifts({ ...INPUT, gear: EVERYTHING }, 'chest').map(({ id }) => id);
    expect(order.indexOf('cable-incline-chest-press')).toBeLessThan(
      order.indexOf('barbell-bench-press'),
    );
    expect(order.indexOf('barbell-bench-press')).toBeLessThan(order.indexOf('cable-chest-fly'));
  });

  it('gives the same lifts whatever order the catalog is in', () => {
    const input = { ...INPUT, gear: EVERYTHING };
    const reversed = [...COACH_CATALOG].reverse();
    expect(pickLifts(input, [WHOLE_BODY], reversed)).toEqual(pickLifts(input, [WHOLE_BODY]));
  });
});

describe('priorities', () => {
  it('gives each of two priority muscles two lifts, and trains them first', () => {
    const result = pick(
      { priorities: [first('biceps'), first('triceps')] },
      day('biceps', 'triceps', 'chest'),
    );
    const { lifts } = result.days[0]!;
    expect(lifts.map(({ targets }) => targets[0])).toEqual([
      'biceps',
      'biceps',
      'triceps',
      'triceps',
      'chest',
    ]);
    expect(new Set(idsOf(result)).size).toBe(5);
    expect(result.gaps).toEqual([]);
  });

  it('counts a row for both priorities when lats and upper back come first', () => {
    const both = [first('lats'), first('upper_back')];
    const result = pick({ priorities: both }, day('lats', 'upper_back'));
    for (const muscle of ['lats', 'upper_back'] as const) {
      const count = result.days[0]!.lifts.filter(({ targets }) => targets.includes(muscle)).length;
      expect(count).toBeGreaterThanOrEqual(2);
    }
    expect(result.gaps).toEqual([]);
  });

  it('names a priority muscle that has one lift instead of two', () => {
    const result = pick(
      { gear: DUMBBELLS, priorities: [first('front_delts')] },
      day('front_delts'),
    );
    expect(idsOf(result)).toEqual(['dumbbell-shoulder-press']);
    expect(result.gaps).toEqual([
      {
        muscle: 'front_delts',
        text: 'A priority gets 2 lifts a session, and front delts has only 1 with the gear you have.',
      },
    ]);
  });

  it('blames the avoided movement when it takes both of a priority’s lifts', () => {
    const result = pick(
      { priorities: [first('triceps')], avoid: ['elbow_straighten'] },
      day('triceps'),
    );
    expect(result.gaps[0]!.text).toBe('No lift trains triceps without a movement you avoid.');
  });

  it.each(['quads', 'hamstrings', 'side_delts', 'calves', 'forearms'] as const)(
    'has two lifts for a %s priority on one unit',
    (muscle) => {
      const result = pick({ gear: ONE_UNIT, priorities: [first(muscle)] }, day(muscle));
      expect(idsOf(result)).toHaveLength(2);
      expect(result.gaps).toEqual([]);
    },
  );

  it('asks one lift of a beginner’s priority', () => {
    const result = pick({ tier: 'beginner', priorities: [first('quads')] }, day('quads'));
    expect(idsOf(result)).toEqual(['cable-squat']);
    expect(result.gaps).toEqual([]);
  });

  it('puts a priority lift on the day, first, even when another lift covers its muscle', () => {
    const result = pick(
      { priorities: [first('cable-straight-arm-pulldown', 'lift')] },
      day('chest', 'lats', 'upper_back'),
    );
    expect(idsOf(result)[0]).toBe('cable-straight-arm-pulldown');
    expect(result.days[0]!.lifts[0]!.reason.code).toBe('pick_priority');
  });

  it('names a priority lift the gear rules out', () => {
    const result = pick({ gear: ONE_UNIT, priorities: [first('vts-squat', 'lift')] });
    expect(idsOf(result)).not.toContain('vts-squat');
    expect(result.gaps).toContainEqual({
      muscle: 'quads',
      text: 'VTS Squat is a priority, but you do not have the gear for it.',
    });
  });

  it('says when it cannot read a priority', () => {
    const { unknowns } = pick({ priorities: [first('wings'), first('made-up-lift', 'lift')] });
    expect(unknowns.map(({ field }) => field)).toEqual(['priorities', 'priorities']);
  });

  it('reads a body-map name, a catalog word and a group alike', () => {
    expect(priorityMuscles([first('side_delts'), first('arms'), first('Upper Back')])).toEqual([
      'side_delts',
      'biceps',
      'triceps',
      'upper_back',
    ]);
    expect(priorityMuscles([{ ...first('chest'), level: 'maintain' }, first('strength')])).toEqual(
      [],
    );
  });
});

describe('every mix of gear, one or two avoided movements and two priorities', () => {
  const PRIORITIES = [[], [first('quads'), first('side_delts')], [first('lats'), first('glutes')]];
  const AVOIDS = MOVEMENTS.flatMap((a) => MOVEMENTS.map((b) => [a, b]));
  const GEARS = { ONE_UNIT, TWO_UNITS, WITH_BAR, ALL_FREE, EVERYTHING };

  it.each(Object.entries(GEARS))('holds with %s', (_name, gear) => {
    for (const avoid of AVOIDS) {
      for (const priorities of PRIORITIES) {
        const result = pick({ gear, avoid, priorities });
        const { lifts } = result.days[0]!;
        const ids = idsOf(result);
        expect(ids.filter((id) => LIFT_MOVEMENTS[id]!.some((m) => avoid.includes(m)))).toEqual([]);
        expect(new Set(ids).size).toBe(ids.length);
        if (!gear.bar) expect(ids.filter((id) => id.startsWith('vts-'))).toEqual([]);
        if (gear.units === 0) expect(ids.filter((id) => id.startsWith('cable-'))).toEqual([]);

        const wanted = priorityMuscles(priorities);
        const short = TITAN_MUSCLE_GROUPS.filter((muscle) => {
          const count = lifts.filter(({ targets }) => targets.includes(muscle)).length;
          return count < (wanted.includes(muscle) ? 2 : 1);
        });
        expect(new Set(gapMuscles(result))).toEqual(new Set(short));
      }
    }
  });
});
