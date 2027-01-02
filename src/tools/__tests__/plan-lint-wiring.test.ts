// The B31 lints as the plan tools actually surface them (VMCP-06.03).
//
// A real `:memory:` SqliteSessionStore, so "the row still persisted" is a
// genuine claim about the database rather than about a spy. Two stubbed
// catalog entries sit outside the weight table, so they pin the fallback: the
// catalog primary is the target and a secondary never reaches a bucket. Every
// other id resolves through the seed catalog and its weight-table targets.
//
// The tier here is always the default beginner/provisional — nothing writes a
// `training_profile` row. The advanced-tier ceilings are covered in
// `src/plan/__tests__/lint-plan.test.ts`, at the seam that can express them.

import { describe, it, expect, vi, beforeEach } from 'vitest';

class FakeVoltraSDKError extends Error {
  readonly code: string;
  constructor(message: string, code: string) {
    super(message);
    this.name = 'VoltraSDKError';
    this.code = code;
  }
}

vi.mock('@voltras/node-sdk', () => ({ VoltraSDKError: FakeVoltraSDKError }));

const { registerPlanTools } = await import('../plan-tools.js');
const { ExerciseService } = await import('../../exercises/exercise-service.js');

import type { Exercise } from '../../exercises/exercise-service.js';
import { SEED_CABLE_EXERCISES } from '../../exercises/seed-catalog.js';
import type { PlanWarning } from '../../plan/lint-plan.js';
import type { ServerState } from '../../state/server-state.js';
import type { StoredPlannedExercise } from '../../store/types.js';
import { openTestStore, type SessionStore } from '../../store/__tests__/open-test-store.js';
import { seedTrainingDay } from '../../__tests__/fixtures/training-day.js';

interface FakeRegisteredTool {
  callback?: (args: unknown) => Promise<unknown>;
  update(updates: { callback: (args: unknown) => Promise<unknown> }): void;
  remove(): void;
}

interface ToolResult {
  content: { text: string }[];
  isError?: boolean;
}

const TOOL_NAMES = [
  'plan.program.create',
  'plan.program.list',
  'plan.program.get',
  'plan.program.archive',
  'plan.block.create',
  'plan.block.list_for_program',
  'plan.week.create',
  'plan.week.list_for_block',
  'plan.template.create',
  'plan.template.get',
  'plan.template.list_for_week',
  'plan.exercise.create',
  'plan.exercise.confirm_load',
  'plan.exercise.list_for_template',
  'plan.current_block',
  'plan.block.planning_brief',
  'plan.next_workout',
  'plan.respond_deload_advisory',
  'plan.complete_workout',
  'plan.attach_to_session',
  'plan.suggest_progression',
];

/**
 * `chest` primary with a `triceps` SECONDARY on every entry: the per-muscle
 * lint must never reach the second field, so a test that trips over it would
 * report a triceps bucket that no plan asked for.
 */
const CATALOG: Record<string, Exercise> = {
  'bench-press': {
    id: 'bench-press',
    name: 'Bench Press',
    muscleGroups: ['chest'],
    secondaryMuscleGroups: ['triceps', 'shoulders'],
    movementPattern: 'push',
    exerciseType: 'compound',
    equipment: [{ name: 'cable', category: 'cable' }],
    cableEquivalent: true,
    qualityScore: 95,
  },
  'cable-fly': {
    id: 'cable-fly',
    name: 'Cable Fly',
    muscleGroups: ['chest'],
    secondaryMuscleGroups: ['triceps', 'shoulders'],
    movementPattern: 'push',
    exerciseType: 'isolation',
    equipment: [{ name: 'cable', category: 'cable' }],
    cableEquivalent: true,
    qualityScore: 90,
  },
};

const SEED_BY_ID = new Map(SEED_CABLE_EXERCISES.map((e) => [e.id, e]));

interface Harness {
  store: SessionStore;
  invoke: (name: string, args: unknown) => Promise<ToolResult>;
}

