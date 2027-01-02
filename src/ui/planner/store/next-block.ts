// The end of a block and the next one, read from the store (VW-1298). What became of the goals and
// lifts, what is offered and the next block are the rollover's (`coach-rollover-tools.ts`).
//
// An offer that was taken is in the request of the rollover it made, where the coach sees it too.

import type { z } from 'zod';

import type { BlockDraft, Reason, RolloverOffer, RolloverResult } from '../../../coaching/types.js';
import { plain } from '../../../coaching/week-context.js';
import type { PlanBlockRollOverInput } from '../../../schemas/coach.js';
import type { ServerState } from '../../../state/server-state.js';
import { LOCAL_USER_ID, type StoredAdvisoryDecision } from '../../../store/types.js';
import { answerDraft } from '../../../tools/coach-draft-tools.js';
import { BLOCK_ROLLOVER_CODE } from '../../../tools/coach-input.js';
import {
  resolveRollover,
  rollOverFromStore,
  type RolloverRequest,
} from '../../../tools/coach-rollover-input.js';
import { rollOver, takeRolloverOffer, type Rollover } from '../../../tools/coach-rollover-tools.js';
import type {
  BlockEndView,
  MuscleArea,
  NextBlockOffer,
  NextBlockView,
  PlannerAnswer,
  PlannerRead,
  TakenOffer,
} from '../types.js';
import { coachState } from './coach.js';
import { draftName, draftView } from './draft-view.js';
import { blockSummary } from './dress.js';
import { readGoals } from './goals.js';
import { keep, readKept } from '../../../plan/kept.js';
import { AREAS, areasOf } from './first-areas.js';
import { openDraft } from './open-draft.js';
import { readDatedBlocks, readEasy, type DatedBlock, type StoredWeek } from './plan.js';
import { readWeeks, resultOf } from './program.js';
import { liftOf, type Reads } from './reads.js';
import {
  ALREADY_ANSWERED,
  ALREADY_FIRST,
  NO_REVIEW,
  NOT_OFFERED,
  OUT_OF_DATE,
  Refusal,
} from './refusals.js';

type Headline = NextBlockView['headlines'][number];

// --- the block that ended ---

interface Ended {
  readonly blocks: readonly DatedBlock[];
  readonly dated: DatedBlock;
  readonly weeks: readonly StoredWeek[];
}

/** The last block begun, once nothing in it is left to train. */
export async function endedBlock(reads: Reads): Promise<Ended | null> {
  const blocks = await readDatedBlocks(reads);
  const dated = blocks.filter(({ calendar }) => calendar.startsOn <= reads.today).at(-1);
  if (dated === undefined) return null;
  const last = dated.calendar.weeks.at(-1);
  if (last === undefined || last.startsOn > reads.today) return null;
  const weeks = await readWeeks(reads, dated);
  const isOpen = weeks
    .at(-1)!
    .days.some(({ status }) => status === 'planned' || status === 'today');
  return dated.calendar.state === 'current' && isOpen ? null : { blocks, dated, weeks };
}

export async function readBlockEnd(reads: Reads): Promise<PlannerRead<BlockEndView>> {
  const ended = await endedBlock(reads);
  if (ended === null) return { kind: 'none' };
  const { blocks, dated, weeks } = ended;
  const goals = await readGoals(reads, [dated], await readEasy(reads, blocks), dated.block.id);
  const view = {
    block: blockSummary(dated),
    goals,
    ...(await resultOf(reads, blocks, dated, weeks)),
  };
  return { kind: 'found', view };
}

// --- the next block ---

type Made = Pick<RolloverResult, 'offers' | 'priorityChange'> & {
  readonly lifts: RolloverResult['lifts'];
};
interface StoredRollover {
  readonly request: RolloverRequest;
  readonly draft: BlockDraft;
  readonly ended: Made;
}

interface Proposal extends StoredRollover {
  /** The row it was made from. Null: nothing was asked yet, so none was kept. */
  readonly row: StoredAdvisoryDecision | null;
  readonly isApproved: boolean;
  readonly taken: readonly { readonly offer: TakenOffer; readonly made: RolloverOffer }[];
}

const inputsOf = ({ inputs }: StoredAdvisoryDecision): StoredRollover =>
  inputs as unknown as StoredRollover;

/** Null: no block is over, or the rules can make none from it. */
async function readProposal(reads: Reads, state: ServerState): Promise<Proposal | null> {
  const ended = await endedBlock(reads);
  if (ended === null) return null;
  const blockId = ended.dated.block.id;
  const rows = await rolloversOf(reads, blockId);
  const offers = rows.flatMap((row) => inputsOf(row).ended.offers);
  const approved = rows.find(({ userResponse }) => userResponse === 'accepted');
  if (approved !== undefined) {
    const made = inputsOf(approved);
    return { ...made, row: approved, isApproved: true, taken: takenIn(made.request, offers) };
  }
  const row = await lastOpen(reads, rows);
  const asked = row === null ? { blockId } : askedAgain(inputsOf(row).request, reads.today);
  const request = await resolveRollover(state, asked);
  const { result } = await rollOverFromStore(state, request);
  if (!result.draft.ok) return null;
  const { draft } = result.draft;
  return {
    ...{ request, draft, row, ended: result, isApproved: false },
    taken: takenIn(request, offers),
  };
}

