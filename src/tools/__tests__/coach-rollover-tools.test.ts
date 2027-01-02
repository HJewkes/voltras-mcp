// A block rolled into the next one, through the store (VW-1300). Every row is made up.
//
// PLANNED BREAK: start at the peak load. "opens at what was lifted in week 2" must fail.

import { setCatalog } from '@voltras/workout-analytics';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { HISTORY_SEED_EXERCISES } from '../../exercises/history-seed-catalog.js';
import { SEED_CABLE_EXERCISES } from '../../exercises/seed-catalog.js';
import { openTestStore, type SessionStore } from '../../store/__tests__/open-test-store.js';
import { SqliteSessionStore } from '../../store/sqlite-store.js';
import { LOCAL_USER_ID, type StoredPlannedExercise } from '../../store/types.js';
import { registerCoachDraftTools } from '../coach-draft-tools.js';
import { BLOCK_ROLLOVER_CODE } from '../coach-draft-write.js';
import {
  registerCoachRolloverTools,
  takeRolloverOffer,
  type TakenOffer,
} from '../coach-rollover-tools.js';
import { readBlock } from '../coach-week-input.js';
import { liftedOn, storeOnlyState } from './coach-store.js';

const PRESS = 'cable-chest-press';
const SQUAT = 'cable-squat';
const NEXT_MONDAY = '2026-03-30';
const ASKED = { gear: { units: 1 }, avoid: [] };

interface Body {
  readonly code: string;
  readonly drafted: boolean;
  readonly draftId: string;
  readonly startsOn: string;
  readonly canBeAccepted: boolean;
  readonly asks: string[];
  readonly ended: {
    readonly attendance: unknown;
    readonly goals: unknown[];
    readonly lifts: { readonly exerciseId: string; readonly keep: boolean }[];
  };
  readonly offers: unknown[];
  readonly block: { readonly id: string; readonly focus: string };
  readonly program: { readonly id: string };
}
type Callback = (args: unknown) => Promise<{ content: { text: string }[] }>;

let store: SessionStore;
let tools: Map<string, Callback>;

beforeAll(() => {
  setCatalog([...SEED_CABLE_EXERCISES, ...HISTORY_SEED_EXERCISES]);
});

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  store = openTestStore();
  tools = new Map();
  const get = (name: string) => ({
    update: ({ callback }: { callback: Callback }) => tools.set(name, callback),
  });
  registerCoachDraftTools({} as never, storeOnlyState(store), { get } as never);
  registerCoachRolloverTools({} as never, storeOnlyState(store), { get } as never);
  await store.putTrainingProfile({
    userId: LOCAL_USER_ID,
    declaredTier: 'intermediate',
    yearsTraining: 6,
    lastBreakMonths: 0,
    everPlateaued: true,
    daysReliable: 2,
    updatedAt: '2026-03-01T12:00:00.000Z',
  });
  await endedBlock();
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

const rollOver = (asked: object = {}): Promise<Body> =>
  call('plan.block.roll_over', { ...ASKED, ...asked });

const answer = (draftId: string, reply = 'accepted'): Promise<Body> =>
  call('plan.block.answer_draft', { draftId, answer: reply });

const rollovers = () => store.listAdvisoryDecisions(LOCAL_USER_ID, { code: BLOCK_ROLLOVER_CODE });

const blocks = () => store.getTrainingBlocksForProgram('program');

// --- four weeks from Monday 2 March, the last one easy, all of it trained ---

const LOADS = [
  { press: 50, squat: 80 },
  { press: 55, squat: 90 },
  { press: 65, squat: 100 },
  { press: 30, squat: 50 },
];
const DAYS = { Monday: PRESS, Thursday: SQUAT } as const;

