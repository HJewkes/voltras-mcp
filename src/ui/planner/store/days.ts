// Days the lifter moved or skipped (VW-1298). A move and a skip are the same accepted `week_change`
// row that a yes to a weekly review's offer writes, so the coach sees them and `restoreDay` undoes
// either one.

import { COACH_RULES_VERSION } from '../../../coaching/numbers.js';
import type { WeekChange } from '../../../coaching/types.js';
import { reasonOf } from '../../../coaching/week-context.js';
import { WEEK_CHANGE_CODE } from '../../../plan/dropped-days.js';
import type { ServerState } from '../../../state/server-state.js';
import { LOCAL_USER_ID, type SessionStore } from '../../../store/types.js';
import { restoreDay } from '../../../tools/coach-week-answer.js';
import { putDayOn } from '../../../tools/coach-week-write.js';
import { weekdayName } from '../dates.js';
import type { PlannerAnswer } from '../types.js';
import { readDatedBlocks, type DatedBlock, type StoredDay, type StoredWeek } from './plan.js';
import { freeDaysFor, readWeeks } from './program.js';
import type { Reads } from './reads.js';
import { GONE, Refusal, refuse } from './refusals.js';

type DayAnswer = Extract<PlannerAnswer, { kind: 'move_day' | 'skip_day' | 'restore_day' }>;

interface Place {
  readonly dated: DatedBlock;
  readonly weeks: readonly StoredWeek[];
  readonly week: StoredWeek;
  readonly day: StoredDay;
}

async function placeOf(reads: Reads, dayId: string): Promise<Place> {
  const template = await reads.store.getWorkoutTemplate(dayId);
  const blocks = await readDatedBlocks(reads);
  const dated = blocks.find(({ weekRows }) => weekRows.some(({ id }) => id === template?.weekId));
  const weeks = dated === undefined ? [] : await readWeeks(reads, dated);
  const week = weeks.find(({ row }) => row !== undefined && row.id === template?.weekId);
  const day = week?.days.find((one) => one.template.id === dayId);
  if (dated === undefined || week === undefined || day === undefined) throw new Refusal(GONE);
  return { dated, weeks, week, day };
}

export async function answerDay(
  reads: Reads,
  state: ServerState,
  answer: DayAnswer,
): Promise<void> {
  const { dayId } = answer;
  if (answer.kind === 'restore_day') {
    const result = await restoreDay(state, { dayId });
    if (result.outcome === 'refused') throw new Refusal(result.why);
    return;
  }
  const place = await placeOf(reads, dayId);
  const { day } = place;
  if (day.sessions.length > 0) throw refuse('already_done', 'That workout is done.');
  const key = `${answer.kind}/${dayId}/${day.on ?? ''}`;
  if (answer.kind === 'skip_day') {
    if (day.status === 'skipped') return;
    const reason = reasonOf('you_skipped', 'You skipped this workout.');
    const base = { key: key.replace('skip_day', 'drop_day'), reason, evidence: [], basedOn: '' };
    return putChange(reads, place, { ...base, kind: 'drop_day', dayId });
  }
  const free = await freeDaysFor(reads, place);
  if (day.status === 'skipped' || free.every(({ on }) => on !== answer.to)) {
    throw refuse('day_taken', 'Another workout is on that day now.');
  }
  const reason = reasonOf('you_moved', 'You moved this workout.');
  const base = { key, reason, evidence: [], basedOn: '' };
  await putChange(reads, place, { ...base, kind: 'move_day', dayId, to: answer.to });
  await putDayOn(state, dayId, weekdayName(answer.to));
}

async function putChange(
  { store, nowIso }: Reads,
  { dated, day }: Place,
  change: WeekChange,
): Promise<void> {
  const { dayLabel } = day.template;
  // No week: a review lists the answers of its own week, and this answers nothing it offered.
  const placed = { blockId: dated.block.id, week: null, change };
  const at = await laterThanTheLast(store, nowIso);
  await store.putAdvisoryDecision({
    userId: LOCAL_USER_ID,
    code: WEEK_CHANGE_CODE,
    issuedAt: at,
    inputs: { ...placed, ...(dayLabel === undefined ? {} : { dayLabelBefore: dayLabel }) },
    thresholds: {},
    algorithmVersion: COACH_RULES_VERSION,
    verdict: change.kind,
    userResponse: 'accepted',
    respondedAt: at,
  });
}

/** `restoreDay` tells the first move of a day by its time, and two taps can share one. */
async function laterThanTheLast(store: SessionStore, nowIso: string): Promise<string> {
  const [last] = await store.listAdvisoryDecisions(LOCAL_USER_ID, { code: WEEK_CHANGE_CODE });
  if (last === undefined || last.issuedAt < nowIso) return nowIso;
  return new Date(Date.parse(last.issuedAt) + 1).toISOString();
}
