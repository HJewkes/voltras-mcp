import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { Dimensions, Linking } from 'react-native';
import { ThemeProvider } from '@titan-design/react-ui/theme';
import { createMadeUpSource, type Keeper } from '../../../src/ui/planner/made-up/source';
import type { MadeUpDay } from '../../../src/ui/planner/made-up/year';
import type { PlannerSource } from '../../../src/ui/planner/source';
import type {
  AnswerResult,
  PlannerAnswer,
  PlannerQuery,
  PlannerRead,
  PlannerViews,
} from '../../../src/ui/planner/types';
import { PlannerProvider } from '../../../src/ui/planner/use-planner';
import { ProgramScreen } from '../../screens/program/ProgramScreen';
import { NavigationProvider, useNavigation } from '../../src/frame/navigation';
import { pathOf } from '../../src/frame/routes';

const PHONE = 393;
const TALL = 834;
const WIDE = 1194;
const LOWER_A = 'd-2027-01-12';
const WORKOUT = `/program/workout/${LOWER_A}`;

let path = '';
function Here() {
  const { route } = useNavigation();
  path = pathOf(route);
  return route.screen === 'program' ? <ProgramScreen route={route} /> : null;
}

/** The made-up year, with a note of each answer sent and a reply that a test can hold back. */
function watched(day: MadeUpDay = 'workout', keeper?: Keeper) {
  const real = createMadeUpSource(day, keeper);
  const sent: { answer: PlannerAnswer; id: string }[] = [];
  const replies: AnswerResult[] = [];
  const source: PlannerSource = {
    read: (query) => real.read(query),
    subscribe: (onChange) => real.subscribe(onChange),
    answer: (answer, id) => {
      sent.push({ answer, id });
      const reply = replies.shift();
      return reply === undefined ? real.answer(answer, id) : Promise.resolve(reply);
    },
  };
  return { source, sent, replies };
}

async function open(link: string, source: PlannerSource, width = PHONE) {
  jest.spyOn(Dimensions, 'get').mockReturnValue({ width, height: 852, scale: 2, fontScale: 1 });
  jest.spyOn(Linking, 'getInitialURL').mockResolvedValue(`practice-workout:/${link}`);
  await render(
    <ThemeProvider mode="dark">
      <PlannerProvider source={source}>
        <NavigationProvider>
          <Here />
        </NavigationProvider>
      </PlannerProvider>
    </ThemeProvider>,
  );
  await waitFor(() => expect(path).toBe(link));
}
const button = (name: string | RegExp) => screen.findByRole('button', { name });
async function tap(name: string | RegExp) {
  const found = await button(name);
  await act(async () => {
    await fireEvent.press(found);
  });
}

/** Reads one page as a test wants it, and the rest as they are. */
function changing<P extends keyof PlannerViews>(
  page: P,
  change: (view: PlannerViews[P]) => PlannerViews[P],
): PlannerSource {
  const { source } = watched();
  const read = async (query: PlannerQuery): Promise<PlannerRead<unknown>> => {
    const got = await source.read(query);
    if (query.page !== page || got.kind === 'none') return got;
    return { kind: 'found', view: change(got.view as PlannerViews[P]) };
  };
  return { ...source, read: read as PlannerSource['read'] };
}

test('the year shows this block, the next one and the finished ones', async () => {
  await open('/program', watched().source);

  expect(await screen.findByText('Chest and back')).toBeOnTheScreen();
  expect(await screen.findByText('Finished')).toBeOnTheScreen();
  expect(screen.getByText('Year-end strength')).toBeOnTheScreen();
  expect(screen.getByText('Today, Jan 11')).toBeOnTheScreen();
});

test('a phone goes from the year to a block, a week and a workout, and back', async () => {
  await open('/program', watched().source);

  await tap('Year-end strength');
  expect(path).toBe('/program/block/b8');
  await tap(/^Week 2 of/);
  expect(path).toBe('/program/block/b8/week/b8-w2');
  await tap(/^Upper A workout/);
  expect(path).toBe('/program/workout/d-2026-11-23');
  await screen.findByText(/^Mon, Nov 23/);
  await tap('Back');
  expect(path).toBe('/program/block/b8/week/b8-w2');
  await tap('Back');
  await tap('Back');
  expect(path).toBe('/program');
});

