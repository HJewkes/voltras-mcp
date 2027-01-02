import { screen, waitFor } from '@testing-library/react-native';
import type { Keeper } from '../../../src/ui/planner/made-up/source';
import { because } from '../../../src/ui/planner/made-up/reasons';
import type { PlannerSource } from '../../../src/ui/planner/source';
import { openToday, pathNow } from './open-today';

jest.useFakeTimers({ advanceTimers: true });
jest.setTimeout(20_000);

const DAY = 'd-2027-01-11';
const PRESS = `${DAY}/chest-press`;
const RAISE = `${DAY}/lateral-raise`;
const EACH = { scale: 'each_unit', reads: 'each_unit' } as const;
const DUMBBELL = { scale: 'free_weight', reads: 'each_dumbbell' } as const;
const at = (rowId: string) => ({ screen: 'today', at: 'lift', rowId }) as const;

const currentPlan = async (source: PlannerSource) => source.read({ page: 'block', blockId: 'b9' });

describe('a change for today only', () => {
  test('a heavier load is one answer, and the plan stays as it was', async () => {
    const { tap, answers, source } = await openToday({ at: at(PRESS) });
    const before = await currentPlan(source);

    await tap('Load, more');

    expect(answers()).toEqual([
      { kind: 'load_today', dayId: DAY, rowId: PRESS, load: { lbs: 145, ...EACH } },
    ]);
    expect(await screen.findAllByLabelText(/3 sets of 8–10 reps, 145 lb/)).not.toHaveLength(0);
    expect(await currentPlan(source)).toEqual(before);
  });

  test('one set fewer', async () => {
    const { tap, answers } = await openToday({ at: at(PRESS) });
    await tap('Sets, less');
    expect(answers()).toEqual([{ kind: 'sets_today', dayId: DAY, rowId: PRESS, sets: 2 }]);
  });

  test('a swap, and the way back', async () => {
    const { tap, answers } = await openToday({ at: at(PRESS) });
    await tap('Swap to Cable Incline Chest Press');
    await screen.findByRole('button', { name: 'Go back to Cable Chest Press' });
    await tap('Go back to Cable Chest Press');

    const swap = { kind: 'swap_today', dayId: DAY, rowId: PRESS };
    expect(answers()).toEqual([
      { ...swap, to: 'incline-press' },
      { ...swap, to: null },
    ]);
  });

  test('how the two units are joined can be changed, and is not asked where there is one', async () => {
    const { tap, answers } = await openToday({
      at: at(PRESS),
      change: (view) => ({
        ...view,
        workout: {
          ...view.workout!,
          lifts: view.workout!.lifts.map((row) => ({ ...row, joined: 'one_bar' as const })),
        },
      }),
      replies: [{ outcome: 'done' }],
    });
    expect(screen.getByText(/Both units are on one bar/)).toBeOnTheScreen();
    await tap('Change to one each side');
    expect(answers()).toEqual([
      { kind: 'join_units', dayId: DAY, rowId: PRESS, joined: 'each_side' },
    ]);
    await screen.unmount();

    await openToday({ at: at(PRESS) });
    expect(screen.queryByText('How the units are joined')).toBeNull();
  });

  test('a short day, and the full one again', async () => {
    const { tap, answers } = await openToday();
    await tap('Short on time');
    expect(await screen.findByText(/^13 sets becomes 11\./)).toBeOnTheScreen();
    await tap('Back to the full day');

    const short = { kind: 'short_today', dayId: DAY };
    expect(answers()).toEqual([
      { ...short, isShort: true },
      { ...short, isShort: false },
    ]);
  });

  test('is still there after the app is closed and opened', async () => {
    let kept: string | null = null;
    const keeper: Keeper = { read: () => kept, write: (text) => void (kept = text) };
    const { tap } = await openToday({ keeper });
    await tap('Short on time');
    await screen.findByText(/^13 sets becomes 11\./);
    await screen.unmount();

    await openToday({ keeper });

    expect(screen.getByText(/^13 sets becomes 11\./)).toBeOnTheScreen();
  });
});

