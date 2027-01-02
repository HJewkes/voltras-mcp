import { describe, expect, it } from 'vitest';

import { addDays } from '../../plan/block-calendar.js';
import type { StoredSet } from '../../store/types.js';
import { movementsOf } from '../movements.js';
import type {
  LiftHistory,
  LifterReport,
  LoadScale,
  PlannedDay,
  PlannedLift,
  PlannedWeek,
  WeekChange,
  WeekInput,
  WeekProposal,
  Weekday,
} from '../types.js';
import { proposeWeekChanges } from '../week-changes.js';
import { checkYear } from './sim/cases.js';
import { checkWeek } from './sim/checks/index.js';
import { fixedRules } from './sim/fixed-rules.js';
import { musclesOf, type MovementLookup } from './sim/lift-facts.js';
import { LIFTERS, lifterNamed, type LifterName } from './sim/lifters.js';
import { dayOffset } from './sim/plan-view.js';
import { runYear } from './sim/year.js';

const WEEK_ONE = '2030-01-07';
const WEEK_TWO = addDays(WEEK_ONE, 7);
const WEEK_THREE = addDays(WEEK_ONE, 14);
const PRESS = 'cable-chest-press';
const CURL = 'cable-bicep-curl';

// --- a made-up block: three weeks, of which two are done ---

const rowOf = (exerciseId: string, rowId: string, edit: Partial<PlannedLift>): PlannedLift => ({
  rowId,
  exerciseId,
  sets: 3,
  repsLow: 8,
  repsHigh: 10,
  rir: 2,
  restSec: 105,
  weight: { lbs: 50, scale: 'each_unit' },
  ...edit,
});

type Split = Partial<Record<Weekday, readonly string[]>>;
type RowEdits = Readonly<Record<string, Partial<PlannedLift>>>;

function weekOf(index: number, split: Split, edits: RowEdits = {}): PlannedWeek {
  const days = (Object.entries(split) as [Weekday, readonly string[]][]).map(
    ([weekday, lifts]): PlannedDay => {
      const dayId = `w${index}-${weekday}`;
      const rows = lifts.map((id) => rowOf(id, `${dayId}/${id}`, edits[id] ?? {}));
      return { dayId, weekday, name: `${weekday} lifts`, lifts: rows };
    },
  );
  return { index, startsOn: addDays(WEEK_ONE, (index - 1) * 7), easy: false, days };
}

interface Lifted {
  readonly on: string;
  readonly lbs: number;
  readonly reps?: number;
  readonly rir?: number;
  readonly sets?: number;
}

function historyOf(
  exerciseId: string,
  lifted: readonly Lifted[],
  scale: LoadScale = 'each_unit',
): LiftHistory {
  const units = { bar_total: 'shared_bar', each_unit: 'separate', free_weight: 'no_unit' } as const;
  return {
    exerciseId,
    units: units[scale],
    trend: { trend: 'progressing', slopeLbsPerWeek: 2, windowDays: 21 },
    sessions: lifted.map(({ on, lbs, reps = 9, rir, sets = 3 }) => ({
      sessionId: `s-${on}`,
      on,
      top: sets === 0 ? null : { lbs, scale },
      sets: Array.from(
        { length: sets },
        (_, at): StoredSet => ({
          id: `${exerciseId}/${on}/${at}`,
          sessionId: `s-${on}`,
          startedAt: `${on}T17:00:00.000Z`,
          endedAt: `${on}T17:01:00.000Z`,
          partial: false,
          exerciseId,
          weightLbs: scale === 'bar_total' ? lbs / 2 : lbs,
          reps: [],
          capture: 'logged',
          loggedReps: reps,
          ...(rir === undefined ? {} : { statedRir: rir }),
        }),
      ),
    })),
  };
}

interface Asked extends Partial<WeekInput> {
  readonly split?: Split;
  /** Next week's rows, where they differ from the usual. */
  readonly next?: RowEdits;
  readonly nextIsEasy?: boolean;
}

function inputOf({ split = { Monday: [PRESS] }, next, nextIsEasy, ...more }: Asked): WeekInput {
  const lifts = more.lifts ?? [];
  const days = [...new Set(lifts.flatMap(({ sessions }) => sessions.map(({ on }) => on)))].sort();
  const plan = [1, 2].map((index) => weekOf(index, split));
  const dayIdOn = (on: string): string | null =>
    plan
      .flatMap((week) => week.days.map((day) => ({ week, day })))
      .find(({ week, day }) => addDays(week.startsOn, dayOffset(day.weekday!)) === on)?.day.dayId ??
    null;
  const today = more.today ?? addDays(WEEK_THREE, -1);
  return {
    today,
    tier: 'intermediate',
    tierConfidence: 'confident',
    tierSource: 'declared',
    sessionMinutes: 90,
    priorities: [],
    gear: { units: 2, bar: true, freeWeights: [] },
    avoid: [],
    returning: null,
    trainingDays: days,
    pastBlocks: [],
    plan: [...plan, { ...weekOf(3, split, next), easy: nextIsEasy ?? false }],
    finished: 2,
    done: days.map((on) => ({ dayId: dayIdOn(on), sessionId: `s-${on}`, on })),
    reports: [],
    fatigue: {
      muscles: [],
      tier: { tier: 'intermediate', confidence: 'confident' },
      currentWeekIsDeload: false,
      reEntryActive: false,
      priorDecisions: [],
      now: new Date(`${today}T20:00:00.000Z`),
    },
    answered: [],
    ...more,
    lifts,
  };
}

