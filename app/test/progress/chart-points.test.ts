import { liftLine, type EstimatedDay } from '../../../screens/progress/chart-points';
import type { ReadLbs } from '../../../../src/ui/planner/types';

const eachUnit = (lbs: number): ReadLbs => ({ lbs, scale: 'each_unit', reads: 'each_unit' });
const barTotal = (lbs: number): ReadLbs => ({ lbs, scale: 'bar_total', reads: 'bar_total' });

function day(on: string, bestSingle: ReadLbs | null, isEasy = false): EstimatedDay {
  return { on, sets: [], top: null, isEasy, isRecord: false, bestSingle } as EstimatedDay;
}

test('an easy week is left off the line and does not break it', () => {
  const days = [
    day('2026-11-02', eachUnit(150)),
    day('2026-11-09', eachUnit(75), true),
    day('2026-11-16', eachUnit(155)),
  ];

  expect(liftLine(days, null)).toEqual({
    reads: 'each_unit',
    points: [
      { on: '2026-11-02', lbs: 150 },
      { on: '2026-11-16', lbs: 155 },
    ],
    leftOut: 0,
  });
});

test('a week with no training breaks the line', () => {
  const days = [day('2026-11-02', eachUnit(150)), day('2026-11-16', eachUnit(155))];

  expect(liftLine(days, null).points).toEqual([
    { on: '2026-11-02', lbs: 150 },
    { on: '2026-11-09', lbs: null },
    { on: '2026-11-16', lbs: 155 },
  ]);
});

test('neighbouring weeks join up', () => {
  const days = [day('2026-11-02', eachUnit(150)), day('2026-11-15', eachUnit(155))];

  expect(liftLine(days, null).points.map(({ lbs }) => lbs)).toEqual([150, 155]);
});

test('loads that count something else are never on the same line', () => {
  const days = [day('2026-11-02', eachUnit(75)), day('2026-11-09', barTotal(150))];

  expect(liftLine(days, null)).toEqual({
    reads: 'bar_total',
    points: [{ on: '2026-11-09', lbs: 150 }],
    leftOut: 1,
  });
});

test('a day with no load recorded is left out, never drawn at zero', () => {
  const days = [day('2026-11-02', eachUnit(75)), day('2026-11-03', null)];

  expect(liftLine(days, null)).toMatchObject({ points: [{ lbs: 75 }], leftOut: 1 });
});

test('only easy or unrecorded days make no line', () => {
  const days = [day('2026-11-02', null), day('2026-11-09', eachUnit(75), true)];

  expect(liftLine(days, null)).toEqual({ reads: null, points: [], leftOut: 1 });
});

test('a shorter range starts on its first day', () => {
  const days = [day('2026-11-02', eachUnit(150)), day('2026-11-09', eachUnit(155))];

  expect(liftLine(days, '2026-11-09').points).toEqual([{ on: '2026-11-09', lbs: 155 }]);
});