async function endedBlock(): Promise<void> {
  const block = { id: 'block', programId: 'program', orderIndex: 0, name: 'One', weeksCount: 4 };
  await store.putTrainingProgram({ id: 'program', name: 'Made up', createdAt: '2026-03-01' });
  const weeks = [0, 1, 2, 3].map((at) => ({
    id: `week-${at}`,
    blockId: 'block',
    orderIndex: at,
    isDeload: at === 3,
  }));
  await store.scaffoldTrainingWeeks(block, weeks, {
    blockId: 'block',
    startsOn: '2026-03-02',
    weeksCount: 4,
    skips: [],
    kind: 'planned',
    changedBy: 'user',
    declaredAt: '2026-03-01T12:00:00.000Z',
  });
  for (const [at, { press, squat }] of LOADS.entries()) {
    await trainedDay(at, 'Monday', press);
    await trainedDay(at, 'Thursday', squat);
  }
  setToday('2026-03-29');
}

async function trainedDay(at: number, weekday: 'Monday' | 'Thursday', lbs: number): Promise<void> {
  const id = `w${at}-${weekday}`;
  const exerciseId = DAYS[weekday];
  const orderIndex = weekday === 'Monday' ? 0 : 1;
  const day = { id, weekId: `week-${at}`, dayLabel: weekday, name: weekday, orderIndex };
  await store.putWorkoutTemplate(day);
  await store.putPlannedExercise({
    id: `${id}/row`,
    workoutTemplateId: id,
    exerciseId,
    orderIndex: 0,
    targetSets: 2,
    targetRepsLow: 5,
    targetRepsHigh: 10,
  });
  const on = `2026-03-${String(2 + at * 7 + orderIndex * 3).padStart(2, '0')}`;
  await liftedOn(store, on, [{ exerciseId, lbs: [lbs], capture: 'logged', loggedReps: 10 }]);
  await store.putProgramAssignmentIfAbsent({
    id: `link-${on}`,
    sessionId: `training-${on}`,
    workoutTemplateId: id,
    assignedAt: `${on}T15:00:00.000Z`,
  });
}

const pressPriority = (mesosHeld = 1): Promise<unknown> =>
  store.putPriority({
    id: 'priority',
    userId: LOCAL_USER_ID,
    horizonWeeks: 4,
    kind: 'lift',
    ref: PRESS,
    level: 'specialize',
    declaredAt: '2026-03-01T12:00:00.000Z',
    mesosHeld,
  });

async function firstWeekRows(blockId: string): Promise<StoredPlannedExercise[]> {
  const [week] = await store.getTrainingWeeksForBlock(blockId);
  const days = await store.getWorkoutTemplatesForWeek(week!.id);
  const rows = await Promise.all(days.map(({ id }) => store.getPlannedExercisesForTemplate(id)));
  return rows.flat();
}

