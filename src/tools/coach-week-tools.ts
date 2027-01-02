// `plan.week.review` and `plan.week.answer_change` (VW-1300): next week's changes, offered by rule
// and answered one at a time.
//
// Nothing is changed until the lifter accepts a change, and no answer means the plan stands. What
// the tools do is in `coach-week-answer.ts`, which the app calls without them.

import type { McpServer, RegisteredTool } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { z } from 'zod';

import { PlanWeekAnswerChangeInput, PlanWeekReviewInput } from '../schemas/coach.js';
import type { ServerState } from '../state/server-state.js';
import { answerChange, reviewWeek } from './coach-week-answer.js';
import { wrapHandler } from './helpers.js';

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