function setup(): Harness {
  const store = openTestStore();
  const exercises = new ExerciseService();
  exercises.getById = ((id: string) =>
    CATALOG[id] ?? SEED_BY_ID.get(id)) as ExerciseService['getById'];
  const state = { store, exercises } as unknown as ServerState;

  const placeholders = new Map<string, FakeRegisteredTool>();
  for (const name of TOOL_NAMES) {
    const tool: FakeRegisteredTool = {
      update(updates) {
        tool.callback = updates.callback;
      },
      remove() {
        /* unused */
      },
    };
    placeholders.set(name, tool);
  }
  registerPlanTools(
    { tool: vi.fn() } as unknown as Parameters<typeof registerPlanTools>[0],
    state,
    placeholders as unknown as Parameters<typeof registerPlanTools>[2],
  );

  const invoke = async (name: string, args: unknown): Promise<ToolResult> => {
    const cb = placeholders.get(name)?.callback;
    if (!cb) throw new Error(`no callback installed for ${name}`);
    return (await cb(args)) as ToolResult;
  };
  return { store, invoke };
}

function body<T>(r: ToolResult): T {
  return JSON.parse(r.content[0].text) as T;
}

/** Build program -> block -> week -> template through the real tools. */
async function makeTemplate(h: Harness): Promise<string> {
  const program = body<{ program: { id: string } }>(
    await h.invoke('plan.program.create', { name: 'Return Block' }),
  ).program;
  const block = body<{ block: { id: string } }>(
    await h.invoke('plan.block.create', {
      programId: program.id,
      orderIndex: 0,
      name: 'Block 1',
      weeksCount: 4,
    }),
  ).block;
  const week = body<{ week: { id: string } }>(
    await h.invoke('plan.week.create', { blockId: block.id, orderIndex: 0, name: 'Week 1' }),
  ).week;
  const created = await h.invoke('plan.template.create', {
    weekId: week.id,
    orderIndex: 0,
    name: 'Day A',
  });
  const parsed = body<{ template: { id: string }; warnings: PlanWarning[] }>(created);
  expect(parsed.warnings).toEqual([]);
  return parsed.template.id;
}

function addExercise(
  h: Harness,
  workoutTemplateId: string,
  exerciseId: string,
  targetSets: number,
  orderIndex: number,
): Promise<ToolResult> {
  return h.invoke('plan.exercise.create', {
    workoutTemplateId,
    exerciseId,
    orderIndex,
    targetSets,
  });
}

async function makeProgram(h: Harness): Promise<string> {
  return body<{ program: { id: string } }>(
    await h.invoke('plan.program.create', { name: 'Return Block' }),
  ).program.id;
}

async function makeBlock(
  h: Harness,
  programId: string,
  weeksCount: number,
  id?: string,
): Promise<string> {
  const block = await h.invoke('plan.block.create', {
    ...(id !== undefined ? { id } : {}),
    programId,
    orderIndex: 0,
    name: 'Block 1',
    weeksCount,
  });
  return body<{ block: { id: string } }>(block).block.id;
}

async function makeWeek(h: Harness, blockId: string, orderIndex: number): Promise<string> {
  const week = await h.invoke('plan.week.create', { blockId, orderIndex });
  return body<{ week: { id: string } }>(week).week.id;
}

function makeTemplateAt(
  h: Harness,
  weekId: string,
  orderIndex: number,
  dayLabel: string,
): Promise<ToolResult> {
  return h.invoke('plan.template.create', { weekId, orderIndex, dayLabel, name: dayLabel });
}

let h: Harness;

beforeEach(() => {
  h = setup();
});