describe('plan.block.roll_over', () => {
  it('says how the block went, drafts the next Monday, and puts nothing in the plan', async () => {
    const body = await rollOver();

    expect(body).toMatchObject({ drafted: true, canBeAccepted: true, startsOn: NEXT_MONDAY });
    expect(body.ended).toMatchObject({
      blockId: 'block',
      attendance: { planned: 8, done: 8 },
      lifts: [{ keep: true }, { keep: true }],
    });
    expect(await blocks()).toHaveLength(1);
    expect((await rollovers())[0]?.userResponse).toBeUndefined();
  });

  it('opens at what was lifted in week 2, once accepted', async () => {
    const { draftId } = await rollOver();

    const { block, program } = await answer(draftId);

    expect(program.id).toBe('program');
    const rows = await firstWeekRows(block.id);
    const loads = (id: string) =>
      new Set(rows.filter((r) => r.exerciseId === id).map((r) => r.targetWeightLbs));
    expect(loads(PRESS)).toEqual(new Set([55]));
    expect(loads(SQUAT)).toEqual(new Set([90]));
  });

  it('calls a priority that nothing measures not measurable', async () => {
    await pressPriority();

    const { ended } = await rollOver();

    expect(ended.goals).toEqual([
      { ref: PRESS, verdict: 'not_measurable', why: expect.stringContaining('not a miss') },
    ]);
  });

  it.each([
    ['met', 60, 'block', PRESS],
    ['missed', 90, 'block', PRESS],
    ['too_little_data', 90, 'block', 'cable-row'],
  ] as const)('takes "%s" from the goal read model', async (verdict, goal, blockId, lift) => {
    await pressPriority();
    await store.putGoalTarget({
      id: 'target',
      priorityId: 'priority',
      metric: 'top_load_at_reps',
      exerciseId: lift,
      anchorReps: 8,
      blockId,
      startValue: 50,
      startMeasuredAt: '2026-03-02T15:00:00.000Z',
      bandLowPctPerWeek: 1,
      bandHighPctPerWeek: 2,
      committedValue: goal,
      stretchValue: goal + 5,
      basis: 'rp_ramp',
      infoLevel: 'own',
      tierUsed: 'intermediate',
      tierProvisional: false,
      dietPhaseAtDerivation: 'unknown',
      acceptedBy: 'user',
      acknowledgedStretch: false,
      derivedAt: '2026-03-02T15:00:00.000Z',
      endsAt: '2026-03-30T00:00:00.000Z',
    } as never);
    setToday('2026-03-30');

    const { ended } = await rollOver();

    expect(ended.goals).toMatchObject([{ ref: lift, verdict }]);
  });

  it('asks for the gear, and still says how the block went', async () => {
    const body = await rollOver({ gear: undefined });

    expect(body).toMatchObject({ drafted: false, ended: { attendance: { done: 8 } } });
    expect(body.asks).toHaveLength(1);
    expect(await rollovers()).toEqual([]);
  });

  it('cannot be accepted while nobody has said which movements to avoid', async () => {
    const { draftId, canBeAccepted } = await rollOver({ avoid: undefined });
    expect(canBeAccepted).toBe(false);

    expect((await answer(draftId)).code).toBe('AVOID_NOT_ASKED');
    expect(await blocks()).toHaveLength(1);
  });

  it('refuses a block with weeks still to train', async () => {
    setToday('2026-03-20');

    expect((await rollOver()).code).toBe('BLOCK_NOT_OVER');
  });

  it('refuses when there is no block to roll over', async () => {
    expect((await rollOver({ blockId: 'nobody' })).code).toBe('NOT_FOUND');
  });

  it('starts on the next Monday when the block ended a while ago', async () => {
    setToday('2026-04-08');

    expect((await rollOver()).startsOn).toBe('2026-04-13');
  });

  it('takes a report given now, and swaps the lift', async () => {
    const reports = [{ kind: 'joint', exerciseId: PRESS, sharp: true }];

    const { ended, draftId } = await rollOver({ reports });

    expect(ended.lifts.find(({ exerciseId }) => exerciseId === PRESS)?.keep).toBe(false);
    const { block } = await answer(draftId);
    const ids = (await firstWeekRows(block.id)).map(({ exerciseId }) => exerciseId);
    expect(ids).not.toContain(PRESS);
  });
});

describe('the answer to a rollover', () => {
  it('is out of date once the lifter has trained again', async () => {
    const { draftId } = await rollOver();
    await liftedOn(store, '2026-03-28', [{ exerciseId: 'cable-row', lbs: [60] }]);

    expect((await answer(draftId)).code).toBe('DRAFT_OUT_OF_DATE');
    expect(await blocks()).toHaveLength(1);
  });

  it('lets one of two rollovers in, and refuses the other for the dates', async () => {
    const one = await rollOver();
    const two = await rollOver({ daysWanted: 1 });
    await answer(two.draftId);

    expect((await answer(one.draftId)).code).toBe('DRAFT_OUT_OF_DATE');
    expect(await blocks()).toHaveLength(2);
  });

  it('keeps the gear and movements to avoid for the new block', async () => {
    const { draftId } = await rollOver({ avoid: ['hinge'] });
    const { block } = await answer(draftId);

    const { said } = await readBlock(storeOnlyState(store), block.id, '2026-03-30');

    expect(said).toMatchObject({ avoid: ['hinge'], gear: { units: 1 } });
  });

  it('stores a light block as one', async () => {
    const { draftId } = await rollOver({ lightBlock: true });

    const { block } = await answer(draftId);

    expect(block.focus).toBe('deload');
    expect(await store.getTrainingWeeksForBlock(block.id)).toHaveLength(3);
  });
});

