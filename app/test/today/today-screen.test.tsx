import { fireEvent, render, screen, within } from '@testing-library/react-native';
import type { ViewStyle } from 'react-native';
import { addDays } from '../../../src/ui/planner/dates';
import { because } from '../../../src/ui/planner/made-up/reasons';
import { MADE_UP_DAYS } from '../../../src/ui/planner/made-up/year';
import type {
  BlockSummary,
  PlanLoad,
  ReviewNews,
  TodayNews,
  TodayView,
} from '../../../src/ui/planner/types';
import { PlannerProvider } from '../../../src/ui/planner/use-planner';
import { TodayScreen } from '../../screens/today/TodayScreen';
import { NavigationProvider } from '../../src/frame/navigation';
import { openToday, pathNow, WIDTHS } from './open-today';

jest.useFakeTimers({ advanceTimers: true });
jest.setTimeout(20_000);

const DAY = 'd-2027-01-11';
const SIZES = Object.keys(WIDTHS) as (keyof typeof WIDTHS)[];
const DAYS = Object.keys(MADE_UP_DAYS) as (keyof typeof MADE_UP_DAYS)[];
const withNews = (news: TodayNews) => (view: TodayView) => ({ ...view, news: [news] });

describe.each(SIZES)('on a %s', (size) => {
  test.each(DAYS)('the %s day draws with native parts', async (day) => {
    await openToday({ day, size });
    expect(screen.getAllByText('Today')[0]!.type).toBe('Text');
  });
});

describe('the workout', () => {
  test('each lift has its load, what it counts, its change and its reason', async () => {
    await openToday();
    expect(screen.getByLabelText('3 sets of 8–10 reps, 140 lb')).toBeOnTheScreen();
    expect(screen.getByLabelText('2 sets of 10–15 reps, 20 lb each')).toBeOnTheScreen();
    expect(screen.getAllByText('up 5 lb')).toHaveLength(2);
    expect(screen.getByText('Reached your reps at 135 lb.')).toBeOnTheScreen();
    expect(screen.getByText('5 sets, 9 this week')).toBeOnTheScreen();
  });

  test('an iPad gives the short reason beside the rail, and the sheet the whole one', async () => {
    const { tap } = await openToday({ size: 'wide' });
    expect(screen.getByText('Reached your reps at 135 lb.')).toBeOnTheScreen();
    const whole = 'Most sets at 135 lb on each unit reached 10 reps.';
    expect(screen.queryByText(whole)).toBeNull();
    await tap('Cable Chest Press');
    expect(screen.getByText(whole)).toBeOnTheScreen();
  });

  test('the rail gives a bar its total and leaves out each side', async () => {
    await openToday({ day: 'missed', size: 'wide' });
    expect(screen.getByLabelText('3 sets of 8–10 reps, 190 lb total')).toBeOnTheScreen();
    expect(screen.queryByText(/95 each/)).toBeNull();
  });

  test('the rail has its sets and its time, and no sign the fonts do not have', async () => {
    await openToday({ size: 'wide' });
    const rail = within(screen.getByTestId('rail-header'));
    expect(rail.getByText('0/13 sets')).toBeOnTheScreen();
    expect(rail.getByLabelText('0:00 of 42:00')).toBeOnTheScreen();
    expect(screen.queryByText(/\u23f1/)).toBeNull();
  });

  test('a chart card is as wide as its column', async () => {
    await openToday({ size: 'wide' });
    const column = 356;
    const carousel = screen.getByTestId('trends');
    const { marginHorizontal } = carousel.parent!.props.style as ViewStyle;
    const width = column - 2 * Number(marginHorizontal);
    const track = screen.getByTestId('carousel-viewport').parent!;
    await fireEvent(track, 'layout', { nativeEvent: { layout: { width } } });
    expect(screen.getByTestId('carousel-slide-chest-press')).toHaveStyle({ width: column });
  });

  const EACH = { scale: 'each_unit', reads: 'each_unit' } as const;
  const LOADS: [string, PlanLoad][] = [
    ['about 140 lb', { kind: 'projected', lbs: 140, ...EACH }],
    ['140 lb', { kind: 'chosen', lbs: 140, ...EACH }],
    ['weight to find', { kind: 'find_it', start: null, topSetRir: 3 }],
    ['weight set after week 1', { kind: 'after_week_one' }],
    ['weight on hold', { kind: 'held', why: 'not_cleared' }],
    ['140 lb, each or total?', { kind: 'unclear', lbs: 140, asks: 'each_or_total' }],
    ['no weight set', { kind: 'not_set' }],
  ];
  test.each(LOADS)('a load reads as %s', async (words, load) => {
    await openToday({
      change: (view) => {
        const [row] = view.workout!.lifts;
        return { ...view, workout: { ...view.workout!, lifts: [{ ...row!, load }] } };
      },
    });
    expect(screen.getByLabelText(`3 sets of 8–10 reps, ${words}`)).toBeOnTheScreen();
  });

  test('what is not known is left out or said in words', async () => {
    await openToday({
      size: 'wide',
      change: (view) => {
        const [row] = view.workout!.lifts;
        const bare = { repsLow: null, repsHigh: null, reason: null, recent: [], last: null };
        const lifts = [{ ...row!, ...bare }];
        return { ...view, workout: { ...view.workout!, lifts, minutes: null, lastTime: null } };
      },
    });
    expect(screen.getByText('Not done yet.')).toBeOnTheScreen();
    expect(screen.getByText('No loads on record.')).toBeOnTheScreen();
    expect(screen.getByText('No reason on record.')).toBeOnTheScreen();
  });

  test('a total that is not known says why', async () => {
    await openToday({
      change: (view) => {
        const lastTime = { ...view.workout!.lastTime!, liftedLbs: null };
        return { ...view, workout: { ...view.workout!, lastTime } };
      },
    });
    expect(screen.getByText('Total not known: a set has no load on record.')).toBeOnTheScreen();
    expect(screen.queryByText('Total')).toBeNull();
  });

  test('Start opens the workout and sends nothing', async () => {
    const { tap, sent } = await openToday();
    await tap('Start workout');
    expect(pathNow()).toBe('/workout');
    expect(sent).toEqual([]);
  });
});