describe('plan.exercise.create lints', () => {
  it('warns once when a beginner adds a 6-set exercise, and still persists the row', async () => {
    const templateId = await makeTemplate(h);

    const r = await addExercise(h, templateId, 'bench-press', 6, 0);

    const parsed = body<{ plannedExercise: StoredPlannedExercise; warnings: PlanWarning[] }>(r);
    expect(r.isError).toBeUndefined();
    expect(
      parsed.warnings.filter((w) => w.code === 'sets_per_exercise_over_tier_ceiling'),
    ).toHaveLength(1);
    const persisted = await h.store.getPlannedExercisesForTemplate(templateId);
    expect(persisted).toHaveLength(1);
    expect(persisted[0].targetSets).toBe(6);
  });

  it('sums the template into a per-muscle warning at 9 chest sets', async () => {
    const templateId = await makeTemplate(h);
    await addExercise(h, templateId, 'bench-press', 5, 0);

    const r = await addExercise(h, templateId, 'cable-fly', 4, 1);

    const { warnings } = body<{ warnings: PlanWarning[] }>(r);
    const perMuscle = warnings.filter(
      (w) => w.code === 'sets_per_muscle_per_session_over_tier_ceiling',
    );
    expect(perMuscle).toHaveLength(1);
    expect(perMuscle[0]).toMatchObject({ muscleGroup: 'chest', observed: 9, ceiling: 8 });
  });

  it('never counts secondary muscle groups into a bucket', async () => {
    const templateId = await makeTemplate(h);
    await addExercise(h, templateId, 'bench-press', 5, 0);

    const r = await addExercise(h, templateId, 'cable-fly', 4, 1);

    const { warnings } = body<{ warnings: PlanWarning[] }>(r);
    // 9 sets name triceps and shoulders as SECONDARIES on both lifts; a lint
    // that read `secondaryMuscleGroups` would report those buckets too.
    expect(warnings.map((w) => w.muscleGroup).filter(Boolean)).toEqual(['chest']);
  });

  it('marks a default-tier warning as provisional', async () => {
    const templateId = await makeTemplate(h);

    const r = await addExercise(h, templateId, 'bench-press', 6, 0);

    const { warnings } = body<{ warnings: PlanWarning[] }>(r);
    expect(warnings[0].tier).toBe('beginner');
    expect(warnings[0].message).toContain('tier is provisional');
  });

  it('returns no warnings for a plan inside every ceiling', async () => {
    const templateId = await makeTemplate(h);

    const r = await addExercise(h, templateId, 'bench-press', 3, 0);

    expect(body<{ warnings: PlanWarning[] }>(r).warnings).toEqual([]);
  });

  it('persists every row of a plan that is 3x over every ceiling', async () => {
    const templateId = await makeTemplate(h);
    await addExercise(h, templateId, 'bench-press', 15, 0);

    const r = await addExercise(h, templateId, 'cable-fly', 15, 1);

    expect(r.isError).toBeUndefined();
    const { warnings } = body<{ warnings: PlanWarning[] }>(r);
    expect(warnings.length).toBeGreaterThanOrEqual(3);
    const persisted = await h.store.getPlannedExercisesForTemplate(templateId);
    expect(persisted.map((e) => e.targetSets)).toEqual([15, 15]);
  });

  it('sums two templates in the same week into a weekly warning at 21 chest sets', async () => {
    const programId = await makeProgram(h);
    const blockId = await makeBlock(h, programId, 4);
    const weekId = await makeWeek(h, blockId, 0);
    const templateA = body<{ template: { id: string } }>(await makeTemplateAt(h, weekId, 0, 'Mon'))
      .template.id;
    const templateB = body<{ template: { id: string } }>(await makeTemplateAt(h, weekId, 1, 'Wed'))
      .template.id;
    await addExercise(h, templateA, 'bench-press', 11, 0);

    const r = await addExercise(h, templateB, 'cable-fly', 10, 0);

    const { warnings } = body<{ warnings: PlanWarning[] }>(r);
    const weekly = warnings.filter(
      (w) => w.code === 'hard_sets_per_muscle_per_week_over_tier_ceiling',
    );
    expect(weekly).toHaveLength(1);
    expect(weekly[0]).toMatchObject({ muscleGroup: 'chest', observed: 21, ceiling: 20 });
  });

  it('warns when a week trains chest on more days than the beginner band (VW-623)', async () => {
    const weekId = await makeWeek(h, await makeBlock(h, await makeProgram(h), 4), 0);
    const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
    const frequencyAfter: PlanWarning[][] = [];
    for (const [i, day] of days.entries()) {
      const templateId = body<{ template: { id: string } }>(await makeTemplateAt(h, weekId, i, day))
        .template.id;
      const r = await addExercise(h, templateId, 'bench-press', 2, 0);
      frequencyAfter.push(
        body<{ warnings: PlanWarning[] }>(r).warnings.filter((w) =>
          w.code.startsWith('muscle_frequency_'),
        ),
      );
    }

    expect(frequencyAfter.slice(0, 4).flat()).toEqual([]);
    expect(frequencyAfter[4]).toMatchObject([
      { code: 'muscle_frequency_above_band', muscleGroup: 'chest', observed: 5, ceiling: 4 },
    ]);
    expect(frequencyAfter[4]?.[0]?.message).toContain('planning prior');
  });

  /** The frequency-band warnings on one plan.exercise.create response. */
  function frequencyWarnings(r: ToolResult): PlanWarning[] {
    return body<{ warnings: PlanWarning[] }>(r).warnings.filter((w) =>
      w.code.startsWith('muscle_frequency_'),
    );
  }

  async function weekWithTemplates(days: string[]): Promise<string[]> {
    const weekId = await makeWeek(h, await makeBlock(h, await makeProgram(h), 4), 0);
    const ids: string[] = [];
    for (const [i, day] of days.entries()) {
      ids.push(
        body<{ template: { id: string } }>(await makeTemplateAt(h, weekId, i, day)).template.id,
      );
    }
    return ids;
  }

  it('stays quiet on a half-built week, even when every template already exists', async () => {
    const [mon] = await weekWithTemplates(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);

    const first = await addExercise(h, mon!, 'bench-press', 3, 0);
    const second = await addExercise(h, mon!, 'cable-bicep-curl', 3, 1);

    expect(frequencyWarnings(first)).toEqual([]);
    expect(frequencyWarnings(second)).toEqual([]);
  });

  it('warns below the band once the week is filled, and does not repeat it on the next add', async () => {
    const [mon, thu] = await weekWithTemplates(['Mon', 'Thu']);
    await addExercise(h, mon!, 'bench-press', 3, 0);

    const fills = await addExercise(h, thu!, 'cable-bicep-curl', 3, 0);
    const next = await addExercise(h, thu!, 'cable-bicep-curl', 2, 1);

    expect(frequencyWarnings(fills).map((w) => [w.code, w.muscleGroup, w.observed])).toEqual([
      ['muscle_frequency_below_band', 'chest', 1],
      ['muscle_frequency_below_band', 'biceps', 1],
    ]);
    expect(frequencyWarnings(next)).toEqual([]);
  });

  it('warns again when an add changes a warned muscle', async () => {
    const [mon, tue, wed, thu, fri, sat] = await weekWithTemplates([
      'Mon',
      'Tue',
      'Wed',
      'Thu',
      'Fri',
      'Sat',
    ]);
    for (const id of [mon, tue, wed, thu, fri]) await addExercise(h, id!, 'bench-press', 2, 0);

    const sixth = await addExercise(h, sat!, 'bench-press', 2, 0);

    expect(frequencyWarnings(sixth)).toMatchObject([
      { code: 'muscle_frequency_above_band', muscleGroup: 'chest', observed: 6, ceiling: 4 },
    ]);
  });

  it('reads the clamped tier: a declared advanced lifter with no history gets the beginner band', async () => {
    await h.store.putTrainingProfile({
      userId: 'local',
      declaredTier: 'advanced',
      updatedAt: new Date().toISOString(),
    });
    const ids = await weekWithTemplates(['Mon', 'Tue', 'Wed', 'Thu', 'Fri']);
    const responses: ToolResult[] = [];
    for (const id of ids) responses.push(await addExercise(h, id, 'bench-press', 2, 0));

    // The advanced chest band is 2-3, so a 4th chest day would warn there; at beginner it is 2-4.
    expect(responses.slice(0, 4).flatMap(frequencyWarnings)).toEqual([]);
    expect(frequencyWarnings(responses[4]!)).toMatchObject([
      { code: 'muscle_frequency_above_band', observed: 5, ceiling: 4, tier: 'beginner' },
    ]);
  });

  it('warns when the same muscle is stacked over ceiling on two consecutive templates', async () => {
    const programId = await makeProgram(h);
    const blockId = await makeBlock(h, programId, 4);
    const weekId = await makeWeek(h, blockId, 0);
    const templateA = body<{ template: { id: string } }>(await makeTemplateAt(h, weekId, 0, 'Mon'))
      .template.id;
    const templateB = body<{ template: { id: string } }>(await makeTemplateAt(h, weekId, 1, 'Tue'))
      .template.id;
    await addExercise(h, templateA, 'bench-press', 9, 0);

    const r = await addExercise(h, templateB, 'cable-fly', 9, 0);

    const { warnings } = body<{ warnings: PlanWarning[] }>(r);
    const consecutive = warnings.filter(
      (w) => w.code === 'same_muscle_high_volume_consecutive_days',
    );
    expect(consecutive).toHaveLength(1);
    expect(consecutive[0]).toMatchObject({ muscleGroup: 'chest', ceiling: 8 });
    expect(consecutive[0].message).toContain('Mon');
    expect(consecutive[0].message).toContain('Tue');
  });

  it('warns when a later week prioritizes a different muscle than week 1', async () => {
    const programId = await makeProgram(h);
    const blockId = await makeBlock(h, programId, 4);
    const week1Id = await makeWeek(h, blockId, 0);
    const week2Id = await makeWeek(h, blockId, 1);
    const week1Template = body<{ template: { id: string } }>(
      await makeTemplateAt(h, week1Id, 0, 'Mon'),
    ).template.id;
    const week2Template = body<{ template: { id: string } }>(
      await makeTemplateAt(h, week2Id, 0, 'Mon'),
    ).template.id;
    await addExercise(h, week1Template, 'bench-press', 10, 0);

    const r = await addExercise(h, week2Template, 'cable-lat-pulldown', 10, 0);

    const { warnings } = body<{ warnings: PlanWarning[] }>(r);
    const priority = warnings.filter((w) => w.code === 'priority_muscle_changed_mid_block');
    expect(priority).toHaveLength(1);
    expect(priority[0].muscleGroup).toBe('lats');
  });
});

