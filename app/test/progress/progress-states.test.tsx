import { screen } from '@testing-library/react-native';
import type {
  BodyweightNow,
  GoalsView,
  LiftDay,
  LiftGoal,
  LiftView,
  MuscleWeek,
  ReadLbs,
} from '../../../src/ui/planner/types';
import { madeUp, open, sourceWith, tap } from './harness';

jest.mock('@titan-design/react-ui/workout', () => ({
  ...jest.requireActual('@titan-design/react-ui/workout'),
  // titan's record list draws web icons until its next release.
  PrHistoryModal: ({ records }: { records: { value: string }[] }) => {
    const { Text } = jest.requireActual('react-native');
    return <Text>{`records: ${records.map(({ value }) => value).join(' | ')}`}</Text>;
  },
}));

const NEVER_WEIGHED: BodyweightNow = { today: null, last: null, weekAverageLbs: null };
const LIFT = '/progress/lift/chest-press';

test('with nothing done yet, every line of the first page says so in words', async () => {
  const progress = {
    ...(await madeUp({ page: 'progress' })),
    ...{ workouts: 0, since: null, newestRecord: null, mostTrained: null },
    ...{ goals: { met: 0, of: 0 }, bodyweight: NEVER_WEIGHED },
  };
  const calendar = { today: progress.today, workouts: [] };
  const goals = { ...(await madeUp({ page: 'goals' })), goals: [] };
  await open('/progress', { source: sourceWith({ progress, calendar, goals }) });

  for (const words of [
    ...['No workouts yet', 'No records yet', 'No sets in the last full week'],
    ...['No lift goals this block', 'Not weighed yet'],
  ]) {
    expect(screen.getByText(words)).toBeOnTheScreen();
  }
});

// --- a lift ---

const at = (lbs: number): ReadLbs => ({ lbs, scale: 'each_unit', reads: 'each_unit' });
function day(on: string, lbs: number, more: Partial<LiftDay> = {}): LiftDay {
  const top = { reps: 8, load: at(lbs), repsLeft: null };
  return {
    ...{ on, top, sets: [top], sessionId: `s-${on}`, isEasy: false, isRecord: false },
    bestSingle: at(Math.round(lbs * 1.27)),
    ...more,
  };
}
async function liftWith(days: LiftDay[], record: Partial<LiftView['record']> = {}) {
  const view = await madeUp({ page: 'lift', exerciseId: 'chest-press' });
  return sourceWith({ lift: { ...view, days, record: { ...view.record, ...record } } });
}

test('an easy week is never a record, even when it is marked as one', async () => {
  const source = await liftWith([
    day('2026-12-21', 130),
    day('2026-12-28', 135, { isRecord: true }),
    day('2027-01-04', 999, { isRecord: true, isEasy: true }),
  ]);
  await open(LIFT, { source });

  expect(screen.getAllByText('best yet')).toHaveLength(1);
  expect(screen.getByText('easy week')).toBeOnTheScreen();
  await tap('All records');

  expect(screen.getByText('records: 8 × 135 lb')).toBeOnTheScreen();
});

test('where a lift started leaves an easy week out', async () => {
  const source = await liftWith([day('2026-12-21', 60, { isEasy: true }), day('2026-12-28', 135)]);
  await open(LIFT, { source });

  expect(screen.getByText('8 × 135 lb, Dec 28')).toBeOnTheScreen();
});

test('the most one rep could lift is worded as an estimate', async () => {
  await open(LIFT);

  expect(screen.getByText(/^about \d+ lb, /)).toBeOnTheScreen();
});

test('a lift with no load recorded says so and shows no number', async () => {
  const top = { reps: 12, load: null, repsLeft: null };
  const source = await liftWith(
    [day('2027-01-04', 0, { top: null, sets: [top, top], bestSingle: null })],
    { heaviest: null, bestSingle: null },
  );
  await open(LIFT, { source });

  expect(screen.getByText('No load recorded')).toBeOnTheScreen();
  expect(screen.getByText('No load recorded in a hard week here.')).toBeOnTheScreen();
  expect(screen.getByText('12, 12, load not recorded')).toBeOnTheScreen();
  expect(screen.queryByLabelText('All records')).toBeNull();
});

test('a lift never done has neither chart nor bests', async () => {
  await open(LIFT, { source: await liftWith([]) });

  expect(screen.getByText('This lift has no sets on record.')).toBeOnTheScreen();
  expect(screen.queryByText('Your best')).toBeNull();
});