/** Newest first. */
async function rolloversOf({ store }: Reads, blockId: string): Promise<StoredAdvisoryDecision[]> {
  const rows = await store.listAdvisoryDecisions(LOCAL_USER_ID, { code: BLOCK_ROLLOVER_CODE });
  return rows.filter((row) => inputsOf(row).request.fromBlockId === blockId);
}

/** The one this app made last, unless the coach made a newer one. */
async function lastOpen(
  { store }: Reads,
  rows: readonly StoredAdvisoryDecision[],
): Promise<StoredAdvisoryDecision | null> {
  const open = rows.filter(({ userResponse }) => userResponse === undefined);
  const mine = (await readKept<{ draftId: string }>(store, 'app_next_block')).at(-1);
  const kept = open.find(({ id }) => id === mine?.draftId);
  const [newest] = open;
  return kept !== undefined && newest!.issuedAt <= kept.issuedAt ? kept : (newest ?? null);
}

/** A start that has passed is chosen again. */
function askedAgain(
  { fromBlockId: blockId, startsOn, ...said }: RolloverRequest,
  today: string,
): z.infer<typeof PlanBlockRollOverInput> {
  const start = startsOn >= today ? { startsOn } : {};
  return { ...said, ...start, blockId } as z.infer<typeof PlanBlockRollOverInput>;
}

function takenIn(
  { lightBlock, daysWanted, changePriority }: RolloverRequest,
  offers: readonly RolloverOffer[],
): Proposal['taken'] {
  const taken: TakenOffer[] = [
    ...(lightBlock === true ? [{ kind: 'light_block' } as const] : []),
    ...(daysWanted === undefined ? [] : [{ kind: 'days', to: daysWanted } as const]),
    ...(changePriority === undefined
      ? []
      : [
          {
            kind: 'change_priority',
            ref: changePriority.ref,
            to: changePriority.to as MuscleArea,
          } as const,
        ]),
  ];
  // What the coach chose with no offer behind it was nobody's offer to take back.
  return taken.flatMap((offer) => {
    const made = offers.find((one) => isSame(one, offer));
    return made === undefined ? [] : [{ offer, made }];
  });
}

function isSame(made: RolloverOffer, taken: TakenOffer): boolean {
  if (made.kind === 'days') return taken.kind === 'days' && made.to === taken.to;
  if (made.kind === 'light_block') return taken.kind === 'light_block';
  return taken.kind === 'change_priority' && made.ref === taken.ref;
}

export async function readNextBlock(reads: Reads): Promise<PlannerRead<NextBlockView>> {
  const proposal = await readProposal(reads, coachState(reads, reads.store));
  if (proposal === null) return { kind: 'none' };
  const { request, draft, isApproved } = proposal;
  const view: NextBlockView = {
    headlines: headlinesOf(reads, proposal),
    offers: isApproved ? [] : await offersOf(reads, proposal),
    draft: await draftView({ reads, draft }, request),
    isApproved,
  };
  return { kind: 'found', view };
}

/** A screen needs the name of what is first now, and what could be instead. One change at a time. */
async function offersOf(reads: Reads, { ended, taken }: Proposal): Promise<NextBlockOffer[]> {
  const isChanged = taken.some(({ offer }) => offer.kind === 'change_priority');
  const choices = await choicesOf(reads);
  return ended.offers.flatMap((offer): NextBlockOffer[] => {
    if (offer.kind !== 'change_priority') return [offer];
    return isChanged ? [] : [{ ...offer, name: nameOf(reads, offer.ref), choices }];
  });
}

async function choicesOf({ store }: Reads): Promise<MuscleArea[]> {
  const first = areasOf(await store.listPriorities(LOCAL_USER_ID));
  return AREAS.filter((area) => !first.includes(area));
}

const nameOf = ({ exercises }: Reads, ref: string): string =>
  exercises.getById(ref)?.name ?? plain(ref);

/** What tells one proposed block from another, for a yes to be about the one that was shown. */
export const markOf = ({ draft, headlines }: NextBlockView): string =>
  JSON.stringify([draft.startsOn, draft.weeks, headlines]);

// --- what changes ---

const MOST_HEADLINES = 4;

