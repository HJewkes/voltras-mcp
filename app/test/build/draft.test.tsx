import { act, fireEvent, screen } from '@testing-library/react-native';
import type { AttachmentAnswers } from '../../../src/coaching/types';
import { needsLine } from '../../../src/ui/planner/attachment-words';
import type { AnswerResult, DraftLiftView, PlanLoad } from '../../../src/ui/planner/types';
import { withoutNeeds } from '../../screens/build/words';
import {
  buildView,
  draftView,
  open,
  path,
  SpySource,
  tap,
  withFirstLift,
  type Size,
} from './harness';

const made = (): Promise<SpySource> => new SpySource().given({ kind: 'make_draft' });
const answersSent = (source: SpySource) => source.sent.map(({ answer }) => answer);

async function notAskedToAvoid(): Promise<SpySource> {
  const source = new SpySource();
  const { answers } = await buildView(source);
  return source.given(
    { kind: 'answer_block', answers: { ...answers, avoid: null } },
    { kind: 'make_draft' },
  );
}

test.each<Size>(['phone', 'wide'])(
  'on %s a block cannot be used while the avoid question is open, and it says why',
  async (size) => {
    const source = await notAskedToAvoid();
    await open(source, '/build/draft', size);

    expect(screen.getByText('Say first if there is a movement to leave out.')).toBeOnTheScreen();
    expect(screen.queryByText(/^Nobody has said whether there is a movement/)).toBeNull();
    await tap('Use this block');

    expect(screen.getByLabelText('Use this block')).toBeDisabled();
    expect(source.sent).toEqual([]);
    await tap('Go to the questions');
    expect(path).toBe('/build');
  },
);

test('using the block sends it once, also on a double tap, and opens the program', async () => {
  const source = await made();
  let settle: (result: AnswerResult) => void = () => undefined;
  source.results.push(new Promise((resolve) => (settle = resolve)));
  await open(source, '/build/draft');

  await tap('Use this block');
  await tap('Use this block');
  expect(path).toBe('/build/draft');
  await act(async () => settle({ outcome: 'done' }));

  expect(answersSent(source)).toEqual([{ kind: 'approve_draft' }]);
  expect(path).toBe('/program');
});

test('a yes that may be lost is not shown as done, and a second try opens the program', async () => {
  const source = await made();
  source.results.push({ outcome: 'unknown' });
  await open(source, '/build/draft');

  await tap('Use this block');
  expect(screen.getByText('This may not have been saved.')).toBeOnTheScreen();
  expect(path).toBe('/build/draft');
  await tap('Try again');

  expect(source.sent[1]).toEqual(source.sent[0]);
  expect(path).toBe('/program');
});

test('something else the rules were not told is still said beside the avoid question', async () => {
  const source = await notAskedToAvoid();
  const draft = await draftView(source);
  const other = { field: 'tier', text: 'Your experience is not known.' };
  source.draftView = { ...draft, unknowns: [...draft.unknowns, other] };
  await open(source, '/build/draft');

  expect(screen.getByText('Your experience is not known.')).toBeOnTheScreen();
});

const FROM_LAST_BLOCK = 'Weights are from your last block.';

test('a phone says once where the weights come from, and only in the week it is true of', async () => {
  await open(await made(), '/build/draft');

  expect(screen.getAllByText(FROM_LAST_BLOCK)).toHaveLength(1);
  expect(screen.queryByText('From your last block.')).toBeNull();
  await tap('Week 2');
  expect(screen.queryByText(FROM_LAST_BLOCK)).toBeNull();
});

test.each(['Week 2', 'Week 3', 'Week 4', 'Week 5, easy'])(
  'on a phone %s says its one reason above the days, not on each lift',
  async (week) => {
    await open(await made(), '/build/draft');

    await tap(week);

    const line = week.endsWith('easy') ? 'Easy week.' : 'Loads are set again each week.';
    expect(screen.getAllByText(line)).toHaveLength(1);
  },
);

test('a reason of another kind stays on its row, even in the same words', async () => {
  const source = await made();
  const draft = await draftView(source);
  const reason = { ...draft.weeks[0]!.days[0]!.lifts[0]!.reason!, code: 'another' };
  source.draftView = withFirstLift(draft, { reason });
  await open(source, '/build/draft');

  expect(screen.getByText(reason.text)).toBeOnTheScreen();
});

test('the sets for each muscle in the busiest week are shown', async () => {
  const source = await made();
  const busiestWeek = { index: 4, muscles: [{ muscle: 'chest', sets: 12 }] } as const;
  source.draftView = { ...(await draftView(source)), busiestWeek };
  await open(source, '/build/draft');

  expect(screen.getByText('Sets in week 4')).toBeOnTheScreen();
  expect(screen.getByText('Chest 12')).toBeOnTheScreen();
});

