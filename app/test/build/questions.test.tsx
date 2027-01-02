import { fireEvent, screen } from '@testing-library/react-native';
import { buildView, open, path, SpySource, tap } from './harness';

/** The made-up answers, with a part of them changed. */
async function answered(part: object) {
  const source = new SpySource();
  const { answers } = await buildView(source);
  return source.given({ kind: 'answer_block', answers: { ...answers, ...part } });
}

test.each([
  ['Build muscle', { goal: 'hypertrophy' }],
  ['3', { days: 3 }],
  ['Legs first', { first: ['back', 'legs'] }],
  ['Chest first', { first: ['back'] }],
  ['One unit', { gear: { units: 1, bar: false, freeWeights: ['dumbbell'] } }],
  ['Two units', { gear: { units: 2, bar: false, freeWeights: ['dumbbell'] } }],
  ['No units', { gear: { units: 0, bar: false, freeWeights: ['dumbbell'] } }],
  ['Barbell', { gear: { units: 2, bar: true, freeWeights: ['dumbbell', 'barbell'] } }],
  ['No free weights', { gear: { units: 2, bar: true, freeWeights: [] } }],
  ['Squat', { avoid: ['squat'] }],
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

  expect(screen.getByText('Nobody has said what gear there is.')).toBeOnTheScreen();
  await tap('Make the weeks');

  expect(screen.getByLabelText('Make the weeks')).toBeDisabled();
  expect(source.sent).toEqual([]);
});

test('gear is sent once both parts are answered, and never with a guessed half', async () => {
  const source = await answered({ gear: null });
  await open(source, '/build');

  await tap('One unit');
  expect(source.sent).toEqual([]);
  expect(screen.getByText('Now your free weights.')).toBeOnTheScreen();
  await tap('No free weights');

  expect(source.sent).toHaveLength(1);
  expect(source.sent[0]?.answer).toMatchObject({
    answers: { gear: { units: 1, bar: false, freeWeights: [] } },
  });
});

test('an unanswered avoid question has nothing picked and is not taken as nothing', async () => {
  const source = await answered({ avoid: null });
  await open(source, '/build');

  expect(screen.getByLabelText('Nothing')).not.toBeSelected();
  expect(screen.getByText('Answer this before you use the block.')).toBeOnTheScreen();
  await tap('Nothing');

  expect(source.sent[0]?.answer).toMatchObject({ answers: { avoid: [] } });
  expect(screen.getByLabelText('Nothing')).toBeSelected();
});

describe('what else the lifter has', () => {
  const sentAnswers = (source: SpySource) =>
    source.sent.map(({ answer }) =>
      answer.kind === 'answer_block' ? answer.answers.attachments : answer,
    );

  test('a yes is sent for that one only, and what is left alone is never sent as a no', async () => {
    const source = await answered({ attachments: {} });
    await open(source, '/build');

    await tap('Rope, not answered');

    expect(sentAnswers(source)).toEqual([{ rope: true }]);
    expect(screen.getByLabelText('Bench, not answered')).not.toBeSelected();
    expect(screen.queryByText('No bench')).toBeNull();
  });

  test('taking a yes back leaves it not answered, not a no', async () => {
    const source = await answered({ attachments: { rope: true } });
    await open(source, '/build');

    await fireEvent.press(screen.getByText('Rope'));

    expect(sentAnswers(source)).toEqual([{}]);
    expect(await screen.findByLabelText('Rope, not answered')).toBeOnTheScreen();
  });

  test('only "No others" says no, and then each no is in words', async () => {
    const source = await answered({ attachments: { handle: true, rope: true } });
    const { attachments } = await buildView(source);
    await open(source, '/build');

    await fireEvent.press(screen.getByText('No others'));

    const all = Object.fromEntries(
      attachments.map((one) => [one, one === 'handle' || one === 'rope']),
    );
    expect(sentAnswers(source)).toEqual([all]);
    expect(await screen.findByText('No bench')).toBeOnTheScreen();
    expect(screen.queryByLabelText(/not answered/)).toBeNull();
  });

  test('a no beside an open question looks different, and a tap turns it into a yes', async () => {
    const source = await answered({ attachments: { bench: false } });
    await open(source, '/build');
    expect(screen.getByText('No bench')).toBeOnTheScreen();
    expect(screen.getByLabelText('Rope, not answered')).toBeOnTheScreen();

    await fireEvent.press(screen.getByText('No bench'));

    expect(sentAnswers(source)).toEqual([{ bench: true }]);
  });

  test('"No others" can be taken back, and a no about something not asked stays', async () => {
    const source = new SpySource();
    const view = await buildView(source);
    const attachments = { rope: true, bench: false, belt: false };
    source.buildView = {
      ...view,
      attachments: ['bench', 'rope'],
      answers: { ...view.answers, attachments },
    };
    await open(source, '/build');

    await fireEvent.press(screen.getByText('No others'));

    expect(sentAnswers(source)).toEqual([{ rope: true, belt: false }]);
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

  await fireEvent.press(screen.getByText('Rope'));

  expect((await screen.findAllByText(/^Needs /)).length).toBeGreaterThan(0);
  expect(screen.queryByText('Say what you can clip on.')).toBeNull();
});

test('the Back button and the muscles of the back are spoken differently', async () => {
  await open(new SpySource(), '/build');

  expect(screen.getAllByLabelText('Back')).toHaveLength(1);
  expect(screen.getByLabelText('Back first')).toBeSelected();
});