const ask = (asked: Asked): WeekProposal => proposeWeekChanges(inputOf(asked));

function brief({ changes }: WeekProposal): string[] {
  return changes.map((change) => {
    switch (change.kind) {
      case 'load':
        return `${change.exerciseId} ${change.to.lbs} ${change.to.scale}`;
      case 'reps':
      case 'sets':
        return `${change.exerciseId} ${change.kind} ${change.from} to ${change.to}`;
      case 'swap':
        return `${change.from} out`;
      default:
        return change.kind;
    }
  });
}

const codesOf = ({ kept }: WeekProposal): string[] => kept.map(({ code }) => code);

/** Both weeks of the press at 50 lb, the second as told. */
const pressed = (last: Partial<Lifted> = {}): LiftHistory =>
  historyOf(PRESS, [
    { on: WEEK_ONE, lbs: 50 },
    { on: WEEK_TWO, lbs: 50, ...last },
  ]);

describe('the load', () => {
  it('goes up when most sets reached the top of the range', () => {
    expect(brief(ask({ lifts: [pressed({ reps: 10 })] }))).toEqual([`${PRESS} 55 each_unit`]);
  });

  it('goes down when most sets fell short, and stays in between', () => {
    expect(brief(ask({ lifts: [pressed({ reps: 6 })] }))).toEqual([`${PRESS} 45 each_unit`]);
    expect(ask({ lifts: [pressed()] }).changes).toEqual([]);
  });

  it('takes the place of an estimate nobody has lifted', () => {
    const next = { [PRESS]: { weight: { lbs: 60, scale: 'each_unit' } } } as const;
    const { changes } = ask({ lifts: [pressed()], next });

    expect(changes).toMatchObject([
      { kind: 'load', to: { lbs: 50, from: { on: WEEK_TWO, liftedLbs: 50 } } },
    ]);
  });

  it('steps a shared bar by the total, and keeps it even', () => {
    const bar = (reps: number): LiftHistory =>
      historyOf('vts-row', [{ on: WEEK_TWO, lbs: 140, reps }], 'bar_total');
    const split = { Monday: ['vts-row'] };
    const next = { 'vts-row': { weight: { lbs: 140, scale: 'bar_total' } } } as const;

    expect(brief(ask({ lifts: [bar(10)], split, next }))).toEqual(['vts-row 144 bar_total']);
    expect(brief(ask({ lifts: [bar(5)], split, next }))).toEqual(['vts-row 134 bar_total']);
  });

  it('rises by 10 lb on a unit at most in one week', () => {
    const lifts = [
      historyOf(PRESS, [
        { on: WEEK_ONE, lbs: 50 },
        { on: WEEK_TWO, lbs: 57, reps: 10 },
      ]),
    ];
    const proposal = ask({ lifts });

    expect(brief(proposal)).toEqual([`${PRESS} 60 each_unit`]);
    expect(proposal.changes[0].reason.numbers).toEqual(['mostLoadRisePerWeekLbsPerUnit']);
  });

  it('goes up in the first week of a block, though the one before ended easy', () => {
    const lifts = [
      historyOf(PRESS, [
        { on: addDays(WEEK_ONE, -14), lbs: 50 },
        { on: addDays(WEEK_ONE, -7), lbs: 25, reps: 5 },
        { on: WEEK_ONE, lbs: 50, reps: 10 },
      ]),
    ];
    const proposal = ask({ lifts, finished: 1, today: addDays(WEEK_TWO, -1) });

    expect(brief(proposal)).toEqual([`${PRESS} 55 each_unit`]);
  });

  it('stays after a missed day, which is not a failed one', () => {
    const lifts = [historyOf(PRESS, [{ on: WEEK_ONE, lbs: 50, reps: 10 }])];
    const proposal = ask({ lifts });

    expect(proposal.changes).toEqual([]);
    expect(codesOf(proposal)).toContain('missed_day_keeps_loads');
  });

  it('goes down after a workout that was started with no set of the lift done', () => {
    expect(brief(ask({ lifts: [pressed({ sets: 0 })] }))).toEqual([`${PRESS} 45 each_unit`]);
  });

  it('is not judged by a week the lifter agreed to take easy', () => {
    const next = { [PRESS]: { weight: { lbs: 50, scale: 'each_unit' } } } as const;
    const answered = [{ key: `easy/${WEEK_TWO}/session/chest/s-x`, response: 'accepted' as const }];
    const lifts = [pressed({ lbs: 25, reps: 10 })];

    expect(ask({ lifts, next, answered }).changes).toEqual([]);
    expect(brief(ask({ lifts, next }))).toEqual([`${PRESS} 30 each_unit`]);
  });

  it('is left alone when the setup cannot be read, or the days have different loads', () => {
    const unreadable = { ...pressed({ reps: 10 }), units: 'unreadable' as const };
    expect(codesOf(ask({ lifts: [unreadable] }))).toEqual(['setup_unreadable']);

    const split = { Monday: [PRESS], Thursday: [PRESS] };
    const base = inputOf({ lifts: [pressed({ reps: 10 })], split });
    const [monday, thursday] = base.plan[2].days;
    const light = { ...thursday.lifts[0], weight: { lbs: 40, scale: 'each_unit' } } as const;
    const week = { ...base.plan[2], days: [monday, { ...thursday, lifts: [light] }] };
    const proposal = proposeWeekChanges({ ...base, plan: [base.plan[0], base.plan[1], week] });

    expect(proposal.changes).toEqual([]);
    expect(codesOf(proposal)).toContain('load_differs_by_day');
  });
});