test('a phone shows one week at a time, and later weeks as estimates', async () => {
  await open(await made(), '/build/draft');
  expect(screen.queryByText('estimate')).toBeNull();

  await tap('Week 2');

  expect(screen.getAllByText('estimate').length).toBeGreaterThan(0);
  expect(screen.getByText('Mon, Feb 15')).toBeOnTheScreen();
  expect(screen.getByLabelText('Week 5, easy')).toBeOnTheScreen();
});

test('an iPad shows every week at once, with estimates marked and units named', async () => {
  const source = await made();
  const draft = await draftView(source);
  await open(source, '/build/draft', 'wide');

  expect(screen.queryByLabelText('Week 2')).toBeNull();
  expect(screen.getAllByText('Easy')).toHaveLength(draft.weeks[0]!.days.length);
  expect(screen.getByText('186')).toBeOnTheScreen();
  expect(screen.getByText('~190')).toBeOnTheScreen();
  expect(screen.queryByText('190')).toBeNull();
  expect(screen.getAllByText('lb total').length).toBeGreaterThan(0);
  expect(screen.getAllByText('lb each').length).toBeGreaterThan(0);
});

test('on an iPad a lift without history has no number, only how it is found', async () => {
  await open(await made(), '/build/draft', 'wide');

  expect(screen.getAllByText("You'll find the weight.")).toHaveLength(2);
});

test('on a phone a lift without history says only once that its weight is to find', async () => {
  await open(await made(), '/build/draft');

  expect(screen.getAllByLabelText(/weight to find$/)).toHaveLength(2);
  expect(screen.queryByText("You'll find the weight.")).toBeNull();
});

const each = { scale: 'each_unit', reads: 'each_unit' } as const;
const LOADS: [PlanLoad, string][] = [
  [{ kind: 'chosen', lbs: 77, ...each }, '77'],
  [{ kind: 'projected', lbs: 77, ...each }, '~77'],
  [{ kind: 'unclear', lbs: 77, asks: 'each_or_total' }, '77 lb, each or total?'],
  [{ kind: 'not_set' }, 'no weight set'],
  [{ kind: 'held', why: 'not_cleared' }, 'weight on hold'],
  [{ kind: 'held', why: 'setup_unreadable' }, 'weight on hold'],
  [{ kind: 'after_week_one' }, 'weight set after week 1'],
  [{ kind: 'find_it', start: null, topSetRir: 3 }, 'weight to find'],
];
test.each(LOADS)('the table shows a %j load as %s', async (load, words) => {
  const source = await made();
  source.draftView = withFirstLift(await draftView(source), { load });
  await open(source, '/build/draft', 'wide');

  expect(screen.getByText(words)).toBeOnTheScreen();
});

test.each<Size>(['phone', 'wide'])(
  'on %s a lift says what it needs until that is answered',
  async (size) => {
    const source = new SpySource();
    const { answers } = await buildView(source);
    await source.given({ kind: 'make_draft' });
    await open(source, '/build/draft', size);
    expect(screen.getAllByText(needsLine([['bench']])!).length).toBeGreaterThan(0);

    const attachments = { ...answers.attachments, bench: true };
    await act(async () => {
      await source.given(
        { kind: 'answer_block', answers: { ...answers, attachments } },
        { kind: 'make_draft' },
      );
    });

    expect(screen.queryByText(/^Needs /)).toBeNull();
  },
);

const SAY_ONCE = 'Say what you can clip on.';
async function withAttachments(attachments: AttachmentAnswers): Promise<SpySource> {
  const source = new SpySource();
  const { answers } = await buildView(source);
  return source.given(
    { kind: 'answer_block', answers: { ...answers, attachments } },
    { kind: 'make_draft' },
  );
}

test.each<Size>(['phone', 'wide'])(
  'on %s, with nothing said about attachments, one line asks and no lift does',
  async (size) => {
    await open(await withAttachments({}), '/build/draft', size);

    expect(screen.getAllByText(SAY_ONCE)).toHaveLength(1);
    expect(screen.queryByText(/^Needs /)).toBeNull();
    await tap('Go to the questions');
    expect(path).toBe('/build');
  },
);

test.each([true, false])(
  'once one is answered with %s, each open lift asks again',
  async (rope) => {
    await open(await withAttachments({ rope }), '/build/draft');

    expect(screen.queryByText(SAY_ONCE)).toBeNull();
    expect(screen.getAllByText(/^Needs /).length).toBeGreaterThan(0);
  },
);

test('a block whose lifts need nothing does not ask', async () => {
  const source = await withAttachments({});
  source.draftView = withoutNeeds(await draftView(source));
  await open(source, '/build/draft');

  expect(screen.queryByText(SAY_ONCE)).toBeNull();
});

test('reps the plan does not give are said in words', async () => {
  const source = await made();
  const part: Partial<DraftLiftView> = { repsLow: null, repsHigh: null, reason: null };
  source.draftView = withFirstLift(await draftView(source), part);
  await open(source, '/build/draft', 'wide');

  expect(screen.getByText('2 sets, reps not set')).toBeOnTheScreen();
});

