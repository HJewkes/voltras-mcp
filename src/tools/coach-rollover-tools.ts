// `plan.block.roll_over` (VW-1300): how the last block went, and the next one drafted from it.
//
// It writes nothing to the plan. The rollover is stored unanswered as one `block_rollover` row, and
// `plan.block.answer_draft` answers it like any other draft: made again from the day's facts, then
// written whole or not at all. Two devices may each roll the same block over. Nothing here expects
// one next block only, so both drafts stand until the lifter answers one.

import type { McpServer, RegisteredTool } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { z } from 'zod';

import { COACH_RULES_VERSION } from '../coaching/numbers.js';
import type { RolloverResult } from '../coaching/types.js';
import { PlanBlockRollOverInput } from '../schemas/coach.js';
import type { ServerState } from '../state/server-state.js';
import { LOCAL_USER_ID } from '../store/types.js';
import { asksOf, draftView } from './coach-draft-tools.js';
import { BLOCK_ROLLOVER_CODE } from './coach-draft-write.js';
import { resolveRollover, rollOverFromStore } from './coach-rollover-input.js';
import { wrapHandler } from './helpers.js';

type RollOverAsked = z.infer<typeof PlanBlockRollOverInput>;

interface PlaceholderTools {
  get(name: string): RegisteredTool | undefined;
}

const PLAN_BLOCK_ROLL_OVER_DESCRIPTION =
  'Close a block that is over or in its last week: how its goals, lifts and training days went, and ' +
  'the next block drafted from it, as plan.block.draft does. Writes nothing to the plan. ASK first ' +
  'how muscles recovered, and whether a lift hurt, is disliked or should change; send only what the ' +
  'lifter said as `reports`. Read out each of `offers`: on a yes, call again with `lightBlock` or ' +
  '`daysWanted`. Only `missed` is a miss. Answer with plan.block.answer_draft.';

export function registerCoachRolloverTools(
  _server: McpServer,
  state: ServerState,
  placeholders: PlaceholderTools,
): void {
  const tool = placeholders.get('plan.block.roll_over');
  if (tool === undefined) throw new Error('tool placeholder not registered: plan.block.roll_over');
  const callback = wrapHandler(PlanBlockRollOverInput, (input) => rollOver(state, input));
  tool.update({
    paramsSchema: PlanBlockRollOverInput.shape,
    callback,
    description: PLAN_BLOCK_ROLL_OVER_DESCRIPTION,
  } as never);
}

async function rollOver(state: ServerState, asked: RollOverAsked): Promise<object> {
  const request = await resolveRollover(state, asked);
  const result = await rollOverFromStore(state, request);
  const ended = endedView(request.fromBlockId, result);
  if (!result.draft.ok) {
    const { why, needs } = result.draft;
    return { ...ended, drafted: false, code: why.code, why: why.text, asks: asksOf(needs) };
  }
  const { draft } = result.draft;
  const { goals, lifts, attendance, offers } = result;
  const saved = await state.store.putAdvisoryDecision({
    userId: LOCAL_USER_ID,
    code: BLOCK_ROLLOVER_CODE,
    issuedAt: new Date().toISOString(),
    inputs: { request, draft, ended: { goals, lifts, attendance, offers } },
    thresholds: {},
    algorithmVersion: COACH_RULES_VERSION,
    verdict: 'drafted',
  });
  return { ...ended, drafted: true, draftId: saved.id, ...draftView(request, draft) };
}

function endedView(blockId: string, { goals, lifts, attendance, offers }: RolloverResult): object {
  return {
    ended: {
      blockId,
      attendance,
      goals: goals.map(({ reason, ...goal }) => ({ ...goal, why: reason.text })),
      lifts: lifts.map(({ exerciseId, keep, reason }) => ({ exerciseId, keep, why: reason.text })),
    },
    offers: offers.map(({ reason, ...offer }) => ({ ...offer, why: reason.text })),
  };
}
