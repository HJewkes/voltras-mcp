// The lifter's answers about a week, for the tools and the app alike (VW-1300).
//
// Each answer is one store transaction. It reads the week again inside it and is refused, with
// nothing written, unless what the lifter saw is still what the rules offer. Nothing here knows
// about tools, and nothing here sets a weight on a unit.

import type { z } from 'zod';

import { todayLocal } from '../analytics/training-days.js';
import { COACH_RULES_VERSION } from '../coaching/numbers.js';
import type { Gear, LifterReport, PlannedWeek, Reason, WeekChange } from '../coaching/types.js';
import { reasonOf } from '../coaching/week-context.js';
import { isWorkoutDone, resolveCurrentBlock } from '../plan/current-block.js';
import { droppedDayIds, WEEK_CHANGE_CODE } from '../plan/dropped-days.js';
import type { PlanWeekReviewInput } from '../schemas/coach.js';
import type { ServerState } from '../state/server-state.js';
import { withStore } from '../state/with-store.js';
import {
  LOCAL_USER_ID,
  type StoredAdvisoryDecision,
  type StoredWorkoutTemplate,
} from '../store/types.js';
import { UserFacingError } from '../user-facing-error.js';
import { factsIn, WEEK_REVIEW_CODE, weekdayOf, type WeekSaid } from './coach-week-input.js';
import {
  NO_BLOCK_RUNNING,
  readWeekReview,
  weekOfChange,
  type ReviewRead,
  type WeekReview,
  type YesNo,
} from './coach-week-review.js';
import { putDayOn, writeChange } from './coach-week-write.js';

class ToolError extends UserFacingError {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = 'ToolError';
  }
}

type ReviewRequest = z.infer<typeof PlanWeekReviewInput>;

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

// --- what an answer does ---

/** `review` is the week as it stands after the answer, or as it is now when refused. */
export type WeekAnswerResult =
  | { readonly outcome: 'done'; readonly review: WeekReview | null }
  | { readonly outcome: 'refused'; readonly why: Reason; readonly review: WeekReview | null };

/** One offer as the lifter saw it. */
export interface ShownOffer {
  readonly key: string;
  readonly basedOn: string;
}

/** What one answer does inside its transaction: a reason to refuse, or `null` once it is written. */
type Act = (inside: ServerState, found: ReviewRead) => Promise<Reason | null>;

async function answerReview(state: ServerState, act: Act): Promise<WeekAnswerResult> {
  return state.store.transaction(async (tx): Promise<WeekAnswerResult> => {
    const inside = withStore(state, tx);
    const found = await readWeekReview(inside);
    if (found === null) return { outcome: 'refused', why: NO_BLOCK_RUNNING, review: null };
    const why = await act(inside, found);
    if (why !== null) return { outcome: 'refused', why, review: found.review };
    return { outcome: 'done', review: (await readWeekReview(inside))?.review ?? null };
  });
}

// --- one change ---

export async function answerChange(
  state: ServerState,
  { answer, ...shown }: ShownOffer & { readonly answer: YesNo },
): Promise<WeekAnswerResult> {
  return answerReview(state, async (inside, found) => {
    const why = refusalOf(found, shown, answer);
    if (why !== null) return why;
    await record(inside, found, [offeredAs(found, shown.key)!], answer);
    return null;
  });
}

const SAID = { accepted: 'yes', declined: 'no' } as const;

const offeredAs = ({ review }: ReviewRead, key: string): WeekChange | undefined =>
  review.changes.find(({ change }) => change.key === key)?.change;

const OUT_OF_DATE = reasonOf(
  'change_out_of_date',
  'Your plan or your results have changed since. Here is the new offer.',
);

function refusalOf(found: ReviewRead, { key, basedOn }: ShownOffer, answer: YesNo): Reason | null {
  const { input } = found.read;
  const standing = input.answered.find((one) => one.key === key);
  if (standing !== undefined) {
    const text = `You already said ${SAID[standing.response]} to this one.`;
    return reasonOf('change_already_answered', text);
  }
  const offered = offeredAs(found, key);
  if (offered === undefined) {
    return reasonOf('change_no_longer_offered', 'This change no longer applies.');
  }
  if (offered.basedOn !== basedOn) return OUT_OF_DATE;
  const needsAvoid = answer === 'accepted' && offered.kind === 'swap' && input.avoid === null;
  const ask = 'First say whether there is any movement to avoid, even if it is none.';
  return needsAvoid ? reasonOf('avoid_not_asked', ask) : null;
}

// --- every change still open ---

/**
 * Says yes to every change still open, which must be exactly the ones the lifter was shown: an
 * offer that came up since is refused along with an edited one.
 */