/** What the lifter chose, then the lifts that change, then the shape of the block. */
function headlinesOf(reads: Reads, { taken, ended, draft }: Proposal): Headline[] {
  const chosen = taken.map(({ offer, made }): Headline => {
    const reason = offer.kind === 'change_priority' ? ended.priorityChange?.reason : undefined;
    return { title: takenTitle(reads, offer, made), reason: reason ?? made.reason, taken: offer };
  });
  const changed = ended.lifts
    .filter(({ keep: isKept }) => !isKept)
    .map(({ exerciseId, reason }) => ruled(`${liftOf(reads, exerciseId).name} changes`, reason));
  const { reasons, weeks } = draft;
  const shape = [
    ruled(counted(weeks.length, 'week'), reasons['block/length']),
    ruled(`${counted(weeks[0]!.days.length, 'day')} a week`, reasons['block/days']),
  ];
  return [
    ...chosen,
    ...[...changed, ...shape].slice(0, Math.max(0, MOST_HEADLINES - chosen.length)),
  ];
}

const ruled = (title: string, reason: Reason): Headline => ({ title, reason, taken: null });
const counted = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;

function takenTitle(reads: Reads, offer: TakenOffer, made: RolloverOffer): string {
  if (offer.kind === 'light_block') {
    return made.kind === 'light_block' ? `Train light for ${counted(made.weeks, 'week')}` : '';
  }
  if (offer.kind === 'days') {
    const from = made.kind === 'days' ? `, not ${made.from}` : '';
    return `Train ${counted(offer.to, 'day')} a week${from}`;
  }
  return `${capital(plain(offer.to))} first, not ${nameOf(reads, offer.ref)}`;
}
const capital = (text: string): string => text[0]!.toUpperCase() + text.slice(1);

// --- answers ---

type NextAnswer = Extract<
  PlannerAnswer,
  { kind: 'take_offer' | 'undo_offer' | 'approve_next_block' | 'edit_next_block' }
>;

export async function answerNextBlock(
  reads: Reads,
  state: ServerState,
  answer: NextAnswer,
  shown: string | null,
): Promise<void> {
  const proposal = await readProposal(reads, state);
  if (proposal === null) throw new Refusal(NO_REVIEW);
  if (proposal.isApproved) throw new Refusal(ALREADY_ANSWERED);
  const asked = askedAgain(proposal.request, reads.today);
  if (answer.kind === 'take_offer') return takeOffer(reads, state, proposal, answer.offer);
  if (answer.kind === 'undo_offer') {
    const isTaken = proposal.taken.some(({ offer }) => isSameChoice(offer, answer.offer));
    if (!isTaken) throw new Refusal(NOT_OFFERED);
    return keepRollover(reads, await rollOver(state, without(asked, answer.offer)));
  }
  const now = await readNextBlock(reads);
  if (shown !== null && now.kind === 'found' && markOf(now.view) !== shown) {
    throw new Refusal(OUT_OF_DATE);
  }
  const made = await rollOver(state, asked);
  await keepRollover(reads, made);
  if (answer.kind === 'edit_next_block') return openDraft(reads, { draftId: made.draftId! });
  const name = draftName(made.request);
  await answerDraft(state, { draftId: made.draftId!, answer: 'accepted', name });
}

/** The coach tool takes an offer on a rollover that is stored, so the one shown is stored first. */
async function takeOffer(
  reads: Reads,
  state: ServerState,
  proposal: Proposal,
  offer: TakenOffer,
): Promise<void> {
  const offers = await offersOf(reads, proposal);
  const made = offers.find((one) => isSame(one, offer));
  if (made === undefined) throw new Refusal(NOT_OFFERED);
  const isChoice =
    made.kind !== 'change_priority' ||
    (offer.kind === 'change_priority' && made.choices.includes(offer.to));
  if (!isChoice) throw new Refusal(ALREADY_FIRST);
  const { draftId } = await rollOver(state, askedAgain(proposal.request, reads.today));
  if (draftId === null) throw new Refusal(OUT_OF_DATE);
  await keepRollover(reads, await takeRolloverOffer(state, { draftId, offer }));
}

/** A screen may send the offer back with more on it than what was taken. */
const isSameChoice = (taken: TakenOffer, sent: TakenOffer): boolean =>
  Object.entries(taken).every(([key, value]) => sent[key as keyof TakenOffer] === value);

const CHOICE = {
  light_block: 'lightBlock',
  days: 'daysWanted',
  change_priority: 'changePriority',
} as const satisfies Record<TakenOffer['kind'], keyof RolloverRequest>;

function without<T extends object>(asked: T, { kind }: TakenOffer): T {
  return Object.fromEntries(Object.entries(asked).filter(([key]) => key !== CHOICE[kind])) as T;
}

async function keepRollover(
  { store, nowIso }: Reads,
  { draftId, result }: Rollover,
): Promise<void> {
  if (draftId === null) throw new Refusal(result.draft.ok ? OUT_OF_DATE : result.draft.why);
  await keep(store, 'app_next_block', { draftId }, nowIso);
}
