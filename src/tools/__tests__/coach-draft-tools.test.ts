// A block drafted by rule and the lifter's answer to it (VW-1300). Every row is made up.
//
// PLANNED BREAK: write the weeks outside the transaction. "leaves nothing" must fail.

import { setCatalog } from '@voltras/workout-analytics';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { HISTORY_SEED_EXERCISES } from '../../exercises/history-seed-catalog.js';
import { SEED_CABLE_EXERCISES } from '../../exercises/seed-catalog.js';
import { validatePrescription } from '../../plan/goal-kind.js';
import { openTestStore, type SessionStore } from '../../store/__tests__/open-test-store.js';
import { SqliteSessionStore } from '../../store/sqlite-store.js';
import {
  LOCAL_USER_ID,
  type StoredPlannedExercise,
  type StoredWorkoutTemplate,
} from '../../store/types.js';
import { registerCoachDraftTools } from '../coach-draft-tools.js';
import { BLOCK_DRAFT_CODE } from '../coach-input.js';
import { confirmCard, liftedOn, storeOnlyState } from './coach-store.js';

const BAR = 'vts-squat';
const ONE_UNIT = { units: 1 };
const ASKED = { goal: 'hypertrophy', startsOn: '2026-03-09', gear: ONE_UNIT, avoid: [] };

/** The fields of either tool's answer that a test reads. */
interface Body {
  readonly code: string;
  readonly draftId: string;
  readonly asks: string[];
  readonly week1: {
    readonly weekday: string;
    readonly lifts: { readonly load: { readonly kind: string } }[];
  }[];
  readonly laterWeeks: unknown[];
  readonly program: { readonly id: string };
  readonly block: { readonly id: string };
}
interface Reply {
  readonly isError: boolean;
  readonly body: Body;
}
type Callback = (args: unknown) => Promise<{ content: { text: string }[]; isError?: boolean }>;

let store: SessionStore;
let tools: Map<string, Callback>;

beforeAll(() => {
  setCatalog([...SEED_CABLE_EXERCISES, ...HISTORY_SEED_EXERCISES]);
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-03-06T18:00:00.000Z'));
  store = openTestStore();
  tools = new Map();
  const placeholder = (name: string) => ({
    update: ({ callback }: { callback: Callback }) => tools.set(name, callback),
  });
  const placeholders = { get: placeholder };
  registerCoachDraftTools({} as never, storeOnlyState(store), placeholders as never);
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  await store.close();
});

async function call(name: string, args: unknown): Promise<Reply> {
  const { content, isError } = await tools.get(name)!(args);
  return { isError: isError === true, body: JSON.parse(content[0]!.text) as Body };
}

const draft = (asked: object = {}): Promise<Reply> =>
  call('plan.block.draft', { ...ASKED, ...asked });

const answer = (draftId: string, reply = 'accepted', more: object = {}): Promise<Reply> =>
  call('plan.block.answer_draft', { draftId, answer: reply, ...more });

const decisions = () => store.listAdvisoryDecisions(LOCAL_USER_ID, { code: BLOCK_DRAFT_CODE });
const programs = () => store.listTrainingPrograms({ includeArchived: true });

interface Day {
  readonly template: StoredWorkoutTemplate;
  readonly rows: StoredPlannedExercise[];
}

/** The block's days by week, as stored. */
async function storedWeeks(blockId: string): Promise<Day[][]> {
  const out: Day[][] = [];
  for (const week of await store.getTrainingWeeksForBlock(blockId)) {
    const days: Day[] = [];
    for (const template of await store.getWorkoutTemplatesForWeek(week.id)) {
      days.push({ template, rows: await store.getPlannedExercisesForTemplate(template.id) });
    }
    out.push(days);
  }
  return out;
}

const rowsOf = (weeks: Day[][]): StoredPlannedExercise[] =>
  weeks.flat().flatMap(({ rows }) => rows);