describe('a load step over a tenth of the load', () => {
  const DUMBBELL = 'dumbbell-curl';
  const BAR = 'vts-row';
  // Intermediate ranges: 5 to 10 for a press or a row, 10 to 15 for a curl.
  const at = (
    exerciseId: string,
    scale: LoadScale,
    lbs: number,
    range: { low: number; high: number },
    planned = lbs,
  ): WeekInput => {
    const split = { Monday: [exerciseId] };
    const history = historyOf(exerciseId, [{ on: WEEK_TWO, lbs, reps: range.high }], scale);
    const sessions = history.sessions.map((session) => ({
      ...session,
      sets: session.sets.map((set) =>
        scale === 'free_weight' ? { ...set, loadBasis: 'dumbbell_each' as const } : set,
      ),
    }));
    const base = inputOf({ lifts: [{ ...history, sessions }], split });
    const reps = { repsLow: range.low, repsHigh: range.high };
    const edit = (week: PlannedWeek): PlannedWeek => ({
      ...week,
      days: week.days.map((one) => ({
        ...one,
        lifts: one.lifts.map((row) => ({ ...row, ...reps, weight: { lbs: planned, scale } })),
      })),
    });
    return { ...base, plan: base.plan.map(edit) };
  };
  const MID = { low: 6, high: 8 };
  const CURL_MID = { low: 10, high: 12 };

  it.each([
    ['one unit', PRESS, 'each_unit', 51, 49, 56, MID],
    ['a shared bar', BAR, 'bar_total', 42, 38, 46, MID],
    ['dumbbells', DUMBBELL, 'free_weight', 51, 49, 56, CURL_MID],
  ] as const)(
    'waits for one more rep, on %s',
    (_what, id, scale, fineLbs, coarseLbs, steppedLbs, range) => {
      expect(brief(proposeWeekChanges(at(id, scale, fineLbs, range)))).toEqual([
        `${id} ${steppedLbs} ${scale}`,
      ]);
      const coarse = proposeWeekChanges(at(id, scale, coarseLbs, range));
      expect(brief(coarse)).toEqual([`${id} reps ${range.high} to ${range.high + 1}`]);
      expect(coarse.changes[0].reason.numbers).toContain('coarseLoadStepShare');
    },
  );

  it('is not over at exactly a tenth', () => {
    expect(brief(proposeWeekChanges(at(PRESS, 'each_unit', 50, MID)))).toEqual([
      `${PRESS} 55 each_unit`,
    ]);
  });

  it.each([
    ['one unit', PRESS, 'each_unit', 30, 35, { low: 8, high: 10 }, -3],
    ['a shared bar', BAR, 'bar_total', 30, 34, { low: 8, high: 10 }, -3],
    ['dumbbells', DUMBBELL, 'free_weight', 30, 35, { low: 13, high: 15 }, -3],
  ] as const)(
    'comes at the top of the range, with the reps back at the bottom, on %s',
    (_what, id, scale, lbs, to, range, repsBy) => {
      expect(proposeWeekChanges(at(id, scale, lbs, range)).changes).toMatchObject([
        { kind: 'load', to: { lbs: to }, repsBy },
      ]);
    },
  );

  it('still rises by 10 lb on a unit at most in one week', () => {
    const base = at(PRESS, 'each_unit', 40, { low: 5, high: 10 });
    const before = historyOf(PRESS, [{ on: WEEK_ONE, lbs: 32 }]).sessions;
    const [history] = base.lifts;
    const lifts = [{ ...history, sessions: [...before, ...history.sessions] }];

    expect(brief(proposeWeekChanges({ ...base, lifts }))).toEqual([`${PRESS} 42 each_unit`]);
  });

  it('adds the rep along with a load that corrects the estimate', () => {
    expect(proposeWeekChanges(at(PRESS, 'each_unit', 30, MID, 35)).changes).toMatchObject([
      { kind: 'load', to: { lbs: 30 }, repsBy: 1 },
    ]);
  });

  it('adds neither in a return, in an easy week, or after pain', () => {
    const base = at(PRESS, 'each_unit', 30, MID);
    const [one, two, three] = base.plan;
    const back = { ...base, fatigue: { ...base.fatigue, reEntryActive: true } };
    const easy = { ...base, plan: [one, two, { ...three, easy: true }] };
    const pain: LifterReport = { kind: 'joint', exerciseId: PRESS, sharp: false, on: WEEK_TWO };

    for (const input of [back, easy, { ...base, reports: [pain] }]) {
      expect(proposeWeekChanges(input).changes).toEqual([]);
    }
  });

  it('goes on from the reps really trained, on the day they were trained', () => {
    const split = { Monday: [PRESS], Thursday: [PRESS] };
    const thursday = addDays(WEEK_TWO, 3);
    const lifts = [historyOf(PRESS, [{ on: thursday, lbs: 30, reps: 9 }])];
    const next = { [PRESS]: { weight: { lbs: 30, scale: 'each_unit' }, repsHigh: 8 } } as const;
    const base = inputOf({ lifts, split, next });
    const trained = base.plan[1].days.map((one) => ({
      ...one,
      lifts: one.lifts.map((row) => ({ ...row, repsHigh: 9 })),
    }));
    const plan = [base.plan[0], { ...base.plan[1], days: trained }, base.plan[2]];

    expect(proposeWeekChanges({ ...base, plan }).changes).toMatchObject([
      { kind: 'reps', dayId: 'w3-Thursday', from: 8, to: 10 },
    ]);
  });
});

