// What every planner source must do, whatever stands behind it (VW-1298). The made-up year runs it
// now; the store-backed source runs the same file later. It finds its own days and lifts in what
// the source gives, so it names nothing from the made-up year.

import { describe, expect, it, vi } from 'vitest';

import type { AttachmentAnswers } from '../../../coaching/types.js';
import type { PlannerSource } from '../source.js';
import type {
  NextBlockOffer,
  PlanLift,
  PlanLoad,
  PlannerQuery,
  ReadLbs,
  TakenOffer,
  TodayLift,
  TodayView,
  ViewOf,
} from '../types.js';

/** What a source that only reads is held to. */
export interface PlannerReads {
  /** A workout is planned today, with at least three lifts and one logged by hand. */
  workoutDay(): PlannerSource;
}

export interface PlannerUnderTest extends PlannerReads {
  /** A weekly review is due, with at least two changes offered. */
  reviewDay(): PlannerSource;
  /** A block is over, and the next one is proposed with offers, one of them to change a priority. */
  blockEnd(): PlannerSource;
  /** One day of this week was missed, and a free day is left. */
  missedDay(): PlannerSource;
  /** An old plan: one lift done with two dumbbells has weights that do not say what they count. */
  oldDumbbells(): PlannerSource;
  /** The same source after the app was closed and opened again. */
  reopen(source: PlannerSource): PlannerSource;
}

const SETTLED: readonly PlanLoad['kind'][] = ['known', 'chosen'];

async function view<Q extends PlannerQuery>(source: PlannerSource, query: Q): Promise<ViewOf<Q>> {
  const read = await source.read(query);
  if (read.kind === 'none') throw new Error(`nothing to read for ${query.page}`);
  return read.view;
}
const today = (source: PlannerSource): Promise<TodayView> => view(source, { page: 'today' });

async function workoutOf(source: PlannerSource) {
  const { workout } = await today(source);
  if (workout === null) throw new Error('no workout today');
  return workout;
}

let taps = 0;
const tap = (): string => `tap-${(taps += 1)}`;

const heavier = ({ load, stepLbs }: TodayLift): ReadLbs => {
  if (load.kind !== 'known' && load.kind !== 'chosen') {
    throw new Error('the first lift has no settled load');
  }
  const { lbs, scale, reads } = load;
  return { lbs: lbs + stepLbs, scale, reads } as ReadLbs;
};

async function currentBlock(source: PlannerSource) {
  const { blocks } = await view(source, { page: 'program' });
  const block = blocks.find(({ status }) => status === 'now');
  if (block === undefined) throw new Error('no current block');
  return view(source, { page: 'block', blockId: block.blockId });
}

function describeLoads(given: PlannerReads): void {
  describe('loads', () => {
    it('shows a later week as an estimate or with no number, never as a settled load', async () => {
      const { weeks, today: now } = await currentBlock(given.workoutDay());
      const later = weeks.filter(({ startsOn }) => startsOn > now).flatMap(({ days }) => days);
      const loads = later.flatMap(({ lifts }) => lifts.map(({ load }) => load.kind));
      expect(loads.length).toBeGreaterThan(0);
      expect(loads.filter((kind) => SETTLED.includes(kind))).toEqual([]);
    });

    it('gives each known load the sets it came from', async () => {
      const { lifts } = await workoutOf(given.workoutDay());
      const known = lifts.flatMap(({ load }) => (load.kind === 'known' ? [load.from] : []));
      for (const { liftedLbs, on } of known) {
        expect(liftedLbs).toBeGreaterThan(0);
        expect(on).toMatch(/^\d{4}-\d\d-\d\d$/);
      }
    });

    it('says what every number counts', async () => {
      const { weeks } = await currentBlock(given.workoutDay());
      const rows: PlanLift[] = weeks.flatMap(({ days }) => days.flatMap(({ lifts }) => lifts));
      const numbers = rows.flatMap(({ load }) => ('lbs' in load ? [load] : []));
      expect(numbers.every((load) => load.kind === 'unclear' || load.reads.length > 0)).toBe(true);
    });
  });
}

