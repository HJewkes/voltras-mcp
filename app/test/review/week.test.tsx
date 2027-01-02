// The deliberate break these catch: show an unanswered change as accepted.

import { act, fireEvent, screen, waitFor, within } from '@testing-library/react-native';
import { createMadeUpSource } from '../../../src/ui/planner/made-up/source';
import type { AnswerResult, OfferedChange, WeekReviewView } from '../../../src/ui/planner/types';
import { madeUp, OneView, openAt, pathNow } from './harness';

const PRESS = 'week-3/chest-press/load';
const ROW = 'week-3/row/load';
let view: WeekReviewView;
beforeEach(async () => {
  view = await madeUp('week_review', 'rest');
});

const card = (key: string) => within(screen.getByTestId(`change-${key}`));
const isLit = (key: string, label: string) =>
  card(key).getByLabelText(label).props.accessibilityState?.selected === true;
const press = (key: string, label: string) => fireEvent.press(card(key).getByLabelText(label));
const withChange = (key: string, patch: Partial<OfferedChange>): WeekReviewView => ({
  ...view,
  changes: view.changes.map((one) => (one.change.key === key ? { ...one, ...patch } : one)),
});
async function openWeek(shown: WeekReviewView | null = view) {
  const source = new OneView<'week_review'>(shown);
  await openAt('/review', source);
  if (shown !== null) await screen.findByText('Next week');
  return source;
}

test('a change shows from, to and why', async () => {
  await openWeek();

  const shown = card(PRESS);
  for (const text of ['Cable Chest Press', '135', '140 lb']) {
    expect(shown.getByText(text)).toBeOnTheScreen();
  }
  expect(shown.getByText(view.changes[0].change.reason.text)).toBeOnTheScreen();
});

const base = {
  key: PRESS,
  basedOn: 'b',
  evidence: [],
  reason: { code: 'r', text: 'Why.', numbers: [] },
};
const numbers = { ...base, exerciseId: 'x', dayId: 'd', from: 2, to: 3 };
const load = { kind: 'find_it', start: null, topSetRir: 2 } as const;
test.each<[OfferedChange['change'], boolean]>([
  [{ ...numbers, kind: 'sets' }, false],
  [{ ...numbers, kind: 'reps' }, false],
  [{ ...base, kind: 'swap', from: 'x', to: 'y', load }, true],
  [{ ...base, kind: 'move_day', dayId: 'd', to: '2027-01-15' }, true],
  [{ ...base, kind: 'drop_day', dayId: 'd' }, true],
  [{ ...base, kind: 'easy', scope: 'week', muscles: [] }, true],
])('what "no" means is said only where it is not plain: %j', async (change, isSaid) => {
  await openWeek(withChange(PRESS, { change, ifDeclined: 'It stays' }));

  expect(card(PRESS).queryAllByText('No: It stays.')).toHaveLength(isSaid ? 1 : 0);
});

test('a load does not repeat what "no" means', async () => {
  await openWeek();

  expect(screen.queryByText(/^No:/)).toBeNull();
});

test('a change without an answer shows neither yes nor no', async () => {
  await openWeek();

  for (const { change } of view.changes) {
    expect([isLit(change.key, 'Yes'), isLit(change.key, 'No')]).toEqual([false, false]);
  }
});

test.each([
  ['Yes', 'accepted'],
  ['No', 'declined'],
] as const)('%s answers that change alone, once', async (label, answer) => {
  const source = await openWeek();
  source.reply = () => new Promise(() => undefined);

  await press(PRESS, label);
  await press(PRESS, label);

  const basedOn = view.changes[0].change.basedOn;
  expect(source.sent.map((one) => one.answer)).toEqual([
    { kind: 'answer_change', key: PRESS, basedOn, answer },
  ]);
  expect(isLit(PRESS, label)).toBe(false);
});

test('the plan, not the tap, lights an answer', async () => {
  await openAt('/review', createMadeUpSource('rest'));
  await screen.findByText('Next week');

  await press(PRESS, 'No');

  await waitFor(() => expect(isLit(PRESS, 'No')).toBe(true));
  expect(isLit(ROW, 'No')).toBe(false);
  expect(card(PRESS).getByText('Stay at 135 lb.')).toBeOnTheScreen();
  expect(screen.getByText('Yes to the other 4, and set next week')).toBeOnTheScreen();
});

test('a change refused as out of date says so beside the new one', async () => {
  const source = await openWeek();
  const text = 'Your plan has changed since. Look at it again.';
  const [first] = view.changes;
  source.reply = () => {
    const change = { ...first.change, basedOn: 'newer', from: { lbs: 130, scale: 'each_unit' } };
    source.change(withChange(PRESS, { change: change as OfferedChange['change'] }));
    return Promise.resolve({ outcome: 'refused', why: { code: 'x', text, numbers: [] } });
  };

  await press(PRESS, 'Yes');

  expect(await card(PRESS).findByText(text)).toBeOnTheScreen();
  expect(card(PRESS).getByText('130')).toBeOnTheScreen();
  expect(isLit(PRESS, 'Yes')).toBe(false);

  await press(PRESS, 'Yes');
  expect(source.sent[1].answer).toMatchObject({ basedOn: 'newer' });
});