describe('plan.block.draft', () => {
  it('stores the draft with its reasons, unanswered, and puts nothing in the plan', async () => {
    const { body } = await draft();

    const [row, ...others] = await decisions();
    expect(others).toEqual([]);
    expect(row).toMatchObject({ id: body.draftId, verdict: 'drafted' });
    expect(row?.userResponse).toBeUndefined();
    expect(row?.inputs).toMatchObject({ draft: { reasons: { 'block/days': {} } } });
    expect(await programs()).toEqual([]);
  });

  it('asks for the gear instead of drafting', async () => {
    const { body } = await draft({ gear: undefined });

    expect(body).toMatchObject({ drafted: false, asks: [expect.stringMatching(/\?$/)] });
    expect(await decisions()).toEqual([]);
  });

  it('refuses a shared bar on one unit', async () => {
    const { body } = await draft({ gear: { units: 1, bar: true } });

    expect(body.code).toBe('INVALID_INPUT');
  });

  it('gives no number for a lift nobody has done', async () => {
    const { body } = await draft();

    const loads = body.week1.flatMap((day) => day.lifts.map((lift) => lift.load.kind));
    expect(new Set(loads)).toEqual(new Set(['find_it']));
    expect(JSON.stringify(body.laterWeeks)).not.toContain('estimateLbs');
  });

  it('refuses a week that is over', async () => {
    const { isError, body } = await draft({ startsOn: '2026-02-23' });

    expect(isError).toBe(true);
    expect(body.code).toBe('START_IN_PAST');
  });
});

describe('accepting a draft', () => {
  it('writes every week, day and lift of it under one program', async () => {
    const { body: shown } = await draft();

    const { body } = await answer(shown.draftId);

    const weeks = await storedWeeks(body.block.id);
    expect(await programs()).toMatchObject([{ id: body.program.id }]);
    expect(await store.getTrainingBlocksForProgram(body.program.id)).toHaveLength(1);
    expect(weeks).toHaveLength(1 + shown.laterWeeks.length);
    expect(weeks[0]!.map(({ template, rows }) => [template.dayLabel, rows.length])).toEqual(
      shown.week1.map((day) => [day.weekday, day.lifts.length]),
    );
    expect(rowsOf(weeks).map((row) => validatePrescription(row))).toEqual(
      rowsOf(weeks).map(() => null),
    );
    expect(await store.getLiveBlockSchedule(body.block.id)).toMatchObject({
      startsOn: ASKED.startsOn,
      weeksCount: weeks.length,
    });
    expect(await decisions()).toMatchObject([
      { userResponse: 'accepted', inputs: { blockId: body.block.id } },
    ]);
  });

  it('writes a lift with no history with no weight and an effort to stop at', async () => {
    const { body: shown } = await draft();

    const { body } = await answer(shown.draftId);

    const [first] = await storedWeeks(body.block.id);
    for (const row of rowsOf([first!])) {
      expect(row.targetWeightLbs).toBeUndefined();
      expect(row.targetRir).toBeGreaterThan(0);
    }
  });

  it("writes a shared bar's total in week 1, and no estimate in the later weeks", async () => {
    const asked = { gear: { units: 2, bar: true } };
    await liftedOn(store, '2026-03-02', [{ exerciseId: BAR, lbs: [70, 70] }]);
    await liftedOn(store, '2026-03-05', [{ exerciseId: BAR, lbs: [70, 70] }]);
    const { body: shown } = await draft(asked);

    const { body } = await answer(shown.draftId);

    const [first, ...later] = await storedWeeks(body.block.id);
    const bars = rowsOf([first!]).filter(({ exerciseId }) => exerciseId === BAR);
    expect(bars.length).toBeGreaterThan(0);
    for (const bar of bars) {
      expect(bar).toMatchObject({ targetWeightLbs: 140, targetWeightScale: 'bar_total' });
    }
    expect(rowsOf(later).filter((row) => row.targetWeightLbs !== undefined)).toEqual([]);
    expect(JSON.stringify(shown.laterWeeks)).toContain('estimateLbs');
  });

  it('leaves the scale unmarked while no card says how the units are joined', async () => {
    const lift = { exerciseId: 'cable-chest-press', lbs: [45] } as const;
    await liftedOn(store, '2026-03-04', [lift]);
    const { body: shown } = await draft();

    const { body } = await answer(shown.draftId);

    const row = rowsOf(await storedWeeks(body.block.id)).find((r) => r.targetWeightLbs === 45);
    expect(row).toMatchObject({ exerciseId: lift.exerciseId });
    expect(row).not.toHaveProperty('targetWeightScale');
  });

  it('says on every row why it has its load, or has none', async () => {
    const asked = { gear: { units: 2, bar: true } };
    await liftedOn(store, '2026-03-02', [{ exerciseId: BAR, lbs: [70, 70] }]);
    await liftedOn(store, '2026-03-05', [{ exerciseId: BAR, lbs: [70, 70] }]);
    const { body: shown } = await draft(asked);

    const { body } = await answer(shown.draftId);

    const [first, ...later] = await storedWeeks(body.block.id);
    const isBar = (row: StoredPlannedExercise): boolean => row.exerciseId === BAR;
    const known = rowsOf([first!]).filter(isBar);
    const unknown = rowsOf([first!]).filter((row) => !isBar(row));
    expect(known[0]!.loadReason).toEqual({
      code: 'load_last_working_sets',
      from: { rule: 'last_working_sets', on: '2026-03-05', liftedLbs: 140 },
    });
    expect(unknown[0]!.loadReason).toEqual({ code: 'load_find_it', data: { wasLifted: false } });
    const codes = rowsOf(later).map(({ loadReason }) => loadReason?.code);
    expect(new Set(codes)).toEqual(new Set(['ramp_by_tier']));
  });

  it('follows the block in force, in the same program', async () => {
    const { body: one } = await draft({ startsOn: '2026-03-02' });
    const { body: first } = await answer(one.draftId);
    const { body: two } = await draft({ startsOn: '2026-05-04' });

    const { body: second } = await answer(two.draftId, 'accepted', { name: 'Spring' });

    expect(second.program.id).toBe(first.program.id);
    expect(second.block).toMatchObject({ orderIndex: 1, name: 'Spring' });
  });
});