describe('plan.template.create lints (VW-619)', () => {
  const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

  async function fillWeek(days: string[]): Promise<PlanWarning[]> {
    const weekId = await makeWeek(h, await makeBlock(h, await makeProgram(h), 4), 0);
    let warnings: PlanWarning[] = [];
    for (const [i, day] of days.entries()) {
      warnings = body<{ warnings: PlanWarning[] }>(
        await makeTemplateAt(h, weekId, i, day),
      ).warnings;
    }
    return warnings;
  }

  it('flags the template that leaves the week with no off day', async () => {
    const warnings = await fillWeek(WEEKDAYS);

    expect(warnings.map((w) => w.code)).toEqual(['week_without_off_day']);
  });

  it('warns once per week, not again on the next template or exercise', async () => {
    const weekId = await makeWeek(h, await makeBlock(h, await makeProgram(h), 4), 0);
    const codes: string[][] = [];
    for (const [i, day] of [...WEEKDAYS, 'Sun PM'].entries()) {
      const r = await makeTemplateAt(h, weekId, i, day);
      codes.push(body<{ warnings: PlanWarning[] }>(r).warnings.map((w) => w.code));
    }
    const templateId = (await h.store.getWorkoutTemplatesForWeek(weekId))[0]!.id;
    const exercise = await addExercise(h, templateId, 'bench-press', 3, 0);

    expect(codes.flat()).toEqual(['week_without_off_day']);
    expect(codes[6]).toEqual(['week_without_off_day']);
    expect(body<{ warnings: PlanWarning[] }>(exercise).warnings).toEqual([]);
  });

  it('stays quiet while the week keeps a day off', async () => {
    expect(await fillWeek(WEEKDAYS.slice(0, 6))).toEqual([]);
  });
});

