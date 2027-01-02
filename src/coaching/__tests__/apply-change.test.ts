import { describe, expect, it } from 'vitest';

import { applyChange } from '../apply-change.js';
import type { PlannedLift, PlannedWeek, WeekChange, Weekday } from '../types.js';

const PRESS = 'cable-chest-press';
const CURL = 'cable-bicep-curl';

const rowOf = (rowId: string, exerciseId: string, edit: Partial<PlannedLift> = {}) => ({
  rowId,
  exerciseId,
  sets: 4,
  repsLow: 8,
  repsHigh: 10,
  rir: 1,
  restSec: 90,
  weight: { lbs: 51, scale: 'each_unit' as const },
  ...edit,
});

const WEEKDAYS: readonly Weekday[] = ['Thursday', 'Monday', 'Saturday'];

/** Three days, not in date order, each with a press and a curl. */
const WEEK: PlannedWeek = {
  index: 2,
  startsOn: '2030-01-07',
  easy: false,
  days: WEEKDAYS.map((weekday) => ({
    dayId: weekday,
    weekday,
    name: weekday,
    lifts: [rowOf(`${weekday}/press`, PRESS), rowOf(`${weekday}/curl`, CURL)],
  })),
};

type Offer<C = WeekChange> = C extends WeekChange
  ? Omit<C, 'key' | 'reason' | 'evidence' | 'basedOn'>
  : never;

const MADE_UP = { code: 'made_up', text: 'Made up.', numbers: [] };

const apply = (offer: Offer, week = WEEK): PlannedWeek => {
  const change = { ...offer, key: 'k', reason: MADE_UP, evidence: [], basedOn: 'b' } as WeekChange;
  return applyChange(week, change, { tier: 'intermediate' });
};

const changedRows = (after: PlannedWeek): string[] => {
  const before = new Map(WEEK.days.flatMap(({ lifts }) => lifts.map((row) => [row.rowId, row])));
  return after.days
    .flatMap(({ lifts }) => lifts)
    .filter((row) => JSON.stringify(row) !== JSON.stringify(before.get(row.rowId)))
    .map(({ rowId }) => rowId);
};

describe('an easier stretch', () => {
  it.each([
    ['session', ['Monday/press']],
    ['half_week', ['Thursday/press', 'Thursday/curl', 'Monday/press', 'Monday/curl']],
    ['week', WEEKDAYS.flatMap((day) => [`${day}/press`, `${day}/curl`])],
  ] as const)('of a %s eases the tired lift, or every lift past one session', (scope, rows) => {
    expect(changedRows(apply({ kind: 'easy', scope, muscles: ['chest'] }))).toEqual(rows);
  });

  it('halves the sets, reps and load, rounded down', () => {
    const after = apply({ kind: 'easy', scope: 'week', muscles: ['chest'] });

    expect(after.days[0]!.lifts[0]).toMatchObject({
      sets: 2,
      repsLow: 4,
      repsHigh: 5,
      weight: { lbs: 25, scale: 'each_unit' },
    });
  });

  it('never halves a weight that does not say what it counts', () => {
    const weight = { lbs: 100, scale: null };
    const [day] = WEEK.days;
    const week = { ...WEEK, days: [{ ...day!, lifts: [rowOf('old', PRESS, { weight })] }] };

    const after = apply({ kind: 'easy', scope: 'week', muscles: ['chest'] }, week);

    expect(after.days[0]!.lifts[0]).toMatchObject({ sets: 2, weight });
  });
});

describe('a swap after an easier stretch', () => {
  it('brings the new lift in lighter on the easy days only', () => {
    const from = { rule: 'last_working_sets', on: '2030-01-01', liftedLbs: 40 } as const;
    const load = { kind: 'known', lbs: 40, scale: 'each_unit', from } as const;
    const offer = { kind: 'swap', from: PRESS, to: 'cable-chest-fly', load } as const;
    const change = { ...offer, key: 'k', evidence: [], basedOn: 'b', reason: MADE_UP } as const;
    const alreadyEasy = { scope: 'half_week', muscles: ['chest', 'biceps'] } as const;

    const after = applyChange(WEEK, change, { tier: 'intermediate', alreadyEasy });

    expect(after.days.map(({ lifts }) => lifts[0]!.weight?.lbs)).toEqual([20, 20, 40]);
  });
});

describe('one row', () => {
  it('gets the added set when the day holds the lift twice', () => {
    const [day] = WEEK.days;
    const lifts = [rowOf('top', PRESS, { sets: 1 }), rowOf('rest', PRESS, { sets: 3 })];
    const week = { ...WEEK, days: [{ ...day!, lifts }] };
    const offer = { kind: 'sets', exerciseId: PRESS, dayId: day!.dayId, from: 3, to: 4 } as const;

    expect(apply(offer, week).days[0]!.lifts.map(({ sets }) => sets)).toEqual([1, 4]);
  });
});

describe('a moved day', () => {
  it('takes the weekday of its new date', () => {
    const after = apply({ kind: 'move_day', dayId: 'Monday', to: '2030-01-09' });

    expect(after.days.map(({ weekday }) => weekday)).toEqual(['Thursday', 'Wednesday', 'Saturday']);
  });

  it('cannot leave its week', () => {
    expect(() => apply({ kind: 'move_day', dayId: 'Monday', to: '2030-01-14' })).toThrow(/week/);
  });
});
