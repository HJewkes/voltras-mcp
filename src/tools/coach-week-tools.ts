// `plan.week.review` and `plan.week.answer_change` (VW-1300): next week's changes, offered by rule
// and answered one at a time.
//
// Nothing is changed until the lifter accepts a change, and no answer means the plan stands. An
// answer makes the review again inside its own transaction and is refused, with nothing written,
// unless the same offer on the same plan rows comes out. Then the edit and the answer are written
// together, or neither is.
//
// It edits the plan only. Nothing here sets a weight on a unit.

import type { McpServer, RegisteredTool } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { z } from 'zod';

import { todayLocal } from '../analytics/training-days.js';
import { COACH_RULES_VERSION } from '../coaching/numbers.js';
import type { Gear, LifterReport, Reason, WeekChange } from '../coaching/types.js';
import { reasonOf } from '../coaching/week-context.js';
import { UserFacingError } from '../errors.js';
import { resolveCurrentBlock } from '../plan/current-block.js';
import { WEEK_CHANGE_CODE } from '../plan/dropped-days.js';
import { PlanWeekAnswerChangeInput, PlanWeekReviewInput } from '../schemas/coach.js';
import type { ServerState } from '../state/server-state.js';
import { withStore } from '../state/with-store.js';
import { LOCAL_USER_ID } from '../store/types.js';
import { factsIn, WEEK_REVIEW_CODE, type WeekSaid } from './coach-week-input.js';
import {
  NO_BLOCK_RUNNING,
  readWeekReview,
  weekOfChange,
  type ReviewRead,
  type WeekReview,
} from './coach-week-review.js';
import { writeChange } from './coach-week-write.js';
import { wrapHandler } from './helpers.js';

type ReviewRequest = z.infer<typeof PlanWeekReviewInput>;
type ChangeAnswer = z.infer<typeof PlanWeekAnswerChangeInput>;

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

const PLAN_WEEK_REVIEW_DESCRIPTION =
  'Review the finished training week and offer changes for the next, each with its reason. Call it ' +
  'when a week is done or a planned day was missed. Changes nothing in the plan. ASK first how ' +
  'muscles recovered and whether a lift hurt, and send only what the lifter said as `reports`; ' +
  '`gear` and `avoid` are kept from the draft unless they say otherwise. Read each change out with ' +
  '`ifDeclined`. No answer means the plan stands. `review: null` says `why`.';

const PLAN_WEEK_ANSWER_CHANGE_DESCRIPTION =
  "Record the lifter's answer to ONE change from plan.week.review. Call it ONLY with an answer they " +
  'gave after hearing it. Send back its `key` and `basedOn`. `accepted` edits the plan, and sets no ' +
  'weight on a unit; `declined` is not offered again on the same evidence. `outcome: refused` ' +
  'wrote nothing: `why` says so, and `review` holds the offers as they are now. Ask again.';