function describeToday(given: PlannerUnderTest): void {
  describe('a change for today only', () => {
    it('survives closing the app', async () => {
      const source = given.workoutDay();
      const { dayId, lifts } = await workoutOf(source);
      const [first, second] = lifts;
      const load = heavier(first!);
      const to = second!.swaps[0]!.lift.exerciseId;
      await source.answer({ kind: 'load_today', dayId, rowId: first!.rowId, load }, tap());
      await source.answer({ kind: 'swap_today', dayId, rowId: second!.rowId, to }, tap());

      const after = (await workoutOf(given.reopen(source))).lifts;

      expect(after[0]!.load).toMatchObject({ kind: 'chosen', ...load });
      expect(after[1]!.lift.exerciseId).toBe(to);
      expect(after[1]!.insteadOf).toEqual(second!.lift);
    });

    it('leaves the plan as it was', async () => {
      const source = given.workoutDay();
      const before = await currentBlock(source);
      const { dayId, lifts } = await workoutOf(source);
      const rowId = lifts[0]!.rowId;
      await source.answer({ kind: 'load_today', dayId, rowId, load: heavier(lifts[0]!) }, tap());
      await source.answer({ kind: 'sets_today', dayId, rowId, sets: 1 }, tap());
      await source.answer({ kind: 'short_today', dayId, isShort: true }, tap());

      expect(await currentBlock(source)).toEqual(before);
    });

    it('says how a load set by hand compares with the last time', async () => {
      const source = given.workoutDay();
      const { dayId, lifts } = await workoutOf(source);
      const { rowId, last, stepLbs, load } = lifts[0]!;
      const lbs = last!.top!.load!.lbs - stepLbs;
      const lighter = { ...heavier(lifts[0]!), lbs } as ReadLbs;
      await source.answer({ kind: 'load_today', dayId, rowId, load: lighter }, tap());

      expect(load).not.toMatchObject({ lbs });
      const { since } = (await workoutOf(source)).lifts[0]!;
      expect(since).toEqual({ kind: 'load', byLbs: -stepLbs });
    });

    it('goes back to the planned lift', async () => {
      const source = given.workoutDay();
      const { dayId, lifts } = await workoutOf(source);
      const { rowId, swaps, lift } = lifts[0]!;
      const swap = { kind: 'swap_today', dayId, rowId } as const;
      await source.answer({ ...swap, to: swaps[0]!.lift.exerciseId }, tap());
      await source.answer({ ...swap, to: null }, tap());

      expect((await workoutOf(source)).lifts[0]).toMatchObject({ lift, insteadOf: null });
    });

    it('leaves out the lifts a short day named, and brings them back', async () => {
      const source = given.workoutDay();
      const { dayId, lifts, shortDrops, shortReason } = await workoutOf(source);
      expect(shortDrops.length).toBeGreaterThan(0);
      expect(shortReason).toMatchObject({ code: 'short_day' });
      await source.answer({ kind: 'short_today', dayId, isShort: true }, tap());
      const short = await workoutOf(source);
      await source.answer({ kind: 'short_today', dayId, isShort: false }, tap());

      const dropped = new Set(shortDrops.map(({ exerciseId }) => exerciseId));
      expect(short.lifts).toEqual(lifts.filter(({ lift }) => !dropped.has(lift.exerciseId)));
      expect(short).toMatchObject({ isShort: true, shortDrops, shortReason });
      expect((await workoutOf(source)).lifts).toEqual(lifts);
    });
  });
}

