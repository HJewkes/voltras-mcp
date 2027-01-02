import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import { createMadeUpSource } from '../../../src/ui/planner/made-up/source';
import type { BlockEndView, LiftGoal, NextBlockView } from '../../../src/ui/planner/types';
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

  test('each kind of offer has words', async () => {
    const offers: NextBlockView['offers'] = [
      { kind: 'light_block', weeks: 3, reason: reason('a') },
      { kind: 'change_priority', ref: 'chest', reason: reason('b') },
      { kind: 'days', from: 4, to: 3, reason: reason('c') },
    ];
    await open({ ...view, offers, headlines: [] });

    expect(screen.getByText('Nothing changes.')).toBeOnTheScreen();
    expect(screen.getByText('Take a light block of 3 weeks')).toBeOnTheScreen();
    expect(screen.getByText('Change what comes first')).toBeOnTheScreen();
    expect(screen.getByText('Train 3 days a week, not 4')).toBeOnTheScreen();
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
