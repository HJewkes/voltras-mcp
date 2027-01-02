import { screen } from '@testing-library/react-native';
import type { PlannerViews } from '../../../src/ui/planner/types';
import { madeUp, open, pathNow, sourceWith, tap } from './harness';

const PAGES = [
  ['/progress', 'Last full week, most: chest, 9 sets'],
  ['/progress/calendar', 'Last workouts'],
  ['/progress/records', 'Best set of each lift'],
  ['/progress/muscles', 'Sets for each muscle'],
  ['/progress/goals', 'Workouts, last 4 weeks'],
  ['/progress/weight', 'Each week, averaged'],
  ['/progress/lift/chest-press', 'Your best'],
  ['/progress/workout/s-2027-01-04', 'lifted'],
] as const;

test.each(PAGES)('a link to %s opens that page on an iPhone', async (path, words) => {
  await open(path);

  expect(screen.getByText(words)).toBeOnTheScreen();
  expect(pathNow()).toBe(path);
});

test.each(PAGES.slice(1))('an iPad keeps the list beside %s', async (path, words) => {
  await open(path, { size: 'wide' });

  expect(screen.getByText(words)).toBeOnTheScreen();
  expect(screen.getByLabelText('Lifts and records')).toBeOnTheScreen();
});

test('the first page on an iPad is the calendar', async () => {
  await open('/progress', { size: 'tall' });

  expect(screen.getByText('Last workouts')).toBeOnTheScreen();
  expect(screen.getByLabelText('Calendar')).toBeSelected();
});

test('an iPhone goes in one step at a time and back the same way', async () => {
  await open('/progress');

  await tap('Lifts and records');
  await tap('Cable Chest Press');
  expect(pathNow()).toBe('/progress/lift/chest-press');
  await tap('Back');
  expect(pathNow()).toBe('/progress/records');
  await tap('Back');
  expect(pathNow()).toBe('/progress');
  expect(screen.queryByLabelText('Back')).toBeNull();
});

test('a day of the calendar opens its workout, and that one leads to its neighbours', async () => {
  await open('/progress/calendar');

  await tap('Upper A, Mon, Jan 4');
  expect(pathNow()).toBe('/progress/workout/s-2027-01-04');
  await tap('Jan 5 ›');
  expect(pathNow()).toBe('/progress/workout/s-2027-01-05');
  await tap('‹ Jan 4');
  expect(pathNow()).toBe('/progress/workout/s-2027-01-04');
});

test('a workout in a lift’s own list opens it', async () => {
  await open('/progress/lift/chest-press');

  await tap('Workout on Jan 4');

  expect(pathNow()).toBe('/progress/workout/s-2027-01-04');
});

test.each([
  ['/progress/lift/no-such-lift', 'This lift is not in your workouts.'],
  ['/progress/workout/no-such-day', 'This workout is not on record.'],
])('the old link %s says so, and Back still works', async (path, words) => {
  await open(path);

  expect(screen.getByText(words)).toBeOnTheScreen();
  await tap('Back');
  expect(pathNow()).not.toBe(path);
});

const READS = ['progress', 'calendar', 'records', 'muscles', 'goals', 'bodyweight'] as const;
const PATHS: Record<(typeof READS)[number], string> = {
  progress: '/progress',
  calendar: '/progress/calendar',
  records: '/progress/records',
  muscles: '/progress/muscles',
  goals: '/progress/goals',
  bodyweight: '/progress/weight',
};

test.each(READS)('when %s cannot be read, it says so and can be asked again', async (page) => {
  const view = (await madeUp({ page })) as PlannerViews[typeof page];
  const source = sourceWith({ [page]: new Error('gone') });
  const read = jest.spyOn(source, 'read');
  await open(PATHS[page], { source });
  expect(screen.getByText('This could not be read.')).toBeOnTheScreen();

  read.mockResolvedValue({ kind: 'found', view } as never);
  await tap('Try again');

  expect(screen.queryByText('This could not be read.')).toBeNull();
});