function describeAnswers(given: PlannerUnderTest): void {
  describe('an answer', () => {
    it('sent twice with one id logs one set', async () => {
      const source = given.workoutDay();
      const { dayId, lifts } = await workoutOf(source);
      const { rowId } = lifts.find(({ lift }) => lift.freeWeight !== null)!;
      const set = { reps: 10, load: null, repsLeft: null };
      const id = tap();
      await source.answer({ kind: 'log_set', dayId, rowId, set }, id);
      await source.answer({ kind: 'log_set', dayId, rowId, set }, id);

      const row = (await workoutOf(source)).lifts.find((one) => one.rowId === rowId);
      expect(row?.logged).toEqual([set]);
    });

    it('that the workout is done is kept, and refused when nothing of it was logged', async () => {
      const source = given.workoutDay();
      const { dayId, lifts, status } = await workoutOf(source);
      const finish = { kind: 'finish_today', dayId } as const;
      const refused = { outcome: 'refused', why: { code: 'nothing_logged' } };
      expect(await source.answer(finish, tap())).toMatchObject(refused);
      const { rowId } = lifts.find(({ lift }) => lift.freeWeight !== null)!;
      const set = { reps: 10, load: null, repsLeft: null };
      await source.answer({ kind: 'log_set', dayId, rowId, set }, tap());
      expect([status, (await workoutOf(source)).status]).toEqual(['today', 'today']);
      expect(await source.answer(finish, tap())).toEqual({ outcome: 'done' });
      expect(await workoutOf(given.reopen(source))).toMatchObject({ dayId, status: 'done' });
    });

    it('tells every screen, until it stops listening', async () => {
      const source = given.workoutDay();
      const [listening, stopped] = [vi.fn(), vi.fn()];
      source.subscribe(listening);
      source.subscribe(stopped)();
      await source.answer({ kind: 'weigh_in', lbs: 181 }, tap());

      expect(listening).toHaveBeenCalledTimes(1);
      expect(stopped).not.toHaveBeenCalled();
      expect((await today(source)).bodyweight.today?.lbs).toBe(181);
    });

    it('about something that is not there is refused with a reason, and changes nothing', async () => {
      const source = given.workoutDay();
      const before = await today(source);
      const onChange = vi.fn();
      source.subscribe(onChange);
      const answer = { kind: 'sets_today', dayId: 'no-day', rowId: 'no-row', sets: 2 } as const;

      const result = await source.answer(answer, tap());

      expect(result).toMatchObject({ outcome: 'refused', why: { text: expect.any(String) } });
      expect(onChange).not.toHaveBeenCalled();
      expect(await today(source)).toEqual(before);
    });
  });
}

function describeMissingPage(given: PlannerReads): void {
  it('reads a page that is not there as none', async () => {
    const read = await given.workoutDay().read({ page: 'block', blockId: 'no-block' });
    expect(read).toEqual({ kind: 'none' });
  });
}

function describeReview(given: PlannerUnderTest): void {
  describe('the weekly review', () => {
    const review = (source: PlannerSource) => view(source, { page: 'week_review' });

    it('is spoken of on Today until the week is settled', async () => {
      const source = given.reviewDay();
      const news = () => view(source, { page: 'today_review' });
      const { week, changes } = await review(source);
      expect(await news()).toEqual({ kind: 'review_due', week, changes: changes.length });

      const seen = changes.map(({ change }) => change);
      await source.answer({ kind: 'settle_week', week, seen }, tap());
      expect(await news()).toEqual({ kind: 'review_done', week });
    });

    it('changes next week only where the answer is yes', async () => {
      const source = given.reviewDay();
      const [yes, no] = (await review(source)).changes;
      const before = (await today(source)).next;
      for (const [offer, answer] of [
        [yes, 'accepted'],
        [no, 'declined'],
      ] as const) {
        const { key, basedOn } = offer!.change;
        await source.answer({ kind: 'answer_change', key, basedOn, answer }, tap());
      }
      const after = (await today(source)).next;
      const rowFor = (day: typeof after, lift: string | undefined): PlanLift | undefined =>
        day?.lifts.find((row) => row.lift.exerciseId === lift);

      const taken = rowFor(after, yes!.lift?.exerciseId);
      expect(taken).toMatchObject({ rowId: expect.any(String) });
      expect(taken).not.toEqual(rowFor(before, yes!.lift?.exerciseId));
      expect(rowFor(after, no!.lift?.exerciseId)).toEqual(rowFor(before, no!.lift?.exerciseId));
    });

    it('refuses an answer about a plan that has moved on', async () => {
      const source = given.reviewDay();
      const { key } = (await review(source)).changes[0]!.change;
      const late = { kind: 'answer_change', key, basedOn: 'an older plan', answer: 'accepted' };
      const result = await source.answer(late as Parameters<typeof source.answer>[0], tap());

      expect(result.outcome).toBe('refused');
      expect((await review(source)).changes[0]!.answer).toBeNull();
    });

    it('does not settle a week with a change in it that was not seen', async () => {
      const source = given.reviewDay();
      const { week, changes } = await review(source);
      const seen = changes.slice(1).map(({ change }) => change);
      const result = await source.answer({ kind: 'settle_week', week, seen }, tap());

      expect(result.outcome).toBe('refused');
      expect((await review(source)).isSettled).toBe(false);
    });

    it('keeps a no when the week is settled, and says yes to the rest', async () => {
      const source = given.reviewDay();
      const { week, changes } = await review(source);
      const { key, basedOn } = changes[0]!.change;
      await source.answer({ kind: 'answer_change', key, basedOn, answer: 'declined' }, tap());
      const seen = changes.slice(1).map(({ change }) => change);
      await source.answer({ kind: 'settle_week', week, seen }, tap());

      const after = await review(source);
      expect(after.isSettled).toBe(true);
      expect(after.changes.map(({ answer }) => answer)).toEqual(
        changes.map((_, i) => (i === 0 ? 'declined' : 'accepted')),
      );
    });
  });
}

