// Next week's changes, offered and answered one by one (VW-1300). Every row is made up.
//
// PLANNED BREAK: drop the `basedOn` check in `refusalOf` (coach-week-answer.ts). "is refused as out of date" must fail.

import { setCatalog } from '@voltras/workout-analytics';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { PlannedDay, WeekChange } from '../../coaching/types.js';
import { HISTORY_SEED_EXERCISES } from '../../exercises/history-seed-catalog.js';
import { SEED_CABLE_EXERCISES } from '../../exercises/seed-catalog.js';
import { WEEK_CHANGE_CODE } from '../../plan/dropped-days.js';
import { openTestStore, type SessionStore } from '../../store/__tests__/open-test-store.js';
import { SqliteSessionStore } from '../../store/sqlite-store.js';
import { LOCAL_USER_ID, type StoredPlannedExercise } from '../../store/types.js';
import type { ServerState } from '../../state/server-state.js';
import type { OfferedChange, WeekReview } from '../coach-week-review.js';
import { writeChange } from '../coach-week-write.js';
import { restoreDay, settleWeek } from '../coach-week-answer.js';
import { registerCoachWeekTools } from '../coach-week-tools.js';
import { findNextWorkout } from '../plan-tools.js';
import { deloadSessionRecorder } from './fixtures/deload-sessions.js';
import { confirmCard, liftedOn, storeOnlyState } from './coach-store.js';

const PRESS = 'cable-chest-press';
const CURL = 'cable-bicep-curl';
const BAR = 'vts-row';
const DUMBBELLS = 'dumbbell-bench-press';
const SPLIT = { Monday: PRESS, Thursday: CURL };
const SUNDAY_OF_WEEK_TWO = '2026-03-15';

interface Body {
  readonly code?: string;
  readonly outcome?: 'done' | 'refused';
  readonly why?: { readonly code: string; readonly text: string };
  readonly review: WeekReview | null;
}
type Callback = (args: unknown) => Promise<{ content: { text: string }[] }>;

let store: SessionStore;
let state: ServerState;
let tools: Map<string, Callback>;

beforeAll(() => {
  setCatalog([...SEED_CABLE_EXERCISES, ...HISTORY_SEED_EXERCISES]);
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  store = openTestStore();
  state = storeOnlyState(store);
  tools = new Map();
  const get = (name: string) => ({
    update: ({ callback }: { callback: Callback }) => tools.set(name, callback),
  });
  registerCoachWeekTools({} as never, state, { get } as never);
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  await store.close();
});

const setToday = (day: string): unknown => vi.setSystemTime(new Date(`${day}T20:00:00.000Z`));

async function call(name: string, args: unknown): Promise<Body> {
  const { content } = await tools.get(name)!(args);
  return JSON.parse(content[0]!.text) as Body;
}

async function review(said: object = {}): Promise<WeekReview> {
  const body = await call('plan.week.review', said);
  if (body.review === null || body.review === undefined) throw new Error(JSON.stringify(body));
  return body.review;
}

const answer = ({ change }: OfferedChange, reply: 'accepted' | 'declined'): Promise<Body> =>
  call('plan.week.answer_change', { key: change.key, basedOn: change.basedOn, answer: reply });

const offerFor = ({ changes }: WeekReview, exerciseId: string): OfferedChange => {
  const found = changes.find(({ lift }) => lift?.exerciseId === exerciseId);
  if (found === undefined) throw new Error(`no offer for ${exerciseId}`);
  return found;
};

const answers = () => store.listAdvisoryDecisions(LOCAL_USER_ID, { code: WEEK_CHANGE_CODE });

// --- a made-up block: three weeks from Monday 2 March ---

const dayId = (week: number, weekday: string): string => `w${week}-${weekday}`;

interface Plan {
  readonly split?: Readonly<Record<string, string>>;
  readonly row?: Partial<StoredPlannedExercise>;
}