describe('a draft that is not accepted', () => {
  it('asks about movements to avoid, and writes nothing until it is drafted with an answer', async () => {
    const { body: shown } = await draft({ avoid: undefined });
    expect(shown).toMatchObject({ drafted: true, canBeAccepted: false });
    expect(shown.asks).toContainEqual(expect.stringMatching(/avoid/));

    const { isError, body } = await answer(shown.draftId);

    expect(isError).toBe(true);
    expect(body.code).toBe('AVOID_NOT_ASKED');
    expect(await programs()).toEqual([]);
    expect((await decisions())[0]?.userResponse).toBeUndefined();
  });

  it('writes nothing when declined, and keeps the first answer', async () => {
    const { body: shown } = await draft();

    await answer(shown.draftId, 'declined');
    const { body } = await answer(shown.draftId, 'accepted');

    expect(body.code).toBe('ADVISORY_ALREADY_ANSWERED');
    expect(await programs()).toEqual([]);
  });

  it.each<[string, () => Promise<unknown>]>([
    [
      'the lifter trained',
      () => liftedOn(store, '2026-03-06', [{ exerciseId: 'cable-chest-press', lbs: [45] }]),
    ],
    [
      'another block took the dates',
      async () => {
        const { body } = await draft();
        await answer(body.draftId);
      },
    ],
    [
      'a break went by while it waited',
      async () => vi.setSystemTime(new Date('2026-03-14T18:00:00.000Z')),
    ],
    [
      'a lift moved to a shared bar',
      () => confirmCard(store, 'cable-chest-press', { units: 2, coupling: 'rigid' }),
    ],
  ])('is out of date when %s', async (_why, change) => {
    await liftedOn(store, '2026-02-27', [{ exerciseId: 'cable-chest-press', lbs: [40] }]);
    const { body: shown } = await draft({ gear: { units: 2, bar: true } });
    await change();
    const before = await programs();

    const { isError, body } = await answer(shown.draftId);

    expect(isError, JSON.stringify(body)).toBe(true);
    expect(body.code).toBe('DRAFT_OUT_OF_DATE');
    expect(await programs()).toEqual(before);
  });
});

