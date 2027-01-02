import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { ThemeProvider } from '@titan-design/react-ui/theme';
import { SyncScreen } from '../../screens/sync/SyncScreen';
import { SyncProvider } from '../../screens/sync/use-sync';
import { createMadeUpSync, MADE_UP_STATES } from '../../screens/sync/made-up-sync';
import { ProgressScreen } from '../../screens/progress/ProgressScreen';
import { NavigationProvider } from '../../src/frame/navigation';
import { createMadeUpSource } from '../../../src/ui/planner/made-up/source';
import { PlannerProvider } from '../../../src/ui/planner/use-planner';
import type { PairResult, SyncSource } from '../../../src/sync/host/sync-view';

const draw = (source: SyncSource, page = <SyncScreen />) =>
  render(
    <ThemeProvider mode="dark">
      <PlannerProvider source={createMadeUpSource()}>
        <SyncProvider source={source}>
          <NavigationProvider>{page}</NavigationProvider>
        </SyncProvider>
      </PlannerProvider>
    </ThemeProvider>,
  );

const button = (name: string) => screen.getByRole('button', { name });
const TAP = { nativeEvent: {}, stopPropagation: () => undefined };
const ADDRESS = 'https://sync.example.ts.net';

async function fillIn(code: string): Promise<void> {
  await fireEvent.changeText(screen.getByLabelText('Server address'), ADDRESS);
  await fireEvent.changeText(screen.getByLabelText('One-time code'), code);
}

test('unpaired, it says what sync does and that other people are sent too', async () => {
  await draw(createMadeUpSync('unpaired'));

  expect(await screen.findByText(/through your own server/)).toBeOnTheScreen();
  expect(screen.getByText('Workouts logged for others are sent too.')).toBeOnTheScreen();
  expect(button('Pair')).toBeDisabled();
  expect(screen.queryByText('Sync now')).toBeNull();
});

test('a double tap on Pair uses the code once, and a page without a key shows why', async () => {
  let answer: (result: PairResult) => void = () => undefined;
  const pair = jest.fn(() => new Promise<PairResult>((resolve) => (answer = resolve)));
  await draw({ ...createMadeUpSync('unpaired'), pair });
  await screen.findByText('Pair');
  await fillIn(' MADE-UP-1 ');

  const press = button('Pair');
  // Both before the page is drawn again.
  await act(async () => {
    press.props.onClick(TAP);
    press.props.onClick(TAP);
  });

  expect(pair).toHaveBeenCalledTimes(1);
  expect(pair).toHaveBeenCalledWith(ADDRESS, 'MADE-UP-1', { replace: false });
  expect(button('Pairing…')).toBeDisabled();
  await act(async () => answer({ outcome: 'code_refused', text: 'That code did not work.' }));
  expect(screen.getByText('That code did not work.')).toBeOnTheScreen();
  expect(screen.getByLabelText('Server address')).toHaveDisplayValue(ADDRESS);
  await fireEvent.press(button('Pair'));
  expect(pair).toHaveBeenCalledTimes(2);
  expect(screen.queryByText('That code did not work.')).toBeNull();
});

test('pairing shows the paired page', async () => {
  await draw(createMadeUpSync('unpaired'));
  await screen.findByText('Pair');
  await fillIn('MADE-UP-1');
  await fireEvent.press(button('Pair'));

  expect(await screen.findByText('Sync now', {}, { timeout: 3000 })).toBeOnTheScreen();
  expect(screen.getByLabelText('Server: sync.example.ts.net')).toBeOnTheScreen();
  expect(screen.getByLabelText(/^Last sync: Today, /)).toBeOnTheScreen();
  expect(screen.getByLabelText('Waiting to be sent: Nothing')).toBeOnTheScreen();
  expect(screen.queryByLabelText('One-time code')).toBeNull();
});

