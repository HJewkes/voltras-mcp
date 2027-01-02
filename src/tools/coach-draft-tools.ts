// `plan.block.draft` and `plan.block.answer_draft` (VW-1300): a whole block drafted by rule, and the
// lifter's answer to it. The answer tool also takes a block drafted by `plan.block.roll_over`.
//
// A draft is a proposal. It is stored as one `block_draft` row with the plan and its reasons, and
// nothing of it is in the plan until the lifter accepts it. Accepting:
// - is refused while nobody has said which movements to avoid;
// - drafts again from today's facts and is refused when the block comes out different, so a draft
//   made before a break, a new setup or another block is never written as it stood;
// - writes the program, block, dates, weeks, days and lifts in one transaction, or none of them.
//
// It edits the plan only. Nothing here sets a weight on a unit.

import type { McpServer, RegisteredTool } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { z } from 'zod';

import { todayLocal } from '../analytics/training-days.js';
import { unconfirmedText } from '../coaching/attachments.js';
import { draftBlock } from '../coaching/draft-block.js';
import type {
  BlockDraft,
  BlockDraftInput,
  DraftDay,
  DraftLift,
  DraftResult,
  Gear,
  LiftChoice,
} from '../coaching/types.js';
import { UserFacingError } from '../errors.js';
import { addDays, mondayOf } from '../plan/block-calendar.js';
import { PlanBlockAnswerDraftInput, PlanBlockDraftInput } from '../schemas/coach.js';
import type { ServerState } from '../state/server-state.js';
import { withStore } from '../state/with-store.js';
import {
  LOCAL_USER_ID,
  type StoredAdvisoryDecision,
  type StoredTrainingBlock,
} from '../store/types.js';
import { alreadyAnsweredError, answerIfOpen } from './advisory-answer.js';
import { programFor, writeBlock } from './coach-draft-write.js';
import { BLOCK_DRAFT_CODE, BLOCK_ROLLOVER_CODE, readCoachInput } from './coach-input.js';
import { rollOverFromStore, type RolloverRequest } from './coach-rollover-input.js';
import { storeDeclaration } from './goal-tools.js';
import { wrapHandler } from './helpers.js';
import { placedBlocks } from './plan-schedule-tools.js';

export type DraftRequest = z.infer<typeof PlanBlockDraftInput>;
type DraftAnswer = z.infer<typeof PlanBlockAnswerDraftInput>;

class ToolError extends UserFacingError {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = 'ToolError';
  }
}

interface PlaceholderTools {
  get(name: string): RegisteredTool | undefined;
}

const PLAN_BLOCK_DRAFT_DESCRIPTION =
  'Draft a whole block by rule: days, lifts, sets, reps and loads, each with its reason. Writes ' +
  'nothing to the plan. `gear` and `avoid` default to the answers saved with ' +
  '`profile.set_training_background`; pass them only to differ for this draft. ASK for what was ' +
  'never answered and save it there. `confirm` on a lift names an attachment nobody has answered for. `startsOn` is a Monday. `drafted: false` says why, with ' +
  'questions in `asks`. A load is in `lbs` with its scale: `bar_total` is both units together. ' +
  '`find_it` has no number: the lifter works up to it. `estimateLbs` in later weeks is a guess to ' +
  'show, never a load to set.';

const PLAN_BLOCK_ANSWER_DRAFT_DESCRIPTION =
  "Record the lifter's answer to a draft. Call it ONLY with an answer they gave after seeing it. " +
  '`accepted` writes the whole block to the plan, or nothing; it sets no weight on a unit. Refused ' +
  'while `avoid` is unanswered, and when the facts behind the draft have changed: draft again. ' +
  'It joins the program in force unless `programId` names another.';

export function registerCoachDraftTools(
  _server: McpServer,
  state: ServerState,
  placeholders: PlaceholderTools,
): void {
  install(
    placeholders,
    'plan.block.draft',
    PlanBlockDraftInput,
    PLAN_BLOCK_DRAFT_DESCRIPTION,
    (i) => draftForLifter(state, i),
  );
  install(
    placeholders,
    'plan.block.answer_draft',
    PlanBlockAnswerDraftInput,
    PLAN_BLOCK_ANSWER_DRAFT_DESCRIPTION,
    (i) => answerDraft(state, i),
  );
}

function install<T>(
  placeholders: PlaceholderTools,
  name: string,
  schema: z.ZodType<T> & { shape: z.ZodRawShape },
  description: string,
  fn: (input: T) => Promise<unknown>,
): void {
  const tool = placeholders.get(name);
  if (tool === undefined) throw new Error(`tool placeholder not registered: ${name}`);
  const callback = wrapHandler(schema, fn);
  tool.update({ paramsSchema: schema.shape, callback, description } as never);
}

// --- the draft ---

