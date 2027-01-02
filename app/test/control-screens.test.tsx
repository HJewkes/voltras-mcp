import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { TodaysExercise, TodaysWorkout } from '../../src/dashboard/read-models/todays-workout';
import type { Snapshot } from '../../src/dashboard/spa/adapter';
import { dashboardStore } from '../../src/dashboard/spa/store';
import { rest } from '../../src/ui/control/__tests__/load-card-fixture';
import { LoadCard } from '../../src/ui/control/LoadCard';
import { ReleaseLoad } from '../../src/ui/control/ReleaseLoad';
import { releaseStore } from '../../src/ui/control/release-load';
import { ReadyScreen } from '../../src/ui/control/start/ReadyScreen';
import { StartScreen } from '../../src/ui/control/start/StartScreen';
import { WorkoutListButtons } from '../../src/ui/control/WorkoutButtons';
import { IPAD_SIDEWAYS, IPAD_UPRIGHT, IPHONE, useDevice, webElements } from './native-draw';

// A stand-in: titan's line chart still draws with a browser's SVG (VW-1302).
jest.mock('@titan-design/react-ui/line-chart', () => ({
  LineChart: jest.requireActual<typeof import('react-native')>('react-native').View,
}));

const SIZES = [
  ['iPhone', IPHONE],
  ['iPad sideways', IPAD_SIDEWAYS],
  ['iPad upright', IPAD_UPRIGHT],
] as const;
const LAST = {
  startedAt: '2026-12-28T17:00:00.000Z',
  sets: 3,
  reps: 27,
  volumeLbs: 2700,
  leftOutSets: 0,
};
const weeks = [90, 95, 100].map((lbs, week) => ({
  startsAt: `2026-12-${String(7 + week * 7).padStart(2, '0')}T00:00:00.000Z`,
  lbs,
}));
const ROW: TodaysExercise = {
  exerciseId: 'cable-row',
  name: 'Cable Row',
  order: 0,
  active: false,
  sets: 3,
  repsLow: 8,
  weightLbs: 100,
  changeLbs: 5,
  history: { isBarTotal: false, weeks, last: LAST },
};
const TODAY: TodaysWorkout = {
  id: 'day-a',
  name: 'Day A',
  exercises: [ROW],
  plannedMinutes: 40,
  look: { muscles: [{ muscle: 'lats', sets: 3 }], lastTime: LAST },
};
const NO_SETS = { active: null, completed: [] };
const IDLE: Snapshot = {
  session: null,
  devices: [{ slotId: 'left', device: { connected: true }, sets: NO_SETS }],
  sets: NO_SETS,
  control: 'load',
  workoutOffer: { id: 'day-a', name: 'Day A', exercises: 1, sets: 3 },
};

const show = (snapshot: Snapshot) =>
  act(async () => dashboardStore.getState().applySnapshot(snapshot, Date.now()));

beforeEach(() => {
  jest.useFakeTimers();
  // Nothing answers: these screens draw from the store.
  globalThis.fetch = jest.fn().mockRejectedValue(new Error('offline'));
  releaseStore.setState(releaseStore.getInitialState());
});

afterEach(() => jest.useRealTimers());

describe.each(SIZES)('on an %s', (name, size) => {
  const isPhone = name === 'iPhone';
  beforeEach(() => act(async () => useDevice(size)));

  test('the start screen draws natively, with its button', async () => {
    await show(IDLE);
    await render(<StartScreen today={TODAY} isPhone={isPhone} />);

    expect(screen.getByText("Today's workout")).toBeTruthy();
    expect(screen.getByLabelText(isPhone ? /^Unlock/ : /^Start workout/)).toBeTruthy();
    expect(webElements()).toEqual([]);
  });

  test('the screen before the first set draws natively, with its chart', async () => {
    await render(<ReadyScreen lift={ROW} displayUnit="lbs" isPhone={isPhone} />);
    const layout = { width: 320, height: 170, x: 0, y: 0 };
    await fireEvent(screen.getByTestId('weeks-chart'), 'layout', { nativeEvent: { layout } });

    expect(screen.getByTestId('ready-screen')).toBeTruthy();
    expect(webElements()).toEqual([]);
  });

  test('the load card draws natively, with both loads', async () => {
    await show(rest());
    await render(<LoadCard isPhone={isPhone} />);

    expect(screen.getByTestId('load-card')).toBeTruthy();
    expect(webElements()).toEqual([]);
  });

  test('the workout buttons draw natively', async () => {
    await show(rest());
    await render(<WorkoutListButtons setsDone="1 of 3" />);

    expect(screen.getByTestId('workout-buttons')).toBeTruthy();
    expect(webElements()).toEqual([]);
  });

  test('release draws natively, and only a phone asks for a hold', async () => {
    await render(<ReleaseLoad stopLine={null} />);

    expect(screen.queryByTestId('hold-area') !== null).toBe(isPhone);
    expect(webElements()).toEqual([]);
  });
});

test('a short press on release sends nothing on a phone', async () => {
  await act(async () => useDevice(IPHONE));
  await render(<ReleaseLoad stopLine={null} />);

  await fireEvent.press(screen.getByText('Release load'));

  expect(globalThis.fetch).not.toHaveBeenCalled();
  expect(releaseStore.getState().isSending).toBe(false);
});
