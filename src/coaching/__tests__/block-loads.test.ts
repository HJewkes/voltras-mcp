import { describe, expect, it } from 'vitest';

import { selectReEntry } from '../../analytics/re-entry.js';
import { addDays } from '../../plan/block-calendar.js';
import { chooseLength, loadBlock } from '../block-loads.js';
import { doseWeek } from '../dose.js';
import type { PickedLift } from '../pick-lifts.js';
import { startingLoad } from '../starting-load.js';
import type {
  BlockDraftInput,
  DraftLift,
  LiftHistory,
  LoadScale,
  PastBlock,
  StartingLoad,
} from '../types.js';
import { draftInput } from './draft-input.js';

const STARTS_ON = '2026-03-02';
const daysBefore = (days: number): string => addDays(STARTS_ON, -days);

const CABLE = 'cable-chest-press';
const RAISE = 'cable-lateral-raise';
const BAR = 'vts-bench-press';
const BARBELL = 'barbell-bench-press';
const DUMBBELL = 'dumbbell-bench-press';
const TWO_AND_A_BAR = { units: 2, bar: true, freeWeights: ['barbell', 'dumbbell'] } as const;

/** One lift's sessions, as `[days before the block, top load]`, oldest first. */
function history(
  exerciseId: string,
  scale: LoadScale,
  sessions: readonly (readonly [number, number])[],
  units: LiftHistory['units'] = 'separate',
): LiftHistory {
  return {
    exerciseId,
    units,
    sessions: sessions.map(([days, lbs]) => ({
      sessionId: `s-${days}`,
      on: daysBefore(days),
      top: { lbs, scale },
      sets: [],
    })),
    trend: { trend: 'too_little_history', slopeLbsPerWeek: null, windowDays: 0 },
  } as LiftHistory;
}

/** An input whose training days are the days its lifts were done. */
function inputWith(lifts: readonly LiftHistory[], facts: Partial<BlockDraftInput> = {}) {
  const on = lifts.flatMap(({ sessions }) => sessions.map((session) => session.on));
  const trainingDays = [...new Set(on)].sort();
  return draftInput({
    today: STARTS_ON,
    startsOn: STARTS_ON,
    gear: TWO_AND_A_BAR,
    lifts,
    trainingDays,
    returning: selectReEntry({ trainingDays, today: STARTS_ON }),
    ...facts,
  });
}

const pick = (
  exerciseId: string,
  exerciseType: PickedLift['exerciseType'] = 'compound',
): PickedLift => ({
  exerciseId,
  exerciseType,
  targets: ['chest'],
  reason: { code: 'made_up', text: 'Made up.', numbers: [] },
});

/** One lift, done on Mondays, in each week of a block. */
function weeksOf(
  input: BlockDraftInput,
  lift: PickedLift,
  length = { hardWeeks: 4, easyWeeks: 1 },
): DraftLift[] {
  const { days } = doseWeek(input, [{ weekday: 'Monday', name: 'Made up', lifts: [lift] }]);
  return loadBlock(input, days, length).weeks.map((week) => week.days[0]!.lifts[0]!);
}

const lbsOf = ({ load }: Pick<DraftLift, 'load'>) => ('lbs' in load ? load.lbs : load.kind);
const openingOf = (input: BlockDraftInput, exerciseId: string): StartingLoad =>
  startingLoad(input, exerciseId, STARTS_ON);

describe('what a lift opens at', () => {
  it('has no number for a lift with no history, only steps to find one', () => {
    const load = openingOf(inputWith([]), CABLE);
    expect(load).toMatchObject({ kind: 'find_it', start: { weightLbs: 5 } });
    expect(openingOf(inputWith([]), BAR)).toMatchObject({ start: { weightLbs: 10 } });
  });

  it('names no test weight for a free weight, which has no lightest setting', () => {
    expect(openingOf(inputWith([]), BARBELL)).toMatchObject({ kind: 'find_it', start: null });
  });

  it('opens on what was lifted last, and says when', () => {
    const load = openingOf(inputWith([history(CABLE, 'each_unit', [[3, 47]])]), CABLE);
    expect(load).toEqual({
      kind: 'known',
      lbs: 47,
      scale: 'each_unit',
      from: { rule: 'last_working_sets', on: daysBefore(3), liftedLbs: 47 },
    });
  });

  it('does not take an easy last week for a loss', () => {
    const lifts = [history(CABLE, 'each_unit', [[14, 50], [10, 50], [3, 25]])]; // prettier-ignore
    expect(openingOf(inputWith(lifts), CABLE)).toMatchObject({ lbs: 50 });
  });

  it('keeps a dumbbell at the weight that was lifted', () => {
    const lifts = [history(DUMBBELL, 'free_weight', [[3, 27.5]], 'no_unit')];
    expect(openingOf(inputWith(lifts), DUMBBELL)).toMatchObject({ lbs: 27.5 });
  });

  it('rounds a shared-bar total down to an even number', () => {
    const lifts = [history(BAR, 'bar_total', [[3, 141]], 'shared_bar')];
    expect(openingOf(inputWith(lifts), BAR)).toMatchObject({ lbs: 140, scale: 'bar_total' });
  });

  it('never reads a shared-bar total as one unit’s load', () => {
    const gear = { units: 2, bar: false, freeWeights: [] } as const;
    const lifts = [history(CABLE, 'bar_total', [[3, 140]], 'shared_bar')];
    expect(openingOf(inputWith(lifts, { gear }), CABLE).kind).toBe('find_it');
  });

  it('holds a lift whose setup cannot be read', () => {
    const lifts = [history(CABLE, 'each_unit', [[3, 50]], 'unreadable')];
    expect(openingOf(inputWith(lifts), CABLE)).toEqual({ kind: 'held', why: 'setup_unreadable' });
  });

  it('holds every load while they are not cleared to train', () => {
    const clearance = { answer: 'not_yet', answeredOn: daysBefore(1) } as const;
    const input = inputWith([history(CABLE, 'each_unit', [[3, 50]])], { clearance });
    expect(openingOf(input, CABLE)).toEqual({ kind: 'held', why: 'not_cleared' });
  });

  it('takes the load a last block hands on', () => {
    const load = {
      kind: 'known',
      lbs: 45,
      scale: 'each_unit',
      from: { rule: 'last_block', on: daysBefore(17), liftedLbs: 45 },
    } as const;
    const lifts = [{ exerciseId: CABLE, sets: 2, load }];
    const carry = { fromBlockId: 'made-up', hardWeeks: 4, light: false, lifts };
    const input = inputWith([history(CABLE, 'each_unit', [[17, 45], [3, 60]])], { carry }); // prettier-ignore
    expect(openingOf(input, CABLE)).toEqual(load);
  });
});