test.each([
  ['Build a block', '/program', '/build'],
  ['Change this block', '/program/block/b10', '/build'],
  ['Go to today', '/program/workout/d-2027-01-11', '/today'],
])('%s leaves Program for its own page', async (name, from, to) => {
  await open(from, watched().source);

  await tap(name);

  expect(path).toBe(to);
});

test('a finished workout says what was done and opens its results', async () => {
  await open('/program/workout/d-2027-01-04', watched().source);

  expect((await screen.findAllByText(/^You did .* lb/)).length).toBeGreaterThan(0);
  expect(screen.queryByText('Move or skip')).toBeNull();
  await tap('See the results');

  expect(path).toMatch(/^\/progress\/workout\/./);
});

test('a move is sent once, and then both dates show', async () => {
  const { source, sent } = watched();
  await open(WORKOUT, source);

  await tap('Move or skip');
  await tap(/^Fri, Jan 15, Free/);
  await tap('Move to Fri, Jan 15');

  expect(sent.map(({ answer }) => answer)).toEqual([
    { kind: 'move_day', dayId: LOWER_A, to: '2027-01-15' },
  ]);
  expect(await screen.findByText(/^Fri, Jan 15, moved from Tue, Jan 12/)).toBeOnTheScreen();
  expect(screen.queryByTestId('move')).toBeNull();
});

test('Move does nothing until a free day is picked', async () => {
  const { source, sent } = watched();
  await open(WORKOUT, source);

  await tap('Move or skip');

  expect(await button('Move')).toBeDisabled();
  expect(screen.getByText('Tap a free day.')).toBeOnTheScreen();
  await tap('Cancel');
  expect(screen.queryByTestId('move')).toBeNull();
  expect(sent).toEqual([]);
});

test('a skip is sent once, says skipped and not missed, and can be undone', async () => {
  const { source, sent } = watched();
  await open(WORKOUT, source);

  await tap('Move or skip');
  await tap('Skip it');

  expect(await screen.findByText(/^Tue, Jan 12, skipped/)).toBeOnTheScreen();
  expect(screen.queryByText(/missed/i)).toBeNull();
  await tap('Undo skip');
  expect(await screen.findByText(/^Tue, Jan 12\. 7 sets/)).toBeOnTheScreen();
  expect(sent.map(({ answer }) => answer)).toEqual([
    { kind: 'skip_day', dayId: LOWER_A },
    { kind: 'restore_day', dayId: LOWER_A },
  ]);
});

test('a missed day says missed and can still move', async () => {
  await open('/program/workout/d-2027-01-11', watched('missed').source);

  expect(await screen.findByText(/^Mon, Jan 11, missed/)).toBeOnTheScreen();
  expect(await button('Move or skip')).toBeOnTheScreen();
});

test('an answer that may be lost stays in sight and is sent again under the same id', async () => {
  const { source, sent, replies } = watched();
  replies.push({ outcome: 'unknown' });
  await open(WORKOUT, source);

  await tap('Move or skip');
  await tap('Skip it');
  expect(await screen.findByText('This may not be saved.')).toBeOnTheScreen();
  expect(screen.queryByText(/skipped/)).toBeNull();
  await tap('Try again');

  expect(await screen.findByText(/^Tue, Jan 12, skipped/)).toBeOnTheScreen();
  expect(sent).toHaveLength(2);
  expect(sent[1]).toEqual(sent[0]);
});

test('a refused answer says why and changes nothing', async () => {
  const { source, replies } = watched();
  const why = { code: 'day_taken', text: 'That day is not free.', numbers: [] };
  replies.push({ outcome: 'refused', why });
  await open(WORKOUT, source);

  await tap('Move or skip');
  await tap(/^Fri, Jan 15, Free/);
  await tap('Move to Fri, Jan 15');

  expect(await screen.findByText(why.text)).toBeOnTheScreen();
  expect(await button('Move to Fri, Jan 15')).toBeEnabled();
  expect(screen.queryByText(/moved from/)).toBeNull();
});

test('a block after a break marks its away, return and easy weeks', async () => {
  await open('/program/block/b9', watched('back').source);

  expect(await screen.findByText('Away')).toBeOnTheScreen();
  expect(screen.getByText('off')).toBeOnTheScreen();
  expect(screen.getAllByText('lighter')).toHaveLength(2);
  expect(screen.getByText('easy week')).toBeOnTheScreen();
});

