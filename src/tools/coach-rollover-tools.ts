// `plan.block.roll_over` (VW-1300): how the last block went, and the next one drafted from it.
//
// It writes nothing to the plan. The rollover is stored unanswered as one `block_rollover` row, and
// `plan.block.answer_draft` answers it like any other draft: made again from the day's facts, then
// written whole or not at all. Two devices may each roll the same block over. Nothing here expects
// one next block only, so both drafts stand until the lifter answers one.

import type { McpServer, RegisteredTool } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { z } from 'zod';

import { COACH_RULES_VERSION } from '../coaching/numbers.js';
import { priorityMuscles } from '../coaching/pick-lifts.js';
import type { CoachPriority, RolloverOffer, RolloverResult } from '../coaching/types.js';
import { UserFacingError } from '../errors.js';
import { PlanBlockRollOverInput } from '../schemas/coach.js';
import type { ServerState } from '../state/server-state.js';
import { LOCAL_USER_ID } from '../store/types.js';
import { alreadyAnsweredError } from './advisory-answer.js';
import { asksOf, draftView } from './coach-draft-tools.js';
import { BLOCK_ROLLOVER_CODE } from './coach-draft-write.js';
import {
  resolveRollover,
  rollOverFromStore,
  type RolloverRequest,
} from './coach-rollover-input.js';
import { wrapHandler } from './helpers.js';

type RollOverAsked = z.infer<typeof PlanBlockRollOverInput>;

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

const PLAN_BLOCK_ROLL_OVER_DESCRIPTION =
  'Close a block that is over or in its last week: how its goals, lifts and training days went, and ' +
  'the next block drafted from it, as plan.block.draft does. Writes nothing to the plan. ASK first ' +
  'how muscles recovered, and whether a lift hurt, is disliked or should change; send only what the ' +
  'lifter said as `reports`. Read out each of `offers`: on a yes, call again with `lightBlock`, ' +
  '`daysWanted` or `changePriority`, beside all you sent before; say `priorityChange` before the yes. Only `missed` is a miss. Answer with plan.block.answer_draft.';

export function registerCoachRolloverTools(
  _server: McpServer,
  state: ServerState,
  placeholders: PlaceholderTools,
): void {
  const tool = placeholders.get('plan.block.roll_over');
  if (tool === undefined) throw new Error('tool placeholder not registered: plan.block.roll_over');
  const callback = wrapHandler(PlanBlockRollOverInput, async (input) =>
    rolloverView(await rollOver(state, input)),
  );
  tool.update({
    paramsSchema: PlanBlockRollOverInput.shape,
    callback,
    description: PLAN_BLOCK_ROLL_OVER_DESCRIPTION,
  } as never);
}

// --- the rollover ---

export interface Rollover {
  /** `null` when there was no draft to keep: `result.draft` says why. */
  readonly draftId: string | null;
  readonly request: RolloverRequest;
  readonly result: RolloverResult;
}

/** Rolls the block over and keeps the draft, unanswered. Nothing is remembered between calls. */
export async function rollOver(state: ServerState, asked: RollOverAsked): Promise<Rollover> {
  return makeRollover(state, await resolveRollover(state, asked));
}

async function makeRollover(state: ServerState, request: RolloverRequest): Promise<Rollover> {
  const { priorities, result } = await rollOverFromStore(state, request);
  const { changePriority } = request;
  if (changePriority !== undefined) assertMayChange(priorities, changePriority);
  if (!result.draft.ok) return { draftId: null, request, result };
  const { goals, lifts, attendance, offers, priorityChange } = result;
  const saved = await state.store.putAdvisoryDecision({
    userId: LOCAL_USER_ID,
    code: BLOCK_ROLLOVER_CODE,
    issuedAt: new Date().toISOString(),
    inputs: {
      request,
      draft: result.draft.draft,
      priorities,
      ended: { goals, lifts, attendance, offers, priorityChange },
    },
    thresholds: {},
    algorithmVersion: COACH_RULES_VERSION,
    verdict: 'drafted',
  });
  return { draftId: saved.id, request, result };
}

