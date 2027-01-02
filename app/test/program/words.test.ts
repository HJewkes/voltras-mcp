import { createMadeUpSource } from '../../../src/ui/planner/made-up/source';
import type { MadeUpDay } from '../../../src/ui/planner/made-up/year';
import type {
  BlockView,
  DoneSet,
  PlanDay,
  PlanWeek,
  PlannerAnswer,
  ReadLbs,
} from '../../../src/ui/planner/types';
import {
  dayToOpen,
  openIn,
  toBlock,
  toWeek,
  toWorkout,
  weekNow,
  weekToOpen,
} from '../../screens/program/places';
import { isNumbered, weekCells } from '../../screens/program/week-cells';
import {
  blockLine,
  dayLine,
  dayNote,
  doneText,
  gainText,
  undoText,
  weekLine,
  weekName,
  weekTag,
  whenText,
} from '../../screens/program/words';

const LOWER_A = 'd-2027-01-12';

async function blockOn(day: MadeUpDay, answer?: PlannerAnswer, blockId = 'b9'): Promise<BlockView> {
  const source = createMadeUpSource(day);
  if (answer !== undefined) {
    expect(await source.answer(answer, 'one')).toEqual({ outcome: 'done' });
  }
  const read = await source.read({ page: 'block', blockId });
  if (read.kind === 'none') throw new Error(`no block ${blockId}`);
  return read.view;
}
function dayIn(view: BlockView, dayId: string): PlanDay {
  const day = view.weeks.flatMap(({ days }) => days).find((one) => one.dayId === dayId);
  if (day === undefined) throw new Error(`no day ${dayId}`);
  return day;
}
const cellsOf = (view: BlockView) => weekCells(view).flatMap(({ cells }) => cells);

test('an iPad opens the week and workout that a link names', async () => {
  const view = await blockOn('workout');
  const [, second] = view.weeks;

  expect(openIn(view, toBlock('b9')).week?.index).toBe(3);
  expect(openIn(view, toWeek('b9', second.weekId)).week).toBe(second);
  expect(openIn(view, toWeek('b9', 'gone')).week?.index).toBe(3);
  expect(openIn(view, toWorkout(LOWER_A))).toMatchObject({ day: { dayId: LOWER_A } });
  expect(openIn(view, toWorkout('gone'))).toEqual({ week: undefined, day: undefined });
});

test('a block opens on this week, a finished one on its last and a planned one on its first', async () => {
  const [now, done, next] = await Promise.all([
    blockOn('workout'),
    blockOn('workout', undefined, 'b8'),
    blockOn('workout', undefined, 'b10'),
  ]);

  expect(weekToOpen(now)?.index).toBe(3);
  expect(weekToOpen(done)).toBe(done.weeks.at(-1));
  expect(weekToOpen(next)).toBe(next.weeks[0]);
  expect(weekNow(done)).toBeUndefined();
});

test('the next workout still to do opens beside its week', async () => {
  const view = await blockOn('missed');

  expect(dayToOpen(weekNow(view))?.status).not.toBe('missed');
  expect(dayToOpen(view.weeks[0])).toBe(view.weeks[0].days[0]);
  expect(dayToOpen(undefined)).toBeUndefined();
});

test('a missed day says missed', async () => {
  const missed = (await blockOn('missed')).weeks
    .flatMap(({ days }) => days)
    .filter(({ status }) => status === 'missed');

  expect(missed).toHaveLength(1);
  expect(dayNote(missed[0])).toBe('Missed');
  expect(cellsOf(await blockOn('missed')).filter(({ status }) => status === 'missed')).toHaveLength(
    1,
  );
});

test('a skipped day says skipped and is never shown as missed', async () => {
  const view = await blockOn('workout', { kind: 'skip_day', dayId: LOWER_A });
  const day = dayIn(view, LOWER_A);

  expect(dayNote(day)).toBe('Skipped');
  expect(dayLine(day, null)).toContain('Tue, Jan 12, skipped.');
  expect(undoText(day)).toBe('Undo skip');
  expect(cellsOf(view).map(({ label }) => label)).toContain('Lower A workout, skipped');
  expect(cellsOf(view).map(({ status }) => status)).not.toContain('missed');
});

test('a skipped day no longer counts in its week', async () => {
  const before = weekNow(await blockOn('workout'));
  const after = weekNow(await blockOn('workout', { kind: 'skip_day', dayId: LOWER_A }));

  expect(before && weekLine(before)).toBe('Jan 11 to Jan 17, 38 sets');
  expect(after && weekLine(after)).toBe('Jan 11 to Jan 17, 31 sets');
});

