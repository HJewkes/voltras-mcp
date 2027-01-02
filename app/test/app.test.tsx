import { render, screen } from '@testing-library/react-native';
import { App } from '../src/App';

test('opens on a screen that says it is a practice build and cannot connect', async () => {
  await render(<App />);

  expect(await screen.findByText('Practice build')).toBeOnTheScreen();
  expect(screen.getByText(/cannot connect to a unit/)).toBeOnTheScreen();
});