test('days that count something else are left off the chart, and it says how many', async () => {
  const both: ReadLbs = { lbs: 300, scale: 'bar_total', reads: 'bar_total' };
  const source = await liftWith([
    day('2026-12-28', 150),
    day('2027-01-04', 300, { bestSingle: both }),
  ]);
  await open(LIFT, { source });

  expect(screen.getByText(/in lb total\. Never tested\./)).toBeOnTheScreen();
  expect(screen.getByText(/^1 day left out/)).toBeOnTheScreen();
});

test('in the list of lifts, only a new record is marked and a missing load is said', async () => {
  const [first, second] = await madeUp({ page: 'records' });
  const source = sourceWith({
    records: [
      { ...first!, isNew: true },
      { ...second!, isNew: false, heaviest: null, bestSingle: null },
    ],
  });
  await open('/progress/records', { source });

  expect(screen.getAllByText('new')).toHaveLength(1);
  expect(screen.getByText('No load recorded in a hard week')).toBeOnTheScreen();
});

test('no lifts at all is said in words', async () => {
  await open('/progress/records', { source: sourceWith({ records: [] }) });

  expect(screen.getByText('No lifts done yet.')).toBeOnTheScreen();
});

// --- a past workout ---

test('what a past workout does not know is said, and never shown as 0', async () => {
  const view = await madeUp({ page: 'past_workout', sessionId: 's-2027-01-04' });
  const [lift] = view.workout.lifts;
  const sets = [{ reps: 9, load: null, repsLeft: 2 }];
  const workout = { ...view.workout, minutes: null, liftedLbs: null, lifts: [{ ...lift!, sets }] };
  const source = sourceWith({ past_workout: { workout, before: null, after: null } });
  await open('/progress/workout/s-2027-01-04', { source });

  expect(screen.getByLabelText('time: not known')).toBeOnTheScreen();
  expect(screen.getByLabelText('lifted: not known')).toBeOnTheScreen();
  expect(screen.getByText('not recorded')).toBeOnTheScreen();
  expect(screen.getByText('2 reps left')).toBeOnTheScreen();
  expect(screen.queryByLabelText(/^‹|›$/)).toBeNull();
});

// --- muscles ---

async function weekWith(week: Partial<MuscleWeek>) {
  const view = await madeUp({ page: 'muscles' });
  return sourceWith({ muscles: { ...view, weeks: [{ ...view.weeks[0]!, ...week }] } });
}

test('sets done stand beside sets planned, with no word on whether it is enough', async () => {
  const source = await weekWith({
    muscles: [
      { muscle: 'chest', done: 9, planned: 9 },
      { muscle: 'lats', done: 7, planned: 9 },
      { muscle: 'quads', done: 5, planned: 3 },
      { muscle: 'calves', done: 4, planned: null },
    ],
  });
  await open('/progress/muscles', { source });

  for (const words of ['9 sets', '7 of 9 sets', '5 sets, 3 planned', '4 sets']) {
    expect(screen.getByText(words)).toBeOnTheScreen();
  }
  expect(screen.queryByText(/enough|too few|too many|low|high/i)).toBeNull();
  expect(screen.queryByLabelText(/enough|too few|too many|below|above/i)).toBeNull();
});

test('a week off and an easy week are named', async () => {
  await open('/progress/muscles', { source: await weekWith({ muscles: [] }) });
  expect(screen.getByText('A week off.')).toBeOnTheScreen();

  await open('/progress/muscles', { source: await weekWith({ isEasy: true }) });
  expect(screen.getByText('easy week')).toBeOnTheScreen();
});

test('another week can be picked', async () => {
  const { weeks } = await madeUp({ page: 'muscles' });
  await open('/progress/muscles');
  expect(screen.getByText('Jan 4 to Jan 10')).toBeOnTheScreen();

  await tap('Dec 28');

  expect(weeks[1]!.startsOn).toBe('2026-12-28');
  expect(screen.getByText('Dec 28 to Jan 3')).toBeOnTheScreen();
});

// --- goals ---

const ON_TRACK = { verdict: 'open', pace: 'on_track' } as const;

async function goalsWith(changed: Partial<GoalsView>) {
  return sourceWith({ goals: { ...(await madeUp({ page: 'goals' })), ...changed } });
}

test('with no block there are no goals, and the rest stays', async () => {
  const source = await goalsWith({ block: null, goals: [], week: null, bodyweight: NEVER_WEIGHED });
  await open('/progress/goals', { source });

  expect(screen.getByText('No block is running, so there are no lift goals.')).toBeOnTheScreen();
  expect(screen.getByText('Not weighed yet')).toBeOnTheScreen();
});

