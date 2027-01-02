import { changeWords } from '../../screens/review/change-words';
import { gainWords, movedWords, planLoadWords, setsWords } from '../../screens/review/words';
import type {
  DoneSet,
  Lift,
  LoadReading,
  OfferedChange,
  PlanLift,
  PlanLoad,
  ReadLbs,
} from '../../../src/ui/planner/types';

const lift: Lift = { exerciseId: 'row', name: 'Cable Row', muscles: [], freeWeight: null };
const SCALES = {
  each_unit: 'each_unit',
  bar_total: 'bar_total',
  each_dumbbell: 'free_weight',
  whole_weight: 'free_weight',
} as const;
const lb = (lbs: number, reads: LoadReading = 'each_unit') =>
  ({ lbs, reads, scale: SCALES[reads] }) as ReadLbs;
const set = (reps: number, load: ReadLbs | null): DoneSet => ({ reps, load, repsLeft: null });

const reason = { code: 'r', text: 'Why.', numbers: [] };
const base = { key: 'k', reason, evidence: [], basedOn: 'b' };
const source = { rule: 'weekly_step', on: '2027-01-04', liftedLbs: 150 } as const;
const offered = (
  change: OfferedChange['change'],
  reads: LoadReading | null = null,
): OfferedChange => ({ change, lift, reads, ifDeclined: 'Stay', answer: null });
const loadChange = (from: { lbs: number; scale: 'bar_total' | 'each_unit' | null } | null) =>
  offered(
    {
      ...base,
      kind: 'load',
      exerciseId: 'row',
      from,
      to: { kind: 'known', lbs: 190, scale: 'bar_total', from: source },
    },
    'bar_total',
  );

test.each([
  [{ lbs: 186, scale: 'bar_total' as const }, '186'],
  [{ lbs: 90, scale: 'each_unit' as const }, '90 lb on another setup'],
  [{ lbs: 186, scale: null }, '186 lb, unit or total not known'],
  [null, 'no weight set'],
])('a load change from %j says what each number counts', (from, words) => {
  expect(changeWords(loadChange(from))).toEqual({
    title: 'Cable Row',
    from: words,
    to: '190 lb total',
  });
});

const day = { exerciseId: 'row', dayId: 'd' };
test.each<[OfferedChange['change'], string | null, string]>([
  [{ ...base, ...day, kind: 'sets', from: 2, to: 3 }, '2', '3 sets'],
  [{ ...base, ...day, kind: 'reps', from: 9, to: 10 }, '9', '10 reps'],
  [
    { ...base, kind: 'easy', scope: 'session', muscles: ['back'] as never },
    null,
    'One easy workout',
  ],
  [{ ...base, kind: 'easy', scope: 'half_week', muscles: [] }, null, 'Half the week easy'],
  [{ ...base, kind: 'easy', scope: 'week', muscles: [] }, null, 'An easy week'],
  [{ ...base, kind: 'move_day', dayId: 'd', to: '2027-01-15' }, null, 'Fri, Jan 15'],
  [{ ...base, kind: 'drop_day', dayId: 'd' }, null, 'Leave it out'],
])('change %j has words of its own', (change, from, to) => {
  expect(changeWords(offered(change))).toMatchObject({ from, to });
});

test('a swap with no weight yet says it is still to find', () => {
  const load = { kind: 'find_it', start: null, topSetRir: 2 } as const;
  const words = changeWords(offered({ ...base, kind: 'swap', from: 'row', to: 'x', load }));

  expect(words.to).toContain('weight to find');
});

test.each<[PlanLoad, string]>([
  [{ kind: 'chosen', ...lb(30, 'each_dumbbell') }, '30 lb each'],
  [{ kind: 'known', ...lb(190, 'bar_total'), from: source }, '190 lb total'],
  [{ kind: 'projected', ...lb(50) }, 'about 50 lb'],
  [{ kind: 'find_it', start: null, topSetRir: 2 }, 'weight to find'],
  [{ kind: 'after_week_one' }, 'weight after week 1'],
  [{ kind: 'held', why: 'not_cleared' }, 'weight on hold'],
  [{ kind: 'not_set' }, 'no weight set'],
  [{ kind: 'unclear', lbs: 50 }, '50 lb, unit or total not known'],
])('planned load %j is said as it is known', (load, words) => {
  expect(planLoadWords(load)).toBe(words);
});

test.each([
  [5, 8, '2 × 5–8'],
  [8, 8, '2 × 8'],
  [null, 8, '2 × 8'],
  [null, null, '2 sets, reps not set'],
])('sets with reps %s to %s', (repsLow, repsHigh, words) => {
  expect(setsWords({ sets: 2, repsLow, repsHigh } as PlanLift)).toBe(words);
});

const ten = (load: ReadLbs | null) => [set(10, load), set(9, load)];
test.each([
  ['up', ten(lb(135)), ten(lb(130)), '130 to 135 lb'],
  ['up', [set(10, lb(95)), set(10, lb(95))], ten(lb(95)), '1 more rep'],
  ['down', [set(8, lb(95)), set(9, lb(95))], ten(lb(95)), '2 fewer reps'],
  ['up', [set(11, lb(95)), set(7, lb(95))], ten(lb(95)), '11, 7 at 95 lb'],
  ['same', ten(lb(30, 'each_dumbbell')), ten(lb(30, 'each_dumbbell')), '30 lb each'],
  ['not_known', ten(lb(95)), [], '10, 9 at 95 lb, not done last week'],
  ['not_known', [], ten(lb(95)), 'not done this week'],
  ['not_known', ten(null), ten(lb(95)), '10, 9 at a load not known'],
  ['up', ten(lb(140, 'bar_total')), ten(lb(70)), '10, 9 at 140 lb total'],
] as const)('a lift that went %s says what moved', (way, now, before, words) => {
  expect(movedWords({ lift, now, before, way })).toBe(words);
});

test.each([
  [set(10, lb(182, 'bar_total')), set(9, lb(194, 'bar_total')), '182 for 10 to 194 lb total for 9'],
  [set(10, lb(95)), set(10, lb(95)), '95 lb for 10, no change'],
  [set(10, null), set(10, lb(95)), '10 reps, load not known to 95 lb for 10'],
  [null, set(10, lb(95)), '95 lb for 10, only one known'],
  [null, null, 'not done'],
])('a block gain from %j to %j', (first, best, text) => {
  expect(gainWords({ lift, first, best, reason: null }).text).toBe(text);
});
