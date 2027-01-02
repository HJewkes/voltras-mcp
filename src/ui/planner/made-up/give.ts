// What each answer does to the made-up year. Pure: what was given before, and one answer, in;
// what is given now out. A refused answer changes nothing.

import type { Reason } from '../../../coaching/types.js';
import type { UnitsJoined } from '../../../plan/units-joined.js';
import { weekdayIndex } from '../dates.js';
import type {
  AnswerResult,
  BlockAnswers,
  NextBlockOffer,
  NextBlockRefusal,
  PlannerAnswer,
  TakenOffer,
} from '../types.js';
import { HELD, NO_EDITS, type DayEdits, type Given, type TakenOffers } from './answers.js';
import { giveBasis, rowIdOf } from './basis.js';
import { CHANGES } from './blocks.js';
import { BY_RULE, because, type OwnCode } from './reasons.js';
import { draftRow, makeDraft, type Draft, type DraftRow } from './draft.js';
import { freeDaysFor } from './dress.js';
import { isLift, readAsFor, specFor } from './lifts.js';
import { joinedFor, placeOf, todayIn } from './plan-views.js';
import { AVOID_FIRST, buildView, changeFor, hasSeenAll, offersOf } from './review-views.js';
import type { Year } from './year.js';

type Outcome = Partial<Given> | { readonly why: Reason };
type Answer<K extends PlannerAnswer['kind']> = Extract<PlannerAnswer, { kind: K }>;

const refuse = (code: OwnCode | NextBlockRefusal, text: string): { why: Reason } => ({
  why: because(code, text),
});
const GONE = refuse('not_in_plan', 'That is no longer in your plan.');
const WRONG_LOAD = refuse('wrong_load', 'That load does not fit this lift.');
const WRONG_SETS = refuse('wrong_sets', 'A lift needs at least one set.');

const isCount = (n: number): boolean => Number.isInteger(n) && n >= 1;

// --- today only ---

type RowAnswer = Answer<'swap_today' | 'load_today' | 'sets_today' | 'log_set' | 'undo_set'>;

const without = <V>(all: Readonly<Record<string, V>>, key: string): Record<string, V> =>
  Object.fromEntries(Object.entries(all).filter(([one]) => one !== key));

function editRow(edits: DayEdits, answer: RowAnswer, liftId: string): DayEdits | { why: Reason } {
  const { rowId } = answer;
  const logged = edits.logged[rowId] ?? [];
  switch (answer.kind) {
    case 'swap_today':
      return swapRow(edits, answer, liftId);
    case 'load_today':
      if (!fits(answer.load, edits.swaps[rowId] ?? liftId)) return WRONG_LOAD;
      return { ...edits, loads: { ...edits.loads, [rowId]: answer.load } };
    case 'sets_today':
      if (!isCount(answer.sets)) return WRONG_SETS;
      return { ...edits, sets: { ...edits.sets, [rowId]: answer.sets } };
    case 'log_set':
      return { ...edits, logged: { ...edits.logged, [rowId]: [...logged, answer.set] } };
    case 'undo_set':
      return { ...edits, logged: { ...edits.logged, [rowId]: logged.slice(0, -1) } };
  }
}
/** A load chosen for one lift says nothing about another, so a swap drops it. */
function swapRow(
  edits: DayEdits,
  { rowId, to }: Answer<'swap_today'>,
  planned: string,
): DayEdits | { why: Reason } {
  const loads = without(edits.loads, rowId);
  if (to === null) return { ...edits, loads, swaps: without(edits.swaps, rowId) };
  if (!specFor(planned).swaps.some(([id]) => id === to)) return GONE;
  return { ...edits, loads, swaps: { ...edits.swaps, [rowId]: to } };
}
function fits(load: Answer<'load_today'>['load'], liftId: string): boolean {
  const { scale, reads } = readAsFor(liftId);
  const isEven = scale !== 'bar_total' || load.lbs % 2 === 0;
  return load.lbs > 0 && isEven && load.scale === scale && load.reads === reads;
}

const isBegun = ({ logged }: DayEdits): boolean =>
  Object.values(logged).some((sets) => sets.length > 0);

function joinUnits(liftId: string, joined: UnitsJoined, year: Year): Outcome {
  if (joinedFor(liftId, year) === null) {
    return refuse('not_on_two_units', 'This lift is not done on two units.');
  }
  return { joined: { ...year.given.joined, [liftId]: joined } };
}