function describeAttachments(given: PlannerUnderTest): void {
  describe('what the lifter can clip on', () => {
    const build = (source: PlannerSource) => view(source, { page: 'build' });
    async function answer(source: PlannerSource, attachments: AttachmentAnswers) {
      const { answers } = await build(source);
      await source.answer({ kind: 'answer_block', answers: { ...answers, attachments } }, tap());
      const { preview, ...rest } = await build(source);
      if ('needs' in preview) throw new Error('the answers make no block');
      const lifts = preview.weeks.flatMap(({ days }) => days.flatMap((day) => day.lifts));
      return { ...rest, open: lifts.flatMap(({ unconfirmed }) => unconfirmed) };
    }

    it('is named on a lift while nobody has answered', async () => {
      const { attachments, open } = await answer(given.workoutDay(), {});
      expect(open.length).toBeGreaterThan(0);
      expect(open.flat().filter((one) => !attachments.includes(one))).toEqual([]);
    });

    it('is not asked on a lift once it is answered, and stays in the question', async () => {
      const source = given.workoutDay();
      const { attachments } = await build(source);
      const all = Object.fromEntries(attachments.map((one) => [one, true]));
      const after = await answer(source, all);

      expect(after.open).toEqual([]);
      expect(after.attachments).toEqual(attachments);
      expect(after.answers.attachments).toEqual(all);
    });
  });
}

/** Each answer that takes this offer. */
function waysToTake(offer: NextBlockOffer): TakenOffer[] {
  switch (offer.kind) {
    case 'light_block':
      return [{ kind: 'light_block' }];
    case 'days':
      return [{ kind: 'days', to: offer.to }];
    case 'change_priority':
      return offer.choices.map((to) => ({ kind: 'change_priority', ref: offer.ref, to }));
  }
}