test('every gap the rules could not fill is shown', async () => {
  const source = await made();
  const gaps = ['Calves have no lift here.', 'Quads get one lift, not two.'];
  source.draftView = { ...(await draftView(source)), gaps };
  await open(source, '/build/draft');

  for (const gap of gaps) expect(screen.getByText(gap)).toBeOnTheScreen();
});

describe('changing a lift', () => {
  async function openFirst(size: Size = 'phone') {
    const source = await made();
    const { weeks } = await draftView(source);
    const lift = weeks[0]!.days[0]!.lifts[0]!;
    await open(source, '/build/draft', size);
    await tap(size === 'phone' ? lift.lift.name : `Change ${lift.lift.name}`);
    return { source, lift };
  }

  test('one step of load is sent with what it counts, and the lift is marked', async () => {
    const { source, lift } = await openFirst();

    await tap('Load in week 1, more');
    await tap('Done');

    expect(answersSent(source)).toEqual([
      {
        kind: 'edit_draft',
        rowId: lift.rowId,
        edit: { kind: 'load', load: { lbs: 135 + lift.stepLbs, ...each } },
      },
    ]);
    expect(screen.getAllByText('You changed this')).toHaveLength(1);
    expect(screen.queryByText('You changed this.')).toBeNull();
  });

  test('one set more is sent once', async () => {
    const { source, lift } = await openFirst('wide');

    await tap('Sets a day, more');

    expect(answersSent(source)).toEqual([
      { kind: 'edit_draft', rowId: lift.rowId, edit: { kind: 'sets', sets: lift.sets + 1 } },
    ]);
  });

  test('a swap is sent once and the sheet shows the new lift', async () => {
    const { source, lift } = await openFirst();
    const to = lift.swaps[0]!.lift;

    await tap(`Swap to ${to.name}`);

    expect(answersSent(source)).toEqual([
      { kind: 'edit_draft', rowId: lift.rowId, edit: { kind: 'swap', to: to.exerciseId } },
    ]);
    expect(screen.getAllByText(to.name).length).toBeGreaterThan(1);
  });

  test('taking it out is sent once and closes the sheet', async () => {
    const { source, lift } = await openFirst();

    await tap('Take it out');

    expect(answersSent(source)).toEqual([
      { kind: 'edit_draft', rowId: lift.rowId, edit: { kind: 'remove' } },
    ]);
    expect(screen.queryByText('Sets a day')).toBeNull();
  });

  test('a refused edit keeps the sheet open with the old number and a way to try again', async () => {
    const { source } = await openFirst();
    const why = { code: 'busy', text: 'Try later.', numbers: [] };
    source.results.push({ outcome: 'refused', why });

    await tap('Load in week 1, more');

    expect(screen.getByText('Not saved. Try later.')).toBeOnTheScreen();
    expect(screen.queryByText('140')).toBeNull();
    await tap('Try again');
    expect(screen.getAllByText('140').length).toBeGreaterThan(0);
    expect(screen.queryByText(/Not saved/)).toBeNull();
  });

  test.each(['Swap to Dumbbell Bench Press', 'Take it out', 'Sets a day, more'])(
    'a refused %s is said in the sheet once',
    async (label) => {
      const { source } = await openFirst();
      const why = { code: 'busy', text: 'Try later.', numbers: [] };
      source.results.push({ outcome: 'refused', why });

      await tap(label);

      expect(screen.getAllByText('Not saved. Try later.')).toHaveLength(1);
      expect(screen.getByText('Sets a day')).toBeOnTheScreen();
    },
  );

  test('a lift without history has no load to step', async () => {
    const source = await made();
    await open(source, '/build/draft', 'wide');

    await tap('Change Dumbbell Incline Press');

    expect(screen.queryByText('Load in week 1')).toBeNull();
    expect(screen.getByText('Sets a day')).toBeOnTheScreen();
  });
});

test('a link to weeks that were never made says so and leads to the questions', async () => {
  const source = new SpySource();
  await open(source, '/build/draft');

  expect(screen.getByText('No weeks yet.')).toBeOnTheScreen();
  await fireEvent.press(screen.getByText('Go to the questions'));

  expect(source.sent).toEqual([]);
  expect(path).toBe('/build');
});

test('back from the weeks goes to the questions', async () => {
  await open(await made(), '/build/draft');

  await tap('Back');

  expect(path).toBe('/build');
});

test('a plan that cannot be read is not shown as an empty one', async () => {
  const source = new SpySource();
  source.read = () => Promise.reject(new Error('locked'));
  await open(source, '/build/draft');

  expect(screen.getByText(/could not be read/)).toBeOnTheScreen();
  expect(screen.queryByText('No weeks yet.')).toBeNull();
});
