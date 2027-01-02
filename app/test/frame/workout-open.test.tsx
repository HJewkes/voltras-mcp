// What the frame does on every page while a workout is open.

import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { Text } from 'react-native';
import type { Snapshot } from '../../../src/dashboard/spa/adapter';
import { dashboardStore } from '../../../src/dashboard/spa/store';
import { snapshotOf, unit } from '../../../src/ui/live/__tests__/bar-snapshot-fixture';
import { lockStore, RELOCK_MS, unlock } from '../../../src/ui/control/control-lock';
import { PlanChoiceProvider } from '../../../src/ui/plan-choice/use-plan-choice';
import { createMadeUpPlanChoices } from '../../../src/ui/plan-choice/made-up/source';
import { Frame } from '../../src/frame/Frame';
import { NavigationProvider } from '../../src/frame/navigation';

const mockDoSet = jest.fn().mockResolvedValue(undefined);
jest.mock('../../src/engine/AppEngine', () => ({
  useRuntime: () => ({ practice: { doSet: mockDoSet } }),
}));
jest.mock('expo-keep-awake', () => ({
  activateKeepAwakeAsync: jest.fn().mockResolvedValue(undefined),
  deactivateKeepAwake: jest.fn().mockResolvedValue(undefined),
}));

const resting = (): Snapshot => {
  const open = snapshotOf([unit('left', null)]);
  const devices = open.devices.map((entry) => ({ ...entry, sets: { active: null } }));
  return { ...open, devices, sets: { active: null } } as Snapshot;
};
const show = (snapshot: Snapshot) =>
  act(async () => dashboardStore.getState().applySnapshot(snapshot, Date.now()));
const draw = () =>
  render(
    <PlanChoiceProvider source={createMadeUpPlanChoices('none')}>
      <NavigationProvider>
        <Frame>
          <Text>A page</Text>
        </Frame>
      </NavigationProvider>
    </PlanChoiceProvider>,
  );

beforeEach(() => {
  jest.clearAllMocks();
  dashboardStore.setState(dashboardStore.getInitialState());
});
afterEach(() => jest.useRealTimers());

test('with no workout the screen may sleep and nothing is said of practice', async () => {
  await draw();

  expect(activateKeepAwakeAsync).not.toHaveBeenCalled();
  expect(screen.queryByText('Practice units')).toBeNull();
});

test('a workout keeps the screen on between its sets too, until it ends', async () => {
  await draw();
  await show(resting());
  expect(activateKeepAwakeAsync).toHaveBeenCalledTimes(1);
  expect(deactivateKeepAwake).not.toHaveBeenCalled();

  await show({ ...resting(), session: null });
  expect(deactivateKeepAwake).toHaveBeenCalledTimes(1);
});

test('an open workout says it is on practice units, and leads to the page that does a set', async () => {
  await draw();
  await show(resting());
  expect(screen.getByText('Practice units')).toBeOnTheScreen();
  expect(screen.queryByText(/Do a set/)).toBeNull();

  await fireEvent.press(screen.getByText('Go to the workout'));
  await fireEvent.press(screen.getByText(/Do a set of/));
  expect(mockDoSet).toHaveBeenCalledWith(8);
});

test('a touch on any page keeps an unlocked phone unlocked for the whole time again', async () => {
  jest.useFakeTimers();
  await draw();
  await act(async () => unlock());
  await act(async () => jest.advanceTimersByTime(RELOCK_MS - 1));

  await fireEvent(screen.getByText('A page'), 'touchStart');
  await act(async () => jest.advanceTimersByTime(RELOCK_MS - 1));
  expect(lockStore.getState().isUnlocked).toBe(true);
  await act(async () => jest.advanceTimersByTime(1));
  expect(lockStore.getState().isUnlocked).toBe(false);
});
