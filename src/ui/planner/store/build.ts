// Build a block, read from the store and written to it (VW-1298). The block is the coaching rules'
// (`coach-draft-tools.ts`): this says what the lifter answered, and keeps which draft is open.

import { readTrainingDaysMatching } from '../../../analytics/training-days.js';
import { attachmentNeedsOf } from '../../../coaching/attachments.js';
import { rankLifts } from '../../../coaching/pick-lifts.js';
import type { Attachment, DraftResult, Gear, Unknown } from '../../../coaching/types.js';
import { ATTACHMENTS } from '../../../coaching/types.js';
import { TITAN_MUSCLE_GROUPS } from '../../../exercises/muscle-map.js';
import type { ServerState } from '../../../state/server-state.js';
import { LOCAL_USER_ID, type StoredTrainingProfile } from '../../../store/types.js';
import { draftFromStore, makeDraft, type DraftRequest } from '../../../tools/coach-draft-tools.js';
import { placedBlocks } from '../../../tools/plan-schedule-tools.js';
import { setTrainingBackground } from '../../../tools/profile-tools.js';
import { getTierSignal } from '../../../tools/tier-signal.js';
import { addDays, mondayOf, weekdayIndex } from '../dates.js';
import type { BlockAnswers, BuildView, PlannerRead } from '../types.js';
import { coachState } from './coach.js';
import { draftView } from './draft-view.js';
import { closeDraft, openDraft } from './open-draft.js';
import { keep, readKept } from '../../../plan/kept.js';
import { readDatedBlocks } from './plan.js';
import type { Reads } from './reads.js';
import { areasOf, MOST_FIRST, withFirst } from './first-areas.js';
import { NO_DRAFT, Refusal, refuse } from './refusals.js';

/** Gear, movements to avoid and attachments are in the profile, where the coach reads them too. */
type KeptAnswers = Pick<BlockAnswers, 'goal' | 'days' | 'first' | 'startsOn' | 'weeks'>;

interface Asked {
  readonly answers: BlockAnswers;
  readonly starts: readonly string[];
  readonly made: DraftResult;
}

export async function readBuild(reads: Reads): Promise<PlannerRead<BuildView>> {
  const { answers, starts, made } = await readAsked(reads, coachState(reads, reads.store));
  const view: BuildView = {
    answers,
    starts,
    attachments: await attachmentsToAsk(reads, answers),
    usualDays: await usualDays(reads),
    // It cannot be changed until it is made, so it offers no swaps.
    preview: made.ok
      ? await draftView({ reads, draft: made.draft }, answers)
      : { needs: needsOf(made) },
  };
  return { kind: 'found', view };
}

/** A refusal that asks nothing still has to say why there is no block. */
const needsOf = ({ needs, why }: Extract<DraftResult, { ok: false }>): readonly Unknown[] =>
  needs.length > 0 ? needs : [{ field: why.code, text: why.text }];

// --- the answers ---

/** What the lifter answered, and until then what the rules choose. */
async function readAsked(reads: Reads, state: ServerState): Promise<Asked> {
  const { store, today } = reads;
  const kept = (await readKept<KeptAnswers>(store, 'app_build_answers')).at(-1);
  const profile = await store.getTrainingProfile(LOCAL_USER_ID);
  const starts = await freeMondays(state, today);
  const startsOn = kept !== undefined && kept.startsOn >= today ? kept.startsOn : starts[0]!;
  const goal = kept?.goal ?? (await lastGoal(reads));
  const priorities = await store.listPriorities(LOCAL_USER_ID);
  const first = kept?.first ?? areasOf(priorities).slice(0, MOST_FIRST);
  const size = kept === undefined ? {} : sizeOf({ ...kept, startsOn });
  const request: DraftRequest = { goal, startsOn, ...size };
  const inside = withFirst(state, priorities, first, reads.nowIso);
  const made = await draftFromStore(inside, request);
  const { days, weeks } = kept ?? (await sizeByRule(inside, request, made, profile));
  const { gear = null, avoid = null, attachments = {} } = profile ?? {};
  return {
    answers: { goal, days, first, gear, avoid, attachments, startsOn, weeks },
    starts,
    made,
  };
}

const sizeOf = ({ days, startsOn, weeks }: Pick<BlockAnswers, 'days' | 'startsOn' | 'weeks'>) => ({
  daysWanted: days,
  endsBy: addDays(startsOn, weeks * 7 - 1),
});

const ANY_GEAR: Gear = { units: 1, bar: false, freeWeights: [] };
const [USUAL_DAYS, USUAL_WEEKS] = [3, 5];

/** How many days and weeks the rules choose. Gear has no say in either, so it need not be known. */
async function sizeByRule(
  state: ServerState,
  request: DraftRequest,
  made: DraftResult,
  profile: StoredTrainingProfile | undefined,
): Promise<Pick<BlockAnswers, 'days' | 'weeks'>> {
  const gear = { ...ANY_GEAR, freeWeights: [] };
  const sized = made.ok ? made : await draftFromStore(state, { ...request, gear, avoid: [] });
  if (sized.ok) return { days: sized.draft.weeks[0]!.days.length, weeks: sized.draft.weeks.length };
  return { days: profile?.daysReliable ?? USUAL_DAYS, weeks: USUAL_WEEKS };
}