function assertMayChange(
  priorities: readonly CoachPriority[],
  { ref, to }: NonNullable<RolloverRequest['changePriority']>,
): void {
  const first = priorities.filter(({ level }) => level === 'specialize');
  if (!first.some((one) => one.ref === ref)) {
    throw new ToolError('NOT_FIRST', `"${ref}" is not a priority you put first.`);
  }
  if (first.some((one) => one.ref === to)) {
    throw new ToolError('ALREADY_FIRST', `"${to}" is already first. Pick something else.`);
  }
  if (
    priorityMuscles([{ kind: 'muscle', ref: to, level: 'specialize', blocksHeld: 0 }]).length === 0
  ) {
    throw new ToolError('UNKNOWN_MUSCLE', `"${to}" is not a muscle that can be put first.`);
  }
}

// --- taking an offer ---

/** One of the offers a rollover came with, named by what it would change. */
export type TakenOffer =
  | { readonly kind: 'light_block' }
  | { readonly kind: 'days'; readonly to: number }
  | { readonly kind: 'change_priority'; readonly ref: string; readonly to: string };

/**
 * The same rollover made again with one of its offers taken, beside what was chosen before. It is a
 * new draft to show, never an approval, and the one before it stays as it was. Refused for an offer
 * that draft did not make, or a draft that has been answered.
 */
export async function takeRolloverOffer(
  state: ServerState,
  { draftId, offer }: { readonly draftId: string; readonly offer: TakenOffer },
): Promise<Rollover> {
  const rows = await state.store.listAdvisoryDecisions(LOCAL_USER_ID, {
    code: BLOCK_ROLLOVER_CODE,
  });
  const row = rows.find(({ id }) => id === draftId);
  if (row === undefined)
    throw new ToolError('NOT_FOUND', `No rollover with id "${draftId}" exists.`);
  if (row.userResponse !== undefined) throw alreadyAnsweredError('This draft', row.userResponse);
  const { request, ended } = row.inputs as unknown as {
    readonly request: RolloverRequest;
    readonly ended: Pick<RolloverResult, 'offers'>;
  };
  if (!ended.offers.some((made) => isSameOffer(made, offer))) {
    throw new ToolError(
      'OFFER_NOT_MADE',
      'This is not one of the offers now. Look at the new draft.',
    );
  }
  return makeRollover(state, { ...request, ...choiceOf(offer) });
}

function isSameOffer(made: RolloverOffer, taken: TakenOffer): boolean {
  if (made.kind === 'days') return taken.kind === 'days' && made.to === taken.to;
  if (made.kind === 'light_block') return taken.kind === 'light_block';
  return taken.kind === 'change_priority' && made.ref === taken.ref;
}

function choiceOf(offer: TakenOffer): Partial<RolloverRequest> {
  switch (offer.kind) {
    case 'light_block':
      return { lightBlock: true };
    case 'days':
      return { daysWanted: offer.to };
    case 'change_priority':
      return { changePriority: { ref: offer.ref, to: offer.to } };
  }
}

// --- what the coach reads back ---

function rolloverView({ draftId, request, result }: Rollover): object {
  const { draft, priorityChange } = result;
  const ended = endedView(request.fromBlockId, result);
  if (!draft.ok) {
    const { why, needs } = draft;
    return { ...ended, drafted: false, code: why.code, why: why.text, asks: asksOf(needs) };
  }
  const change =
    priorityChange === null
      ? {}
      : {
          priorityChange: {
            from: priorityChange.from,
            to: priorityChange.to,
            why: priorityChange.reason.text,
          },
        };
  return { ...ended, drafted: true, draftId, ...change, ...draftView(request, draft.draft) };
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