describe('plan lint on the seed weight table (VW-563)', () => {
  function perMuscle(r: ToolResult): [string | undefined, number | undefined][] {
    return body<{ warnings: PlanWarning[] }>(r)
      .warnings.filter((w) => w.code === 'sets_per_muscle_per_session_over_tier_ceiling')
      .map((w) => [w.muscleGroup, w.observed]);
  }

  it('counts an overhead press toward front delts only', async () => {
    const templateId = await makeTemplate(h);
    await addExercise(h, templateId, 'cable-shoulder-press', 5, 0);

    const r = await addExercise(h, templateId, 'cable-front-raise', 4, 1);

    expect(perMuscle(r)).toEqual([['front_delts', 9]]);
  });

  it('keeps an overhead press and a lateral raise in separate delt buckets', async () => {
    const templateId = await makeTemplate(h);
    await addExercise(h, templateId, 'cable-shoulder-press', 5, 0);

    const r = await addExercise(h, templateId, 'cable-lateral-raise', 5, 1);

    expect(perMuscle(r)).toEqual([]);
  });

  it('adds nothing to front delts for a chest press', async () => {
    const templateId = await makeTemplate(h);
    await addExercise(h, templateId, 'cable-shoulder-press', 5, 0);

    const r = await addExercise(h, templateId, 'cable-chest-press', 5, 1);

    expect(perMuscle(r)).toEqual([]);
  });

  it('counts a row toward both lats and upper back', async () => {
    const templateId = await makeTemplate(h);

    const r = await addExercise(h, templateId, 'cable-row', 9, 0);

    expect(perMuscle(r)).toEqual([
      ['lats', 9],
      ['upper_back', 9],
    ]);
  });
});

