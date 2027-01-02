import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { Dimensions } from 'react-native';
import { createMadeUpSource } from '../../../src/ui/planner/made-up/source';
import {
  NEXT_BLOCK_REFUSALS,
  type BlockEndView,
  type LiftGoal,
  type NextBlockRefusal,
  type NextBlockView,
} from '../../../src/ui/planner/types';
import { madeUp, OneView, openAt, pathNow } from './harness';

const reason = (text: string) => ({ code: text, text, numbers: [] });

describe('the end of a block', () => {
  let view: BlockEndView;
  beforeEach(async () => {
    view = await madeUp('block_end', 'end');
  });
  const open = async (shown: BlockEndView) => {
    await openAt('/review/block', new OneView<'block_end'>(shown));
    await screen.findByText('Every lift');
  };
  const goalAs = (patch: Partial<LiftGoal>): BlockEndView => ({
    ...view,
    goals: [{ ...view.goals[0], ...patch }],
  });

  test('shows goals against results, and each lift from first to best', async () => {
    await open(view);

    expect(screen.getByText('2 of 3 goals met')).toBeOnTheScreen();
    expect(screen.getByText('Goal: 196 lb total for 8')).toBeOnTheScreen();
    expect(screen.getByText('182 × 10 to 194 lb total × 10')).toBeOnTheScreen();
  });

  test.each(['too_little_data', 'not_measurable'] as const)(
    'a goal judged %s is not known, and never a miss',
    async (verdict) => {
      await open(goalAs({ verdict, best: null }));

      expect(screen.getByText('not known')).toBeOnTheScreen();
      expect(screen.getByText('Not known')).toBeOnTheScreen();
      expect(screen.getByText('0 of 1 goals met, 1 not known')).toBeOnTheScreen();
      expect(screen.queryByText('not met')).toBeNull();
    },
  );

  test.each([
    ['met', 'met'],
    ['missed', 'not met'],
    ['open', 'still open'],
  ] as const)('a goal that is %s reads "%s"', async (verdict, words) => {
    await open(goalAs({ verdict }));

    expect(screen.getByText(words)).toBeOnTheScreen();
  });

  test('a missed goal with no sets towards it says so', async () => {
    await open(goalAs({ verdict: 'missed', best: null }));

    expect(screen.getByText('Not done')).toBeOnTheScreen();
  });

  test('a block without goals says so', async () => {
    await open({ ...view, goals: [] });

    expect(screen.getByText('No goals were set')).toBeOnTheScreen();
  });

  test('leads to the next block, and Back returns', async () => {
    await openAt('/review/block', createMadeUpSource('end'));

    await fireEvent.press(await screen.findByLabelText('See the next block'));
    expect(await screen.findByText('What changes and why')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('Back'));
    expect(pathNow()).toBe('/review/block');
  });
});