test('a moved day keeps both dates in sight', async () => {
  const view = await blockOn('workout', { kind: 'move_day', dayId: LOWER_A, to: '2027-01-15' });
  const day = dayIn(view, LOWER_A);

  expect(whenText(day)).toBe('Fri, Jan 15, moved from Tue, Jan 12');
  expect(dayNote(day)).toBe('Moved from Tue, Jan 12');
  expect(undoText(day)).toBe('Back to Tue, Jan 12');
});

test('a day that is where it was planned has nothing to undo', async () => {
  const day = dayIn(await blockOn('workout'), LOWER_A);

  expect(dayNote(day)).toBeNull();
  expect(undoText(day)).toBeNull();
});

test('a day with no date or length says so', async () => {
  const day = dayIn(await blockOn('workout'), LOWER_A);

  expect(dayLine({ ...day, on: null, plannedOn: null, minutes: null }, null)).toBe(
    'No day yet. 7 sets, time not known',
  );
});

test('easy, away and return weeks are each marked', async () => {
  const back = await blockOn('back');
  const marked = back.weeks.map((week) => [weekName(week), weekTag(week)]);

  expect(marked).toEqual(
    expect.arrayContaining([
      ['Week 1', null],
      ['Away', 'off'],
      ['Way back', 'lighter'],
      ['Climbing', 'lighter'],
      ['Week 6', 'easy week'],
    ]),
  );
  expect(weekLine(back.weeks.find(({ kind }) => kind === 'away') as PlanWeek)).toBe(
    'Jan 11 to Jan 24',
  );
});

test('only a block with a number on every week shows its weeks as rows', async () => {
  expect(isNumbered(await blockOn('workout'))).toBe(true);
  expect(isNumbered(await blockOn('back'))).toBe(false);
});

test('an easy week is marked and keeps the state of its workouts', async () => {
  const rows = weekCells(await blockOn('workout', undefined, 'b8'));

  expect(rows.map(({ isEasy }) => isEasy)).toEqual([false, false, false, false, true]);
  expect(rows.at(-1)?.cells[0]).toMatchObject({ name: 'Upper A', status: 'done' });
});

test('a cell has a short name, and its label has the whole one', async () => {
  const view = await blockOn('workout');
  const days = view.weeks[2].days.map((day, i) => ({ ...day, name: `Whole body ${i + 1}` }));
  const [week] = weekCells({ ...view, weeks: [{ ...view.weeks[2], days }] });

  expect(week.cells.map(({ name }) => name)).toEqual(['Full 1', 'Full 2', 'Full 3', 'Full 4']);
  expect(week.cells[0].label).toBe('Whole body 1 workout, today');
});

test('a block with no goal says so', async () => {
  const { block } = await blockOn('workout');

  expect(blockLine(block)).toBe('Build muscle. Dec 28 to Feb 7, now');
  expect(blockLine({ ...block, goal: null })).toMatch(/^No goal set\./);
});

const each = (lbs: number): ReadLbs => ({ lbs, scale: 'each_unit', reads: 'each_unit' });
const total = (lbs: number): ReadLbs => ({ lbs, scale: 'bar_total', reads: 'bar_total' });
const set = (reps: number, load: ReadLbs | null): DoneSet => ({ reps, load, repsLeft: null });

test('what was done names its load, or says it is not known', () => {
  expect(doneText([set(10, total(190)), set(9, total(190))])).toBe(
    'You did 10, 9 reps at 190 lb total.',
  );
  expect(doneText([set(10, each(75)), set(9, each(70))])).toBe('You did 10 × 75 lb, 9 × 70 lb.');
  expect(doneText([set(10, null)])).toBe('You did 10 reps. Load not known.');
  expect(doneText([])).toBe('Not done.');
  expect(doneText(undefined)).toBe('Not done.');
});

test('a gain names both loads, or says the lift was not done', async () => {
  const { result } = await blockOn('workout', undefined, 'b8');
  const [gain] = result?.gains ?? [];

  expect(gainText({ ...gain, first: set(8, total(180)), best: set(8, total(194)) })).toBe(
    '8 × 180 to 8 × 194 lb total',
  );
  expect(gainText({ ...gain, first: set(8, each(90)), best: set(8, total(194)) })).toBe(
    '8 × 90 lb to 8 × 194 lb total',
  );
  expect(gainText({ ...gain, first: null, best: null })).toBe('Not done');
});
