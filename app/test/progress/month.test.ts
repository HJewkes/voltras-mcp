import { firstOfMonth, monthOf } from '../../../screens/progress/month';
import type { PastWorkoutSummary } from '../../../../src/ui/planner/types';

const workout = (on: string, sessionId = `s-${on}`) =>
  ({ sessionId, on, name: 'Upper A', sets: 9, minutes: null, isEasy: false }) as PastWorkoutSummary;

const TODAY = '2027-01-11';

test('a month is whole weeks from Monday, with the days of other months marked', () => {
  const { days } = monthOf('2027-01-01', TODAY, []);

  expect(days).toHaveLength(35);
  expect(days[0]).toMatchObject({ on: '2026-12-28', isInMonth: false });
  expect(days.at(-1)).toMatchObject({ on: '2027-01-31', isInMonth: true });
  expect(days.filter(({ isToday }) => isToday).map(({ on }) => on)).toEqual([TODAY]);
});

test('a short month and a long one both keep every day', () => {
  const inMonth = (first: string) =>
    monthOf(first, TODAY, []).days.filter((day) => day.isInMonth).length;

  expect([inMonth('2026-02-01'), inMonth('2026-08-01'), inMonth('2026-11-01')]).toEqual([
    28, 31, 30,
  ]);
});

test('two workouts on one day both count', () => {
  const both = [workout('2027-01-04', 'evening'), workout('2027-01-04', 'morning')];

  const month = monthOf('2027-01-01', TODAY, both);

  expect(month.count).toBe(2);
  expect(month.days.find(({ on }) => on === '2027-01-04')?.workouts).toEqual(both);
});

test('a workout in the days around a month is not counted in it', () => {
  expect(monthOf('2027-01-01', TODAY, [workout('2026-12-31')]).count).toBe(0);
});

test('the arrows stop at the month of today and the month of the first workout', () => {
  const workouts = [workout('2027-01-04'), workout('2026-12-02')];

  expect(monthOf(firstOfMonth(TODAY), TODAY, workouts)).toMatchObject({
    before: '2026-12-01',
    after: null,
  });
  expect(monthOf('2026-12-01', TODAY, workouts)).toMatchObject({
    before: null,
    after: '2027-01-01',
  });
});

test('with no workouts there is nowhere to go', () => {
  expect(monthOf('2027-01-01', TODAY, [])).toMatchObject({ before: null, after: null, count: 0 });
});