async function planBlock({ split = SPLIT, row = {} }: Plan = {}): Promise<void> {
  const block = {
    id: 'block',
    programId: 'program',
    orderIndex: 0,
    name: 'Made up',
    weeksCount: 3,
  };
  await store.putTrainingProgram({ id: 'program', name: 'Made up', createdAt: '2026-03-01' });
  const weeks = [1, 2, 3].map((n) => ({
    id: `week-${n}`,
    blockId: 'block',
    orderIndex: n - 1,
    isDeload: false,
  }));
  await store.scaffoldTrainingWeeks(block, weeks, {
    blockId: 'block',
    startsOn: '2026-03-02',
    weeksCount: 3,
    skips: [],
    kind: 'planned',
    changedBy: 'user',
    declaredAt: '2026-03-01T12:00:00.000Z',
  });
  for (const n of [1, 2, 3]) {
    for (const [orderIndex, [weekday, exerciseId]] of Object.entries(split).entries()) {
      const id = dayId(n, weekday);
      const day = { id, weekId: `week-${n}`, dayLabel: weekday, name: `${weekday} lifts` };
      await store.putWorkoutTemplate({ ...day, orderIndex });
      await store.putPlannedExercise({
        id: `${id}/row`,
        workoutTemplateId: id,
        exerciseId,
        orderIndex: 0,
        targetSets: 3,
        targetRepsLow: 8,
        targetRepsHigh: 10,
        targetWeightLbs: 50,
        targetRir: 2,
        restSec: 90,
        notes: 'Slow on the way down',
        ...row,
      });
    }
  }
}

/** The day's lift with every set at the top of its range, linked to its planned day. */
async function trained(
  on: string,
  week: number,
  weekday: string,
  exerciseId: string,
  lbs: readonly [number] | readonly [number, number] = [50],
): Promise<void> {
  await liftedOn(store, on, [{ exerciseId, lbs, capture: 'logged', loggedReps: 10 }]);
  await store.putProgramAssignmentIfAbsent({
    id: `link-${on}`,
    sessionId: `training-${on}`,
    workoutTemplateId: dayId(week, weekday),
    assignedAt: `${on}T15:00:00.000Z`,
  });
}

/** Two full weeks, so that both lifts have earned a raise for the third. */
async function twoGoodWeeks(): Promise<void> {
  await planBlock();
  await trained('2026-03-02', 1, 'Monday', PRESS);
  await trained('2026-03-05', 1, 'Thursday', CURL);
  await trained('2026-03-09', 2, 'Monday', PRESS);
  await trained('2026-03-12', 2, 'Thursday', CURL);
  setToday(SUNDAY_OF_WEEK_TWO);
}

/** Week 2 with its Monday missed, seen on Wednesday. */
async function missedMonday(today = '2026-03-11'): Promise<void> {
  await planBlock();
  await trained('2026-03-02', 1, 'Monday', PRESS);
  await trained('2026-03-05', 1, 'Thursday', CURL);
  setToday(today);
}

const rowIn = async (week: number, weekday: string): Promise<StoredPlannedExercise> =>
  (await store.getPlannedExercise(`${dayId(week, weekday)}/row`))!;

const plannedDay = (row: StoredPlannedExercise): PlannedDay => ({
  ...{ dayId: row.workoutTemplateId, weekday: 'Monday', name: 'Monday lifts' },
  lifts: [
    {
      ...{ rowId: row.id, exerciseId: row.exerciseId, sets: row.targetSets, rir: null },
      ...{ repsLow: 8, repsHigh: 10, restSec: 90 },
      weight: { lbs: row.targetWeightLbs!, scale: 'each_unit' },
    },
  ],
});

const wholePlan = async (): Promise<unknown> => {
  const days = [1, 2, 3].map(async (n) => {
    const templates = await store.getWorkoutTemplatesForWeek(`week-${n}`);
    const rows = templates.map(({ id }) => store.getPlannedExercisesForTemplate(id));
    return { templates, rows: await Promise.all(rows) };
  });
  return Promise.all(days);
};