export async function settleWeek(
  state: ServerState,
  { week, offers }: { readonly week: number; readonly offers: readonly ShownOffer[] },
): Promise<WeekAnswerResult> {
  return answerReview(state, async (inside, found) => {
    const { review } = found;
    if (review.week !== week) return OUT_OF_DATE;
    for (const shown of offers) {
      const why = refusalOf(found, shown, 'accepted');
      if (why !== null) return why;
    }
    const open = review.changes.filter(({ answer }) => answer === null);
    const seen = new Set(offers.map(({ key }) => key));
    if (open.some(({ change }) => !seen.has(change.key))) return OUT_OF_DATE;
    await record(
      inside,
      found,
      open.map(({ change }) => change),
      'accepted',
    );
    return null;
  });
}

/** A swap comes before an easier stretch, so that the lift swapped in gets lighter too. */
const ORDER: readonly WeekChange['kind'][] = [
  'move_day',
  'drop_day',
  'swap',
  'load',
  'reps',
  'sets',
  'easy',
];

// --- writing ---

/** Each change is applied to the week as the ones before it left it. */
async function record(
  state: ServerState,
  { read, review }: ReviewRead,
  changes: readonly WeekChange[],
  answer: YesNo,
): Promise<void> {
  const { input } = read;
  const eased = review.changes.find(
    (one) => one.answer === 'accepted' && one.change.kind === 'easy',
  );
  const alreadyEasy = eased?.change.kind === 'easy' ? eased.change : null;
  let plan: readonly PlannedWeek[] = input.plan;
  for (const change of [...changes].sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind))) {
    const label = 'dayId' in change ? await labelOf(state, change.dayId) : undefined;
    const week = weekOfChange(plan, input.finished, change);
    if (answer === 'accepted' && week !== undefined) {
      const after = await writeChange(state, week, change, { tier: input.tier, alreadyEasy });
      plan = plan.map((one) => (one.index === after.index ? after : one));
    }
    await putAnswer(state, { blockId: read.block.id, week: input.finished, change }, answer, label);
  }
}

const labelOf = async ({ store }: ServerState, dayId: string): Promise<string | undefined> =>
  (await store.getWorkoutTemplate(dayId))?.dayLabel;

async function putAnswer(
  { store }: ServerState,
  answered: { readonly blockId: string; readonly week: number; readonly change: WeekChange },
  userResponse: YesNo,
  dayLabelBefore: string | undefined,
): Promise<void> {
  const at = new Date().toISOString();
  await store.putAdvisoryDecision({
    userId: LOCAL_USER_ID,
    code: WEEK_CHANGE_CODE,
    issuedAt: at,
    inputs: { ...answered, ...(dayLabelBefore === undefined ? {} : { dayLabelBefore }) },
    thresholds: {},
    algorithmVersion: COACH_RULES_VERSION,
    verdict: answered.change.kind,
    userResponse,
    respondedAt: at,
  });
}

// --- undoing a move or a skip ---

/**
 * Puts a day back where the plan first had it, however often it moved, and back in the plan if it
 * was skipped. The answers stay on record, marked as undone, so the day can be offered again.
 */
export async function restoreDay(
  state: ServerState,
  { dayId }: { readonly dayId: string },
): Promise<WeekAnswerResult> {
  return answerReview(state, async (inside) => {
    const { store } = inside;
    const day = await store.getWorkoutTemplate(dayId);
    const undone = (await answersOnDay(inside, dayId)).filter(
      ({ inputs }) => inputs.restoredAt === undefined,
    );
    if (day === undefined || undone.length === 0) {
      return reasonOf('nothing_to_restore', 'This workout was not moved or skipped.');
    }
    if (await isWorkoutDone(store, dayId)) {
      return reasonOf('already_done', 'That workout is done.');
    }
    const first = undone.filter(({ verdict }) => verdict === 'move_day').at(-1);
    const label = first?.inputs.dayLabelBefore;
    if (typeof label === 'string') {
      if (await isTaken(inside, day, label)) {
        return reasonOf('day_taken', 'Another workout is on that day now.');
      }
      await putDayOn(inside, dayId, label);
    }
    const restoredAt = new Date().toISOString();
    for (const row of undone) {
      await store.putAdvisoryDecision({ ...row, inputs: { ...row.inputs, restoredAt } });
    }
    return null;
  });
}

/** Newest first. */
async function answersOnDay(
  { store }: ServerState,
  dayId: string,
): Promise<StoredAdvisoryDecision[]> {
  const accepted = await store.listAdvisoryDecisions(LOCAL_USER_ID, {
    code: WEEK_CHANGE_CODE,
    userResponse: 'accepted',
  });
  return accepted.filter(({ verdict, inputs }) => {
    const change = inputs.change as WeekChange;
    return (verdict === 'move_day' || verdict === 'drop_day') && 'dayId' in change
      ? change.dayId === dayId
      : false;
  });
}

async function isTaken(
  { store }: ServerState,
  day: StoredWorkoutTemplate,
  label: string,
): Promise<boolean> {
  const dropped = await droppedDayIds(store);
  const wanted = weekdayOf(label);
  return (await store.getWorkoutTemplatesForWeek(day.weekId)).some(
    ({ id, dayLabel }) =>
      id !== day.id && !dropped.has(id) && wanted !== null && weekdayOf(dayLabel) === wanted,
  );
}