describe('plan.block.create lints', () => {
  it('warns when weeksCount grows on an existing block that already has a week', async () => {
    const programId = await makeProgram(h);
    const blockId = await makeBlock(h, programId, 4, 'b1');
    await makeWeek(h, blockId, 0);

    const r = await h.invoke('plan.block.create', {
      id: blockId,
      programId,
      orderIndex: 0,
      name: 'Block 1',
      weeksCount: 6,
    });

    const { warnings } = body<{ warnings: PlanWarning[] }>(r);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({
      code: 'meso_length_grew_mid_block',
      observed: 6,
      ceiling: 4,
    });
  });

  it('says nothing when a new block is created with an id nobody has used yet', async () => {
    const programId = await makeProgram(h);

    const r = await h.invoke('plan.block.create', {
      id: 'fresh-block',
      programId,
      orderIndex: 0,
      name: 'Block 1',
      weeksCount: 4,
    });

    expect(body<{ warnings: PlanWarning[] }>(r).warnings).toEqual([]);
  });
});

describe('plan.exercise.create swap gate (VW-622)', () => {
  interface SwapBody {
    plannedExercise: StoredPlannedExercise;
    swapCheck?: { outgoingExerciseId: string; incomingExerciseId: string; trend: string };
  }

  /** A two-day week; Day A trained when `trained`, so the block is under way. */
  async function weekWithBench(trained: boolean): Promise<string> {
    const weekId = await makeWeek(h, await makeBlock(h, await makeProgram(h), 4), 0);
    const dayA = body<{ template: { id: string } }>(await makeTemplateAt(h, weekId, 0, 'A'));
    await makeTemplateAt(h, weekId, 1, 'B');
    await h.invoke('plan.exercise.create', {
      id: 'slot-1',
      workoutTemplateId: dayA.template.id,
      exerciseId: 'bench-press',
      orderIndex: 0,
      targetSets: 3,
    });
    if (trained) {
      await seedTrainingDay(h.store, { id: 'sess-a', startedAt: '2026-09-01T10:00:00.000Z' });
      await h.store.putProgramAssignment({
        id: 'assign-a',
        sessionId: 'sess-a',
        workoutTemplateId: dayA.template.id,
        assignedAt: '2026-09-01T10:00:00.000Z',
      });
    }
    return dayA.template.id;
  }

  function rewriteSlot(templateId: string, exerciseId: string): Promise<ToolResult> {
    return h.invoke('plan.exercise.create', {
      id: 'slot-1',
      workoutTemplateId: templateId,
      exerciseId,
      orderIndex: 0,
      targetSets: 3,
    });
  }

  it('adds a swap check to a mid-block replacement and still writes the row', async () => {
    const templateId = await weekWithBench(true);

    const r = await rewriteSlot(templateId, 'cable-fly');

    expect(r.isError).toBeUndefined();
    expect(body<SwapBody>(r).swapCheck).toMatchObject({
      outgoingExerciseId: 'bench-press',
      incomingExerciseId: 'cable-fly',
      trend: 'too_little_history',
    });
    expect((await h.store.getPlannedExercise('slot-1'))?.exerciseId).toBe('cable-fly');
  });

  it('adds no swap check before the block has been trained', async () => {
    const templateId = await weekWithBench(false);

    const r = await rewriteSlot(templateId, 'cable-fly');

    expect(body<SwapBody>(r).swapCheck).toBeUndefined();
  });

  it('adds no swap check to an edit that keeps the exercise', async () => {
    const templateId = await weekWithBench(true);

    const r = await rewriteSlot(templateId, 'bench-press');

    expect(body<SwapBody>(r).swapCheck).toBeUndefined();
  });
});