describe('the news', () => {
  const block: BlockSummary = {
    ...{ blockId: 'b10', name: 'Strength', goal: null, status: 'next' as const },
    ...{ startsOn: '2027-02-15', endsOn: '2027-03-21' },
  };
  const LINKS: [string, TodayNews, string, string][] = [
    ['a finished block', { kind: 'block_finished', block }, 'See your results', '/review/block'],
    ['the next block', { kind: 'next_block_set', block }, 'See the block', '/program/block/b10'],
    [
      'the first day back',
      {
        ...{ kind: 'back_after_break', daysOff: 16, blockId: 'b9', blockEndsOn: '2027-03-07' },
        reasons: [because('return_effort', 'This week is lighter.')],
      },
      'See the new dates',
      '/program/block/b9',
    ],
  ];
  test.each(LINKS)('%s opens its own place, and sends nothing', async (_, news, button, path) => {
    const { tap, sent } = await openToday({ change: withNews(news) });
    await tap(button);
    expect(pathNow()).toBe(path);
    expect(sent).toEqual([]);
  });

  const REVIEWS: [string, ReviewNews, string][] = [
    ['due', { kind: 'review_due', week: 2, changes: 1 }, 'Review the week'],
    ['done', { kind: 'review_done', week: 2 }, 'Look again'],
  ];
  test.each(REVIEWS)('a review that is %s opens its own place', async (_, review, button) => {
    const { tap, sent } = await openToday({ review });
    await screen.findByText(button);
    await tap(button);
    expect(pathNow()).toBe('/review');
    expect(sent).toEqual([]);
  });

  test.each(['phone', 'wide'] as const)(
    'a reason the card gives for every lift is not said again on a %s',
    async (size) => {
      await openToday({ day: 'back', size });
      // `getByText` fails on a second one.
      expect(screen.getByText('80% of your last loads, no dumbbells.')).toBeOnTheScreen();
      expect(screen.queryByText('Light after your break.')).toBeNull();
      expect(screen.queryByText('No reason on record.')).toBeNull();
      expect(screen.getAllByText(/^down \d+ lb$/).length).toBeGreaterThan(0);
    },
  );

  test('an easy week says what is easy about it', async () => {
    await openToday({ day: 'end' });
    expect(screen.getByText('Easy week: half the sets, reps and load.')).toBeOnTheScreen();
  });

  test('a review with no changes says so', async () => {
    await openToday({ review: { kind: 'review_due', week: 2, changes: 0 } });
    expect(await screen.findByText('No changes for next week.')).toBeOnTheScreen();
  });

  test('a missed day with no free day can only be skipped', async () => {
    await openToday({
      day: 'missed',
      change: (view) => ({
        ...view,
        news: view.news.map((one) => ({ ...one, freeDays: [] }) as TodayNews),
      }),
    });
    expect(screen.getByText('No day is free this week.')).toBeOnTheScreen();
    expect(screen.queryByText(/^Move it to/)).toBeNull();
  });

  test('a free day beside the same muscles says so', async () => {
    await openToday({
      day: 'missed',
      change: (view) => ({
        ...view,
        news: view.news.map(
          (one) => ({ ...one, freeDays: [{ on: '2027-01-13', nextTo: 'Upper B' }] }) as TodayNews,
        ),
      }),
    });
    expect(screen.getByText(/next to Upper B, which trains the same muscles/)).toBeOnTheScreen();
  });
});