function giveToday(
  answer: RowAnswer | Answer<'short_today' | 'finish_today' | 'join_units'>,
  year: Year,
): Outcome {
  const { days } = year.given;
  const day = todayIn(year);
  if (day === undefined || day.dayId !== answer.dayId) return GONE;
  const edits = days[day.dayId] ?? NO_EDITS;
  if (answer.kind === 'short_today') {
    return { days: { ...days, [day.dayId]: { ...edits, isShort: answer.isShort } } };
  }
  if (answer.kind === 'finish_today') {
    if (!isBegun(edits))
      return refuse('nothing_logged', 'No set of this workout was logged today.');
    return { days: { ...days, [day.dayId]: { ...edits, isFinished: true } } };
  }
  const row = day.rows.find(({ liftId }) => rowIdOf(day, liftId) === answer.rowId);
  if (row === undefined) return GONE;
  if (answer.kind === 'join_units') {
    return joinUnits(edits.swaps[answer.rowId] ?? row.liftId, answer.joined, year);
  }
  const edited = editRow(edits, answer, row.liftId);
  if ('why' in edited) return edited;
  const isFinished = edited.isFinished && isBegun(edited);
  return { days: { ...days, [day.dayId]: { ...edited, isFinished } } };
}

// --- days ---

function giveDay(answer: Answer<'move_day' | 'skip_day' | 'restore_day'>, year: Year): Outcome {
  const place = placeOf(answer.dayId, year);
  if (place === null) return GONE;
  const { day, week } = place;
  const { moves } = year.given;
  if (answer.kind === 'restore_day') return { moves: without(moves, day.dayId) };
  if (day.status === 'done') return refuse('already_done', 'That workout is done.');
  if (answer.kind === 'skip_day') return { moves: { ...moves, [day.dayId]: null } };
  const isFree = freeDaysFor(day, week, year.today).some(({ on }) => on === answer.to);
  if (!isFree) return refuse('day_taken', 'That day is not free.');
  return { moves: { ...moves, [day.dayId]: answer.to } };
}

// --- build a block ---

const MOST_FIRST = 2;
function giveBlock(answers: BlockAnswers): Outcome {
  const { startsOn, weeks, days, first } = answers;
  if (weekdayIndex(startsOn) !== 0) return { why: BY_RULE.notAMonday };
  if (weeks < 3 || days < 1 || days > 5 || first.length > MOST_FIRST) {
    return refuse('wrong_block', 'The rules make no block from that.');
  }
  return { block: answers, draft: null };
}
function giveDraft(year: Year): Outcome {
  const made = makeDraft(buildView(year).answers, year.log);
  return 'needs' in made ? { why: BY_RULE.gearNotAsked } : { draft: made };
}

function editedRow(
  row: DraftRow,
  edit: Exclude<Answer<'edit_draft'>['edit'], { kind: 'remove' }>,
  draft: Draft,
  year: Year,
): DraftRow | { why: Reason } {
  const first = row.weeks[0];
  const changed = { isChanged: true, reason: because('you_changed', 'You changed this.') };
  if (edit.kind === 'swap') {
    if (!isLift(edit.to)) return GONE;
    return { ...draftRow(row.rowId, edit.to, draft, year.log), isChanged: true };
  }
  if (edit.kind === 'sets') {
    if (!isCount(edit.sets)) return WRONG_SETS;
    const by = edit.sets - (first?.sets ?? 0);
    const weeks = row.weeks.map((week) => ({ ...week, sets: Math.max(1, week.sets + by) }));
    return { ...row, ...changed, weeks };
  }
  if (!fits(edit.load, row.liftId)) return WRONG_LOAD;
  const from = first?.load ?? null;
  const by = edit.load.lbs - (from ?? 0);
  const weeks = row.weeks.map(({ sets, load }, i) => ({
    sets,
    load: i === 0 ? edit.load.lbs : load === null ? null : Math.max(0, load + by),
  }));
  return { ...row, ...changed, isLoadChosen: true, weeks };
}

function giveEdit({ rowId, edit }: Answer<'edit_draft'>, year: Year): Outcome {
  const { draft } = year.given;
  const at = draft?.days.find(({ rows }) => rows.some((row) => row.rowId === rowId));
  const row = at?.rows.find((one) => one.rowId === rowId);
  if (draft === null || at === undefined || row === undefined) return GONE;
  const isTwice =
    edit.kind === 'swap' && at.rows.some((one) => one !== row && one.liftId === edit.to);
  if (isTwice) return refuse('already_there', 'That lift is already on this day.');
  const next = edit.kind === 'remove' ? null : editedRow(row, edit, draft, year);
  if (next !== null && 'why' in next) return next;
  const rows = at.rows.flatMap((one) => (one !== row ? [one] : (next ?? [])));
  const days = draft.days.map((day) => (day === at ? { ...day, rows } : day));
  return { draft: { ...draft, days } };
}

function approve(draft: Draft | null): Outcome {
  if (draft === null) return refuse('no_draft', 'There is no block to use yet.');
  return draft.answers.avoid === null ? { why: AVOID_FIRST } : { approved: draft };
}

// --- reviews ---

const NO_REVIEW = refuse('no_review', 'There is no review to answer.');
const MOVED_ON = refuse('plan_moved_on', 'Your plan has changed since. Look at it again.');