test('a refused change that left the plan still says why', async () => {
  const source = await openWeek();
  source.reply = () => {
    source.change({ ...view, changes: view.changes.slice(1) });
    const why = { code: 'x', text: 'That is no longer in your plan.', numbers: [] };
    return Promise.resolve({ outcome: 'refused', why });
  };

  await press(PRESS, 'Yes');

  expect(await screen.findByText('That is no longer in your plan.')).toBeOnTheScreen();
  expect(screen.queryByTestId(`change-${PRESS}`)).toBeNull();
});

test('a lost reply stays in view, holds the week, and is sent again as the same tap', async () => {
  const source = await openWeek();
  source.reply = () => Promise.resolve({ outcome: 'unknown' });
  await press(PRESS, 'No');
  expect(await screen.findByText('This may not have been saved.')).toBeOnTheScreen();
  expect(isLit(PRESS, 'No')).toBe(false);

  await fireEvent.press(screen.getByLabelText('Yes to all 5'));
  expect(source.sent).toHaveLength(1);

  await fireEvent.press(screen.getByLabelText('Try again'));
  expect(source.sent[1]).toEqual(source.sent[0]);
});

test('a lost reply is forgotten once the plan shows the answer', async () => {
  const source = await openWeek();
  source.reply = () => Promise.resolve({ outcome: 'unknown' });
  await press(PRESS, 'No');
  await screen.findByText('This may not have been saved.');

  await act(() => source.change(withChange(PRESS, { answer: 'declined' })));

  await waitFor(() => expect(screen.queryByText('This may not have been saved.')).toBeNull());
  expect(isLit(PRESS, 'No')).toBe(true);
});

test('setting the week waits for a "no" that is on its way, then goes to Today', async () => {
  const source = await openWeek();
  let land: (result: AnswerResult) => void = () => undefined;
  source.reply = () => new Promise((resolve) => (land = resolve));
  await press(PRESS, 'No');
  await fireEvent.press(screen.getByLabelText('Yes to all 5'));
  expect(source.sent).toHaveLength(1);

  await act(() => {
    source.change(withChange(PRESS, { answer: 'declined' }));
    land({ outcome: 'done' });
  });
  source.reply = () => Promise.resolve({ outcome: 'done' });
  await fireEvent.press(await screen.findByLabelText('Yes to the other 4, and set next week'));

  const seen = view.changes.slice(1).map(({ change: { key, basedOn } }) => ({ key, basedOn }));
  expect(source.sent[1].answer).toEqual({ kind: 'settle_week', week: 2, seen });
  await waitFor(() => expect(pathNow()).toBe('/today'));
});

test('a week that was not set says so and stays open', async () => {
  const source = await openWeek();
  const why = { code: 'x', text: 'There is no review to answer.', numbers: [] };
  source.reply = () => Promise.resolve({ outcome: 'refused', why });

  await fireEvent.press(screen.getByLabelText('Yes to all 5'));

  expect(await screen.findByText(why.text)).toBeOnTheScreen();
  expect(pathNow()).toBe('/review');
});

test('a set week shows each answer and takes no more', async () => {
  await openWeek({ ...withChange(PRESS, { answer: 'declined' }), isSettled: true });

  expect(card(PRESS).getByText('no')).toBeOnTheScreen();
  expect(card(ROW).getByText('not answered')).toBeOnTheScreen();
  expect(screen.queryByLabelText('Yes')).toBeNull();
  expect(screen.queryByLabelText(/^Yes to|^Set/)).toBeNull();
});

test('one change is not called "all"', async () => {
  await openWeek({ ...view, changes: view.changes.slice(0, 1) });

  expect(screen.getByLabelText('Yes, and set next week')).toBeOnTheScreen();
});

test('a week with nothing to change can still be set, and says what is not known', async () => {
  const kept = [{ code: 'k', text: 'The squat stays at 186 lb total.', numbers: [] }];
  const unknowns = [{ field: 'rir', text: 'How many reps were left.' }];
  await openWeek({ ...view, changes: [], kept, unknowns, lifts: [] });

  for (const text of ['Nothing changes.', kept[0].text, unknowns[0].text, 'No lifts done.']) {
    expect(screen.getByText(text)).toBeOnTheScreen();
  }
  expect(screen.getByLabelText('Set next week')).toBeOnTheScreen();
});

test('a lift with nothing to compare has its own group, and opens in Progress', async () => {
  const lifts = view.lifts.map((one, i) =>
    i === 0 ? { ...one, before: [], way: 'not_known' as const } : one,
  );
  await openWeek({ ...view, lifts });
  expect(screen.getByText('Nothing to compare')).toBeOnTheScreen();

  await fireEvent.press(screen.getByLabelText(/not done last week$/));
  expect(pathNow()).toBe(`/progress/lift/${lifts[0].lift.exerciseId}`);
});

test('no review due, and a plan that cannot be read, each say so', async () => {
  await openWeek(null);
  expect(await screen.findByText('No weekly review is due.')).toBeOnTheScreen();
  await fireEvent.press(screen.getByLabelText('Back'));
  expect(pathNow()).toBe('/today');
});

test('a plan that could not be read can be tried again', async () => {
  const source = new OneView<'week_review'>('unreadable');
  await openAt('/review', source);
  await screen.findByText('Your plan could not be read.');

  source.view = view;
  await fireEvent.press(screen.getByLabelText('Try again'));

  expect(await screen.findByText('Next week')).toBeOnTheScreen();
});