describe('the review', () => {
  it('offers a change for each lift once the week is done, and writes nothing', async () => {
    await twoGoodWeeks();
    const before = await wholePlan();

    const read = await review();

    expect(read).toMatchObject({
      week: 2,
      startsOn: '2026-03-09',
      endsOn: '2026-03-15',
      attendance: { planned: 2, done: 2 },
      isSettled: false,
    });
    expect(offerFor(read, PRESS)).toMatchObject({
      change: { kind: 'load', from: { lbs: 50 }, to: { lbs: 55, scale: 'each_unit' } },
      reads: 'each_unit',
      ifDeclined: 'Stay at 50 lb on each unit.',
      answer: null,
    });
    expect(await wholePlan()).toEqual(before);
  });

  it('says why when no block with dates is under way', async () => {
    setToday(SUNDAY_OF_WEEK_TWO);

    expect(await call('plan.week.review', {})).toMatchObject({
      review: null,
      why: { code: 'no_block_running' },
    });
  });

  it('waits for a day of the week that is still to come', async () => {
    await missedMonday('2026-03-09');
    await trained('2026-03-09', 2, 'Monday', PRESS);

    expect(await review()).toMatchObject({ week: 1, changes: [] });
  });

  it('still reviews the last trained week in a week off that the block was held open for', async () => {
    await twoGoodWeeks();
    await store.appendBlockSchedule({
      blockId: 'block',
      startsOn: '2026-03-02',
      weeksCount: 3,
      skips: [{ weekOf: '2026-03-16', mode: 'extend' }],
      kind: 'week_skipped',
      changedBy: 'user',
      declaredAt: '2026-03-16T12:00:00.000Z',
    });
    setToday('2026-03-18');

    const read = await review();

    expect(read.week).toBe(2);
    expect(offerFor(read, PRESS).change).toMatchObject({ kind: 'load', to: { lbs: 55 } });
  });

  it('refuses a report on a lift nobody knows, or from a day to come', async () => {
    await twoGoodWeeks();
    const joint = { kind: 'joint', sharp: true, exerciseId: PRESS };

    const unknown = { reports: [{ ...joint, exerciseId: 'no-such-lift' }] };
    expect((await call('plan.week.review', unknown)).code).toBe('UNKNOWN_EXERCISE');
    const ahead = { reports: [{ ...joint, on: '2026-03-20' }] };
    expect((await call('plan.week.review', ahead)).code).toBe('REPORT_IN_FUTURE');
  });
});

describe('answering', () => {
  it('writes the change accepted and leaves the one refused, in the same week', async () => {
    await twoGoodWeeks();
    const shown = await review();

    const yes = await answer(offerFor(shown, PRESS), 'accepted');
    const no = await answer(offerFor(shown, CURL), 'declined');

    expect([yes.outcome, no.outcome]).toEqual(['done', 'done']);
    expect(await rowIn(3, 'Monday')).toMatchObject({
      targetWeightLbs: 55,
      targetSets: 3,
      notes: 'Slow on the way down',
    });
    expect((await rowIn(3, 'Thursday')).targetWeightLbs).toBe(50);
    expect((await rowIn(2, 'Monday')).targetWeightLbs).toBe(50);
    expect(no.review).toMatchObject({ isSettled: true });
    expect(offerFor(no.review!, PRESS).answer).toBe('accepted');
    expect(offerFor(no.review!, CURL).answer).toBe('declined');
  });

  it('offers nothing more on either lift from the same evidence, a day later too', async () => {
    await twoGoodWeeks();
    const shown = await review();
    await answer(offerFor(shown, PRESS), 'accepted');
    await answer(offerFor(shown, CURL), 'declined');

    setToday('2026-03-16');
    const later = await review({
      reports: ['chest', 'biceps', 'triceps', 'front_delts', 'forearms'].map((muscle) => ({
        kind: 'recovery',
        muscle,
        value: 'recovered_early',
      })),
    });

    expect(later.changes.filter((one) => one.answer === null)).toEqual([]);
  });

  it('takes one answer to a change', async () => {
    await twoGoodWeeks();
    const offer = offerFor(await review(), PRESS);
    await answer(offer, 'declined');

    const again = await answer(offer, 'accepted');

    expect(again).toMatchObject({ outcome: 'refused', why: { code: 'change_already_answered' } });
    expect((await rowIn(3, 'Monday')).targetWeightLbs).toBe(50);
    expect(await answers()).toHaveLength(1);
  });

  it.each(['accepted', 'declined'] as const)(
    'is refused as out of date when its row was edited, answered %s, with the new offer',
    async (reply) => {
      await twoGoodWeeks();
      const offer = offerFor(await review(), PRESS);
      await store.patchPlannedExercise('w3-Monday/row', (row) => ({ ...row, targetSets: 4 }));

      const body = await answer(offer, reply);

      expect(body).toMatchObject({ outcome: 'refused', why: { code: 'change_out_of_date' } });
      expect(await rowIn(3, 'Monday')).toMatchObject({ targetWeightLbs: 50, targetSets: 4 });
      expect(await answers()).toEqual([]);
      const fresh = offerFor(body.review!, PRESS);
      expect(fresh.change.basedOn).not.toBe(offer.change.basedOn);
      expect((await answer(fresh, reply)).outcome).toBe('done');
    },
  );

  it('is refused when the change no longer applies', async () => {
    await twoGoodWeeks();
    const offer = offerFor(await review(), PRESS);
    await store.patchPlannedExercise('w3-Monday/row', (row) => ({ ...row, targetWeightLbs: 55 }));

    const body = await answer(offer, 'accepted');

    expect(body).toMatchObject({ outcome: 'refused', why: { code: 'change_no_longer_offered' } });
    expect(await answers()).toEqual([]);
  });
});