describe('a day with no workout to do', () => {
  test('rest: the week, and what is next', async () => {
    const { tap } = await openToday({ day: 'rest' });
    expect(screen.getByText('Week 2, done')).toBeOnTheScreen();
    expect(screen.getByText('Next: Upper A')).toBeOnTheScreen();
    await tap('Open it');
    expect(pathNow()).toBe(`/program/workout/${DAY}`);
  });

  test('nothing planned: a way to build a block', async () => {
    const { tap } = await openToday({
      day: 'rest',
      change: (view) => ({ ...view, week: null, next: null, news: [] }),
    });
    expect(screen.queryByText(/^Next:/)).toBeNull();
    await tap('Build a block');
    expect(pathNow()).toBe('/build');
  });

  const done = (sessionId: string | null) => (view: TodayView) => {
    const change = { status: 'done', minutes: 42, sessionId } as const;
    const days = view.week!.days.map((day) =>
      day.on === view.today ? { ...day, ...change } : day,
    );
    return { ...view, workout: null, week: { ...view.week!, days } };
  };
  test('done: a way to the summary', async () => {
    const { tap } = await openToday({ change: done('s1') });
    expect(screen.getByText('5 exercises, 42 min.')).toBeOnTheScreen();
    await tap('See the summary');
    expect(pathNow()).toBe('/progress/workout/s1');
  });

  test('done with no workout on record: no way to a summary', async () => {
    await openToday({ change: done(null) });
    expect(screen.queryByText('See the summary')).toBeNull();
  });
});

describe('the lift sheet', () => {
  test('opens from its row and from a link, and closes to Today', async () => {
    const { tap } = await openToday();
    await tap('Cable Row');
    expect(pathNow()).toBe(`/today/lift/${encodeURIComponent(`${DAY}/row`)}`);
    expect(screen.getByText('Jan 4: 10, 10, 10 reps at 150 lb')).toBeOnTheScreen();
    await tap('Close drawer');
    expect(pathNow()).toBe('/today');
  });

  test('a link to a lift that is not there shows Today', async () => {
    await openToday({ at: { screen: 'today', at: 'lift', rowId: 'old' } });
    expect(screen.queryByRole('button', { name: 'Close drawer' })).toBeNull();
    expect(screen.getByText('Today')).toBeOnTheScreen();
  });
});

describe('a plan that cannot be shown', () => {
  const draw = (read: () => Promise<never>) =>
    render(
      <PlannerProvider
        source={{
          read,
          subscribe: () => () => undefined,
          answer: () => Promise.resolve({ outcome: 'done' }),
        }}
      >
        <NavigationProvider>
          <TodayScreen route={{ screen: 'today', at: 'day' }} />
        </NavigationProvider>
      </PlannerProvider>,
    );

  test('could not be read: it says so, with a way to try again', async () => {
    const read = jest.fn(() => Promise.reject(new Error('locked')));
    await draw(read);
    expect(await screen.findByText('Your plan could not be read.')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeOnTheScreen();
  });

  test('has nothing for today', async () => {
    await draw(() => Promise.resolve({ kind: 'none' } as never));
    expect(await screen.findByText('There is nothing to show for today.')).toBeOnTheScreen();
  });
});

test('the clock is never read: another day shows that day', async () => {
  const change = (view: TodayView) => ({ ...view, today: addDays(view.today, 365) });
  await openToday({ change });
  expect(screen.getByText(/^Tue, Jan 11\./)).toBeOnTheScreen();
});
