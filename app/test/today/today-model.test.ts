import { createMadeUpSource } from '../../../src/ui/planner/made-up/source';
import type {
  DoneSet,
  LiftDay,
  PlanDay,
  TodayLift,
  TodayNews,
  TodayView,
} from '../../../src/ui/planner/types';
import {
  changedText,
  isReasonOnCard,
  liftDayText,
  pageOf,
  readAsOf,
  shortText,
  skipText,
  startLbs,
  subOf,
  trendOf,
  weekTitle,
} from '../../screens/today/today-model';

const EACH = { scale: 'each_unit', reads: 'each_unit' } as const;
const BAR = { scale: 'bar_total', reads: 'bar_total' } as const;
const set = (lbs: number | null, reps = 10): DoneSet => ({
  reps,
  load: lbs === null ? null : { lbs, ...EACH },
  repsLeft: null,
});
const liftDay = (on: string, sets: DoneSet[], more: Partial<LiftDay> = {}): LiftDay => ({
  ...{ on, sessionId: on, sets, top: sets[0] ?? null, bestSingle: null },
  ...{ isEasy: false, isRecord: false },
  ...more,
});

async function todayOn(day: 'workout' | 'rest' | 'missed'): Promise<TodayView> {
  const read = await createMadeUpSource(day).read({ page: 'today' });
  if (read.kind === 'none') throw new Error('no view');
  return read.view;
}
const firstLift = async (): Promise<TodayLift> => (await todayOn('workout')).workout!.lifts[0]!;

describe('which page Today is', () => {
  test('a workout, with its sets and length', async () => {
    const view = await todayOn('workout');
    expect(pageOf(view).kind).toBe('workout');
    expect(subOf(view)).toBe('Mon, Jan 11. Upper A, 13 sets, about 42 min');
  });

  test('a length that is not known is left out', async () => {
    const view = await todayOn('workout');
    const workout = { ...view.workout!, minutes: null };
    expect(subOf({ ...view, workout })).toBe('Mon, Jan 11. Upper A, 13 sets');
  });

  test('done once its workout is done, so nothing offers to start it again', async () => {
    const view = await todayOn('workout');
    const workout = { ...view.workout!, status: 'done' as const };
    expect(pageOf({ ...view, workout }).kind).toBe('done');
    expect(subOf({ ...view, workout })).toBe('Mon, Jan 11. Upper A is done');
  });

  test('done once the day of the week is done', async () => {
    const view = await todayOn('workout');
    const days = view.week!.days.map((day) =>
      day.on === view.today ? { ...day, status: 'done' as const } : day,
    );
    const done = { ...view, workout: null, week: { ...view.week!, days } };
    expect(subOf(done)).toBe('Mon, Jan 11. Upper A is done');
  });

  test('rest and no plan are different things', async () => {
    const view = await todayOn('rest');
    expect(subOf(view)).toBe('Sun, Jan 10. Rest day');
    expect(subOf({ ...view, week: null })).toBe('Sun, Jan 10. Nothing planned');
  });
});

test('a week says it is done only when every day is', async () => {
  const week = (await todayOn('rest')).week!;
  const [first, ...rest] = week.days;
  expect(weekTitle(week)).toBe('Week 2, done');
  expect(weekTitle({ ...week, days: [{ ...first!, status: 'missed' }, ...rest] })).toBe('Week 2');
  expect(weekTitle({ ...week, days: [] })).toBe('Week 2');
  expect(weekTitle({ ...week, index: null, kind: 'return', days: [] })).toBe('Your way back');
  expect(weekTitle({ ...week, index: null, kind: 'away', days: [] })).toBe('This week');
});

describe('what a day change says', () => {
  const missed = async () =>
    (await todayOn('missed')).news[0] as Extract<TodayNews, { kind: 'missed_day' }>;

  test('a skip names the muscle it costs most, when there is one', async () => {
    const news = await missed();
    expect(skipText(news)).toBe(
      'Skip it and the week has 4 sets for lats, not 10. Nothing is added to other days.',
    );
    expect(skipText({ ...news, skipCosts: null })).toBe('Nothing is added to other days.');
  });

  test('moved, skipped, and moved with no day', async () => {
    const day: PlanDay = (await missed()).day;
    expect(changedText({ ...day, status: 'planned', on: '2027-01-13' })).toBe(
      'Upper A is now on Wednesday.',
    );
    expect(changedText({ ...day, status: 'skipped' })).toBe('Upper A is skipped.');
    expect(changedText({ ...day, status: 'planned', on: null })).toBe('Upper A is moved.');
  });
});