describe('taking an offer', () => {
  const ARMS: TakenOffer = { kind: 'change_priority', ref: PRESS, to: 'arms' };
  const take = (draftId: string, offer: TakenOffer) =>
    takeRolloverOffer(storeOnlyState(store), { draftId, offer });
  const levels = async () =>
    (await store.listPriorities(LOCAL_USER_ID)).map(({ ref, level }) => [ref, level]);

  it('gives a new draft with the priority changed, and stores nothing of it yet', async () => {
    await pressPriority(2);
    const { draftId } = await rollOver();

    const taken = await take(draftId, ARMS);

    expect(taken.draftId).not.toBe(draftId);
    expect(taken.result.priorityChange).toMatchObject({ from: PRESS, to: 'arms' });
    expect(taken.result.offers).toEqual([]);
    expect(await levels()).toEqual([[PRESS, 'specialize']]);
    expect((await rollovers()).every(({ userResponse }) => userResponse === undefined)).toBe(true);
  });

  it.each(['chest', 'back', 'legs', 'shoulders', 'arms'])('can put %s first', async (to) => {
    await pressPriority(2);

    const { result } = await take((await rollOver()).draftId, { ...ARMS, to } as TakenOffer);

    expect(result).toMatchObject({ priorityChange: { to }, draft: { ok: true } });
  });

  it('changes the stored priority with the yes, and keeps the old one up', async () => {
    await pressPriority(2);
    const taken = await take((await rollOver()).draftId, ARMS);

    const { block } = await answer(taken.draftId!);

    expect(block.id).toBeDefined();
    expect(new Map((await levels()) as [string, string][])).toEqual(
      new Map([
        [PRESS, 'maintain'],
        ['arms', 'specialize'],
      ]),
    );
  });

  it('refuses the yes when the stored priority changed meanwhile, and writes nothing', async () => {
    await pressPriority(2);
    const taken = await take((await rollOver()).draftId, ARMS);
    await pressPriority(3);

    expect((await answer(taken.draftId!)).code).toBe('DRAFT_OUT_OF_DATE');
    expect(await blocks()).toHaveLength(1);
    expect(await levels()).toEqual([[PRESS, 'specialize']]);
  });

  it('leaves the priority alone when a later write fails', async () => {
    await pressPriority(2);
    const taken = await take((await rollOver()).draftId, ARMS);
    vi.spyOn(SqliteSessionStore.prototype, 'answerAdvisoryIfOpen').mockRejectedValue(
      new Error('disk full'),
    );

    await answer(taken.draftId!);

    expect(await levels()).toEqual([[PRESS, 'specialize']]);
    expect(await blocks()).toHaveLength(1);
  });

  it('refuses an offer the draft did not make', async () => {
    const { draftId } = await rollOver();

    await expect(take(draftId, { kind: 'light_block' })).rejects.toMatchObject({
      code: 'OFFER_NOT_MADE',
    });
  });

  it('refuses a muscle nobody knows, and a draft already answered', async () => {
    await pressPriority(2);
    const { draftId } = await rollOver();
    await expect(take(draftId, { ...ARMS, to: 'wings' } as TakenOffer)).rejects.toMatchObject({
      code: 'UNKNOWN_MUSCLE',
    });
    await answer(draftId);

    await expect(take(draftId, ARMS)).rejects.toMatchObject({ code: 'ADVISORY_ALREADY_ANSWERED' });
  });
});