describe('a return from a break', () => {
  it('opens a three-week break at four fifths of the old load', () => {
    const load = openingOf(inputWith([history(CABLE, 'each_unit', [[21, 50]])]), CABLE);
    expect(load).toMatchObject({ lbs: 40, from: { rule: 'return_window', liftedLbs: 50 } });
  });

  it('counts the break up to today when the block is taken up after its Monday', () => {
    const lifts = [history(CABLE, 'each_unit', [[10, 50]])];
    const late = inputWith(lifts, { today: addDays(STARTS_ON, 5) });
    expect(lbsOf({ load: openingOf(inputWith(lifts), CABLE) })).toBe(50);
    expect(openingOf(late, CABLE)).toMatchObject({ lbs: 40, from: { rule: 'return_window' } });
  });

  it('puts the window before the load a last block hands on', () => {
    const load = {
      kind: 'known',
      lbs: 60,
      scale: 'each_unit',
      from: { rule: 'last_block', on: daysBefore(42), liftedLbs: 60 },
    } as const;
    const lifts = [{ exerciseId: CABLE, sets: 2, load }];
    const carry = { fromBlockId: 'made-up', hardWeeks: 4, light: false, lifts };
    const input = inputWith([history(CABLE, 'each_unit', [[42, 60]])], { carry });
    expect(openingOf(input, CABLE)).toMatchObject({ lbs: 20, from: { rule: 'return_window' } });
  });

  it('uses no old load after more than six months', () => {
    const input = inputWith([history(CABLE, 'each_unit', [[200, 90]])]);
    expect(openingOf(input, CABLE).kind).toBe('find_it');
  });

  it('drops the sets and the effort inside the window, and raises the reps', () => {
    const input = inputWith([history(CABLE, 'each_unit', [[42, 60]])]);
    const weeks = weeksOf(input, pick(CABLE));
    expect(weeks[0]).toMatchObject({ sets: 1, repsLow: 20, repsHigh: 30, rir: 5 });
    expect(weeks[1]).toMatchObject({ sets: 1, repsLow: 20, repsHigh: 30, rir: 3 });
    expect(weeks[2]).toMatchObject({ sets: 2, repsLow: 5, repsHigh: 10 });
  });

  it('never climbs back more than one step ahead of what was lifted', () => {
    const input = inputWith([history(CABLE, 'each_unit', [[42, 60]])]);
    const [first, second, third, fourth] = weeksOf(input, pick(CABLE)).map(lbsOf);
    expect([first, second]).toEqual([20, 20]);
    expect(third).toBeGreaterThan(20);
    expect(fourth).toBe(third);
  });

  it('opens one lift lighter when only that lift was left out', () => {
    const others = Array.from({ length: 7 }, (_, at) => [21 - at * 3, 30] as const);
    const lifts = [history(CABLE, 'each_unit', [[21, 50]]), history(RAISE, 'each_unit', others)];
    const input = inputWith(lifts);
    expect(openingOf(input, CABLE)).toMatchObject({ lbs: 40, from: { rule: 'lift_gap' } });
    expect(openingOf(input, RAISE)).toMatchObject({ lbs: 30 });
  });
});

