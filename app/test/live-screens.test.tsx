import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { Snapshot, SnapshotDeviceEntry } from '../../src/dashboard/spa/adapter';
import { dashboardStore } from '../../src/dashboard/spa/store';
import { repsAt, snapshotOf, unit } from '../../src/ui/live/__tests__/bar-snapshot-fixture';
import { ChromeTopBar } from '../../src/ui/live/ChromeTopBar';
import { SessionEndedView } from '../../src/ui/live/EmptyLiveView';
import { LiveScreen } from '../../src/ui/live/LiveScreen';
import { LoadBanner } from '../../src/ui/live/LoadBanner';
import { StopLine } from '../../src/ui/live/StopLine';
import {
  IPAD_SIDEWAYS,
  IPAD_UPRIGHT,
  IPHONE,
  placeViews,
  useDevice,
  webElements,
} from './native-draw';

const STOP = "Stop: use the unit's controls";
const SIZES = [
  ['iPhone', IPHONE],
  ['iPad sideways', IPAD_SIDEWAYS],
  ['iPad upright', IPAD_UPRIGHT],
] as const;
const REPS = repsAt([0.7, 0.68, 0.65]);
const LEFT = unit('left', REPS);
const DUAL = snapshotOf([LEFT, unit('right', REPS)], undefined);
const BAR = snapshotOf([LEFT, unit('right', REPS)]);
const SINGLE = snapshotOf([LEFT]);

/** The unit with its set done, and the rest after it running. */
function resting(): Snapshot {
  const device = { connected: true, weightLbs: 40 };
  const done = {
    set: { setId: 'set-1', reps: REPS, repCount: 3 },
    device,
    exerciseName: 'VTS Squat',
  };
  const entry = {
    slotId: 'left',
    device,
    sets: { active: null, completed: [done] },
  } as SnapshotDeviceEntry;
  return {
    ...snapshotOf([entry]),
    sets: entry.sets!,
    rest: {
      restId: 'rest-1',
      startedAt: new Date(Date.now() - 30_000).toISOString(),
      prescribedMs: 120_000,
    } as unknown as NonNullable<Snapshot['rest']>,
  };
}

/** The scrim is not for a screen reader, so a search leaves it out. */
const HIDDEN = { includeHiddenElements: true };

const show = (snapshot: Snapshot) =>
  act(async () => dashboardStore.getState().applySnapshot(snapshot, Date.now()));

beforeEach(() => {
  jest.useFakeTimers();
  dashboardStore.setState(dashboardStore.getInitialState());
  globalThis.fetch = jest.fn().mockRejectedValue(new Error('offline'));
});
afterEach(() => jest.useRealTimers());

describe.each(SIZES)('on an %s', (_name, size) => {
  beforeEach(() => act(async () => useDevice(size)));

  test.each([
    ['one unit', SINGLE],
    ['two units', DUAL],
    ['two units on one bar', BAR],
  ])('a running set draws natively on %s, under the stop line', async (_units, snapshot) => {
    await show({ ...snapshot, control: 'load' });
    await render(
      <>
        <StopLine />
        <LiveScreen />
      </>,
    );

    expect(screen.getByText(STOP)).toBeTruthy();
    expect(screen.getAllByText('VTS Squat').length).toBeGreaterThan(0);
    expect(webElements()).toEqual([]);
  });

  test('the stop line shows during a set with control off too', async () => {
    await show(SINGLE);
    await render(<StopLine />);

    expect(screen.getByText(STOP)).toBeTruthy();
  });

  test('the rest draws natively', async () => {
    await show(resting());
    await render(<LiveScreen />);

    expect(screen.getByText('SET VERDICT')).toBeTruthy();
    expect(webElements()).toEqual([]);
  });

  test('the start of the app and the end of a workout draw natively', async () => {
    await render(
      <>
        <LiveScreen />
        <SessionEndedView />
      </>,
    );

    expect(screen.getByText('Session complete')).toBeTruthy();
    expect(webElements()).toEqual([]);
  });

  test('the top bar and the load banner draw natively with a unit lost', async () => {
    const lost = unit('left', null, { connected: false, weightLbs: 40 });
    await show({ ...snapshotOf([lost]), isStopping: true });
    await render(
      <>
        <ChromeTopBar state="idle" subtitle="" hasUnitToggle />
        <LoadBanner />
      </>,
    );

    expect(screen.getByTestId('unit-status')).toBeTruthy();
    expect(screen.getByTestId('load-banner')).toBeTruthy();
    expect(webElements()).toEqual([]);
  });
});

test('the session list opens on a phone and closes again', async () => {
  await act(async () => useDevice(IPHONE));
  placeViews(0, 120, 390, 56);
  await show(SINGLE);
  await render(<LiveScreen />);

  await fireEvent.press(screen.getByTestId('session-strip'));

  expect(screen.getByTestId('phone-sheet')).toBeTruthy();
  expect(screen.getByTestId('phone-sheet-scrim', HIDDEN)).toHaveStyle({ top: 120 });
  expect(webElements()).toEqual([]);
  await fireEvent.press(screen.getByLabelText('Close'));
  expect(screen.queryByTestId('phone-sheet')).toBeNull();
});
