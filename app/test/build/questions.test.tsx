import { screen, within } from '@testing-library/react-native';
import { MOVEMENTS as ALL_MOVEMENTS } from '../../../src/coaching/types';
import { attachmentsInShort, listed, MOVEMENT_GROUPS } from '../../screens/build/words';
import { buildView, open, path, SpySource, tap } from './harness';

/** The made-up answers, with a part of them changed. */
async function answered(part: object) {
  const source = new SpySource();
  const { answers } = await buildView(source);
  return source.given({ kind: 'answer_block', answers: { ...answers, ...part } });
}

const FIRST = /^What comes first/;
const WEIGHTS = /^Free weights, /;
const WHAT_ELSE = /^What else do you have/;
const LEAVE_OUT = /^Any movement to leave out/;

test.each([
  ['Build muscle', { goal: 'hypertrophy' }],
  ['3', { days: 3 }],
  ['One unit', { gear: { units: 1, bar: false, freeWeights: ['dumbbell'] } }],
  ['Two units', { gear: { units: 2, bar: false, freeWeights: ['dumbbell'] } }],
  ['No units', { gear: { units: 0, bar: false, freeWeights: ['dumbbell'] } }],
  ['6 weeks', { weeks: 6 }],
])('tapping %s sends the answers once with only that changed', async (label, part) => {
  const source = new SpySource();
  const { answers } = await buildView(source);
  await open(source, '/build');

  await tap(label);

  expect(source.sent.map(({ answer }) => answer)).toEqual([
    { kind: 'answer_block', answers: { ...answers, ...part } },
  ]);
});

test.each([
  [FIRST, 'Legs first', { first: ['back', 'legs'] }, 'Back, legs'],
  [FIRST, 'Chest first', { first: ['back'] }, 'Back'],
  [
    ...([WEIGHTS, 'Barbell'] as const),
    { gear: { units: 2, bar: true, freeWeights: ['dumbbell', 'barbell'] } },
    'Dumbbells, barbell',
  ],
  [WEIGHTS, 'No free weights', { gear: { units: 2, bar: true, freeWeights: [] } }, 'None'],
  [LEAVE_OUT, 'Squat', { avoid: ['squat'] }, 'Squat'],
])('in the sheet of %s, a tick on %s is sent once and then said in the row', async (...at) => {
  const [row, label, part, summary] = at;
  const source = new SpySource();
  const { answers } = await buildView(source);
  await open(source, '/build');

  await tap(row);
  await tap(label);

  expect(source.sent.map(({ answer }) => answer)).toEqual([
    { kind: 'answer_block', answers: { ...answers, ...part } },
  ]);
  await tap('Done');
  expect(screen.queryByText('Done')).toBeNull();
  expect(within(screen.getByLabelText(row)).getByText(summary)).toBeOnTheScreen();
});

test('what comes first is one row of buttons only where all five fit', async () => {
  await open(new SpySource(), '/build', 'wide');
  expect(screen.getByLabelText('Shoulders first')).toBeOnTheScreen();
  expect(screen.queryByLabelText(FIRST)).toBeNull();

  await open(new SpySource(), '/build', 'tall');
  expect(screen.getByLabelText(FIRST)).toBeOnTheScreen();
  expect(screen.queryByLabelText('Shoulders first')).toBeNull();
});

test('the movements are grouped, and none is missing', async () => {
  await open(new SpySource(), '/build');
  await tap(LEAVE_OUT);

  const shown = MOVEMENT_GROUPS.flatMap(({ options }) => options.map(({ value }) => value));
  expect(shown.sort()).toEqual([...ALL_MOVEMENTS].sort());
  expect(within(screen.getByLabelText('Lower body')).getByLabelText('Squat')).toBeOnTheScreen();
  expect(within(screen.getByLabelText('Upper body')).getByLabelText('Row')).toBeOnTheScreen();
});

test('an answer in a sheet that was not saved is said in the sheet, and can be tried again', async () => {
  const source = new SpySource();
  const why = { code: 'busy', text: 'Try later.', numbers: [] };
  source.results.push({ outcome: 'refused', why });
  await open(source, '/build');
  await tap(LEAVE_OUT);

  await tap('Squat');
  expect(screen.getAllByText('Not saved. Try later.')).toHaveLength(1);
  expect(screen.getByLabelText('Squat')).not.toBeChecked();
  await tap('Try again');

  expect(source.sent[1]).toEqual(source.sent[0]);
  expect(screen.getByLabelText('Squat')).toBeChecked();
});

