import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import { ThemeProvider } from '@titan-design/react-ui/theme';
import { Linking } from 'react-native';
import {
  createMadeUpPlanChoices,
  type MadeUpPlanChoices,
  type MadeUpQuestion,
} from '../../../src/ui/plan-choice/made-up/source';
import type { PlanChoiceResult } from '../../../src/ui/plan-choice/types';
import { PlanChoiceProvider } from '../../../src/ui/plan-choice/use-plan-choice';
import { PlanChoiceScreen } from '../../screens/plan-choice/PlanChoiceScreen';
import { Frame } from '../../src/frame/Frame';
import { NavigationProvider, useNavigation } from '../../src/frame/navigation';
import { Screen } from '../../src/frame/Screen';

const ON_TWO = 'Your plan was changed on two devices';

function Page() {
  const { route } = useNavigation();
  return route.screen === 'plan-choice' ? <PlanChoiceScreen /> : <Screen title={route.screen} />;
}

async function open(source: MadeUpPlanChoices, path = 'plan-choice'): Promise<void> {
  jest.spyOn(Linking, 'getInitialURL').mockResolvedValue(`practice-workout://${path}`);
  await render(
    <ThemeProvider mode="dark">
      <PlanChoiceProvider source={source}>
        <NavigationProvider>
          <Frame>
            <Page />
          </Frame>
        </NavigationProvider>
      </PlanChoiceProvider>
    </ThemeProvider>,
  );
}
async function openWith(which: MadeUpQuestion, path?: string): Promise<MadeUpPlanChoices> {
  const source = createMadeUpPlanChoices(which);
  await open(source, path);
  return source;
}

const heading = (name: string | RegExp) => screen.findByRole('header', { name });
const press = (role: 'button' | 'radio', name: string | RegExp) =>
  fireEvent.press(screen.getByRole(role, { name }));
const button = (name: string) => screen.getByRole('button', { name });

test.each([
  ['two', /on two devices/, 2],
  ['three', /in 3 places/, 3],
  ['same', /on two devices/, 2],
  ['dates', /^Two programs overlap/, 2],
] as const)('%s: every side is shown and none is picked', async (which, title, sides) => {
  await openWith(which);

  expect(await heading(title)).toBeOnTheScreen();
  const radios = screen.getAllByRole('radio');
  expect(radios).toHaveLength(sides);
  for (const radio of radios) expect(radio).not.toBeChecked();
  expect(button('Use this one')).toBeDisabled();
});

test('two versions: the device, the day, what differs and in which weeks', async () => {
  await openWith('two');

  expect(await screen.findByRole('radio', { name: 'This device, Fri, Jan 8' })).toBeOnTheScreen();
  expect(screen.getByRole('radio', { name: 'Mac, Sat, Jan 9' })).toBeOnTheScreen();
  expect(screen.getByText('Base · Weeks 1–3')).toBeOnTheScreen();
  expect(screen.getByText('3 × 8–10 · 190 lb total')).toBeOnTheScreen();
});

test.each([
  ['Use this one', false],
  ['Keep both', true],
] as const)(
  '"%s" sends the picked version once, and the page says it is saved',
  async (name, keepOthers) => {
    const source = await openWith('two');
    await heading(new RegExp(ON_TWO));

    await press('radio', /^Mac/);
    expect(source.answers).toEqual([]);
    await press('button', name);

    expect(await screen.findByText(/^Saved\./)).toBeOnTheScreen();
    expect(button(name)).toBeDisabled();
    await press('button', name);
    expect(source.answers).toEqual([
      { kind: 'version', id: 'winter', versionId: 'v-2', keepOthers },
    ]);
  },
);

