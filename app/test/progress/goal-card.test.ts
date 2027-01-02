import { goalCardProps, goalText, statusOf } from '../../screens/progress/goal-card';
import type { BlockSummary, LiftGoal, ReadLbs } from '../../../src/ui/planner/types';
import { madeUp } from './harness';

const both = (lbs: number): ReadLbs => ({ lbs, scale: 'bar_total', reads: 'bar_total' });
const eachUnit = (lbs: number): ReadLbs => ({ lbs, scale: 'each_unit', reads: 'each_unit' });
const set = (load: ReadLbs) => ({ reps: 10, load, repsLeft: null });
const WEEK = { index: 3, of: 6 };

let block: BlockSummary;
let goal: LiftGoal;
beforeAll(async () => {
  const view = await madeUp({ page: 'goals' });
  block = view.block!;
  goal = view.goals.find(({ target }) => target.load.reads === 'bar_total')!;
});

test('a goal is met, behind or on track only when the source says so', () => {
  const status = (changed: Partial<LiftGoal>) => statusOf({ ...goal, ...changed });

  expect(status({ verdict: 'met', pace: null })).toBe('goal_met');
  expect(status({ verdict: 'missed', pace: null })).toBe('behind');
  expect(status({ verdict: 'open', pace: 'on_track' })).toBe('on_track');
  expect(status({ verdict: 'open', pace: 'behind' })).toBe('behind');
  for (const verdict of ['open', 'too_little_data', 'not_measurable'] as const) {
    expect(status({ verdict, pace: null })).toBeNull();
  }
});

test('a best that counts something else is not set against the goal', () => {
  const other = { ...goal, target: { load: both(196), reps: 8 }, best: set(eachUnit(98)) };

  expect(goalCardProps(other, block, WEEK)).toBeNull();
  expect(goalText(other)).toBe('Goal: 8 × 196 lb total. Best: 10 × 98 lb.');
});

test('a goal with nothing done has no reading, and says so', () => {
  const fresh = { ...goal, best: null, days: [] };

  expect(goalCardProps(fresh, block, WEEK)).toBeNull();
  expect(goalText(fresh)).toContain('Nothing done towards it yet.');
});

test('easy days and days that count something else stay off the card’s line', () => {
  const base = { sessionId: 's', sets: [], bestSingle: null, isRecord: false, isEasy: false };
  const days = [
    { ...base, on: block.startsOn, top: set(both(180)) },
    { ...base, on: block.startsOn, top: set(both(300)), isEasy: true },
    { ...base, on: block.startsOn, top: set(eachUnit(90)) },
    { ...base, on: block.startsOn, top: null },
  ];

  const card = goalCardProps({ ...goal, days }, block, WEEK);

  expect(card?.trend?.actuals).toEqual([{ weekIndex: 1, value: 180, isPR: false, matched: true }]);
});