describe('a dumbbell set logged by hand', () => {
  test('goes out once with what its load counts, and can be undone', async () => {
    const { tap, answers } = await openToday({ at: at(RAISE) });
    await tap('Reps, less');
    await tap('Log this set');
    expect(await screen.findByText('Set 1: 14 × 20 lb each')).toBeOnTheScreen();
    expect(screen.getByText('1 of 2 done')).toBeOnTheScreen();
    await tap('Undo the last set');

    const set = { reps: 14, load: { lbs: 20, ...DUMBBELL }, repsLeft: null };
    expect(answers()).toEqual([
      { kind: 'log_set', dayId: DAY, rowId: RAISE, set },
      { kind: 'undo_set', dayId: DAY, rowId: RAISE },
    ]);
    await waitFor(() => expect(screen.queryByText(/^Set 1:/)).toBeNull());
  });

  test('with no known load it cannot be logged until one is set', async () => {
    const { tap, answers } = await openToday({
      at: at(RAISE),
      change: (view) => ({
        ...view,
        workout: {
          ...view.workout!,
          lifts: view.workout!.lifts.map((row) => ({
            ...row,
            load: { kind: 'find_it', start: null, topSetRir: 3 },
            last: null,
          })),
        },
      }),
    });
    await tap('Log this set');
    expect(answers()).toEqual([]);
    await tap('Set the load');
    await tap('Log this set');
    expect(answers()).toMatchObject([{ set: { load: { lbs: 2.5, ...DUMBBELL } } }]);
  });
});

describe('a missed day', () => {
  const MISSED = 'd-2027-01-11';

  test('moves to the free day on the card', async () => {
    const { tap, answers } = await openToday({ day: 'missed' });
    await tap('Move it to Sunday');
    expect(answers()).toEqual([{ kind: 'move_day', dayId: MISSED, to: '2027-01-17' }]);
    expect(await screen.findByText('Upper A is now on Sunday.')).toBeOnTheScreen();
  });

  test('is skipped, and brought back', async () => {
    const { tap, answers } = await openToday({ day: 'missed' });
    await tap('Skip it');
    await screen.findByText('Upper A is skipped.');
    await tap('Undo');
    expect(answers()).toEqual([
      { kind: 'skip_day', dayId: MISSED },
      { kind: 'restore_day', dayId: MISSED },
    ]);
    expect(await screen.findByText('You missed Upper A on Monday')).toBeOnTheScreen();
  });
});

describe('an answer that does not go through', () => {
  test('may have been saved: it says so, and trying again cannot log the set twice', async () => {
    const { tap, sent } = await openToday({ at: at(RAISE), replies: [{ outcome: 'unknown' }] });
    await tap('Log this set');
    expect(await screen.findByText('This may not have been saved.')).toBeOnTheScreen();
    expect(screen.getByText('0 of 2 done')).toBeOnTheScreen();

    await tap('Try again');

    expect(await screen.findByText('1 of 2 done')).toBeOnTheScreen();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(screen.queryByText('This may not have been saved.')).toBeNull();
  });

  test('refused: the reason stays, and the load does not move', async () => {
    const why = because('wrong_load', 'That load does not fit this lift.');
    const { tap } = await openToday({ at: at(PRESS), replies: [{ outcome: 'refused', why }] });
    await tap('Load, more');
    expect(
      await screen.findByText('Not saved. That load does not fit this lift.'),
    ).toBeOnTheScreen();
    expect(screen.queryByLabelText(/145 lb/)).toBeNull();
  });
});

test('a bodyweight goes out once, and reads as saved', async () => {
  const { tap, answers } = await openToday({ day: 'rest' });
  await tap('This morning, more');
  await tap('Save');
  expect(answers()).toEqual([{ kind: 'weigh_in', lbs: 185.2 }]);
  expect(await screen.findByText('185.2 lb saved.')).toBeOnTheScreen();
});

test('the weigh-in leads to the trend and sends nothing', async () => {
  const { tap, sent } = await openToday({ day: 'rest' });
  await tap('See the trend');
  expect(pathNow()).toBe('/progress/weight');
  expect(sent).toEqual([]);
});