export async function draftFromStore(
  state: ServerState,
  request: DraftRequest,
): Promise<DraftResult> {
  const { goal, startsOn, endsBy, daysWanted, gear, avoid, sessionMinutes, weekdays } = request;
  const today = todayLocal();
  if (startsOn < mondayOf(today)) {
    throw new ToolError('START_IN_PAST', `${startsOn} is before this week. Pick a later Monday.`);
  }
  const facts = await readCoachInput(state, {
    today,
    nowIso: new Date().toISOString(),
    before: startsOn,
    // The schema lets a bar through only with two units.
    gear: (gear as Gear | undefined) ?? null,
    avoid: avoid ?? null,
    ...(sessionMinutes === undefined ? {} : { sessionMinutes }),
    ...(weekdays === undefined ? {} : { weekdays }),
  });
  const input: BlockDraftInput = {
    ...facts,
    goal,
    startsOn,
    placed: await placedBlocks(state),
    ...(endsBy === undefined ? {} : { endsBy }),
    ...(daysWanted === undefined ? {} : { daysWanted }),
  };
  return draftBlock(input);
}

async function draftForLifter(state: ServerState, request: DraftRequest): Promise<object> {
  const { draftId, result } = await makeDraft(state, request);
  if (!result.ok) {
    const { why, needs } = result;
    return { drafted: false, code: why.code, why: why.text, asks: asksOf(needs) };
  }
  return { drafted: true, draftId, ...draftView(request, result.draft) };
}

/** Drafts a block and keeps it, unanswered. `draftId` is `null` when there was nothing to keep. */
export async function makeDraft(
  state: ServerState,
  request: DraftRequest,
): Promise<{ readonly draftId: string | null; readonly result: DraftResult }> {
  const result = await draftFromStore(state, request);
  if (!result.ok) return { draftId: null, result };
  const { draft } = result;
  const saved = await state.store.putAdvisoryDecision({
    userId: LOCAL_USER_ID,
    code: BLOCK_DRAFT_CODE,
    issuedAt: new Date().toISOString(),
    inputs: { request, draft },
    thresholds: {},
    algorithmVersion: draft.rulesVersion,
    verdict: 'drafted',
  });
  return { draftId: saved.id, result };
}

// --- what the coach reads back ---

export const asksOf = (unknowns: BlockDraft['unknowns']): string[] =>
  unknowns.flatMap(({ ask }) => (ask === undefined ? [] : [ask]));

const endsOnOf = (startsOn: string, { weeks }: BlockDraft): string =>
  addDays(startsOn, weeks.length * 7 - 1);

const isAvoidUnanswered = ({ unknowns }: BlockDraft): boolean =>
  unknowns.some(({ field }) => field === 'avoid');

/** Week 1 with its reasons, then only what differs in the later weeks. */
export function draftView(
  { startsOn }: Pick<DraftRequest | RolloverRequest, 'startsOn'>,
  draft: BlockDraft,
): object {
  const { weeks, reasons, unknowns, gaps, warnings } = draft;
  const [first, ...later] = weeks;
  const block = Object.entries(reasons).filter(([path]) => path.startsWith('block/'));
  return {
    startsOn,
    endsOn: endsOnOf(startsOn, draft),
    canBeAccepted: !isAvoidUnanswered(draft),
    why: Object.fromEntries(block.map(([path, { text }]) => [path.slice('block/'.length), text])),
    week1: first!.days.map((day) => firstWeekDay(day, reasons)),
    laterWeeks: later.map(({ index, easy, days }) => ({
      week: index,
      easy,
      days: days.map(({ weekday, lifts }) => ({ weekday, lifts: lifts.map(laterLift) })),
    })),
    gaps: gaps.map(({ text }) => text),
    unknowns: unknowns.map(({ text }) => text),
    asks: asksOf(unknowns),
    warnings: warnings.map(({ message }) => message),
  };
}

function firstWeekDay({ weekday, name, minutes, lifts }: DraftDay, reasons: BlockDraft['reasons']) {
  const why = (id: string, choice: LiftChoice): string =>
    reasons[`lift/${weekday}/${id}/${choice}`].text;
  return {
    weekday,
    name,
    minutes,
    lifts: lifts.map(({ unconfirmed, ...lift }) => ({
      ...lift,
      ...(unconfirmed === undefined ? {} : { confirm: unconfirmedText(unconfirmed) }),
      why: {
        pick: why(lift.exerciseId, 'pick'),
        sets: why(lift.exerciseId, 'sets'),
        load: why(lift.exerciseId, 'load'),
      },
    })),
  };
}

const laterLift = ({ exerciseId, sets, repsLow, repsHigh, rir, load }: DraftLift): object => ({
  exerciseId,
  sets,
  repsLow,
  repsHigh,
  rir,
  ...(load.kind === 'projected' ? { estimateLbs: load.lbs, scale: load.scale } : {}),
});

// --- the answer ---

type StoredDraft = {
  readonly request: DraftRequest | RolloverRequest;
  readonly draft: BlockDraft;
  /** A rollover's only: the stored priorities it was drafted from. */
  readonly priorities?: unknown;
};