describe('the loads', () => {
  it("keeps a shared bar's total and its mark", async () => {
    const split = { Monday: BAR };
    await planBlock({ split, row: { targetWeightLbs: 140, targetWeightScale: 'bar_total' } });
    await confirmCard(store, BAR, { units: 2, coupling: 'rigid' });
    await trained('2026-03-02', 1, 'Monday', BAR, [70, 70]);
    await trained('2026-03-09', 2, 'Monday', BAR, [70, 70]);
    setToday(SUNDAY_OF_WEEK_TWO);
    const offer = offerFor(await review(), BAR);
    expect(offer).toMatchObject({ reads: 'bar_total', change: { to: { lbs: 144 } } });

    await answer(offer, 'accepted');

    expect(await rowIn(3, 'Monday')).toMatchObject({
      targetWeightLbs: 144,
      targetWeightScale: 'bar_total',
    });
  });

  it('writes why with the load, and leaves it when only the sets change', async () => {
    await twoGoodWeeks();
    const offer = offerFor(await review(), PRESS);
    if (offer.change.kind !== 'load') throw new Error(offer.change.kind);

    await answer(offer, 'accepted');

    const { code, data } = offer.change.reason;
    const why = { code, data, from: offer.change.to.from };
    expect((await rowIn(3, 'Monday')).loadReason).toEqual(why);
    expect(await rowIn(3, 'Thursday')).not.toHaveProperty('loadReason');
    const row = await rowIn(3, 'Monday');
    const sets = { ...offer.change, kind: 'sets', dayId: dayId(3, 'Monday'), from: 3, to: 4 };
    const week = { index: 3, startsOn: '2026-03-16', easy: false, days: [plannedDay(row)] };
    await writeChange(state, week, sets as unknown as WeekChange, { tier: 'beginner' });
    expect(await rowIn(3, 'Monday')).toMatchObject({ targetSets: 4, loadReason: why });
  });

  it('compares a pair of dumbbells by the weight of one, and guesses at none', async () => {
    const pair = { targetWeightLbs: 100, targetLoadBasis: 'dumbbell_pair' } as const;
    await planBlock({ split: { Monday: DUMBBELLS }, row: pair });
    await trained('2026-03-02', 1, 'Monday', DUMBBELLS);
    await trained('2026-03-09', 2, 'Monday', DUMBBELLS);
    setToday(SUNDAY_OF_WEEK_TWO);
    const fromOf = async (): Promise<unknown> => {
      const { change } = offerFor(await review(), DUMBBELLS);
      return change.kind === 'load' ? change.from : change;
    };

    expect(await fromOf()).toEqual({ lbs: 50, scale: 'free_weight' });
    await store.patchPlannedExercise(`${dayId(3, 'Monday')}/row`, (row) => {
      const { targetLoadBasis: _said, ...rest } = row;
      return rest;
    });
    expect(await fromOf()).toEqual({ lbs: 100, scale: null });
    const offer = offerFor(await review(), DUMBBELLS);
    await answer(offer, 'accepted');
    expect((await rowIn(3, 'Monday')).targetLoadBasis).toBe('dumbbell_each');
  });

  it('never reads an old bar weight that does not say what it counts', async () => {
    await planBlock({ split: { Monday: BAR }, row: { targetWeightLbs: 80 } });
    await confirmCard(store, BAR, { units: 2, coupling: 'rigid' });
    await trained('2026-03-02', 1, 'Monday', BAR, [70, 70]);
    await trained('2026-03-09', 2, 'Monday', BAR, [70, 70]);
    setToday(SUNDAY_OF_WEEK_TWO);

    expect(offerFor(await review(), BAR)).toMatchObject({
      change: { from: { lbs: 80, scale: null }, to: { lbs: 144, scale: 'bar_total' } },
      ifDeclined: 'Stay at the planned weight.',
    });
  });

  it('adds the rep of a load change to both ends of the range', async () => {
    await planBlock({ split: { Monday: PRESS }, row: { targetWeightLbs: 15, targetRepsHigh: 9 } });
    await trained('2026-03-02', 1, 'Monday', PRESS, [20]);
    await trained('2026-03-09', 2, 'Monday', PRESS, [20]);
    setToday(SUNDAY_OF_WEEK_TWO);
    const offer = offerFor(await review(), PRESS);
    expect(offer.change).toMatchObject({ kind: 'load', repsBy: 1 });

    await answer(offer, 'accepted');

    expect(await rowIn(3, 'Monday')).toMatchObject({
      targetWeightLbs: 20,
      targetRepsLow: 9,
      targetRepsHigh: 10,
    });
  });
});