describe('the next block', () => {
  let view: NextBlockView;
  beforeEach(async () => {
    view = await madeUp('next_block', 'end');
  });
  const ready = (): NextBlockView => ({
    ...view,
    draft: { ...view.draft, blockedBy: null, unknowns: [] },
  });
  const open = async (shown: NextBlockView) => {
    const source = new OneView<'next_block'>(shown);
    await openAt('/review/next', source);
    await screen.findByText('What changes and why');
    return source;
  };

  test('shows what changes, and a week with each load as it is known', async () => {
    await open(view);

    expect(screen.getByText(view.headlines[0].reason.text)).toBeOnTheScreen();
    expect(screen.getByText('Week 1 of 5')).toBeOnTheScreen();
    expect(screen.getAllByText(/weight to find$/).length).toBeGreaterThan(0);
  });

  test.each([
    ['Use this block', 'approve_next_block', '/program'],
    ['Change it', 'edit_next_block', '/build/draft'],
  ])('%s sends one answer and opens %s', async (label, kind, path) => {
    const source = await open(ready());

    await fireEvent.press(screen.getByLabelText(label));

    await waitFor(() => expect(pathNow()).toBe(path));
    expect(source.sent.map(({ answer }) => answer)).toEqual([{ kind }]);
  });

  test('an answer that was lost leads nowhere until it is saved', async () => {
    const source = await open(ready());
    source.reply = () => Promise.resolve({ outcome: 'unknown' });
    await fireEvent.press(screen.getByLabelText('Use this block'));
    expect(await screen.findByText('This may not have been saved.')).toBeOnTheScreen();
    expect(pathNow()).toBe('/review/next');

    source.reply = () => Promise.resolve({ outcome: 'done' });
    await fireEvent.press(screen.getByLabelText('Try again'));

    await waitFor(() => expect(pathNow()).toBe('/program'));
    expect(source.sent[1]).toEqual(source.sent[0]);
  });

  test('a block that is not ready says why and cannot be used', async () => {
    const blockedBy = reason('Say first if there is a movement to leave out.');
    const unknowns = [{ field: 'avoid', text: 'Nobody asked what to avoid.' }];
    const draft = { ...view.draft, blockedBy, unknowns, gaps: ['No lift for the calves.'] };
    const source = await open({ ...view, draft });

    for (const text of [blockedBy.text, unknowns[0].text, 'No lift for the calves.']) {
      expect(screen.getByText(text)).toBeOnTheScreen();
    }
    await fireEvent.press(screen.getByLabelText('Use this block'));
    expect(source.sent).toEqual([]);
  });

  const LIGHT = 'Take a light block of 3 weeks';
  const offers: NextBlockView['offers'] = [
    { kind: 'light_block', weeks: 3, reason: reason('a') },
    {
      ...{ kind: 'change_priority', ref: 'chest', name: 'chest', held: 1, reason: reason('b') },
      choices: ['legs', 'arms'],
    },
    { kind: 'days', from: 4, to: 3, reason: reason('c') },
  ];

  test.each([
    [LIGHT, { kind: 'light_block' }],
    ['Train 3 days a week, not 4', { kind: 'days', to: 3 }],
  ])('"%s" sends that offer once and stays on the page', async (label, offer) => {
    const source = await open({ ...ready(), offers });
    source.reply = () => new Promise(() => undefined);

    await fireEvent.press(screen.getByLabelText(label));
    await fireEvent.press(screen.getByLabelText(label));
    await fireEvent.press(screen.getByLabelText('Use this block'));

    expect(source.sent.map(({ answer }) => answer)).toEqual([{ kind: 'take_offer', offer }]);
    expect(pathNow()).toBe('/review/next');
  });

  const OTHER_FIRST = 'Change what comes first';
  test('a block with nothing new says so, and how long a muscle has been first', async () => {
    await open({ ...view, offers, headlines: [] });

    expect(screen.getByText('Nothing changes.')).toBeOnTheScreen();
    expect(screen.getByText('Chest first for 1 block.')).toBeOnTheScreen();
  });

  test('what comes first is picked with one tap, out of what does not already', async () => {
    const source = await open({ ...ready(), offers });
    await fireEvent.press(screen.getByLabelText(OTHER_FIRST));
    expect(screen.queryByLabelText('Chest')).toBeNull();
    expect(source.sent).toEqual([]);

    await fireEvent.press(screen.getByLabelText('Legs'));

    const offer = { kind: 'change_priority', ref: 'chest', to: 'legs' };
    expect(source.sent.map(({ answer }) => answer)).toEqual([{ kind: 'take_offer', offer }]);
    expect(screen.queryByLabelText('Arms')).toBeNull();
  });

  test('Cancel closes the muscles and sends nothing', async () => {
    const source = await open({ ...ready(), offers });
    await fireEvent.press(screen.getByLabelText(OTHER_FIRST));
    await fireEvent.press(screen.getByLabelText('Cancel'));

    expect(screen.queryByLabelText('Legs')).toBeNull();
    expect(source.sent).toEqual([]);
    expect(screen.getByLabelText(LIGHT)).toBeOnTheScreen();
  });

  test('a new priority says what changes and when, and can be undone', async () => {
    await openAt('/review/next', createMadeUpSource('end'));
    expect(await screen.findByText('Back first for 2 blocks.')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText(OTHER_FIRST));
    await fireEvent.press(screen.getByLabelText('Legs'));

    expect(await screen.findByText('Legs first, not back')).toBeOnTheScreen();
    expect(screen.getByText('It changes when you use this block.')).toBeOnTheScreen();
    expect(screen.queryByLabelText(OTHER_FIRST)).toBeNull();

    await fireEvent.press(screen.getByLabelText('Undo: Legs first, not back'));
    expect(await screen.findByLabelText(OTHER_FIRST)).toBeOnTheScreen();
  });

  describe('on a phone', () => {
    const SUMMARY = 'Light block, another priority, 3 days';
    beforeEach(() => {
      const size = { width: 393, height: 852, scale: 2, fontScale: 1 };
      jest.spyOn(Dimensions, 'get').mockReturnValue(size);
    });
    afterEach(() => jest.restoreAllMocks());
    const openOffers = async () => {
      const source = await open({ ...ready(), offers });
      expect(screen.queryByLabelText(LIGHT)).toBeNull();
      expect(screen.getByText(SUMMARY)).toBeOnTheScreen();
      await fireEvent.press(screen.getByRole('button', { name: 'You could also' }));
      return source;
    };

    test('one row opens every offer, and a tap takes it', async () => {
      const source = await openOffers();
      await fireEvent.press(screen.getByLabelText('Train 3 days a week, not 4'));

      const offer = { kind: 'days', to: 3 };
      expect(source.sent.map(({ answer }) => answer)).toEqual([{ kind: 'take_offer', offer }]);
    });

    test('what comes first is picked in the same sheet', async () => {
      const source = await openOffers();
      await fireEvent.press(screen.getByLabelText(OTHER_FIRST));
      expect(source.sent).toEqual([]);
      await fireEvent.press(screen.getByLabelText('Legs'));

      const offer = { kind: 'change_priority', ref: 'chest', to: 'legs' };
      expect(source.sent.map(({ answer }) => answer)).toEqual([{ kind: 'take_offer', offer }]);
    });
  });

  const LINES: Record<NextBlockRefusal, string> = {
    NOT_FOUND: 'That block is gone. Here is the one there is now.',
    ADVISORY_ALREADY_ANSWERED: 'You already answered this block.',
    OFFER_NOT_MADE: 'That is not on offer any more.',
    NOT_FIRST: 'That does not come first any more.',
    ALREADY_FIRST: 'That already comes first. Pick another.',
    UNKNOWN_MUSCLE: 'That cannot come first. Pick another.',
    DRAFT_OUT_OF_DATE: 'Your block has changed. Here is the new one.',
  };
  test.each(NEXT_BLOCK_REFUSALS)('%s has a short line, and the page goes on', async (code) => {
    const source = await open({ ...ready(), offers });
    const why = { ...reason('The long sentence of the rules.'), code };
    source.reply = () => Promise.resolve({ outcome: 'refused', why });
    await fireEvent.press(screen.getByLabelText(LIGHT));

    expect(await screen.findByText(LINES[code])).toBeOnTheScreen();
    expect(screen.queryByText(why.text)).toBeNull();
    await fireEvent.press(await screen.findByLabelText('Use this block'));
    expect(source.sent).toHaveLength(2);
  });

  test('a block that is out of date is read again, and says it changed', async () => {
    const source = await open(ready());
    const why = { ...reason('long'), code: 'DRAFT_OUT_OF_DATE' };
    source.reply = () => Promise.resolve({ outcome: 'refused', why });
    source.view = { ...ready(), draft: { ...ready().draft, name: 'Another block' } };
    await fireEvent.press(screen.getByLabelText('Use this block'));

    expect(await screen.findByText('Next: Another block')).toBeOnTheScreen();
    expect(screen.getByText('Your block has changed. Here is the new one.')).toBeOnTheScreen();
    expect(pathNow()).toBe('/review/next');

    source.reply = () => Promise.resolve({ outcome: 'done' });
    await fireEvent.press(screen.getByLabelText('Use this block'));
    await waitFor(() => expect(pathNow()).toBe('/program'));
  });

  test('a taken offer shows the new proposal, and a second one keeps the first', async () => {
    await openAt('/review/next', createMadeUpSource('end'));
    const light = (await screen.findByLabelText(/light block/)).props.accessibilityLabel as string;

    await fireEvent.press(screen.getByLabelText(light));
    expect(await screen.findByText('Train light for 3 weeks')).toBeOnTheScreen();
    expect(screen.getByText('Week 1 of 3')).toBeOnTheScreen();
    expect(screen.queryByLabelText(light)).toBeNull();

    await fireEvent.press(screen.getByLabelText('Train 5 days a week, not 4'));
    await waitFor(() => expect(screen.queryByLabelText('Train 5 days a week, not 4')).toBeNull());
    expect(screen.getByText('Train light for 3 weeks')).toBeOnTheScreen();
  });

  test('a block is not used while it is not known if an offer was taken', async () => {
    const source = await open({ ...ready(), offers });
    source.reply = () => Promise.resolve({ outcome: 'unknown' });
    await fireEvent.press(screen.getByLabelText(LIGHT));
    await screen.findByText('This may not have been saved.');

    await fireEvent.press(screen.getByLabelText('Use this block'));
    expect(source.sent).toHaveLength(1);

    await act(() => source.change({ ...ready(), offers: offers.slice(1) }));
    await waitFor(() => expect(screen.queryByText('This may not have been saved.')).toBeNull());
    await fireEvent.press(screen.getByLabelText('Use this block'));
    expect(source.sent[1].answer).toEqual({ kind: 'approve_next_block' });
  });

  const UNDO_LIGHT = 'Undo: Train light for 3 weeks';
  const taken = (): NextBlockView => ({
    ...ready(),
    offers: [],
    headlines: [
      { title: 'Train light for 3 weeks', reason: reason('a'), taken: { kind: 'light_block' } },
      { title: 'Train 5 days a week', reason: reason('b'), taken: { kind: 'days', to: 5 } },
      view.headlines[1],
    ],
  });

  test('undoing a taken offer puts it back among the offers and keeps the other', async () => {
    await openAt('/review/next', createMadeUpSource('end'));
    await fireEvent.press(await screen.findByLabelText(LIGHT));
    await fireEvent.press(await screen.findByLabelText('Train 5 days a week, not 4'));

    await fireEvent.press(await screen.findByLabelText('Undo: Train 5 days a week, not 4'));
    expect(await screen.findByLabelText('Train 5 days a week, not 4')).toBeOnTheScreen();
    expect(screen.getByLabelText(UNDO_LIGHT)).toBeOnTheScreen();

    await fireEvent.press(screen.getByLabelText(UNDO_LIGHT));
    expect(await screen.findByLabelText(LIGHT)).toBeOnTheScreen();
    expect(screen.getByText('Week 1 of 5')).toBeOnTheScreen();
    expect(screen.queryByText('Undo')).toBeNull();
  });

  test('only a taken offer has an undo, which is sent once and stops the rest', async () => {
    const source = await open(taken());
    source.reply = () => new Promise(() => undefined);
    expect(screen.getAllByText('Undo')).toHaveLength(2);

    for (const label of [UNDO_LIGHT, UNDO_LIGHT, 'Undo: Train 5 days a week', 'Use this block']) {
      await fireEvent.press(screen.getByLabelText(label));
    }

    const offer = { kind: 'light_block' };
    expect(source.sent.map(({ answer }) => answer)).toEqual([{ kind: 'undo_offer', offer }]);
  });

  test('an undo sends back the offer the headline carries, with its day count', async () => {
    const source = await open(taken());

    await fireEvent.press(screen.getByLabelText('Undo: Train 5 days a week'));

    const offer = { kind: 'days', to: 5 };
    expect(source.sent.map(({ answer }) => answer)).toEqual([{ kind: 'undo_offer', offer }]);
  });

  test('nothing else is sent while it is not known if an offer was undone', async () => {
    const source = await open(taken());
    source.reply = () => Promise.resolve({ outcome: 'unknown' });
    await fireEvent.press(screen.getByLabelText(UNDO_LIGHT));
    await screen.findByText('This may not have been saved.');

    await fireEvent.press(screen.getByLabelText('Undo: Train 5 days a week'));
    await fireEvent.press(screen.getByLabelText('Use this block'));
    expect(source.sent).toHaveLength(1);

    await act(() => source.change(ready()));
    await waitFor(() => expect(screen.queryByText('This may not have been saved.')).toBeNull());
    await fireEvent.press(screen.getByLabelText('Use this block'));
    expect(source.sent[1].answer).toEqual({ kind: 'approve_next_block' });
  });

  test('an approved block has nothing to undo', async () => {
    await open({ ...taken(), isApproved: true });

    expect(screen.getByText('Train light for 3 weeks')).toBeOnTheScreen();
    expect(screen.queryByText('Undo')).toBeNull();
  });

  test('a refused offer says why, and the block can still be used', async () => {
    const source = await open({ ...ready(), offers });
    const why = reason('Your plan has changed since.');
    source.reply = () => Promise.resolve({ outcome: 'refused', why });
    await fireEvent.press(screen.getByLabelText(LIGHT));

    expect(await screen.findByText(why.text)).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('Use this block'));
    expect(source.sent).toHaveLength(2);
  });

  test('a lift says what it needs that nobody has answered for', async () => {
    const [first, ...weeks] = view.draft.weeks;
    const [day, ...days] = first.days;
    const lifts = day.lifts.map((row, i) => ({
      ...row,
      unconfirmed: i === 0 ? [['rope' as const, 'v_bar' as const]] : [],
    }));
    const week = { ...first, days: [{ ...day, lifts }, ...days] };
    await open({ ...view, draft: { ...view.draft, weeks: [week, ...weeks] } });

    expect(screen.getByText('Needs a rope or a V-bar.')).toBeOnTheScreen();
  });

  test('a block already in the program offers no second yes', async () => {
    await open({ ...view, isApproved: true });

    expect(screen.queryByLabelText('Use this block')).toBeNull();
    await fireEvent.press(screen.getByLabelText('See it in your program'));
    expect(pathNow()).toBe('/program');
  });

  test('Back goes to the block that ended, and an old link says there is nothing', async () => {
    await openAt('/review/next', new OneView<'next_block'>(null));
    expect(await screen.findByText('No next block is waiting.')).toBeOnTheScreen();

    await fireEvent.press(screen.getByLabelText('Back'));
    expect(pathNow()).toBe('/review/block');
  });
});