/** The same request drafted from today's facts, by the rule that drafted it first. */
async function draftAgain(
  state: ServerState,
  { code, inputs }: StoredAdvisoryDecision,
): Promise<{ readonly result: DraftResult; readonly priorities?: unknown }> {
  if (code !== BLOCK_ROLLOVER_CODE) {
    return { result: await draftFromStore(state, inputs.request as DraftRequest) };
  }
  const { result, priorities } = await rollOverFromStore(state, inputs.request as RolloverRequest);
  return { result: result.draft, priorities };
}

/** `block` is the one that was written. A no writes none. */
export async function answerDraft(
  state: ServerState,
  input: DraftAnswer,
): Promise<{ readonly block?: StoredTrainingBlock }> {
  return state.store.transaction(async (tx) => {
    const inside = withStore(state, tx);
    const row = await requireOpenDraft(inside, input.draftId);
    if (input.answer === 'declined') {
      await record(inside, row, 'declined');
      return { answer: 'declined', draftId: row.id };
    }
    const { request, draft } = row.inputs as unknown as StoredDraft;
    await assertStillTrue(inside, row);
    const program = await programFor(inside, input.programId);
    const { lightBlock: light, changePriority } = request as Partial<RolloverRequest>;
    const block = await writeBlock(inside, program, { ...request, draft, light }, input.name);
    if (changePriority !== undefined) await storePriority(inside, changePriority, block.id);
    await record(inside, row, 'accepted', block.id);
    const endsOn = endsOnOf(request.startsOn, draft);
    return {
      answer: 'accepted',
      draftId: row.id,
      program,
      block,
      startsOn: request.startsOn,
      endsOn,
    };
  });
}

/** The old one is kept up rather than retired, so its goals and its history stay. */
async function storePriority(
  state: ServerState,
  { ref, to }: NonNullable<RolloverRequest['changePriority']>,
  blockId: string,
): Promise<void> {
  const live = await state.store.listPriorities(LOCAL_USER_ID);
  const old = live.find((one) => one.ref === ref && one.level === 'specialize');
  if (old === undefined) throw outOfDate();
  const items = [
    { kind: old.kind, ref, level: 'maintain' as const },
    { kind: 'muscle' as const, ref: to, level: 'specialize' as const },
  ];
  await storeDeclaration(state, { items, blockId }, new Date().toISOString());
}

const outOfDate = (): ToolError =>
  new ToolError(
    'DRAFT_OUT_OF_DATE',
    'Something this draft rests on has changed since it was made. Draft again and show the new one.',
  );

async function requireOpenDraft(
  { store }: ServerState,
  draftId: string,
): Promise<StoredAdvisoryDecision> {
  const drafts = await store.listAdvisoryDecisions(LOCAL_USER_ID, { code: BLOCK_DRAFT_CODE });
  const rollovers = await store.listAdvisoryDecisions(LOCAL_USER_ID, { code: BLOCK_ROLLOVER_CODE });
  const row = [...drafts, ...rollovers].find(({ id }) => id === draftId);
  if (row === undefined) {
    throw new ToolError('NOT_FOUND', `No block draft with id "${draftId}" exists.`);
  }
  if (row.userResponse !== undefined) throw alreadyAnsweredError('This draft', row.userResponse);
  return row;
}

async function record(
  { store }: ServerState,
  row: StoredAdvisoryDecision,
  userResponse: 'accepted' | 'declined',
  blockId?: string,
): Promise<void> {
  const answered = await answerIfOpen(store, row, {
    userResponse,
    respondedAt: new Date().toISOString(),
    ...(blockId === undefined ? {} : { inputs: { ...row.inputs, blockId } }),
  });
  if (answered.kind === 'already_answered') {
    throw alreadyAnsweredError('This draft', answered.standing);
  }
}

/** The plan itself. Saying yes to an attachment clears its question and changes nothing else. */
const planOf = ({ weeks }: BlockDraft): string =>
  JSON.stringify(weeks, (key, value: unknown) => (key === 'unconfirmed' ? undefined : value));

/** Refuses a draft with an open question, or one today's facts would draft differently. */
async function assertStillTrue(state: ServerState, row: StoredAdvisoryDecision): Promise<void> {
  const { request, draft, priorities } = row.inputs as unknown as StoredDraft;
  const { result: again, priorities: now } = await draftAgain(state, row);
  if (!again.ok) throw new ToolError('DRAFT_OUT_OF_DATE', `${again.why.text} Draft again.`);
  if (isAvoidUnanswered(again.draft)) {
    throw new ToolError(
      'AVOID_NOT_ASKED',
      "Ask which movements to avoid, then draft again. 'None' is an answer too.",
    );
  }
  if (planOf(again.draft) !== planOf(draft)) throw outOfDate();
  const changesPriority = (request as Partial<RolloverRequest>).changePriority !== undefined;
  if (changesPriority && JSON.stringify(now) !== JSON.stringify(priorities)) throw outOfDate();
}