function describeNextBlock(given: PlannerUnderTest): void {
  describe('an offer on the next block', () => {
    const proposed = (source: PlannerSource) => view(source, { page: 'next_block' });
    const inProposal = async (source: PlannerSource): Promise<TakenOffer[]> =>
      (await proposed(source)).headlines.flatMap(({ taken }) => taken ?? []);
    async function takeOne(source: PlannerSource) {
      const offer = (await proposed(source)).offers.flatMap(waysToTake)[0];
      if (offer === undefined) throw new Error('no offer');
      return { offer, result: await source.answer({ kind: 'take_offer', offer }, tap()) };
    }
    async function priority(source: PlannerSource) {
      const offer = (await proposed(source)).offers.find(({ kind }) => kind === 'change_priority');
      if (offer?.kind !== 'change_priority') throw new Error('no priority to change');
      return offer;
    }

    it('proposes another block when it is taken, and approves nothing', async () => {
      const source = given.blockEnd();
      const before = await proposed(source);
      const { offer, result } = await takeOne(source);
      const after = await proposed(given.reopen(source));

      expect(result.outcome).toBe('done');
      expect(after.isApproved).toBe(false);
      expect(after.draft.weeks).not.toEqual(before.draft.weeks);
      expect(after.offers.map(({ kind }) => kind)).not.toContain(offer.kind);
    });

    it('shows as taken on exactly one headline, as it was taken', async () => {
      expect(await inProposal(given.blockEnd())).toEqual([]);

      for (const offer of (await proposed(given.blockEnd())).offers.flatMap(waysToTake)) {
        const source = given.blockEnd();
        await source.answer({ kind: 'take_offer', offer }, tap());
        expect(await inProposal(given.reopen(source))).toEqual([offer]);
      }
    });

    it('to change a priority says how long it was first, and what can take its place', async () => {
      const { ref, held, name, choices } = await priority(given.blockEnd());

      expect(held).toBeGreaterThan(0);
      expect(name).not.toBe('');
      expect(choices.length).toBeGreaterThan(0);
      expect(choices).not.toContain(ref);
    });

    it('to change a priority is made for one at a time', async () => {
      const source = given.blockEnd();
      const { ref, choices } = await priority(source);
      const offer = { kind: 'change_priority', ref, to: choices[0]! } as const;
      await source.answer({ kind: 'take_offer', offer }, tap());

      const { offers } = await proposed(source);
      expect(offers.map(({ kind }) => kind)).not.toContain('change_priority');
    });

    it('is refused with a code a screen has words for', async () => {
      const source = given.blockEnd();
      const { offer } = await takeOne(source);
      const gone = await source.answer({ kind: 'take_offer', offer }, tap());
      await source.answer({ kind: 'approve_next_block' }, tap());
      const late = await source.answer({ kind: 'undo_offer', offer }, tap());

      expect(gone).toMatchObject({ outcome: 'refused', why: { code: 'OFFER_NOT_MADE' } });
      expect(late).toMatchObject({
        outcome: 'refused',
        why: { code: 'ADVISORY_ALREADY_ANSWERED' },
      });
    });

    it('is refused once it is gone', async () => {
      const source = given.blockEnd();
      const { offer } = await takeOne(source);
      const before = await proposed(source);
      const again = await source.answer({ kind: 'take_offer', offer }, tap());

      expect(again.outcome).toBe('refused');
      expect(await proposed(source)).toEqual(before);
    });

    it('is offered again, on the block as it was, once it is undone', async () => {
      const source = given.blockEnd();
      const before = await proposed(source);
      const { offer } = await takeOne(source);
      const undone = await source.answer({ kind: 'undo_offer', offer }, tap());

      expect(undone.outcome).toBe('done');
      expect(await proposed(given.reopen(source))).toEqual(before);
    });

    it('cannot be undone when it was not taken', async () => {
      const source = given.blockEnd();
      const before = await proposed(source);
      const offer = before.offers.flatMap(waysToTake)[0]!;
      const result = await source.answer({ kind: 'undo_offer', offer }, tap());

      expect(result.outcome).toBe('refused');
      expect(await proposed(source)).toEqual(before);
    });
  });
}