describe('coming back from a break', () => {
  const before = addDays(WEEK_TWO, -21);
  const lifts = [
    historyOf(PRESS, [
      { on: before, lbs: 100 },
      { on: WEEK_TWO, lbs: 80, reps: 10 },
    ]),
  ];

  it('goes up by the climb back, not by the ordinary step', () => {
    const { changes } = ask({ lifts });

    expect(changes).toMatchObject([
      { kind: 'load', to: { lbs: 90, from: { rule: 'climb_back' } } },
    ]);
  });

  it('never passes the load from before the break', () => {
    const past = [
      historyOf(PRESS, [
        { on: before, lbs: 100 },
        { on: WEEK_TWO, lbs: 100, reps: 10 },
      ]),
    ];
    const loads = ask({ lifts: past }).changes.map((c) => (c.kind === 'load' ? c.to.lbs : 0));
    expect(Math.max(0, ...loads)).toBeLessThanOrEqual(100);
  });

  it('holds the climb while the muscle is still sore', () => {
    const reports: LifterReport[] = [
      { kind: 'recovery', muscle: 'chest', value: 'still_sore', on: WEEK_TWO },
    ];
    const next = { [PRESS]: { weight: { lbs: 80, scale: 'each_unit' } } } as const;
    expect(brief(ask({ lifts, next, reports }))).toEqual([`${PRESS} sets 3 to 2`]);
  });

  it('asks for no old load after a long break', () => {
    const long = [
      historyOf(PRESS, [
        { on: addDays(WEEK_TWO, -200), lbs: 100 },
        { on: WEEK_TWO, lbs: 30, reps: 10 },
      ]),
    ];
    expect(brief(ask({ lifts: long }))).toEqual([`${PRESS} 30 each_unit`]);
  });

  it('scales down a lift left out on its own while others were trained', () => {
    const split = { Monday: [PRESS, CURL] };
    const gone = historyOf(PRESS, [{ on: addDays(WEEK_ONE, -5), lbs: 50 }]);
    const curled = [-12, -5, 0, 7].map((at) => ({ on: addDays(WEEK_ONE, at), lbs: 50 }));
    const proposal = ask({ lifts: [gone, historyOf(CURL, curled)], split });

    expect(proposal.changes).toMatchObject([
      { exerciseId: PRESS, to: { lbs: 40, from: { rule: 'lift_gap' } } },
    ]);
  });
});

