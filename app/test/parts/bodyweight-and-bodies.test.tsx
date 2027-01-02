import { fireEvent, render, screen } from '@testing-library/react-native';
import { ThemeProvider } from '@titan-design/react-ui/theme';
import { createMadeUpSource } from '../../../src/ui/planner/made-up/source';
import { Bodies } from '../../../src/ui/planner/parts/Bodies';
import { WeighIn } from '../../../src/ui/planner/parts/WeighIn';
import type { PlannerSource } from '../../../src/ui/planner/source';
import type { AnswerResult, BodyweightNow } from '../../../src/ui/planner/types';
import { PlannerProvider, usePlanner } from '../../../src/ui/planner/use-planner';

const NEVER: BodyweightNow = { today: null, last: null, weekAverageLbs: null };
const WEIGHED: BodyweightNow = { ...NEVER, last: { on: '2027-01-04', lbs: 183.5 } };
const DONE: AnswerResult = { outcome: 'done' };

/** A source that gives these results in turn and keeps what it was sent. */
function sourceGiving(...results: AnswerResult[]) {
  const answer = jest.fn<Promise<AnswerResult>, Parameters<PlannerSource['answer']>>(() =>
    Promise.resolve(results.shift() ?? DONE),
  );
  const source: PlannerSource = {
    read: () => Promise.reject(new Error('not read here')),
    subscribe: () => () => undefined,
    answer,
  };
  return { source, answer };
}

const draw = (source: PlannerSource, now: BodyweightNow, onSeeTrend?: () => void) =>
  render(
    <ThemeProvider mode="dark">
      <PlannerProvider source={source}>
        <WeighIn now={now} onSeeTrend={onSeeTrend} />
      </PlannerProvider>
    </ThemeProvider>,
  );

const tap = (label: string) => fireEvent.press(screen.getByLabelText(label));

test('the stepper starts at the last weight and Save sends it once', async () => {
  const { source, answer } = sourceGiving(DONE);
  await draw(source, WEIGHED);

  await tap('This morning, more');
  await tap('Save');

  expect(answer.mock.calls).toEqual([[{ kind: 'weigh_in', lbs: 184 }, expect.any(String)]]);
});

test('a weight that may not have been saved says so, and is sent again under the same id', async () => {
  const { source, answer } = sourceGiving({ outcome: 'unknown' }, DONE);
  await draw(source, WEIGHED);

  await tap('Save');
  expect(screen.getByText('It may not have been saved.')).toBeOnTheScreen();
  expect(screen.queryByText(/lb saved/)).toBeNull();
  await tap('Try again');

  expect(answer.mock.calls[1]).toEqual(answer.mock.calls[0]);
  expect(screen.queryByText('It may not have been saved.')).toBeNull();
});

test('a number changed after a doubtful save goes out as a new answer', async () => {
  const { source, answer } = sourceGiving({ outcome: 'unknown' }, DONE);
  await draw(source, WEIGHED);

  await tap('Save');
  await tap('This morning, more');
  expect(screen.queryByLabelText('Try again')).toBeNull();
  await tap('Save');

  const [[first, firstId], [second, secondId]] = answer.mock.calls as [
    Parameters<PlannerSource['answer']>,
    Parameters<PlannerSource['answer']>,
  ];
  expect([first, second]).toEqual([
    { kind: 'weigh_in', lbs: 183.5 },
    { kind: 'weigh_in', lbs: 184 },
  ]);
  expect(secondId).not.toBe(firstId);
});

test('the way to the trend is there only when it leads somewhere', async () => {
  const onSeeTrend = jest.fn();
  await draw(sourceGiving().source, WEIGHED, onSeeTrend);
  await tap('See the trend');
  expect(onSeeTrend).toHaveBeenCalledTimes(1);

  await screen.unmount();
  await draw(sourceGiving().source, WEIGHED);
  expect(screen.queryByLabelText('See the trend')).toBeNull();
});

test('a refused weight shows why and can be changed', async () => {
  const why = { code: 'made_up', text: 'That is too far from your last one.', numbers: [] };
  const { source } = sourceGiving({ outcome: 'refused', why });
  await draw(source, WEIGHED);

  await tap('Save');

  expect(screen.getByText(why.text)).toBeOnTheScreen();
  expect(screen.getByLabelText('Save')).toBeEnabled();
});

test('with no weight on record there is no made-up number, and nothing to save yet', async () => {
  const { source, answer } = sourceGiving(DONE);
  await draw(source, NEVER);

  expect(screen.queryByText(/\d/)).toBeNull();
  expect(screen.getByLabelText('Save')).toBeDisabled();
  await fireEvent.changeText(screen.getByDisplayValue(''), '181,26');
  await tap('Save');

  expect(answer).toHaveBeenCalledWith({ kind: 'weigh_in', lbs: 181.3 }, expect.any(String));
});

test('a saved weight shows once the source has it, and can be changed', async () => {
  function Live() {
    const look = usePlanner({ page: 'bodyweight' });
    return look.kind === 'found' ? <WeighIn now={look.view.now} /> : null;
  }
  await render(
    <ThemeProvider mode="dark">
      <PlannerProvider source={createMadeUpSource()}>
        <Live />
      </PlannerProvider>
    </ThemeProvider>,
  );
  await screen.findByText('Bodyweight');

  await tap('Save');
  expect(await screen.findByText(/^[\d.]+ lb saved\.$/)).toBeOnTheScreen();
  await tap('Change');

  expect(screen.getByLabelText('Save')).toBeOnTheScreen();
});

test('both figures are drawn and the muscles are said in words', async () => {
  await render(
    <ThemeProvider mode="dark">
      <Bodies muscles={['chest', 'rear_delts']} />
    </ThemeProvider>,
  );

  expect(screen.getByLabelText('Trained: chest, rear shoulders')).toBeOnTheScreen();
});