test('a later start is sent as its Monday', async () => {
  const source = new SpySource();
  const { starts } = await buildView(source);
  await open(source, '/build');

  await tap('Feb 15');

  expect(source.sent[0]?.answer).toMatchObject({ answers: { startsOn: starts[1] } });
});

test('without gear there are no weeks, and the page says why', async () => {
  const source = await answered({ gear: null });
  await open(source, '/build');

  expect(screen.getByText('Say what gear you have.')).toBeOnTheScreen();
  await tap('Make the weeks');

  expect(screen.getByLabelText('Make the weeks')).toBeDisabled();
  expect(source.sent).toEqual([]);
});

test('gear is sent once both parts are answered, and never with a guessed half', async () => {
  const source = await answered({ gear: null });
  await open(source, '/build');

  expect(screen.getByLabelText('Free weights, Not answered')).toBeOnTheScreen();
  await tap('One unit');
  expect(source.sent).toEqual([]);
  expect(screen.getByLabelText('One unit')).toBeSelected();
  await tap('Free weights, Not answered');
  expect(screen.getByLabelText('No free weights')).not.toBeChecked();
  await tap('No free weights');

  expect(source.sent).toHaveLength(1);
  expect(source.sent[0]?.answer).toMatchObject({
    answers: { gear: { units: 1, bar: false, freeWeights: [] } },
  });
});

test('an unanswered avoid question has nothing picked and is not taken as nothing', async () => {
  const source = await answered({ avoid: null });
  await open(source, '/build');

  expect(screen.getByText('Answer this before you use the block.')).toBeOnTheScreen();
  await tap('Any movement to leave out?, Not answered');
  expect(screen.getByLabelText('Nothing')).not.toBeChecked();
  await tap('Nothing');

  expect(source.sent[0]?.answer).toMatchObject({ answers: { avoid: [] } });
  expect(screen.getByLabelText('Nothing')).toBeChecked();
  expect(screen.getByLabelText('Any movement to leave out?, Nothing')).toBeOnTheScreen();
});

describe('what else the lifter has', () => {
  const sentAnswers = (source: SpySource) =>
    source.sent.map(({ answer }) =>
      answer.kind === 'answer_block' ? answer.answers.attachments : answer,
    );

  test('a yes is sent for that one only, and what is left alone is never sent as a no', async () => {
    const source = await answered({ attachments: {} });
    await open(source, '/build');

    await tap('What else do you have?, Not answered');
    await tap('Rope');

    expect(sentAnswers(source)).toEqual([{ rope: true }]);
    expect(screen.getByLabelText('Rope')).toBeSelected();
    expect(screen.getByLabelText('Bench, not answered')).toBeOnTheScreen();
    expect(screen.getByLabelText('Bench')).not.toBeSelected();
    expect(screen.getByLabelText('No bench')).not.toBeSelected();
  });

  test('a no is said for one alone, and looks neither like a yes nor like no answer', async () => {
    const source = await answered({ attachments: {} });
    await open(source, '/build');

    await tap(WHAT_ELSE);
    await tap('No bench');

    expect(sentAnswers(source)).toEqual([{ bench: false }]);
    expect(screen.getByLabelText('No bench')).toBeSelected();
    expect(screen.queryByLabelText('Bench, not answered')).toBeNull();
    expect(screen.getByLabelText('Rope, not answered')).toBeOnTheScreen();
  });

  test.each([
    ['Rope', true],
    ['No rope', false],
  ])('a second tap on %s leaves it not answered', async (label, rope) => {
    const source = await answered({ attachments: { rope } });
    await open(source, '/build');

    await tap(WHAT_ELSE);
    await tap(label);

    expect(sentAnswers(source)).toEqual([{}]);
    expect(screen.getByLabelText('Rope, not answered')).toBeOnTheScreen();
  });

  test('one tap says no to the rest and keeps each yes', async () => {
    const source = await answered({ attachments: { handle: true, rope: true } });
    const { attachments } = await buildView(source);
    await open(source, '/build');

    await tap(WHAT_ELSE);
    await tap('No to the rest');

    const all = Object.fromEntries(
      attachments.map((one) => [one, one === 'handle' || one === 'rope']),
    );
    expect(sentAnswers(source)).toEqual([all]);
    expect(screen.queryByLabelText(/, not answered$/)).toBeNull();
    expect(screen.queryByText('No to the rest')).toBeNull();
  });

  test('an answer about something not asked stays', async () => {
    const source = new SpySource();
    const view = await buildView(source);
    const answers = { ...view.answers, attachments: { rope: true, belt: false } };
    source.buildView = { ...view, attachments: ['bench', 'rope'], answers };
    await open(source, '/build');

    await tap(WHAT_ELSE);
    await tap('Bench');

    expect(sentAnswers(source)).toEqual([{ rope: true, belt: false, bench: true }]);
  });

  test.each([
    [{}, null, 'Not answered'],
    [{ handle: true, rope: true }, 'Handle, rope', '2 not answered'],
    [{ bench: false }, 'No bench', '3 not answered'],
    [{ handle: true, rope: true, bench: false, v_bar: false }, 'Handle, rope', null],
    [{ handle: false, rope: false, bench: false, v_bar: false }, 'None of these', null],
    [{ handle: true, rope: true, bench: true, v_bar: true }, 'Bench, handle, 2 more', null],
  ])('%j is said in short as %s, with %s', (answers, summary, open) => {
    const asked = ['bench', 'handle', 'rope', 'v_bar'] as const;
    expect(attachmentsInShort(asked, answers)).toEqual({ summary, open });
  });

  test('the question is left out when no lift needs anything', async () => {
    const source = new SpySource();
    source.buildView = { ...(await buildView(source)), attachments: [] };
    await open(source, '/build');

    expect(screen.queryByText('What else do you have?')).toBeNull();
  });
});