describe('reps and sets', () => {
  const recovered: LifterReport[] = [
    { kind: 'recovery', muscle: 'chest', value: 'recovered_on_time', on: WEEK_TWO },
  ];
  const hard = [pressed({ reps: 10, rir: 0 })];

  it('adds a rep in place of weight at 15 reps and over', () => {
    const base = inputOf({ lifts: [pressed({ reps: 15 })] });
    const high = (week: PlannedWeek): PlannedWeek => ({
      ...week,
      days: week.days.map((day) => ({
        ...day,
        lifts: day.lifts.map((row) => ({ ...row, repsLow: 12, repsHigh: 15 })),
      })),
    });
    const proposal = proposeWeekChanges({ ...base, plan: base.plan.map(high) });

    expect(brief(proposal)).toEqual([`${PRESS} reps 15 to 16`]);
  });

  it('adds a rep when a unit is already at its heaviest', () => {
    const top = { lbs: 200, scale: 'each_unit' } as const;
    const lifts = [
      historyOf(PRESS, [
        { on: WEEK_ONE, lbs: 200 },
        { on: WEEK_TWO, lbs: 200, reps: 10 },
      ]),
    ];
    expect(brief(ask({ lifts, next: { [PRESS]: { weight: top } } }))).toEqual([
      `${PRESS} reps 10 to 11`,
    ]);
  });

  it('adds a set after hard sets and a good recovery', () => {
    expect(brief(ask({ lifts: hard, reports: recovered }))).toEqual([`${PRESS} sets 3 to 4`]);
  });

  it('asks about recovery when nobody has said, and adds nothing', () => {
    const { changes, unknowns } = ask({ lifts: hard });

    expect(changes).toEqual([]);
    expect(unknowns.map(({ field }) => field)).toEqual(['recovery/chest']);
  });

  it.each([
    ['the lift is at its most sets', { next: { [PRESS]: { sets: 4 } } }],
    ['the day has no time left', { sessionMinutes: 10 }],
    ['the lifter is a beginner', { tier: 'beginner' as const }],
    ['the lifter is coming back', { reEntry: true }],
  ])('adds no set when %s', (_why, { reEntry, ...edit }: Asked & { reEntry?: boolean }) => {
    const base = inputOf({ lifts: hard, reports: recovered, ...edit });
    const fatigue = { ...base.fatigue, reEntryActive: reEntry ?? false };

    expect(brief(proposeWeekChanges({ ...base, fatigue })).join()).not.toContain('sets');
  });

  it('gives one lift a muscle the extra set', () => {
    const split = { Monday: [PRESS, 'cable-chest-fly'] };
    const fly = { ...hard[0], exerciseId: 'cable-chest-fly' };
    expect(musclesOf('cable-chest-fly')).toEqual(musclesOf(PRESS));

    expect(brief(ask({ lifts: [...hard, fly], split, reports: recovered }))).toEqual([
      `${PRESS} sets 3 to 4`,
    ]);
  });

  it('takes a set off, and adds no weight, when the muscle was still sore', () => {
    const reports: LifterReport[] = [
      { kind: 'recovery', muscle: 'chest', value: 'still_sore', on: WEEK_TWO },
    ];
    expect(brief(ask({ lifts: [pressed({ reps: 10 })], reports }))).toEqual([
      `${PRESS} sets 3 to 2`,
    ]);
  });

  it('says "were" of a muscle with a plural name', () => {
    const squat = { ...pressed(), exerciseId: 'cable-squat' };
    const reports: LifterReport[] = [
      { kind: 'recovery', muscle: 'quads', value: 'still_sore', on: WEEK_TWO },
    ];
    const { changes } = ask({ lifts: [squat], split: { Monday: ['cable-squat'] }, reports });

    expect(changes[0]?.reason.text).toContain('Your quads were still sore');
  });
});

describe('a sore muscle whose lift is planned below what was just lifted', () => {
  const reports: LifterReport[] = [
    { kind: 'recovery', muscle: 'chest', value: 'still_sore', on: WEEK_TWO },
  ];
  const climbed = pressed({ lbs: 55, reps: 10 });
  const FLY = 'cable-chest-fly';

  it('stays at what was lifted, and does not fall back to the plan', () => {
    const { changes } = ask({ lifts: [climbed], reports });

    expect(changes).toMatchObject([
      { kind: 'load', to: { lbs: 55 }, reason: { code: 'load_waits_for_soreness' } },
    ]);
  });

  it('leaves the set less to another lift for the muscle that would go up', () => {
    const fly = { ...pressed({ reps: 10 }), exerciseId: FLY };
    const proposal = ask({ lifts: [climbed, fly], split: { Monday: [PRESS, FLY] }, reports });

    expect(brief(proposal).sort()).toEqual([`${FLY} sets 3 to 2`, `${PRESS} 60 each_unit`]);
  });

  it('does a set less when the lift hurt too', () => {
    const hurt: LifterReport = { kind: 'joint', exerciseId: PRESS, sharp: false, on: WEEK_TWO };

    expect(brief(ask({ lifts: [climbed], reports: [...reports, hurt] }))).toEqual([
      `${PRESS} sets 3 to 2`,
    ]);
  });
});

