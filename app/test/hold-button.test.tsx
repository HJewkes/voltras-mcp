import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { HoldButton } from '../../src/ui/control/HoldButton';
import { watchAppState, webElements } from './native-draw';

// The one set of methods every view has in a test.
const { default: nativeMethods } = jest.requireActual<{
  default: { measureInWindow: jest.Mock<void, [(...box: number[]) => void]> };
}>('@react-native/jest-preset/jest/MockNativeMethods');

const onHeld = jest.fn();
const onHolding = jest.fn();
const setAppState = watchAppState();

const touch = (type: string, { at = 0, fingers = 1 } = {}) =>
  fireEvent(screen.getByTestId('hold-area'), type, {
    nativeEvent: { pageX: at, pageY: at, touches: Array.from({ length: fingers }) },
  });
const pass = (ms: number) => act(async () => jest.advanceTimersByTime(ms));

beforeEach(async () => {
  jest.useFakeTimers();
  onHeld.mockClear();
  onHolding.mockClear();
  const props = { label: 'Release load', hint: 'Hold 1 second', height: 64, fontSize: 20 };
  await render(<HoldButton {...props} isHolding={false} {...{ onHeld, onHolding }} />);
});
afterEach(() => jest.useRealTimers());

test('draws with native parts', () => {
  expect(screen.getByText('Release load').type).toBe('Text');
  expect(webElements()).toEqual([]);
});

test('acts after one second of one touch, and not before', async () => {
  await touch('responderStart');
  await pass(999);
  expect(onHeld).not.toHaveBeenCalled();
  expect(onHolding).toHaveBeenLastCalledWith(true);

  await pass(1);

  expect(onHeld).toHaveBeenCalledTimes(1);
  expect(onHolding).toHaveBeenLastCalledWith(false);
});

test('a press on the button inside, as a screen reader makes, does nothing', async () => {
  await fireEvent.press(screen.getByText('Release load'));
  await pass(2000);

  expect(onHeld).not.toHaveBeenCalled();
});

test('takes the touch before the button inside can', () => {
  const area = screen.getByTestId('hold-area');

  expect(area.props.onStartShouldSetResponderCapture()).toBe(true);
  expect(area.props.onResponderTerminationRequest()).toBe(false);
});

test.each([
  ['a short press', () => touch('responderEnd')],
  ['a touch the system took away', () => touch('responderTerminate')],
  ['a second finger', () => touch('responderStart', { fingers: 2 })],
  ['leaving the app', () => act(async () => setAppState('background'))],
  ['a call over the app', () => act(async () => setAppState('inactive'))],
])('does nothing after %s', async (_name, interrupt) => {
  await touch('responderStart');
  await pass(900);
  await interrupt();
  expect(onHolding).toHaveBeenLastCalledWith(false);
  await pass(2000);

  expect(onHeld).not.toHaveBeenCalled();
});

test('sliding off starts over, and a small roll of the finger does not', async () => {
  nativeMethods.measureInWindow.mockImplementation((tell) => tell(0, 0, 200, 64));
  await touch('responderStart');
  await touch('responderMove', { at: 79 });
  expect(onHolding).toHaveBeenLastCalledWith(true);

  await touch('responderMove', { at: 81 });
  await pass(2000);

  expect(onHeld).not.toHaveBeenCalled();
});