function describeOldDumbbells(given: PlannerUnderTest): void {
  describe('a dumbbell weight that does not say what it counts', () => {
    const ASKS = { kind: 'unclear', asks: 'each_or_pair' };
    const asks = ({ load }: PlanLift): boolean =>
      load.kind === 'unclear' && load.asks === 'each_or_pair';
    async function askingLift(source: PlannerSource) {
      const { weeks } = await currentBlock(source);
      const days = weeks.flatMap((week) => week.days);
      const day = days.find(({ lifts }) => lifts.some(asks));
      if (day === undefined) throw new Error('no dumbbell weight that asks');
      const { rowId, lift } = day.lifts.find(asks)!;
      const look = async (on = source) => {
        const { day: now, unsaid } = await view(on, { page: 'workout', dayId: day.dayId });
        const row = now.lifts.find((one) => one.rowId === rowId)!;
        return { load: row.load, unsaid: unsaid[lift.exerciseId] ?? [] };
      };
      return { rowId, look };
    }

    it('asks, and names every row of the lift that does', async () => {
      const { rowId, look } = await askingLift(given.oldDumbbells());
      const { load, unsaid } = await look();
      expect(load).toMatchObject(ASKS);
      expect(unsaid).toContain(rowId);
      expect(unsaid.length).toBeGreaterThan(1);
    });

    it.each([
      ['dumbbell_each', 1],
      ['dumbbell_pair', 2],
    ] as const)('said to be %s, is one dumbbell on that row only', async (basis, parts) => {
      const source = given.oldDumbbells();
      const { rowId, look } = await askingLift(source);
      const before = await look();
      const say = { kind: 'say_basis', rowIds: [rowId], basis } as const;
      expect(await source.answer(say, tap())).toEqual({ outcome: 'done' });

      const { load, unsaid } = await look(given.reopen(source));
      const lbs = (before.load as { lbs: number }).lbs / parts;
      expect(load).toMatchObject({ lbs, scale: 'free_weight', reads: 'each_dumbbell' });
      expect(unsaid).toEqual(before.unsaid.filter((id) => id !== rowId));
    });

    it('is answered for the rest of the lift at once, and all of it is taken back', async () => {
      const source = given.oldDumbbells();
      const { look } = await askingLift(source);
      const before = await look();
      const said = { rowIds: before.unsaid, basis: 'dumbbell_pair' } as const;
      await source.answer({ kind: 'say_basis', ...said }, tap());
      expect((await look()).unsaid).toEqual([]);

      await source.answer({ kind: 'unsay_basis', ...said }, tap());
      expect(await look()).toEqual(before);
    });

    it('is refused, and left as it was said, when it was said already', async () => {
      const source = given.oldDumbbells();
      const { rowId, look } = await askingLift(source);
      const say = { kind: 'say_basis', rowIds: [rowId] } as const;
      await source.answer({ ...say, basis: 'dumbbell_each' }, tap());
      const said = await look();
      const again = await source.answer({ ...say, basis: 'dumbbell_pair' }, tap());

      expect(again).toMatchObject({ outcome: 'refused', why: { text: expect.any(String) } });
      expect(await look()).toEqual(said);
    });
  });
}

function describeMissedDay(given: PlannerUnderTest): void {
  describe('a missed day', () => {
    async function missed(source: PlannerSource) {
      const news = (await today(source)).news.find(({ kind }) => kind === 'missed_day');
      if (news?.kind !== 'missed_day') throw new Error('no missed day');
      return news;
    }

    it('moves to a free day and keeps the day it was planned for', async () => {
      const source = given.missedDay();
      const { day, freeDays } = await missed(source);
      const to = freeDays[0]!.on;
      await source.answer({ kind: 'move_day', dayId: day.dayId, to }, tap());

      const { day: moved } = await view(source, { page: 'workout', dayId: day.dayId });
      expect(moved).toMatchObject({ on: to, plannedOn: day.plannedOn, status: 'planned' });
    });

    it('skipped is not missed, and can be brought back', async () => {
      const source = given.missedDay();
      const { day } = await missed(source);
      await source.answer({ kind: 'skip_day', dayId: day.dayId }, tap());
      const skipped = await view(source, { page: 'workout', dayId: day.dayId });
      await source.answer({ kind: 'restore_day', dayId: day.dayId }, tap());

      expect(skipped.day.status).toBe('skipped');
      expect((await missed(source)).day).toEqual(day);
    });

    it('cannot move onto a day that is taken', async () => {
      const source = given.missedDay();
      const { day } = await missed(source);
      const taken = (await today(source)).next!.on!;
      const result = await source.answer({ kind: 'move_day', dayId: day.dayId, to: taken }, tap());

      expect(result.outcome).toBe('refused');
      expect((await missed(source)).day).toEqual(day);
    });
  });
}

export function describePlannerReads(name: string, given: PlannerReads): void {
  describe(`${name}, as a planner source to read`, () => {
    describeLoads(given);
    describeMissingPage(given);
  });
}

export function describePlannerSource(name: string, given: PlannerUnderTest): void {
  describe(`${name}, as a planner source`, () => {
    describeLoads(given);
    describeMissingPage(given);
    describeToday(given);
    describeAnswers(given);
    describeReview(given);
    describeAttachments(given);
    describeNextBlock(given);
    describeMissedDay(given);
    describeOldDumbbells(given);
  });
}