test('the year after a break shows this week without a made-up number', async () => {
  await open('/program', watched('back').source);

  expect(await screen.findByText('Way back')).toBeOnTheScreen();
  await tap('See the block');
  expect(path).toBe('/program/block/b9');
});

test('a week names what it trains, and a skip takes its sets away', async () => {
  const { source } = watched();
  await open('/program/block/b9/week/b9-w3', source);
  expect(await screen.findByText(/^Lats 10, Chest 9, Glutes 9, .* sets$/)).toBeOnTheScreen();

  await act(async () => {
    await source.answer({ kind: 'skip_day', dayId: LOWER_A }, 'skip');
  });

  expect(await screen.findByText(/^Lats 10, Chest 9, Upper back 5, .* sets$/)).toBeOnTheScreen();
});

test('a finished block shows three lifts first, then all of them', async () => {
  await open('/program/block/b8', watched().source);

  expect(await screen.findByText(/^20 of 20 workouts/)).toBeOnTheScreen();
  expect(screen.queryByText('Cable Lateral Raise')).toBeNull();
  await tap(/^All \d+ lifts$/);

  expect(screen.queryByText(/^All \d+ lifts$/)).toBeNull();
});

test.each([
  ['/program/block/gone', 'That block is not in your plan.'],
  ['/program/block/b9/week/gone', 'That week is not in your plan.'],
  ['/program/workout/gone', 'That workout is not in your plan.'],
])('the old link %s says it is gone', async (link, words) => {
  await open(link, watched().source);

  expect(await screen.findByText(words)).toBeOnTheScreen();
});

test.each([PHONE, WIDE])(
  'at %i wide, a plan that cannot be read says so once and can be read again',
  async (width) => {
    const { source } = watched();
    let isBroken = true;
    const read: PlannerSource['read'] = (query) =>
      isBroken ? Promise.reject(new Error('no')) : source.read(query);
    await open('/program', { ...source, read }, width);
    expect(await screen.findByText('Your plan could not be read.')).toBeOnTheScreen();
    expect(screen.getAllByText(/could not be read/)).toHaveLength(1);
    isBroken = false;
    await tap('Try again');

    expect(await screen.findByText('Chest and back')).toBeOnTheScreen();
  },
);

test('a plan with no blocks says so and still offers to build one', async () => {
  await open(
    '/program',
    changing('program', (view) => ({ ...view, blocks: [] })),
  );

  expect(await screen.findByText('No blocks yet.')).toBeOnTheScreen();
  expect(await button('Build a block')).toBeOnTheScreen();
});

test('an iPad with no blocks says so, and not that a block is gone', async () => {
  const noBlocks = changing('program', (view) => ({ ...view, blocks: [] }));
  await open('/program', noBlocks, WIDE);

  expect(await screen.findByText('No blocks yet.')).toBeOnTheScreen();
  expect(screen.queryByText(/not in your plan/)).toBeNull();
});

test('a workout with no day, length, reasons or loads says so in words', async () => {
  const source = changing('workout', (view) => ({
    ...view,
    day: {
      ...view.day,
      on: null,
      plannedOn: null,
      minutes: null,
      lifts: view.day.lifts.map((row) => ({ ...row, load: { kind: 'not_set' }, reason: null })),
    },
  }));
  await open(WORKOUT, source);

  expect(await screen.findByText('No day yet. 7 sets, time not known')).toBeOnTheScreen();
  expect(screen.getAllByText('no weight set')).toHaveLength(3);
});

test('a later week shows its loads as estimates', async () => {
  await open('/program/workout/d-2027-01-19', watched().source);

  expect((await screen.findAllByText('estimate')).length).toBeGreaterThan(0);
});

test('an iPad sideways keeps the block beside the workout that is open', async () => {
  await open(WORKOUT, watched().source, WIDE);

  expect(await screen.findByText(/^Tue, Jan 12\. 7 sets/)).toBeOnTheScreen();
  expect(await screen.findByText('Week 1')).toBeOnTheScreen();
  expect(screen.getByText('Cable Squat')).toBeOnTheScreen();
  await tap(/^Upper B workout, Thu, Jan 14/);

  expect(path).toBe('/program/workout/d-2027-01-14');
  expect(screen.getByText('Week 1')).toBeOnTheScreen();
  expect(await screen.findByText(/^Thu, Jan 14\. 10 sets/)).toBeOnTheScreen();
});