describe('weeks two and on', () => {
  it('moves one unit by the five pounds a review can offer', () => {
    const weeks = weeksOf(inputWith([history(CABLE, 'each_unit', [[3, 150]])]), pick(CABLE));
    // 2% of 150 is 3 lb a week: 3, 6 and 9 round down to 0, 5 and 5.
    expect(weeks.slice(0, 4).map(lbsOf)).toEqual([150, 150, 155, 155]);
    expect(weeks[1]!.load.kind).toBe('projected');
  });

  it('adds a rep in a week with no step, and starts again when the load goes up', () => {
    const weeks = weeksOf(inputWith([history(CABLE, 'each_unit', [[3, 150]])]), pick(CABLE));
    expect(weeks.slice(0, 4).map(({ repsLow }) => repsLow)).toEqual([5, 6, 5, 6]);
    expect(weeks.slice(0, 4).every(({ repsHigh }) => repsHigh === 10)).toBe(true);
  });

  it('moves a shared bar by four pounds in total, and stays even', () => {
    const lifts = [history(BAR, 'bar_total', [[3, 140]], 'shared_bar')];
    const weeks = weeksOf(inputWith(lifts), pick(BAR));
    // 2% of 140 is 2.8 lb a week: 2.8, 5.6 and 8.4 round down to 0, 4 and 8.
    expect(weeks.slice(0, 4).map(lbsOf)).toEqual([140, 140, 144, 148]);
  });

  it('keeps a dumbbell level, and says so', () => {
    const input = inputWith([history(DUMBBELL, 'free_weight', [[3, 50]], 'no_unit')]);
    const lift = pick(DUMBBELL);
    expect(weeksOf(input, lift).slice(0, 4).map(lbsOf)).toEqual([50, 50, 50, 50]);
    const { days } = doseWeek(input, [{ weekday: 'Monday', name: 'Made up', lifts: [lift] }]);
    const { reasons } = loadBlock(input, days, { hardWeeks: 4, easyWeeks: 1 });
    expect(reasons[`lift/Monday/${DUMBBELL}/load`]?.text).toContain('stay level');
  });

  it('gives no number after a week that has to find one', () => {
    const weeks = weeksOf(inputWith([]), pick(CABLE));
    expect(weeks.map(lbsOf)).toEqual(['find_it', ...Array(4).fill('after_week_one')]);
  });

  it('works harder each hard week', () => {
    const weeks = weeksOf(inputWith([]), pick(CABLE));
    expect(weeks.slice(0, 4).map(({ rir }) => rir)).toEqual([3, 2, 1, 0]);
  });

  it('halves the sets, the reps and the load in the easy week', () => {
    const weeks = weeksOf(inputWith([history(CABLE, 'each_unit', [[3, 150]])]), pick(CABLE));
    expect(weeks[4]).toMatchObject({
      sets: 1,
      repsLow: 2,
      repsHigh: 5,
      rir: 3,
      load: { kind: 'projected', lbs: 77 },
    });
  });
});

describe('how long a block runs', () => {
  const pastBlock = (facts: Partial<PastBlock>): PastBlock => ({
    blockId: 'made-up',
    trainingDays: 3,
    hardWeeks: 3,
    hadEasyWeek: true,
    light: false,
    plannedDays: 12,
    doneDays: 12,
    exerciseIds: [],
    ...facts,
  });
  const carried = (hardWeeks: number, light = false) => ({
    fromBlockId: 'made-up',
    hardWeeks,
    light,
    lifts: [],
  });
  const lengthOf = (facts: Partial<BlockDraftInput>) => {
    const length = chooseLength(draftInput(facts));
    return length.ok ? [length.hardWeeks, length.easyWeeks] : length.why.code;
  };

  it.each<[string, Partial<BlockDraftInput>, [number, number]]>([
    ['a beginner gets six weeks and no planned easy week', { tier: 'beginner' }, [6, 0]],
    ['an intermediate who has shown nothing yet gets three and one', {}, [3, 1]],
    ['an intermediate who has closed on an easy week', { pastBlocks: [pastBlock({})] }, [4, 1]],
    ['an advanced lifter', { tier: 'advanced' }, [3, 1]],
    ['one more week handed on by a rollover', { carry: carried(5) }, [5, 1]],
    ['no more than the tier’s range', { tier: 'advanced', carry: carried(9) }, [4, 1]],
    ['a light block', { carry: carried(4, true) }, [3, 0]],
  ])('%s', (_name, facts, expected) => {
    expect(lengthOf(facts)).toEqual(expected);
  });

  it('shortens the hard weeks and keeps the easy one when the end date is close', () => {
    expect(lengthOf({ endsBy: addDays(STARTS_ON, 20) })).toEqual([2, 1]);
  });

  it('refuses when fewer than two hard weeks fit', () => {
    expect(lengthOf({ endsBy: addDays(STARTS_ON, 19) })).toBe('too_short');
  });

  const placed = (startsOn: string, endsOn: string) => [
    { blockId: 'next', programId: 'p', orderIndex: 1, name: 'Next block', startsOn, endsOn },
  ];

  it('ends before the next block already placed', () => {
    const next = placed(addDays(STARTS_ON, 21), addDays(STARTS_ON, 48));
    expect(lengthOf({ placed: next })).toEqual([2, 1]);
  });

  it('refuses a start inside a block already placed', () => {
    expect(lengthOf({ placed: placed(daysBefore(7), addDays(STARTS_ON, 6)) })).toBe('dates_taken');
  });
});