test('too little history is said in words', async () => {
  const source = new SpySource();
  source.buildView = { ...(await buildView(source)), usualDays: null };
  await open(source, '/build');

  expect(screen.getByText('Too little history to say what you usually do.')).toBeOnTheScreen();
});

test('an answer outside the usual picks is still shown as picked', async () => {
  await open(await answered({ days: 1, weeks: 3 }), '/build');

  expect(screen.getByLabelText('1')).toBeSelected();
  expect(screen.getByLabelText('3 weeks')).toBeSelected();
});

test('an iPad shows week 1 beside the questions, with what each load counts', async () => {
  await open(new SpySource(), '/build', 'wide');

  expect(screen.getByText('Week 1 of 5')).toBeOnTheScreen();
  expect(screen.getByText('2 × 5–8, 186 lb total')).toBeOnTheScreen();
  expect(screen.getAllByText(/^2 × .*weight to find$/).length).toBeGreaterThan(0);
});

test('making the weeks sends it once and opens them', async () => {
  const source = new SpySource();
  await open(source, '/build');

  await tap('Make the weeks');

  expect(source.sent.map(({ answer }) => answer)).toEqual([{ kind: 'make_draft' }]);
  expect(path).toBe('/build/draft');
});

test('weeks that are already made open again with their changes', async () => {
  const source = await new SpySource().given({ kind: 'make_draft' });
  await open(source, '/build');

  await tap('See the weeks');

  expect(source.sent).toEqual([]);
  expect(path).toBe('/build/draft');
});

test('a refused answer stays, nothing looks picked, and trying again sends the same one', async () => {
  const source = new SpySource();
  const why = { code: 'busy', text: 'Another device is changing this.', numbers: [] };
  source.results.push({ outcome: 'refused', why });
  await open(source, '/build');

  await tap('3');
  expect(screen.getByText('Not saved. Another device is changing this.')).toBeOnTheScreen();
  expect(screen.getByLabelText('3')).not.toBeSelected();
  await tap('Try again');

  expect(source.sent[1]).toEqual(source.sent[0]);
  expect(screen.getByLabelText('3')).toBeSelected();
  expect(screen.queryByText(/Not saved/)).toBeNull();
});

test('back goes to the program', async () => {
  await open(new SpySource(), '/build');

  await tap('Back');

  expect(path).toBe('/program');
});

test('beside the questions, one line asks for attachments until one is answered', async () => {
  await open(await answered({ attachments: {} }), '/build', 'wide');
  expect(screen.getAllByText('Say what you can clip on.')).toHaveLength(1);
  expect(screen.queryByText(/^Needs /)).toBeNull();

  await tap(WHAT_ELSE);
  await tap('Rope');

  expect((await screen.findAllByText(/^Needs /)).length).toBeGreaterThan(0);
  expect(screen.queryByText('Say what you can clip on.')).toBeNull();
});

test('the Back button and the muscles of the back are spoken differently', async () => {
  await open(new SpySource(), '/build');

  expect(screen.getAllByLabelText('Back')).toHaveLength(1);
  await tap(FIRST);
  expect(screen.getByLabelText('Back first')).toBeChecked();
});

test('picks in short name up to three, and count the rest', () => {
  expect(listed(['Squat', 'Press overhead'])).toBe('Squat, press overhead');
  expect(listed(['Handle', 'Rope', 'V-bar'])).toBe('Handle, rope, V-bar');
  expect(listed(['Handle', 'Rope', 'V-bar', 'Bench'])).toBe('Handle, rope, 2 more');
});