describe('a load that is clearly too light', () => {
  const sore: LifterReport = {
    kind: 'recovery',
    muscle: 'chest',
    value: 'still_sore',
    on: WEEK_TWO,
  };
  const light = pressed({ reps: 10, rir: 5 });
  const FEWER = [`${PRESS} sets 3 to 2`];

  it('goes up, and keeps its sets, though the muscle was still sore', () => {
    const proposal = ask({ lifts: [light], reports: [sore] });

    expect(brief(proposal)).toEqual([`${PRESS} 55 each_unit`]);
    expect(proposal.changes[0]?.reason).toMatchObject({
      code: 'load_too_light',
      numbers: ['repsLeftWhenTooLight'],
    });
  });

  it.each([
    ['only 4 reps were left', pressed({ reps: 10, rir: 4 })],
    ['nobody said how many were left', pressed({ reps: 10 })],
    ['the sets ended below the top of the range', pressed({ reps: 9, rir: 6 })],
  ])('does not count when %s', (_why, lift) => {
    expect(brief(ask({ lifts: [lift], reports: [sore] }))).toEqual(FEWER);
  });

  it('does not count when one set of three was harder', () => {
    const [first, last] = light.sessions;
    const sets = last!.sets.map((set, at) => (at === 2 ? { ...set, statedRir: 3 } : set));
    const lifts = [{ ...light, sessions: [first!, { ...last!, sets }] }];

    expect(brief(ask({ lifts, reports: [sore] }))).toEqual(FEWER);
  });

  it('gives the set less to another lift for the sore muscle', () => {
    const fly = { ...pressed(), exerciseId: 'cable-chest-fly' };
    const split = { Monday: [PRESS, 'cable-chest-fly'] };
    const changes = brief(ask({ lifts: [light, fly], split, reports: [sore] }));

    expect([...changes].sort()).toEqual(['cable-chest-fly sets 3 to 2', `${PRESS} 55 each_unit`]);
  });

  it('adds no weight after pain on the lift', () => {
    const hurt: LifterReport = { kind: 'joint', exerciseId: PRESS, sharp: false, on: WEEK_TWO };

    expect(brief(ask({ lifts: [light], reports: [sore, hurt] }))).toEqual(FEWER);
  });

  it('adds no weight while the lifter is coming back', () => {
    const base = inputOf({ lifts: [light], reports: [sore] });
    const fatigue = { ...base.fatigue, reEntryActive: true };

    expect(brief(proposeWeekChanges({ ...base, fatigue }))).toEqual(FEWER);
  });
});

describe('an easy week', () => {
  const ids = [WEEK_ONE, addDays(WEEK_ONE, 3), WEEK_TWO].map((on) => `s-${on}`);
  const tired = (muscle: string) =>
    ({
      muscle,
      state: 'confirmed',
      confirmedAt: `${WEEK_TWO}T17:00:00.000Z`,
      evidence: [{ exerciseId: PRESS, sessionIds: [ids[0], ids[1], ids[2]], reasoning: 'made up' }],
    }) as const;
  const split = { Monday: [PRESS, CURL] };
  const lifts = [pressed({ reps: 10 }), { ...pressed({ reps: 10 }), exerciseId: CURL }];
  const withTired = (...muscles: string[]): WeekInput => {
    const base = inputOf({ lifts, split });
    return { ...base, fatigue: { ...base.fatigue, muscles: muscles.map(tired) } };
  };

  it('is offered as a session for one tired muscle, which then gets no heavier', () => {
    const proposal = proposeWeekChanges(withTired('chest'));

    expect(proposal.changes[0]).toMatchObject({ kind: 'easy', scope: 'session' });
    expect(brief(proposal)).toEqual(['easy', `${CURL} 55 each_unit`]);
  });

  it('is offered as half a week for two', () => {
    const { changes } = proposeWeekChanges(withTired('chest', 'biceps'));
    expect(changes).toMatchObject([{ kind: 'easy', scope: 'half_week' }]);
  });

  describe('of half the week', () => {
    const SHOULDER = 'cable-lateral-raise';
    const calm = historyOf(SHOULDER, [
      { on: WEEK_ONE, lbs: 50, reps: 10 },
      { on: WEEK_TWO, lbs: 50, reps: 10 },
    ]);
    const askOn = (week: Split, answered: WeekInput['answered'] = []): WeekInput => {
      const base = inputOf({ lifts: [...lifts, calm], split: week, answered });
      const muscles = ['chest', 'biceps'].map(tired);
      return { ...base, fatigue: { ...base.fatigue, muscles } };
    };

    it('holds every lift on its days, and no other', () => {
      const onEasyDay = { Monday: [PRESS, CURL, SHOULDER], Thursday: [PRESS] };
      const onHardDay = { Monday: [PRESS, CURL], Thursday: [SHOULDER] };

      expect(brief(proposeWeekChanges(askOn(onEasyDay)))).toEqual(['easy']);
      expect(brief(proposeWeekChanges(askOn(onHardDay)))).toEqual([
        'easy',
        `${SHOULDER} 55 each_unit`,
      ]);
    });

    it('lets the rested lifts go on once it is turned down', () => {
      const week = { Monday: [PRESS, CURL, SHOULDER], Thursday: [PRESS] };
      const [easy] = proposeWeekChanges(askOn(week)).changes;
      const answered = [{ key: easy!.key, response: 'declined' as const }];

      expect(brief(proposeWeekChanges(askOn(week, answered)))).toEqual([
        `${SHOULDER} 55 each_unit`,
      ]);
    });
  });

  it('is not offered during a return, when light weeks are planned', () => {
    const base = withTired('chest');
    const fatigue = { ...base.fatigue, reEntryActive: true };
    expect(brief(proposeWeekChanges({ ...base, fatigue }))).not.toContain('easy');
  });

  it('keeps its loads when it was planned', () => {
    const proposal = ask({ lifts, split, nextIsEasy: true });

    expect(proposal.changes).toEqual([]);
    expect(codesOf(proposal)).toContain('easy_week_next');
  });
});

