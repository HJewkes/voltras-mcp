// Saves one answer (VW-1298). Each is one transaction under its own id, the way every audited write
// is made (`actions/execute.ts`): sent twice it counts once, and a refused one leaves nothing.

import { executeAudited, hashInput, type HandlerOutcome } from '../../../actions/execute.js';
import type { Reason } from '../../../coaching/types.js';
import { LOCAL_USER_ID } from '../../../store/types.js';
import { localDate } from '../../../analytics/training-days.js';
import { sayBasis, unsayBasis } from '../../../plan/load-basis-answer.js';
import type { AnswerResult, BasisAnswer, PlannerAnswer } from '../types.js';
import { answerBlock, makeOpenDraft } from './build.js';
import { coachState } from './coach.js';
import { answerDay } from './days.js';
import { answerNextBlock } from './next-block.js';
import { approveDraft, editDraft } from './open-draft.js';
import { openReads, type PlannerDeps, type Reads } from './reads.js';
import { MOVED_ON, reasonIn, Refusal, refuse } from './refusals.js';
import { answerReview } from './review.js';
import { readTodaysDay } from './today.js';
import { answerToday } from './today-edits.js';

export interface SavedAnswer {
  readonly result: AnswerResult;
  /** False for a refusal, and for an answer that was saved before. */
  readonly isNew: boolean;
}

/** `shown`: the next block as this screen last showed it, to refuse a yes to another one. */
export async function saveAnswer(
  deps: PlannerDeps,
  answer: PlannerAnswer,
  answerId: string,
  shown: string | null,
): Promise<SavedAnswer> {
  const run = async (store: PlannerDeps['store']): Promise<HandlerOutcome> => {
    try {
      await write({ ...deps, store }, answer, shown);
      return { ok: true, result: null };
    } catch (error) {
      const why = reasonIn(error);
      if (why === null) throw error;
      return { ok: false, code: why.code, result: why };
    }
  };
  try {
    const { body } = await executeAudited(
      {
        ...{ actionName: `planner.${answer.kind}`, actionId: answerId },
        ...{ actor: 'user', surface: 'phone', inputHash: hashInput(answer), run },
      },
      { store: deps.store, now: deps.now, tools: new Map() },
    );
    const isNew = body.ok && body.replayed !== true;
    if (body.ok) return { result: { outcome: 'done' }, isNew };
    return { result: refusedOr(body.result), isNew };
  } catch {
    return { result: { outcome: 'unknown' }, isNew: false };
  }
}

/** An id that was used for something else, or never finished, comes back with no reason. */
const refusedOr = (why: unknown): AnswerResult =>
  why === undefined ? { outcome: 'unknown' } : { outcome: 'refused', why: why as Reason };

async function write(
  deps: PlannerDeps,
  answer: PlannerAnswer,
  shown: string | null,
): Promise<void> {
  const reads = openReads(deps);
  const state = coachState(deps, deps.store);
  switch (answer.kind) {
    case 'swap_today':
    case 'load_today':
    case 'sets_today':
    case 'join_units':
    case 'short_today':
    case 'log_set':
    case 'undo_set':
    case 'finish_today':
      return answerToday({ reads, state, day: await readTodaysDay(reads) }, answer);
    case 'move_day':
    case 'skip_day':
    case 'restore_day':
      return answerDay(reads, state, answer);
    case 'say_basis':
    case 'unsay_basis':
      return answerBasis(reads, answer);
    case 'answer_block':
      return answerBlock(reads, state, answer.answers);
    case 'make_draft':
      return makeOpenDraft(reads, state);
    case 'edit_draft':
      return editDraft(reads, answer);
    case 'approve_draft':
      return approveDraft(reads, state);
    case 'answer_change':
    case 'settle_week':
      return answerReview(state, answer);
    case 'take_offer':
    case 'undo_offer':
    case 'approve_next_block':
    case 'edit_next_block':
      return answerNextBlock(reads, state, answer, shown);
    case 'weigh_in':
      return weighIn(reads, answer.lbs);
  }
}

async function answerBasis({ store, liftStore, exercises }: Reads, answer: BasisAnswer) {
  const units = { store: liftStore, exercises };
  const changed =
    answer.kind === 'say_basis'
      ? await sayBasis(store, units, answer)
      : await unsayBasis(store, answer);
  if (changed === 0) throw new Refusal(MOVED_ON);
}

const [LEAST_LBS, MOST_LBS] = [50, 1000];

/** The first reading of a day is the one that counts, so a second one corrects it. */
async function weighIn({ store, nowIso, today }: Reads, lbs: number): Promise<void> {
  if (!(lbs >= LEAST_LBS && lbs <= MOST_LBS)) {
    throw refuse('wrong_weight', `A bodyweight is ${LEAST_LBS} to ${MOST_LBS} lb.`);
  }
  const rows = (await store.listBodyMetrics(LOCAL_USER_ID)).filter(
    ({ measuredAt }) => localDate(measuredAt) === today,
  );
  if (rows.some(({ source }) => source === 'scale_export')) {
    throw refuse('scale_weighed', 'Your scale already gave a weight for today.');
  }
  const mine = rows.filter(({ source = 'manual' }) => source === 'manual');
  const first = mine.sort((a, b) => a.measuredAt.localeCompare(b.measuredAt))[0];
  const { id: _id, ...kept } = first ?? { measuredAt: nowIso };
  await store.putBodyMetric({ ...kept, userId: LOCAL_USER_ID, bodyweightLbs: lbs });
}