describe('pain on a lift', () => {
  const sharp = { reports: [{ kind: 'joint', sharp: true, exerciseId: PRESS }] };

  it('swaps it next week only, once the gear and movements to avoid are known', async () => {
    await twoGoodWeeks();
    const gear = { units: 1 };
    const unasked = offerFor(await review({ ...sharp, gear }), PRESS);
    expect(await answer(unasked, 'accepted')).toMatchObject({
      outcome: 'refused',
      why: { code: 'avoid_not_asked' },
    });
    const offer = offerFor(await review({ avoid: [] }), PRESS);
    if (offer.change.kind !== 'swap') throw new Error(offer.change.kind);

    expect((await answer(offer, 'accepted')).outcome).toBe('done');

    const swapped = await rowIn(3, 'Monday');
    expect(swapped.exerciseId).toBe(offer.change.to);
    expect(swapped).not.toHaveProperty('targetWeightLbs');
    expect(swapped).not.toHaveProperty('notes');
    const names = { from: PRESS, to: offer.change.to };
    expect(swapped.loadReason).toEqual({ code: 'swap_sharp', data: names });
    expect((await rowIn(2, 'Monday')).exerciseId).toBe(PRESS);
  });

  it('is still offered on a lift whose raise was accepted', async () => {
    await twoGoodWeeks();
    await answer(offerFor(await review(), PRESS), 'accepted');

    const read = await review({ ...sharp, gear: { units: 1 }, avoid: [] });

    const open = read.changes.filter((one) => one.answer === null);
    expect(open.map(({ change }) => change.kind)).toContain('swap');
  });
});

describe('a missed day', () => {
  it('moves to the free day offered, and takes its new place in the order of the week', async () => {
    await missedMonday('2026-03-13');
    await trained('2026-03-12', 2, 'Thursday', CURL);
    const loadReason = { code: 'coach_set' };
    await store.putPlannedExercise({ ...(await rowIn(2, 'Monday')), loadReason });
    const read = await review();
    const [offer] = read.changes;
    if (offer?.change.kind !== 'move_day') throw new Error(JSON.stringify(read.changes));

    expect((await answer(offer, 'accepted')).outcome).toBe('done');

    expect(await rowIn(2, 'Monday')).toMatchObject({ targetWeightLbs: 50, loadReason });
    const week = await store.getWorkoutTemplatesForWeek('week-2');
    expect(week.map(({ id, dayLabel }) => [id, dayLabel])).toEqual([
      ['w2-Thursday', 'Thursday'],
      ['w2-Monday', 'Friday'],
    ]);
  });

  it('is refused when the free day shown is not the one the rule gives now', async () => {
    await missedMonday();
    const [offer] = (await review()).changes;
    expect(offer?.change).toMatchObject({ kind: 'move_day', to: '2026-03-11' });
    const before = await wholePlan();
    setToday('2026-03-13');

    const body = await answer(offer!, 'accepted');

    expect(body).toMatchObject({ outcome: 'refused', why: { code: 'change_out_of_date' } });
    expect(await wholePlan()).toEqual(before);
  });

  it('is no longer the next workout once dropped, and keeps its rows', async () => {
    await missedMonday('2026-03-15');
    await liftedOn(store, '2026-03-15', [{ exerciseId: CURL, lbs: [50] }]);
    const before = await wholePlan();
    expect(await findNextWorkout(state)).toMatchObject({ template: { id: 'w2-Monday' } });
    const read = await review();
    const drops = read.changes.filter(({ change }) => change.kind === 'drop_day');
    expect(drops).toHaveLength(2);

    for (const offer of drops) await answer(offer, 'accepted');

    expect(await findNextWorkout(state)).toMatchObject({ template: { id: 'w3-Monday' } });
    expect(await wholePlan()).toEqual(before);
    expect((await review()).attendance).toEqual({ planned: 2, done: 0 });
  });
});