function giveChange({ key, basedOn, answer }: Answer<'answer_change'>, year: Year): Outcome {
  if (year.day !== 'rest') return NO_REVIEW;
  const change = changeFor(key, basedOn);
  if (change === undefined) return GONE;
  if (change === 'moved_on') return MOVED_ON;
  return { changes: { ...year.given.changes, [key]: answer } };
}
function settleWeek({ week, seen }: Answer<'settle_week'>, year: Year): Outcome {
  const { day, given } = year;
  if (day !== 'rest' || week !== 2) return NO_REVIEW;
  if (!hasSeenAll(seen, year)) return MOVED_ON;
  const rest = CHANGES.map(({ key }) => [key, given.changes[key] ?? 'accepted'] as const);
  return { changes: Object.fromEntries(rest), isWeekSettled: true };
}

// --- the next block ---

const ANSWERED = refuse('ADVISORY_ALREADY_ANSWERED', 'This block is already in your program.');
const NOT_OFFERED = refuse('OFFER_NOT_MADE', 'That is not one of the offers now.');
const ALREADY_FIRST = refuse('ALREADY_FIRST', 'That is already first.');

function isOffered(made: NextBlockOffer, offer: TakenOffer): boolean {
  if (made.kind === 'days') return offer.kind === 'days' && made.to === offer.to;
  if (made.kind === 'light_block') return offer.kind === 'light_block';
  return offer.kind === 'change_priority' && made.ref === offer.ref;
}
function takeOffer(offer: TakenOffer, year: Year): Outcome {
  const { given, day } = year;
  if (day !== 'end') return NO_REVIEW;
  if (given.approved !== null) return ANSWERED;
  const made = offersOf(year).find((one) => isOffered(one, offer));
  if (made === undefined) return NOT_OFFERED;
  const isChoice =
    made.kind !== 'change_priority' ||
    (offer.kind === 'change_priority' && made.choices.includes(offer.to));
  return isChoice ? { taken: { ...given.taken, ...takenWith(offer) } } : ALREADY_FIRST;
}
function takenWith(offer: TakenOffer): Partial<TakenOffers> {
  switch (offer.kind) {
    case 'light_block':
      return { isLight: true };
    case 'days':
      return { days: offer.to };
    case 'change_priority':
      return { first: offer.to };
  }
}
function undoOffer(offer: TakenOffer, { given, day }: Year): Outcome {
  if (day !== 'end') return NO_REVIEW;
  if (given.approved !== null) return ANSWERED;
  const less = takenWithout(offer, given.taken);
  return less === null ? NOT_OFFERED : { taken: { ...given.taken, ...less } };
}
/** `null`: that offer is not taken. */
function takenWithout(offer: TakenOffer, taken: TakenOffers): Partial<TakenOffers> | null {
  switch (offer.kind) {
    case 'light_block':
      return taken.isLight ? { isLight: false } : null;
    case 'days':
      return taken.days === offer.to ? { days: null } : null;
    case 'change_priority':
      return taken.first === offer.to && offer.ref === HELD.ref ? { first: null } : null;
  }
}

function outcomeOf(answer: PlannerAnswer, year: Year): Outcome {
  const { given, today, day } = year;
  switch (answer.kind) {
    case 'move_day':
    case 'skip_day':
    case 'restore_day':
      return giveDay(answer, year);
    case 'answer_block':
      return giveBlock(answer.answers);
    case 'make_draft':
      return giveDraft(year);
    case 'edit_draft':
      return giveEdit(answer, year);
    case 'approve_draft':
      return approve(given.draft);
    case 'answer_change':
      return giveChange(answer, year);
    case 'settle_week':
      return settleWeek(answer, year);
    case 'take_offer':
      return takeOffer(answer.offer, year);
    case 'undo_offer':
      return undoOffer(answer.offer, year);
    case 'approve_next_block':
      return day === 'end' ? approve(given.approved ?? year.proposal) : NO_REVIEW;
    case 'edit_next_block':
      return day === 'end' ? { draft: year.proposal } : NO_REVIEW;
    case 'say_basis':
    case 'unsay_basis':
      return giveBasis(answer, year);
    case 'weigh_in':
      return weighIn(answer.lbs, today, given);
    default:
      return giveToday(answer, year);
  }
}
function weighIn(lbs: number, today: string, { weighed }: Given): Outcome {
  if (!(lbs > 0)) return refuse('wrong_weight', 'That is not a bodyweight.');
  return { weighed: [...weighed.filter(({ on }) => on !== today), { on: today, lbs }] };
}

export function give(answer: PlannerAnswer, year: Year): { given: Given; result: AnswerResult } {
  const outcome = outcomeOf(answer, year);
  if ('why' in outcome) return { given: year.given, result: { outcome: 'refused', ...outcome } };
  return { given: { ...year.given, ...outcome }, result: { outcome: 'done' } };
}
