// What a rollover is told about the block that ended, read from the store, and the rule's answer to
// it (VW-1300).
//
// The lifter's own facts come from `readCoachInput`, the block from `readBlock` and the goals from
// the goal read model, so this judges nothing itself. Gear and movements to avoid are kept from the
// block unless the lifter says otherwise.

import type { z } from 'zod';

import { todayLocal } from '../analytics/training-days.js';
import { rollOverBlock } from '../coaching/roll-over.js';
import type {
  BlockGoal,
  GoalResult,
  GoalVerdict,
  LifterReport,
  RolloverInput,
  RolloverResult,
} from '../coaching/types.js';
import { fetchGoalProgressViews } from '../dashboard/goal-progress-api.js';
import type { GoalProgressView } from '../dashboard/read-models/index.js';
import { UserFacingError } from '../errors.js';
import { addDays, mondayOf } from '../plan/block-calendar.js';
import { resolveCurrentBlock } from '../plan/current-block.js';
import { WEEK_CHANGE_CODE } from '../plan/dropped-days.js';
import type { PlanBlockRollOverInput } from '../schemas/coach.js';
import type { ServerState } from '../state/server-state.js';
import { LOCAL_USER_ID, type StoredGoalTarget, type StoredPriority } from '../store/types.js';
import { readCoachInput } from './coach-input.js';
import { answeredKey, factsIn, readBlock, type WeekFacts } from './coach-week-input.js';
import { calendarOf, placedBlocks } from './plan-schedule-tools.js';

type Asked = z.infer<typeof PlanBlockRollOverInput>;

/** An asked rollover with every choice filled in, so the same one can be made again. */
export interface RolloverRequest extends WeekFacts {
  readonly fromBlockId: string;
  readonly goal: BlockGoal;
  readonly startsOn: string;
  readonly reports: readonly LifterReport[];
  readonly lightBlock?: boolean;
  readonly daysWanted?: number;
  readonly changePriority?: { readonly ref: string; readonly to: string };
}

class ToolError extends UserFacingError {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = 'ToolError';
  }
}

// --- the request ---

export async function resolveRollover(state: ServerState, asked: Asked): Promise<RolloverRequest> {
  const today = todayLocal();
  const { block, lastMonday, endsOn } = await endedBlock(state, asked.blockId, today);
  if (today < lastMonday) {
    throw new ToolError('BLOCK_NOT_OVER', `${block.name} runs until ${endsOn}. Finish it first.`);
  }
  const { said } = await readBlock(state, block.id, today);
  const { lightBlock, daysWanted, changePriority } = asked;
  return {
    ...factsIn(said),
    ...factsIn(asked as WeekFacts),
    fromBlockId: block.id,
    goal: asked.goal ?? (block.focus === 'strength' ? 'strength' : 'hypertrophy'),
    startsOn: asked.startsOn ?? firstMondayAfter(endsOn, today),
    reports: (asked.reports ?? []).map((report) => ({ ...report, on: report.on ?? today })),
    ...(lightBlock === undefined ? {} : { lightBlock }),
    ...(daysWanted === undefined ? {} : { daysWanted }),
    ...(changePriority === undefined ? {} : { changePriority }),
  };
}

/** The block named, else the one that ended last or is in its last week. */
async function endedBlock(state: ServerState, blockId: string | undefined, today: string) {
  const { store } = state;
  const block =
    blockId === undefined
      ? (await resolveCurrentBlock(store, today)).block
      : await store.getTrainingBlock(blockId);
  const { weeks, startsOn, endsOn } =
    block === undefined || block === null
      ? { weeks: [], startsOn: null, endsOn: null }
      : await calendarOf(state, block.id, today);
  const lastMonday = weeks.at(-1)?.startsOn;
  if (!block || startsOn === null || endsOn === null || lastMonday === undefined) {
    throw new ToolError('NOT_FOUND', 'There is no dated block to roll over. Draft one instead.');
  }
  return { block, lastMonday, endsOn };
}

/** The next day to start on: blocks start on a Monday, and not on one that has passed. */
function firstMondayAfter(endsOn: string, today: string): string {
  const after = endsOn >= today ? addDays(endsOn, 1) : today;
  return mondayOf(after) === after ? after : addDays(mondayOf(after), 7);
}

// --- the rollover ---

export interface RolloverRead {
  /** As stored now, before any change the lifter chose. */
  readonly priorities: RolloverInput['priorities'];
  readonly result: RolloverResult;
}

export async function rollOverFromStore(
  state: ServerState,
  request: RolloverRequest,
): Promise<RolloverRead> {
  const input = await readRollover(state, request);
  return { priorities: input.priorities, result: rollOverBlock(input) };
}