test('a short day names what it leaves out', async () => {
  const { workout } = await todayOn('workout');
  const dropped = new Set(workout!.shortDrops.map(({ exerciseId }) => exerciseId));
  const lifts = workout!.lifts.filter(({ lift }) => !dropped.has(lift.exerciseId));
  expect(shortText({ ...workout!, lifts, isShort: true })).toBe(
    '13 sets becomes 11. Left out: Cable Chest Fly. ' +
      'The first lift for each muscle stays, and so does everything you put first.',
  );
});

describe('a lift on one day', () => {
  test('one load is said once, different loads each time', () => {
    expect(liftDayText(liftDay('2027-01-04', [set(135), set(135, 9)]))).toBe(
      '10, 9 reps at 135 lb',
    );
    expect(liftDayText(liftDay('2027-01-04', [set(135), set(130, 9)]))).toBe(
      '10 × 135 lb; 9 × 130 lb',
    );
  });

  test('a load that was not recorded is said in words', () => {
    expect(liftDayText(liftDay('2027-01-04', [set(null), set(null, 8)]))).toBe(
      '10, 8 reps, load not recorded',
    );
  });
});

describe('what a typed load counts', () => {
  test('the plan says first, then the last time', async () => {
    const row = await firstLift();
    expect(readAsOf(row)).toEqual(EACH);
    const unclear: TodayLift = {
      ...row,
      load: { kind: 'unclear', lbs: 50, asks: 'each_or_total' },
    };
    expect(readAsOf(unclear)).toEqual(EACH);
    expect(startLbs(unclear)).toBeNull();
  });

  test('with neither, only a free weight can be known', async () => {
    const row: TodayLift = { ...(await firstLift()), load: { kind: 'not_set' }, last: null };
    const as = (freeWeight: 'dumbbell' | 'barbell') =>
      readAsOf({ ...row, lift: { ...row.lift, freeWeight } });
    expect(readAsOf(row)).toBeNull();
    expect(as('dumbbell')?.reads).toBe('each_dumbbell');
    expect(as('barbell')?.reads).toBe('whole_weight');
  });
});

test('a chart keeps to loads that count the same, with no easy week', () => {
  const recent = [
    liftDay('2026-12-07', [{ reps: 8, load: { lbs: 180, ...BAR }, repsLeft: null }]),
    liftDay('2026-12-14', [set(130)]),
    liftDay('2026-12-21', [set(65)], { isEasy: true }),
    liftDay('2026-12-28', [set(null)]),
    liftDay('2027-01-04', [set(135)]),
  ];
  expect(trendOf(recent)).toEqual({
    reads: 'each_unit',
    points: [
      { on: '2026-12-14', lbs: 130 },
      { on: '2027-01-04', lbs: 135 },
    ],
  });
  expect(trendOf([])).toEqual({ reads: null, points: [] });
});

describe('a reason every lift shares', () => {
  const back = async (): Promise<TodayView> => {
    const read = await createMadeUpSource('back').read({ page: 'today' });
    if (read.kind === 'none') throw new Error('no view');
    return read.view;
  };

  test('is on the card when the codes match, whatever the words', async () => {
    const { news, workout } = await back();
    expect(isReasonOnCard(news, workout!.lifts)).toBe(true);
  });

  test('stays on the rows when no card gives it', async () => {
    const { workout } = await back();
    expect(isReasonOnCard([], workout!.lifts)).toBe(false);
  });

  test('stays on the rows when one lift has another reason, or none', async () => {
    const { news, workout } = await back();
    const [first, ...others] = workout!.lifts;
    const other = { ...first!.reason!, code: 'swapped_today' };
    expect(isReasonOnCard(news, [{ ...first!, reason: other }, ...others])).toBe(false);
    expect(isReasonOnCard(news, [{ ...first!, reason: null }, ...others])).toBe(false);
    expect(isReasonOnCard(news, [{ ...first!, reason: null }])).toBe(false);
  });
});