describe('plan.exercise.create beginner rotation lint (VW-622)', () => {
  async function blockTemplate(programId: string, orderIndex: number): Promise<string> {
    const block = await h.invoke('plan.block.create', {
      programId,
      orderIndex,
      name: `Block ${orderIndex + 1}`,
      weeksCount: 4,
    });
    const weekId = await makeWeek(h, body<{ block: { id: string } }>(block).block.id, 0);
    return body<{ template: { id: string } }>(await makeTemplateAt(h, weekId, 0, 'A')).template.id;
  }

  const PREVIOUS = ['cable-row', 'cable-lat-pulldown', 'cable-bicep-curl', 'cable-face-pull'];

  async function addAll(templateId: string, ids: readonly string[]): Promise<PlanWarning[][]> {
    const all: PlanWarning[][] = [];
    for (const [i, id] of ids.entries()) {
      const r = await addExercise(h, templateId, id, 2, i);
      all.push(body<{ warnings: PlanWarning[] }>(r).warnings);
    }
    return all;
  }

  function rotationCodes(warnings: PlanWarning[]): PlanWarning[] {
    return warnings.filter((w) => w.code === 'beginner_rotation_over_quarter');
  }

  it('stays quiet while the next block is still half built, even when its lifts are new', async () => {
    const programId = await makeProgram(h);
    await addAll(await blockTemplate(programId, 0), PREVIOUS);
    const second = await blockTemplate(programId, 1);

    const writes = await addAll(second, ['cable-chest-fly', 'cable-row', 'cable-lateral-raise']);

    expect(writes.flatMap(rotationCodes)).toEqual([]);
  });

  it('warns once a built-out beginner block has 2 of its 4 exercises new', async () => {
    const programId = await makeProgram(h);
    await addAll(await blockTemplate(programId, 0), PREVIOUS);
    const second = await blockTemplate(programId, 1);
    await addAll(second, ['cable-row', 'cable-lat-pulldown', 'cable-chest-fly']);

    const r = await addExercise(h, second, 'cable-lateral-raise', 2, 3);

    const [warning] = rotationCodes(body<{ warnings: PlanWarning[] }>(r).warnings);
    expect(warning).toMatchObject({ observed: 50, ceiling: 25 });
    expect(warning?.message).toMatch(/tier is provisional/);
  });

  it('stays quiet when the next block keeps the same exercises', async () => {
    const programId = await makeProgram(h);
    await addAll(await blockTemplate(programId, 0), PREVIOUS);
    const second = await blockTemplate(programId, 1);

    const writes = await addAll(second, PREVIOUS);

    expect(writes.flatMap(rotationCodes)).toEqual([]);
  });
});