async function readRollover(state: ServerState, request: RolloverRequest): Promise<RolloverInput> {
  const { fromBlockId: blockId, goal, startsOn, lightBlock, daysWanted, changePriority } = request;
  const today = todayLocal();
  if (startsOn < mondayOf(today)) {
    throw new ToolError('START_IN_PAST', `${startsOn} is before this week. Pick a later Monday.`);
  }
  const now = new Date();
  const { plan, done, said } = await readBlock(state, blockId, today);
  const facts = await readCoachInput(state, {
    gear: null,
    avoid: null,
    ...factsIn(request),
    today,
    nowIso: now.toISOString(),
    before: startsOn,
  });
  const answers = await state.store.listAdvisoryDecisions(LOCAL_USER_ID, {
    code: WEEK_CHANGE_CODE,
  });
  return {
    ...facts,
    blockId,
    goal,
    plan,
    done,
    reports: [...said.reports, ...request.reports],
    goals: await readGoals(state, blockId, now),
    answered: answers.flatMap(answeredKey),
    nextStartsOn: startsOn,
    placed: await placedBlocks(state),
    chosen: {
      ...(lightBlock === undefined ? {} : { lightBlock }),
      ...(daysWanted === undefined ? {} : { days: daysWanted }),
      ...(changePriority === undefined ? {} : { priority: changePriority }),
    },
  };
}

// --- the goals ---

/** Each goal set for this block as the goal page judges it. A priority with none has no measure. */
async function readGoals(
  { store }: ServerState,
  blockId: string,
  now: Date,
): Promise<GoalResult[]> {
  const results: GoalResult[] = [];
  for (const priority of await store.listPriorities(LOCAL_USER_ID)) {
    const open = await openGoals(store, priority, blockId, now);
    const found = [...(await closedGoals(store, priority, blockId)), ...open];
    results.push(...(found.length > 0 ? found : [notMeasured(priority)]));
  }
  return results;
}

async function openGoals(
  store: ServerState['store'],
  priority: StoredPriority,
  blockId: string,
  now: Date,
): Promise<GoalResult[]> {
  const targets = (await store.listGoalTargets({ priorityId: priority.id })).filter(
    (target) => target.acceptedBy !== undefined && (target.blockId ?? blockId) === blockId,
  );
  if (targets.length === 0) return [];
  const views = await fetchGoalProgressViews(store, priority, now, { withFatigue: false });
  return targets.map((target): GoalResult => {
    const view = views.find((one) => one.target.id === target.id);
    // With no view there was nothing to work the goal out from.
    return view === undefined
      ? { ref: goalRef(target, priority), verdict: 'too_little_data', start: target.startValue }
      : goalResult(view);
  });
}

const notMeasured = ({ ref }: StoredPriority): GoalResult => ({ ref, verdict: 'not_measurable' });

const goalRef = ({ exerciseId }: StoredGoalTarget, priority: StoredPriority): string =>
  exerciseId ?? priority.ref;

/** Goals the lifter closed themselves. Their own word stands. An abandoned one has no result. */
async function closedGoals(
  store: ServerState['store'],
  priority: StoredPriority,
  blockId: string,
): Promise<GoalResult[]> {
  const all = await store.listGoalTargets({ priorityId: priority.id }, { includeRetired: true });
  return all.flatMap((target): GoalResult[] => {
    const { outcome, retiredAt, startValue: start } = target;
    const isResult = outcome === 'met' || outcome === 'missed';
    if (retiredAt === undefined || target.blockId !== blockId || !isResult) return [];
    return [{ ref: goalRef(target, priority), verdict: outcome, start }];
  });
}

function goalResult(view: GoalProgressView): GoalResult {
  const { target, priority, mesoMilestone, actuals } = view;
  const end = actuals.filter(({ matched, weekIndex }) => matched && weekIndex !== undefined).at(-1);
  return {
    ref: goalRef(target, priority),
    verdict: verdictOf(view),
    start: target.startValue,
    ...(end === undefined || mesoMilestone.latest === undefined ? {} : { end: end.value }),
  };
}

/** The read model calls a block with no reading at all missed. Nothing measured is not a miss. */
function verdictOf({ status, mesoMilestone }: GoalProgressView): GoalVerdict {
  const { state, latest } = mesoMilestone;
  if (state === 'hit') return 'met';
  const isJudged = state === 'missed' && latest !== undefined && status !== 'calibrating';
  return isJudged ? 'missed' : 'too_little_data';
}