test.each<[string, Pick<LiftGoal, 'verdict' | 'pace'>[]]>([
  ['3 on track', [ON_TRACK, ON_TRACK, ON_TRACK]],
  ['2 on track, 1 behind', [ON_TRACK, { verdict: 'open', pace: 'behind' }, ON_TRACK]],
  ['1 met, 2 on track', [ON_TRACK, { verdict: 'met', pace: null }, ON_TRACK]],
  [
    '1 missed, 2 not judged',
    [
      { verdict: 'open', pace: null },
      { verdict: 'too_little_data', pace: null },
      { verdict: 'missed', pace: null },
    ],
  ],
])('the Goals row says how they stand: %s', async (words, standings) => {
  const [goal] = (await madeUp({ page: 'goals' })).goals;
  const goals = standings.map((one, i) => ({ ...goal!, ...one, goalId: String(i) }));
  await open('/progress', { source: await goalsWith({ goals }) });

  expect(screen.getByText(words)).toBeOnTheScreen();
});

test('goals that cannot be read leave the other rows as they are', async () => {
  await open('/progress', { source: sourceWith({ goals: new Error('gone') }) });

  expect(screen.getByText('Could not be read')).toBeOnTheScreen();
  expect(screen.getByText(/^Newest: /)).toBeOnTheScreen();
});

test('a block without goals says so', async () => {
  await open('/progress/goals', { source: await goalsWith({ goals: [] }) });

  expect(screen.getByText('No lift goals in this block.')).toBeOnTheScreen();
});

test('a goal nobody can judge is said in words, with no dash', async () => {
  const { goals } = await madeUp({ page: 'goals' });
  const [first, second] = goals;
  const source = await goalsWith({
    goals: [
      { ...first!, best: null, days: [], pace: null },
      { ...second!, verdict: 'too_little_data', pace: null },
    ],
  });
  await open('/progress/goals', { source });

  expect(screen.getByText(/Nothing done towards it yet\./)).toBeOnTheScreen();
  expect(screen.getByText(/Too little was done to judge it\./)).toBeOnTheScreen();
  expect(screen.queryByText(/—|Calibrating/)).toBeNull();
});

test('workouts done stand beside those planned, or alone when none were', async () => {
  const done = { done: 3, planned: 4, sets: 20 };
  await open('/progress/goals', { source: await goalsWith({ attendance: done }) });
  expect(screen.getByText('3 of 4 planned')).toBeOnTheScreen();

  const unplanned = { ...done, planned: 0 };
  await open('/progress/goals', { source: await goalsWith({ attendance: unplanned }) });
  expect(screen.getByText('3 done, none planned')).toBeOnTheScreen();
});

test.each([
  ['Missed', '1 missed', { verdict: 'missed', pace: null }, 'Behind'],
  ['Behind', '1 behind', { verdict: 'open', pace: 'behind' }, 'Missed'],
] as const)('%s on the card goes with %s in the row', async (onCard, inRow, standing, other) => {
  const [goal] = (await madeUp({ page: 'goals' })).goals;
  const source = await goalsWith({ goals: [{ ...goal!, ...standing }] });
  await open('/progress/goals', { source, size: 'wide' });

  expect(screen.getByText(onCard)).toBeOnTheScreen();
  expect(screen.getByText(inRow)).toBeOnTheScreen();
  expect(screen.queryByText(other)).toBeNull();
});

test('a goal that counts both units together says so', async () => {
  await open('/progress/goals');

  expect(screen.getByText(/Cable Squat counts both units together\./)).toBeOnTheScreen();
});

// --- bodyweight ---

test('never weighed has no chart and no number', async () => {
  const bodyweight = { now: NEVER_WEIGHED, days: [], weeks: [], change: null };
  await open('/progress/weight', { source: sourceWith({ bodyweight }) });

  expect(screen.getByText('Not weighed yet.')).toBeOnTheScreen();
  expect(screen.queryByText(/\d/)).toBeNull();
});

test('a weigh-in is sent once, with the number on the stepper', async () => {
  const source = sourceWith();
  const answer = jest.spyOn(source, 'answer');
  await open('/progress/weight', { source });
  const { now } = await madeUp({ page: 'bodyweight' });

  await tap('This morning, more');
  await tap('Save');

  const lbs = Math.round((now.last!.lbs + 0.5) * 10) / 10;
  expect(answer.mock.calls).toEqual([[{ kind: 'weigh_in', lbs }, expect.any(String)]]);
  expect(await screen.findByText(`${lbs} lb saved.`)).toBeOnTheScreen();
});
