import { fireEvent, render, screen } from '@testing-library/react-native';
import { Linking } from 'react-native';
import { App } from '../src/App';

jest.mock('../src/engine/store-choice', () => ({ isMadeUp: () => true }));

const heading = (name: string) => screen.findByRole('header', { name: new RegExp(`^${name}\\b`) });

test('opens on Today, with no unit connected', async () => {
  await render(<App />);

  expect(await heading('Today')).toBeOnTheScreen();
  expect(screen.getByLabelText('No unit connected')).toBeOnTheScreen();
});

test('each of the three places opens its own screen', async () => {
  await render(<App />);
  await heading('Today');

  await fireEvent.press(screen.getByLabelText('Program'));
  expect(await heading('Program')).toBeOnTheScreen();
  await fireEvent.press(screen.getByLabelText('Progress'));
  expect(await heading('Progress')).toBeOnTheScreen();
});

test('a link opens its screen, and Back goes one step up', async () => {
  const url = 'practice-workout://build/draft';
  jest.spyOn(Linking, 'getInitialURL').mockResolvedValue(url);
  await render(<App />);
  expect(await heading('Your block')).toBeOnTheScreen();

  await fireEvent.press(screen.getByLabelText('Back'));
  expect(await heading('Build a block')).toBeOnTheScreen();
  await fireEvent.press(screen.getByLabelText('Back'));
  expect(await heading('Program')).toBeOnTheScreen();
  expect(screen.queryByLabelText('Back')).toBeNull();
});