test.each([
  ['unreachable', 'The server cannot be reached.'],
  ['unauthorized', 'The server does not accept the key. Unpair, then pair again.'],
  ['workout-open', 'A workout is open, so sync waits.'],
  ['no-key', 'This device could not read its sync key.'],
])('%s is one line', async (state, line) => {
  await draw(createMadeUpSync(state));

  expect(await screen.findByText(line)).toBeOnTheScreen();
  const canSync = state !== 'no-key';
  expect(screen.queryByText('Sync now') !== null).toBe(canSync);
  expect(screen.queryByText('Pair')).toBeNull();
});

test('practice units do not sync, and the page offers only to unpair', async () => {
  await draw(createMadeUpSync('practice'));

  expect(await screen.findByText('Practice units do not sync.')).toBeOnTheScreen();
  expect(screen.queryByText('Sync now')).toBeNull();
  expect(screen.queryByLabelText('Server address')).toBeNull();
  expect(button('Unpair')).toBeEnabled();
});

test('a key that cannot be read can be tried again', async () => {
  const source = createMadeUpSync('no-key');
  const tryAgain = jest.fn(() => Promise.resolve());
  await draw({ ...source, tryAgain });
  await screen.findByText('Try again');

  await fireEvent.press(button('Try again'));

  expect(tryAgain).toHaveBeenCalledTimes(1);
  expect(button('Try again')).toBeEnabled();
  expect(screen.getByText('This device could not read its sync key.')).toBeOnTheScreen();
});

test('a key that cannot be read can be replaced with the same form', async () => {
  const source = createMadeUpSync('no-key');
  const pair = jest.spyOn(source, 'pair');
  await draw(source);
  await screen.findByText('Pair again');
  await fireEvent.press(button('Pair again'));

  await fillIn('WRONG');
  await fireEvent.press(button('Pair'));
  expect(await screen.findByText(/did not work/, {}, { timeout: 3000 })).toBeOnTheScreen();
  await fillIn('MADE-UP-1');
  await fireEvent.press(button('Pair'));

  expect(await screen.findByText('Sync now', {}, { timeout: 3000 })).toBeOnTheScreen();
  expect(pair).toHaveBeenLastCalledWith(ADDRESS, 'MADE-UP-1', { replace: true });
  expect(screen.getByText(/sync-server revoke made-up-phone/)).toBeOnTheScreen();
});

test('Sync now is busy until the run is over', async () => {
  await draw(createMadeUpSync('waiting'));
  await screen.findByText('Sync now');
  expect(screen.getByLabelText('Waiting to be sent: 2 workouts, 1 rig')).toBeOnTheScreen();

  await fireEvent.press(button('Sync now'));

  expect(button('Syncing…')).toBeDisabled();
  await screen.findByText('Sync now', {}, { timeout: 3000 });
  expect(screen.getByLabelText('Waiting to be sent: Nothing')).toBeOnTheScreen();
});

test('Unpair asks once, and only a yes unpairs', async () => {
  const source = createMadeUpSync('paired');
  const unpair = jest.spyOn(source, 'unpair');
  await draw(source);
  await screen.findByText('Unpair');

  await fireEvent.press(button('Unpair'));
  expect(screen.getByText('Unpair this device?')).toBeOnTheScreen();
  await fireEvent.press(button('Keep it paired'));
  expect(unpair).not.toHaveBeenCalled();
  expect(screen.queryByText('Unpair this device?')).toBeNull();

  await fireEvent.press(button('Unpair'));
  await fireEvent.press(button('Unpair'));
  expect(unpair).toHaveBeenCalledTimes(1);
  expect(await screen.findByText(/sync-server revoke made-up-phone/)).toBeOnTheScreen();
  expect(screen.getByLabelText('One-time code')).toBeOnTheScreen();
});

const LIST = <ProgressScreen route={{ screen: 'progress', at: 'list' }} />;

test.each(Object.keys(MADE_UP_STATES))('Progress says only what it must when %s', async (state) => {
  const source = createMadeUpSync(state);
  const { listNote } = await source.view();
  await draw(source, LIST);

  expect(await screen.findByText('Sync')).toBeOnTheScreen();
  const note = screen.queryByText('This list may be incomplete.');
  expect(note !== null).toBe(listNote !== null);
});