describe('a fault midway', () => {
  const METHODS = [
    'putTrainingProgram',
    'scaffoldTrainingWeeks',
    'putWorkoutTemplate',
    'putPlannedExercise',
    'answerAdvisoryIfOpen',
  ] as const;

  it.each(METHODS)('in %s leaves nothing, and the draft can still be accepted', async (method) => {
    const { body: shown } = await draft();
    const real = SqliteSessionStore.prototype[method] as (...args: unknown[]) => Promise<unknown>;
    // The last day or lift, so that most of the block is already written.
    const isLast = method === 'putWorkoutTemplate' || method === 'putPlannedExercise';
    let calls = 0;
    const spy = vi.spyOn(SqliteSessionStore.prototype, method as 'putWorkoutTemplate');
    spy.mockImplementation(async function (this: SqliteSessionStore, ...args: unknown[]) {
      calls += 1;
      if (!isLast || calls === 7) throw new Error('disk full');
      return real.apply(this, args) as Promise<void>;
    });

    const { isError } = await answer(shown.draftId);

    expect(isError).toBe(true);
    expect(await programs()).toEqual([]);
    expect(await store.listLiveBlockSchedules()).toEqual([]);
    expect((await decisions())[0]?.userResponse).toBeUndefined();
    spy.mockRestore();
    expect((await answer(shown.draftId)).isError).toBe(false);
  });
});

describe('answers saved on the profile', () => {
  const save = (answers: object): Promise<void> =>
    store.putTrainingProfile({ userId: LOCAL_USER_ID, updatedAt: '2026-03-01', ...answers });
  const unasked = { gear: undefined, avoid: undefined };
  const idsIn = (body: Body): string[] =>
    (body.week1 as unknown as { lifts: { exerciseId: string }[] }[]).flatMap(({ lifts }) =>
      lifts.map(({ exerciseId }) => exerciseId),
    );

  it('draft a block when the request gives none', async () => {
    await save({ gear: { units: 1, bar: false, freeWeights: [] }, avoid: ['squat'] });
    const { body } = await draft(unasked);
    expect(body).toMatchObject({ drafted: true, canBeAccepted: true });
    expect(idsIn(body)).not.toContain('cable-squat');
    expect((await answer(body.draftId)).isError).toBe(false);
  });

  it('give way to an answer given for this draft', async () => {
    await save({ gear: { units: 0, bar: false, freeWeights: ['dumbbell'] }, avoid: ['squat'] });
    const { body } = await draft();
    expect(idsIn(body)).toContain('cable-squat');
  });

  it('leave avoid as not asked when only the gear was saved', async () => {
    await save({ gear: { units: 1, bar: false, freeWeights: [] } });
    const { body } = await draft(unasked);
    expect(body).toMatchObject({ drafted: true, canBeAccepted: false });
    expect(await answer(body.draftId)).toMatchObject({ body: { code: 'AVOID_NOT_ASKED' } });
  });

  it('let a draft be accepted once "none to avoid" is saved', async () => {
    const { body } = await draft({ avoid: undefined });
    await save({ avoid: [] });
    expect((await answer(body.draftId)).isError).toBe(false);
  });

  it('name an unanswered attachment on its lift, and ask once', async () => {
    const { body } = await draft();
    expect(JSON.stringify(body.week1)).toContain('Nobody has said whether you have that.');
    expect(JSON.stringify(body)).not.toContain('unconfirmed');
    expect(body.asks.filter((ask) => ask.startsWith('Which of these do you have'))).toHaveLength(1);
  });

  it('keep a draft good after yes to an attachment, and not after no', async () => {
    const { body: first } = await draft();
    await save({ attachments: { straight_bar: false } });
    expect(await answer(first.draftId)).toMatchObject({ body: { code: 'DRAFT_OUT_OF_DATE' } });
    await save({ attachments: { straight_bar: undefined, rope: true } });
    expect((await answer(first.draftId)).isError).toBe(false);
  });
});