test('an iPad upright shows the week beside the workout, and a way back to the block', async () => {
  await open(WORKOUT, watched().source, TALL);

  expect(await screen.findByText('Week 3')).toBeOnTheScreen();
  expect(screen.queryByText('Week 1')).toBeNull();
  expect(within(await button('Lower A')).getByText('Tue, Jan 12')).toBeOnTheScreen();
  await tap('All of Chest and back');

  expect(path).toBe('/program/block/b9');
  expect(await screen.findByText('Week 1')).toBeOnTheScreen();
});

const EASY_DAY = '/program/workout/d-2027-02-01';

test.each([PHONE, TALL])(
  'at %i wide, a reason that every lift shares is said once, above the lifts',
  async (width) => {
    await open(EASY_DAY, watched().source, width);

    expect(await screen.findByText('Cable Chest Press')).toBeOnTheScreen();
    expect(screen.getAllByText('Easy week.')).toHaveLength(1);
  },
);

test.each([
  ['an easy week', 'workout', EASY_DAY, /^Easy week: half/, 'Easy week.'],
  ['the way back', 'back', '/program/workout/d-2027-01-25', /^80% of/, 'Light after your break.'],
  ['a climbing week', 'back', '/program/workout/d-2027-02-01', /^Halfway back/, 'Climbing back.'],
] as const)(
  'an iPad sideways leaves %s to the sentence beside the workout',
  async (_, day, link, sentence, reason) => {
    await open(link, watched(day).source, WIDE);

    expect(await screen.findByText('Cable Chest Press')).toBeOnTheScreen();
    expect(screen.getAllByText(sentence)).toHaveLength(1);
    expect(screen.queryByText(reason)).toBeNull();
  },
);

test('an iPad sideways still says a shared reason that the week does not give', async () => {
  await open('/program/workout/d-2027-01-19', watched().source, WIDE);

  expect(await screen.findByText('Cable Squat')).toBeOnTheScreen();
  expect(screen.getAllByText('Loads are set again each week.')).toHaveLength(1);
});

test('lifts with different reasons each keep their own', async () => {
  await open(WORKOUT, watched().source);

  expect(await screen.findByText('Reached your reps at 186 lb total.')).toBeOnTheScreen();
  expect(screen.getAllByText('Same again.')).toHaveLength(2);
});

describe('an old dumbbell weight', () => {
  const OLD = '{"format":3,"given":{"saidBasis":{}}}';
  const answers = (sent: readonly { answer: PlannerAnswer }[]) => sent.map(({ answer }) => answer);
  const DAY = 'd-2027-01-11';

  async function openOld() {
    const old = watched('workout', { read: () => OLD, write: () => undefined });
    await open(`/program/workout/${DAY}`, old.source);
    await screen.findAllByLabelText(/each or pair\?/);
    return old;
  }

  test('asks each or pair, and nothing is sent without a tap', async () => {
    const { sent } = await openOld();

    expect(screen.getAllByRole('button', { name: /^Each, / }).length).toBeGreaterThan(0);
    expect(screen.queryByText(/^Same for/)).toBeNull();
    expect(screen.queryByText('Undo')).toBeNull();
    expect(sent).toEqual([]);
  });

  test('is answered in one tap, then for the rest of the lift, and one Undo takes it back', async () => {
    const { sent, source } = await openOld();
    const before = await source.read({ page: 'workout', dayId: DAY });
    if (before.kind === 'none') throw new Error('no workout');
    const { lift, rowId } = before.view.day.lifts.find(({ load }) => load.kind === 'unclear')!;
    const all = before.view.unsaid[lift.exerciseId]!;
    const rest = all.filter((id) => id !== rowId);

    await tap(`Pair, ${lift.name}`);
    await tap(`Same for ${rest.length} more, ${lift.name}`);
    expect(screen.queryByText(/^Same for/)).toBeNull();
    await tap(`Undo, ${lift.name}`);

    const basis = 'dumbbell_pair';
    expect(answers(sent)).toEqual([
      { kind: 'say_basis', basis, rowIds: [rowId] },
      { kind: 'say_basis', basis, rowIds: rest },
      { kind: 'unsay_basis', basis, rowIds: [rowId, ...rest] },
    ]);
    expect(await button(`Each, ${lift.name}`)).toBeOnTheScreen();
    expect(await source.read({ page: 'workout', dayId: DAY })).toEqual(before);
  });
});