const STARTS_SHOWN = 3;

async function freeMondays(state: ServerState, today: string): Promise<string[]> {
  const placed = await placedBlocks(state);
  const isFree = (on: string): boolean =>
    placed.every(({ startsOn, endsOn }) => on < startsOn || on > endsOn);
  const free: string[] = [];
  const next = weekdayIndex(today) === 0 ? today : addDays(mondayOf(today), 7);
  for (let on = next; free.length < STARTS_SHOWN; on = addDays(on, 7))
    if (isFree(on)) free.push(on);
  return free;
}

async function lastGoal(reads: Reads): Promise<BlockAnswers['goal']> {
  const last = (await readDatedBlocks(reads))
    .map(({ block }) => block.focus)
    .filter((focus) => focus === 'strength' || focus === 'hypertrophy')
    .at(-1);
  return last ?? 'hypertrophy';
}

const USUAL_OVER_WEEKS = 4;

/** Days a week over the last four whole weeks. Null when the first workout is newer than that. */
async function usualDays({ store, today, nowIso }: Reads): Promise<number | null> {
  const days = await readTrainingDaysMatching(store, { to: nowIso });
  const to = mondayOf(today);
  const from = addDays(to, -7 * USUAL_OVER_WEEKS);
  if (days[0] === undefined || days[0] >= addDays(from, 7)) return null;
  const count = days.filter((on) => from <= on && on < to).length;
  return Math.round(count / USUAL_OVER_WEEKS);
}

/** Whatever was answered about them so far, so that an answer can be taken back. */
async function attachmentsToAsk(
  { store, today, nowIso }: Reads,
  { gear, avoid }: BlockAnswers,
): Promise<Attachment[]> {
  if (gear === null) return [];
  const { tier } = await getTierSignal({ store }, LOCAL_USER_ID, nowIso);
  const input = { ...{ today, tier, gear, avoid }, priorities: [], attachments: {}, lifts: [] };
  const needed = new Set(
    TITAN_MUSCLE_GROUPS.flatMap((muscle) =>
      rankLifts(input, muscle).flatMap((lift) => attachmentNeedsOf(lift).flat()),
    ),
  );
  return ATTACHMENTS.filter((one) => needed.has(one));
}

// --- answers ---

const MOST_DAYS = 7;
const MOST_WEEKS = 52;

export async function answerBlock(
  reads: Reads,
  state: ServerState,
  answers: BlockAnswers,
): Promise<void> {
  const { goal, days, first, startsOn, weeks } = answers;
  if (weekdayIndex(startsOn) !== 0) throw refuse('not_a_monday', 'A block starts on a Monday.');
  const isCount = (n: number, most: number): boolean => Number.isInteger(n) && n >= 1 && n <= most;
  if (!isCount(days, MOST_DAYS) || !isCount(weeks, MOST_WEEKS) || first.length > MOST_FIRST) {
    throw refuse('wrong_block', 'The rules make no block from that.');
  }
  await saveWhatTheyHave(reads, state, answers);
  const kept: KeptAnswers = { goal, days, first, startsOn, weeks };
  await keep(reads.store, 'app_build_answers', kept, reads.nowIso);
  await closeDraft(reads);
}

/** Only what changed, and never a question that was not answered. */
async function saveWhatTheyHave(
  { store }: Reads,
  state: ServerState,
  { gear, avoid, attachments }: BlockAnswers,
): Promise<void> {
  const saved = await store.getTrainingProfile(LOCAL_USER_ID);
  const isNew = (given: unknown, before: unknown): boolean =>
    given !== null && JSON.stringify(given) !== JSON.stringify(before);
  const said = Object.fromEntries(
    Object.entries(attachments).filter(
      ([one, answer]) => answer !== undefined && answer !== saved?.attachments?.[one as Attachment],
    ),
  );
  const changed = {
    ...(isNew(gear, saved?.gear)
      ? { gear: { ...gear!, freeWeights: [...gear!.freeWeights] } }
      : {}),
    ...(isNew(avoid, saved?.avoid) ? { avoid: [...avoid!] } : {}),
    ...(Object.keys(said).length > 0 ? { attachments: said } : {}),
  };
  if (Object.keys(changed).length > 0) await setTrainingBackground(state, changed);
}

export async function makeOpenDraft(reads: Reads, state: ServerState): Promise<void> {
  const { answers } = await readAsked(reads, state);
  const live = await reads.store.listPriorities(LOCAL_USER_ID);
  const { goal, startsOn, first } = answers;
  const { draftId, result } = await makeDraft(withFirst(state, live, first, reads.nowIso), {
    ...{ goal, startsOn },
    ...sizeOf(answers),
  });
  if (!result.ok || draftId === null) {
    throw new Refusal(result.ok ? NO_DRAFT : result.why);
  }
  await openDraft(reads, { draftId, first });
}