const shownOf = ({ changes }: WeekReview) =>
  changes
    .filter((one) => one.answer === null)
    .map(({ change: { key, basedOn } }) => ({ key, basedOn }));

/** Both lifts falling three sessions running, and sharp pain on the press. */
async function tiredAndHurt(): Promise<WeekReview> {
  await planBlock();
  const now = new Date(`${SUNDAY_OF_WEEK_TWO}T20:00:00.000Z`);
  const { recordWeekly } = deloadSessionRecorder(store, now);
  const sessions = [
    (await recordWeekly([10, 7, 4], PRESS)).at(-1)!,
    (await recordWeekly([10, 7, 4], CURL)).at(-1)!,
  ];
  for (const [at, weekday] of ['Monday', 'Thursday'].entries()) {
    await store.putProgramAssignmentIfAbsent({
      id: `link-${weekday}`,
      sessionId: sessions[at]!,
      workoutTemplateId: dayId(2, weekday),
      assignedAt: '2026-03-14T15:00:00.000Z',
    });
  }
  setToday(SUNDAY_OF_WEEK_TWO);
  const sharp = { kind: 'joint', sharp: true, exerciseId: PRESS };
  return review({ reports: [sharp], gear: { units: 1 }, avoid: [] });
}

describe('settling the week', () => {
  it('says yes to what is left, and keeps a no already given', async () => {
    await twoGoodWeeks();
    await answer(offerFor(await review(), CURL), 'declined');
    const shown = await review();

    const result = await settleWeek(state, { week: 2, offers: shownOf(shown) });

    expect(result).toMatchObject({ outcome: 'done', review: { isSettled: true } });
    expect((await rowIn(3, 'Monday')).targetWeightLbs).toBe(55);
    expect((await rowIn(3, 'Thursday')).targetWeightLbs).toBe(50);
  });

  it('makes the lift swapped in for a sore one lighter too, in the same answer', async () => {
    const { change } = offerFor(await tiredAndHurt(), PRESS);
    if (change.kind !== 'swap') throw new Error('expected a swap');
    await liftedOn(store, '2026-03-13', [{ exerciseId: change.to, lbs: [60] }]);
    const shown = await review();
    // The rules list the easy week first.
    expect(shown.changes.map((one) => one.change.kind)).toEqual(['easy', 'swap']);
    expect(offerFor(shown, PRESS).change).toMatchObject({ load: { kind: 'known', lbs: 60 } });

    const result = await settleWeek(state, { week: 2, offers: shownOf(shown) });

    expect(result).toMatchObject({ outcome: 'done', review: { isSettled: true } });
    expect(await rowIn(3, 'Monday')).toMatchObject({
      exerciseId: change.to,
      targetSets: 1,
      targetRepsLow: 4,
      targetRepsHigh: 5,
      targetWeightLbs: 30,
    });
    expect(await rowIn(3, 'Thursday')).toMatchObject({ targetSets: 3, targetWeightLbs: 50 });
    expect(await answers()).toHaveLength(2);
  });

  it.each<[string, (shown: WeekReview) => Promise<{ key: string; basedOn: string }[]>]>([
    [
      'an offer was edited since',
      async (shown) => {
        await store.patchPlannedExercise('w3-Monday/row', (row) => ({ ...row, targetSets: 4 }));
        return shownOf(shown);
      },
    ],
    ['an offer was not shown', async (shown) => shownOf(shown).slice(1)],
  ])('writes nothing when %s', async (_why, offersFrom) => {
    await twoGoodWeeks();
    const offers = await offersFrom(await review());
    const before = await wholePlan();

    const result = await settleWeek(state, { week: 2, offers });

    expect(result).toMatchObject({ outcome: 'refused', why: { code: 'change_out_of_date' } });
    expect(await wholePlan()).toEqual(before);
    expect(await answers()).toEqual([]);
  });

  it('writes nothing when the last change fails', async () => {
    await twoGoodWeeks();
    const offers = shownOf(await review());
    const before = await wholePlan();
    const real = SqliteSessionStore.prototype.putAdvisoryDecision;
    let calls = 0;
    const spy = vi.spyOn(SqliteSessionStore.prototype, 'putAdvisoryDecision');
    spy.mockImplementation(async function (this: SqliteSessionStore, input) {
      calls += 1;
      if (calls === 2) throw new Error('disk full');
      return real.call(this, input);
    });

    await expect(settleWeek(state, { week: 2, offers })).rejects.toThrow('disk full');

    expect(await wholePlan()).toEqual(before);
    expect(await answers()).toEqual([]);
  });
});

