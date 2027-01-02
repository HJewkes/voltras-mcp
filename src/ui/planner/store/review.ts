// The weekly review, read from the store (VW-1298). The offers, their answers and whether the week
// is settled are the coaching tools' (`coach-week-review.ts`).

import type { WeekChange } from '../../../coaching/types.js';
import type { ServerState } from '../../../state/server-state.js';
import { answerChange, settleWeek } from '../../../tools/coach-week-answer.js';
import { readWeekReview, type WeekReview } from '../../../tools/coach-week-review.js';
import { addDays } from '../dates.js';
import type {
  DoneSet,
  LiftCompared,
  LiftDay,
  OfferedChange,
  PlannerAnswer,
  PlannerRead,
  WeekReviewView,
} from '../types.js';
import { coachState } from './coach.js';
import { bestSingle, readLiftDays, topSet, type IsEasy } from './lift-days.js';
import { readDatedBlocks, readEasy, type StoredDay, type StoredWeek } from './plan.js';
import { attendanceOf, readWeeks } from './program.js';
import { liftOf, type Reads } from './reads.js';
import { MOVED_ON, NO_REVIEW, Refusal } from './refusals.js';

/** Null while no week of the block under way is over. */
export async function readReview(reads: Reads): Promise<WeekReview | null> {
  const found = await readWeekReview(coachState(reads, reads.store));
  return found === null || found.review.startsOn === null ? null : found.review;
}

export async function readReviewPage(reads: Reads): Promise<PlannerRead<WeekReviewView>> {
  const review = await readReview(reads);
  if (review === null) return { kind: 'none' };
  const { week: index, changes, kept, unknowns, isSettled } = review;
  const blocks = await readDatedBlocks(reads);
  const now = blocks.find(({ calendar }) => calendar.state === 'current')!;
  const weeks = await readWeeks(reads, now);
  const week = weeks.find(({ calendar }) => calendar.startsOn === review.startsOn)!;
  const days = weeks.flatMap((one) => one.days);
  const view: WeekReviewView = {
    ...{ week: index, startsOn: week.calendar.startsOn, endsOn: week.calendar.endsOn },
    attendance: await attendanceOf(reads, week.days),
    changes: [...changes].sort(inOrder).map((one) => offered(reads, one, days)),
    ...{ kept, unknowns, isSettled },
    lifts: await comparedLifts(reads, week, await readEasy(reads, blocks)),
  };
  return { kind: 'found', view };
}

const KINDS: readonly WeekChange['kind'][] = [
  'move_day',
  'drop_day',
  'easy',
  'swap',
  'load',
  'reps',
  'sets',
];

/** The tool puts answered changes first. A card must not move under the finger that answers it. */
function inOrder(
  { change: a }: WeekReview['changes'][number],
  { change: b }: WeekReview['changes'][number],
): number {
  return KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || a.key.localeCompare(b.key);
}

function offered(
  reads: Reads,
  { change, lift, reads: counts, ifDeclined, answer }: WeekReview['changes'][number],
  days: readonly StoredDay[],
): OfferedChange {
  const day = 'dayId' in change ? days.find(({ template }) => template.id === change.dayId) : null;
  return {
    change,
    lift: lift === null ? null : liftOf(reads, lift.exerciseId),
    swapTo: change.kind === 'swap' ? liftOf(reads, change.to) : null,
    day: day == null ? null : { name: day.template.name, on: dateIn(change, day) },
    ...{ reads: counts, ifDeclined, answer },
  };
}

/** A move is about the day as it was, and says itself where the workout goes. */
const dateIn = ({ kind }: WeekChange, { on, plannedOn }: StoredDay): string | null =>
  kind === 'move_day' || kind === 'drop_day' ? plannedOn : on;

// --- this week against the last ---

async function comparedLifts(
  reads: Reads,
  { calendar: { startsOn, endsOn }, days }: StoredWeek,
  isEasy: IsEasy,
): Promise<LiftCompared[]> {
  const planned = days
    .filter(({ status }) => status !== 'skipped')
    .flatMap(({ rows }) => rows.map(({ exerciseId }) => exerciseId));
  const done = (await reads.setsBetween(startsOn, endsOn)).flatMap(({ exerciseId }) =>
    exerciseId === undefined ? [] : [exerciseId],
  );
  const from = addDays(startsOn, -7);
  const compared = await Promise.all(
    [...new Set([...planned, ...done])].map(async (id): Promise<LiftCompared> => {
      const shown = await readLiftDays(reads, id, isEasy, ({ on }) => from <= on && on <= endsOn);
      const now = shown.filter(({ on }) => on >= startsOn);
      const before = shown.filter(({ on }) => on < startsOn);
      const setsOf = (all: readonly LiftDay[]): DoneSet[] => all.flatMap(({ sets }) => [...sets]);
      const both = { lift: liftOf(reads, id), now: setsOf(now), before: setsOf(before) };
      // An easy week is lighter on purpose, so a lift did not slip in it.
      const wasEasy = shown.some((day) => day.isEasy);
      return { ...both, way: wasEasy ? 'not_known' : wayOf(both) };
    }),
  );
  return compared.filter(({ now, before }) => now.length + before.length > 0);
}

const SAME_WITHIN = 0.01;

/** By the best set, then by all that was lifted. Loads that count different things say nothing. */
function wayOf({ now, before }: Pick<LiftCompared, 'now' | 'before'>): LiftCompared['way'] {
  const top = topSet([...now, ...before]);
  const isWhole = [...now, ...before].every(({ load }) => load !== null);
  if (top === null || !isWhole || now.length === 0 || before.length === 0) return 'not_known';
  const best = (sets: readonly DoneSet[]): number => Math.max(...sets.map((s) => bestSingle(s)!));
  const total = (sets: readonly DoneSet[]): number =>
    sets.reduce((sum, { load, reps }) => sum + load!.lbs * reps, 0);
  const gain = best(now) - best(before);
  const by = Math.abs(gain) > SAME_WITHIN ? gain : total(now) - total(before);
  if (Math.abs(by) <= SAME_WITHIN) return 'same';
  return by > 0 ? 'up' : 'down';
}

// --- answers ---

type ReviewAnswer = Extract<PlannerAnswer, { kind: 'answer_change' | 'settle_week' }>;

/** The coach's words for these two tell it to offer again. */
const STALE: readonly string[] = ['change_out_of_date', 'change_no_longer_offered'];

export async function answerReview(state: ServerState, answer: ReviewAnswer): Promise<void> {
  const result =
    answer.kind === 'answer_change'
      ? await answerChange(state, answer)
      : await settleWeek(state, { week: answer.week, offers: answer.seen });
  if (result.outcome === 'done') return;
  const { why } = result;
  if (why.code === 'no_block_running') throw new Refusal(NO_REVIEW);
  throw new Refusal(STALE.includes(why.code) ? MOVED_ON : why);
}