test.each([
  [/^Winter strength/, 'here'],
  [/^Back to basics/, 'waiting'],
] as const)('two programs: picking %s goes on with the one %s', async (name, use) => {
  const source = await openWith('dates');
  await heading(/overlap/);
  expect(screen.queryByRole('button', { name: 'Keep both' })).toBeNull();

  await press('radio', name);
  await press('button', 'Use this one');

  expect(await screen.findByText('Nothing to choose.')).toBeOnTheScreen();
  expect(source.answers).toEqual([{ kind: 'program', id: 'basics', use }]);
});

test('two taps while an answer is on its way send it once', async () => {
  const source = createMadeUpPlanChoices('two');
  let finish: (result: PlanChoiceResult) => void = () => undefined;
  const answer = jest.fn(() => new Promise<PlanChoiceResult>((resolve) => (finish = resolve)));
  await open({ ...source, answer });
  await heading(new RegExp(ON_TWO));
  await press('radio', /^Mac/);

  await press('button', 'Use this one');
  await press('button', 'Use this one');

  expect(answer).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(/^Saved/)).toBeNull();
  await act(async () => finish('failed'));
  expect(button('Use this one')).toBeEnabled();
});

test.each([
  ['failed', /not saved\. Try again/],
  ['changed', /changed in the meantime/],
] as const)(
  'an answer that %s says so, keeps the pick and can be sent again',
  async (result, words) => {
    const source = await openWith('two');
    await heading(new RegExp(ON_TWO));
    source.result = result;
    await press('radio', /^Mac/);
    await press('button', 'Use this one');

    expect(within(await screen.findByRole('alert')).getByText(words)).toBeOnTheScreen();
    expect(screen.queryByText(/^Saved/)).toBeNull();
    expect(screen.getByRole('radio', { name: /^Mac/ })).toBeChecked();

    source.result = 'saved';
    await press('button', 'Use this one');
    expect(await screen.findByText(/^Saved\./)).toBeOnTheScreen();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(source.answers).toHaveLength(2);
  },
);

test('plans that cannot be read say so, and can be read again', async () => {
  const source = createMadeUpPlanChoices('two');
  const read = jest.fn(source.read).mockRejectedValueOnce(new Error('no store'));
  await open({ ...source, read });

  expect(await screen.findByText('Your plans could not be read.')).toBeOnTheScreen();
  await press('button', 'Try again');
  expect(await heading(new RegExp(ON_TWO))).toBeOnTheScreen();
});

test('a second question follows the first, with nothing picked', async () => {
  await openWith('both');
  expect(await heading(/1 more after this/)).toBeOnTheScreen();

  await press('radio', /^This device/);
  await press('button', 'Use this one');

  expect(await heading(/^Two programs overlap/)).toBeOnTheScreen();
  for (const radio of screen.getAllByRole('radio')) expect(radio).not.toBeChecked();
});

test('leaving after a pick sends nothing, and the question is still there', async () => {
  const source = await openWith('two');
  await heading(new RegExp(ON_TWO));
  await press('radio', /^Mac/);
  await press('button', 'Back');

  expect(await heading('program')).toBeOnTheScreen();
  expect(source.answers).toEqual([]);
  await press('button', ON_TWO);
  await heading(new RegExp(ON_TWO));
  for (const radio of screen.getAllByRole('radio')) expect(radio).not.toBeChecked();
});

test.each(['today', 'program'])('%s has one line while a question is open', async (path) => {
  const source = await openWith('two', path);
  expect(await screen.findByRole('button', { name: ON_TWO })).toBeOnTheScreen();

  await act(async () => {
    await source.answer({ kind: 'version', id: 'winter', versionId: 'v-1', keepOthers: false });
  });
  expect(screen.queryByRole('button', { name: ON_TWO })).toBeNull();
});

test('no line elsewhere, and none without a question', async () => {
  await openWith('two', 'progress');
  await heading('progress');
  expect(screen.queryByRole('button', { name: ON_TWO })).toBeNull();

  await openWith('none', 'today');
  await heading('today');
  expect(screen.queryByText(/plan/i)).toBeNull();
});