describe('bringing a day back', () => {
  it('puts a moved day back where the plan had it, and offers it again', async () => {
    await missedMonday('2026-03-13');
    await trained('2026-03-12', 2, 'Thursday', CURL);
    const before = await wholePlan();
    const [offer] = (await review()).changes;
    await answer(offer!, 'accepted');

    const result = await restoreDay(state, { dayId: 'w2-Monday' });

    expect(result.outcome).toBe('done');
    expect(await wholePlan()).toEqual(before);
    expect(shownOf(result.review!)).toEqual(shownOf({ ...result.review!, changes: [offer!] }));
  });

  it('puts a skipped day back in line', async () => {
    await missedMonday('2026-03-15');
    await liftedOn(store, '2026-03-15', [{ exerciseId: CURL, lbs: [50] }]);
    const drop = (await review()).changes.find(({ change }) => change.kind === 'drop_day');
    await answer(drop!, 'accepted');
    expect(await findNextWorkout(state)).toMatchObject({ template: { id: 'w2-Thursday' } });

    expect((await restoreDay(state, { dayId: 'w2-Monday' })).outcome).toBe('done');

    expect(await findNextWorkout(state)).toMatchObject({ template: { id: 'w2-Monday' } });
  });

  it('refuses a day that was not moved, was trained since, or whose place is taken', async () => {
    await missedMonday('2026-03-13');
    await trained('2026-03-12', 2, 'Thursday', CURL);
    const back = () => restoreDay(state, { dayId: 'w2-Monday' });
    expect(await back()).toMatchObject({ why: { code: 'nothing_to_restore' } });
    await answer((await review()).changes[0]!, 'accepted');
    const other = (await store.getWorkoutTemplate('w2-Thursday'))!;

    await store.putWorkoutTemplate({ ...other, dayLabel: 'Monday' });
    expect(await back()).toMatchObject({ outcome: 'refused', why: { code: 'day_taken' } });
    await store.putWorkoutTemplate(other);
    await trained('2026-03-13', 2, 'Monday', PRESS);
    expect(await back()).toMatchObject({ outcome: 'refused', why: { code: 'already_done' } });
  });
});

describe('a fault midway', () => {
  it.each(['patchPlannedExercise', 'putAdvisoryDecision'] as const)(
    'in %s leaves nothing written, and the change can still be accepted',
    async (method) => {
      await twoGoodWeeks();
      const offer = offerFor(await review(), PRESS);
      const before = await wholePlan();
      const spy = vi.spyOn(SqliteSessionStore.prototype, method);
      spy.mockRejectedValueOnce(new Error('disk full'));

      const body = await answer(offer, 'accepted');

      expect(body.code).toBeDefined();
      expect(await wholePlan()).toEqual(before);
      expect(await answers()).toEqual([]);
      spy.mockRestore();
      expect((await answer(offer, 'accepted')).outcome).toBe('done');
    },
  );
});