describe('a swap', () => {
  const joint = (on: string, sharp = false): LifterReport => ({
    kind: 'joint',
    exerciseId: PRESS,
    sharp,
    on,
  });
  const swapIn = ({ changes }: WeekProposal) =>
    changes.find((change) => change.kind === 'swap') as Extract<WeekChange, { kind: 'swap' }>;

  it('waits for a second joint report: the first gets a note and no added weight', () => {
    const proposal = ask({ lifts: [pressed({ reps: 10 })], reports: [joint(WEEK_TWO)] });

    expect(proposal.changes).toEqual([]);
    expect(codesOf(proposal)).toEqual(['joint_first_report']);
  });

  it.each([
    ['a second joint report', [joint(WEEK_ONE), joint(WEEK_TWO)]],
    ['one sharp pain', [joint(WEEK_TWO, true)]],
  ])('after %s goes to another joint action for the same muscles', (_why, reports) => {
    const swap = swapIn(ask({ lifts: [pressed({ reps: 10 })], reports }));

    expect(musclesOf(swap.to)).toEqual(musclesOf(PRESS));
    expect(movementsOf(swap.to)).not.toEqual(expect.arrayContaining([...movementsOf(PRESS)!]));
    expect(swap.load.kind).toBe('find_it');
  });

  it('trains every muscle the old lift did, and no other', () => {
    const split = { Monday: ['cable-row', CURL, 'cable-lateral-raise'] };
    const reports: LifterReport[] = [{ kind: 'dislike', exerciseId: 'cable-row', on: WEEK_TWO }];

    expect(musclesOf(swapIn(ask({ split, reports })).to)).toEqual(['lats', 'upper_back']);
  });

  it('for sharp pain is offered in an easy week and during a return too', () => {
    const lifts = [pressed()];
    const reports = [joint(WEEK_TWO, true)];
    const base = inputOf({ lifts, reports });
    const fatigue = { ...base.fatigue, reEntryActive: true };

    expect(swapIn(ask({ lifts, reports, nextIsEasy: true }))).toBeDefined();
    expect(swapIn(proposeWeekChanges({ ...base, fatigue }))).toBeDefined();
  });

  it('offers no load on a lift with sharp pain when nothing can replace it', () => {
    const gear = { units: 0, bar: false, freeWeights: [] } as const;
    const reports = [joint(WEEK_TWO, true)];
    const proposal = ask({ lifts: [pressed({ reps: 10 })], reports, gear });

    expect(proposal.changes).toEqual([]);
    expect(codesOf(proposal)).toEqual(['no_swap_sharp']);
  });

  it('starts from the new lift’s own recent load when it has one', () => {
    const reports: LifterReport[] = [{ kind: 'dislike', exerciseId: PRESS, on: WEEK_TWO }];
    const split = { Monday: [PRESS], Tuesday: [CURL], Friday: ['cable-row', 'cable-squat'] };
    const first = swapIn(ask({ lifts: [pressed()], split, reports }));
    const recent = historyOf(first.to, [{ on: WEEK_TWO, lbs: 35 }]);
    const again = swapIn(ask({ lifts: [pressed(), recent], split, reports }));

    expect(again).toMatchObject({ to: first.to, load: { kind: 'known', lbs: 35 } });
  });

  it('for a stall is offered only when the lifter asks', () => {
    const trend = { trend: 'flat', slopeLbsPerWeek: 0, windowDays: 21 } as const;
    const lifts = [{ ...pressed(), trend }];
    const split = { Monday: [PRESS, CURL, 'cable-row'] };
    const reports: LifterReport[] = [{ kind: 'swap_request', exerciseId: PRESS, on: WEEK_TWO }];

    expect(codesOf(ask({ lifts, split }))).toContain('stall_waits');
    expect(swapIn(ask({ lifts, split }))).toBeUndefined();
    expect(swapIn(ask({ lifts, split, reports })).reason.code).toBe('swap_stall');
    const rising = ask({ lifts: [pressed()], split, reports });
    expect(codesOf(rising)).toContain('swap_not_needed');
  });

  it('for taste stops at a third of the lifts', () => {
    const split = { Monday: [PRESS, CURL, 'cable-lateral-raise'] };
    const reports = [PRESS, CURL].map(
      (exerciseId): LifterReport => ({ kind: 'dislike', exerciseId, on: WEEK_TWO }),
    );
    const proposal = ask({ lifts: [], split, reports });

    expect(brief(proposal)).toEqual([`${PRESS} out`]);
    expect(codesOf(proposal)).toContain('swap_limit');
  });

  it('asks about gear before it offers anything', () => {
    const reports = [joint(WEEK_TWO, true)];
    const { changes, unknowns } = ask({ lifts: [pressed()], reports, gear: null });

    expect(changes).toEqual([]);
    expect(unknowns.map(({ field }) => field)).toEqual(['gear']);
  });
});

