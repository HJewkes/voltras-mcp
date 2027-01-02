import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';
import { AppEngine } from '../../src/engine/AppEngine';
import { startRuntime, stopRuntime } from '../../runtime/runtime';

jest.mock('../../runtime/runtime', () => ({ startRuntime: jest.fn(), stopRuntime: jest.fn() }));
jest.mock('../../src/engine/sources', () => ({ storeSources: jest.fn() }));

const pages = <Text>The pages</Text>;

beforeEach(() => {
  jest.mocked(stopRuntime).mockResolvedValue();
  jest.mocked(startRuntime).mockReset();
});

test('a store that does not open says so, and can be tried again', async () => {
  jest.mocked(startRuntime).mockRejectedValue(new Error('broken'));
  await render(<AppEngine>{pages}</AppEngine>);

  expect(await screen.findByText(/could not be opened. Nothing was deleted/)).toBeOnTheScreen();
  await fireEvent.press(screen.getByText('Try again'));
  expect(startRuntime).toHaveBeenCalledTimes(2);
  expect(screen.queryByText('The pages')).toBeNull();
});

test('no page is drawn before the store is open', async () => {
  jest.mocked(startRuntime).mockReturnValue(new Promise(() => undefined));
  await render(<AppEngine>{pages}</AppEngine>);

  expect(screen.queryByText('The pages')).toBeNull();
});

test('the engine stops with the app', async () => {
  jest.mocked(startRuntime).mockReturnValue(new Promise(() => undefined));
  const { unmount } = await render(<AppEngine>{pages}</AppEngine>);
  await act(async () => unmount());

  expect(stopRuntime).toHaveBeenCalled();
});