export function registerCoachWeekTools(
  _server: McpServer,
  state: ServerState,
  placeholders: PlaceholderTools,
): void {
  install(
    placeholders,
    'plan.week.review',
    PlanWeekReviewInput,
    PLAN_WEEK_REVIEW_DESCRIPTION,
    (input) => reviewWeek(state, input),
  );
  install(
    placeholders,
    'plan.week.answer_change',
    PlanWeekAnswerChangeInput,
    PLAN_WEEK_ANSWER_CHANGE_DESCRIPTION,
    (input) => answerChange(state, input),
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

// --- the review ---

export type WeekReviewResult =
  | { readonly review: WeekReview }
  | { readonly review: null; readonly why: Reason };

export async function reviewWeek(
  state: ServerState,
  request: ReviewRequest,
): Promise<WeekReviewResult> {
  if (Object.keys(request).length > 0) await keepSaid(state, request);
  const found = await readWeekReview(state);
  return found === null ? { review: null, why: NO_BLOCK_RUNNING } : { review: found.review };
}

/** Kept with the block, since an answer makes the review again and has to know the same things. */
async function keepSaid(state: ServerState, request: ReviewRequest): Promise<void> {
  const today = todayLocal();
  const { block, state: blockState } = await resolveCurrentBlock(state.store, today);
  if (block === null || blockState !== 'current') return;
  const reports = (request.reports ?? []).map((report) => ({ ...report, on: report.on ?? today }));
  reports.forEach((report) => assertReport(state, report, today));
  // The schema lets a bar through only with two units.
  const gear = request.gear as Gear | undefined;
  const said: WeekSaid = { ...factsIn({ ...request, gear }), reports };
  await state.store.putAdvisoryDecision({
    userId: LOCAL_USER_ID,
    code: WEEK_REVIEW_CODE,
    issuedAt: new Date().toISOString(),
    inputs: { blockId: block.id, said },
    thresholds: {},
    algorithmVersion: COACH_RULES_VERSION,
    verdict: 'asked',
  });
}

/** Pain reported on a lift nobody knows would be stored and never read. */
function assertReport({ exercises }: ServerState, report: LifterReport, today: string): void {
  if (report.on > today) {
    throw new ToolError('REPORT_IN_FUTURE', `A report cannot be dated ${report.on}.`);
  }
  if (report.kind !== 'recovery' && exercises.getById(report.exerciseId) === undefined) {
    throw new ToolError('UNKNOWN_EXERCISE', `No exercise with id "${report.exerciseId}" exists.`);
  }
}

// --- the answer ---

export type ChangeAnswerResult =
  | { readonly outcome: 'done'; readonly review: WeekReview | null }
  | { readonly outcome: 'refused'; readonly why: Reason; readonly review: WeekReview | null };

export async function answerChange(
  state: ServerState,
  { key, basedOn, answer }: ChangeAnswer,
): Promise<ChangeAnswerResult> {
  return state.store.transaction(async (tx): Promise<ChangeAnswerResult> => {
    const inside = withStore(state, tx);
    const found = await readWeekReview(inside);
    if (found === null) return { outcome: 'refused', why: NO_BLOCK_RUNNING, review: null };
    const offer = found.review.changes.find(({ change }) => change.key === key);
    const why = refusalOf(found, { key, basedOn, answer }, offer?.change);
    if (why !== null) return { outcome: 'refused', why, review: found.review };
    await record(inside, found, offer!.change, answer);
    return { outcome: 'done', review: (await readWeekReview(inside))?.review ?? null };
  });
}

const SAID = { accepted: 'yes', declined: 'no' } as const;

function refusalOf(
  { read }: ReviewRead,
  { key, basedOn, answer }: ChangeAnswer,
  offered: WeekChange | undefined,
): Reason | null {
  const standing = read.input.answered.find((one) => one.key === key);
  if (standing !== undefined) {
    const text = `You already said ${SAID[standing.response]} to this one.`;
    return reasonOf('change_already_answered', text);
  }
  if (offered === undefined) {
    return reasonOf('change_no_longer_offered', 'This change no longer applies.');
  }
  if (offered.basedOn !== basedOn) {
    const text = 'Your plan or your results have changed since. Here is the new offer.';
    return reasonOf('change_out_of_date', text);
  }
  const needsAvoid = answer === 'accepted' && offered.kind === 'swap' && read.input.avoid === null;
  const ask = 'First say whether there is any movement to avoid, even if it is none.';
  return needsAvoid ? reasonOf('avoid_not_asked', ask) : null;
}

async function record(
  state: ServerState,
  { read }: ReviewRead,
  change: WeekChange,
  userResponse: ChangeAnswer['answer'],
): Promise<void> {
  const { block, input } = read;
  const week = weekOfChange(read, change);
  if (userResponse === 'accepted' && week !== undefined) {
    await writeChange(state, week, change, input.tier);
  }
  const at = new Date().toISOString();
  await state.store.putAdvisoryDecision({
    userId: LOCAL_USER_ID,
    code: WEEK_CHANGE_CODE,
    issuedAt: at,
    inputs: { blockId: block.id, week: input.finished, change },
    thresholds: {},
    algorithmVersion: COACH_RULES_VERSION,
    verdict: change.kind,
    userResponse,
    respondedAt: at,
  });
}