describe('what is offered at all', () => {
  const lifts = [pressed({ reps: 10 })];

  it('is nothing while the lifter is not cleared to train', () => {
    const clearance = { answer: 'not_yet', answeredOn: WEEK_TWO } as const;
    const proposal = ask({ lifts, clearance });

    expect(proposal.changes).toEqual([]);
    expect(codesOf(proposal)).toEqual(['not_cleared']);
  });

  it('is not the same change again after a no', () => {
    const [{ key }] = ask({ lifts }).changes;
    expect(ask({ lifts, answered: [{ key, response: 'declined' }] }).changes).toEqual([]);
  });

  it('is only the missed days once the new week is being trained', () => {
    const split = { Monday: [PRESS], Wednesday: [CURL] };
    const base = inputOf({ lifts, split, today: addDays(WEEK_THREE, 3) });
    const walkIn = { dayId: 'w3-Wednesday', sessionId: 's-new', on: addDays(WEEK_THREE, 2) };
    const { changes } = proposeWeekChanges({ ...base, done: [...base.done, walkIn] });

    expect(changes).toMatchObject([{ kind: 'move_day', dayId: 'w3-Monday' }]);
  });
});

// --- the simulator ---

const LONG = process.env.COACH_SIM_LONG === '1';
const SEEDS = LONG ? 200 : 2;
const TIMEOUT = { timeout: LONG ? 900_000 : 15_000 };
const RULES = { draftBlock: fixedRules.draftBlock, proposeWeekChanges };
const movementOf: MovementLookup = (id) => movementsOf(id)?.[0];

describe('every simulated lifter', () => {
  it.each(LIFTERS)('passes the checks, for $name', TIMEOUT, (lifter) => {
    for (let seed = 1; seed <= SEEDS; seed += 1) {
      const run = runYear(lifter, RULES, { seed, weeks: 24 });
      expect(checkYear(run, movementOf), `seed ${seed}`).toEqual([]);
    }
  });

  /** The made-up lifters never complain, so the complaints are added to weeks they trained. */
  const withComplaints = (input: WeekInput): WeekInput => {
    const week = input.plan.find(({ index }) => index === input.finished + 1);
    const ids = [
      ...new Set(week?.days.flatMap((d) => d.lifts.map(({ exerciseId }) => exerciseId))),
    ];
    const on = input.done.at(-1)?.on ?? input.today;
    const complaints = ids.slice(0, 3).map((exerciseId, at): LifterReport => {
      if (at === 0) return { kind: 'joint', exerciseId, sharp: true, on };
      return { kind: at === 1 ? 'dislike' : 'swap_request', exerciseId, on };
    });
    return { ...input, reports: [...input.reports, ...complaints] };
  };

  const NAMES: LifterName[] = ['beginner', 'one-unit', 'shared-bar', 'returns-after-six-weeks'];

  it.each(NAMES)('passes them with pain and dislikes added, for %s', TIMEOUT, (name) => {
    const { proposals } = runYear(lifterNamed(name), RULES, { seed: 1, weeks: 24 });
    const cases = proposals.map(({ input }) => {
      const complained = withComplaints(input);
      return { input: complained, proposal: proposeWeekChanges(complained), movementOf };
    });
    const kinds = cases.flatMap(({ proposal }) => proposal.changes.map(({ kind }) => kind));

    expect(kinds).toContain('swap');
    expect(cases.flatMap(checkWeek)).toEqual([]);
  });
});
