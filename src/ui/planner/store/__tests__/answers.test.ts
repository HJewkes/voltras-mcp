// What an answer leaves in the store, beside what every source is held to (VW-1298).
//
// MUTATION CONTROL: `answers.test.mutations.json`.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { WEEK_CHANGE_CODE } from '../../../../plan/dropped-days.js';
import { LOCAL_USER_ID, type SessionStore } from '../../../../store/types.js';
import { rollOver } from '../../../../tools/coach-rollover-tools.js';
import type { PlannerSource } from '../../source.js';
import type {
  BlockAnswers,
  DraftView,
  PlannerAnswer,
  PlannerQuery,
  ReadLbs,
  ViewOf,
} from '../../types.js';
import { coachState } from '../coach.js';
import { at, DUMBBELLS, exercises, TODAY } from './made-up-store.js';
import {
  blockEnd,
  closeAll,
  fill,
  firstWeek,
  onDay,
  openOn,
  reopen,
  reviewDay,
  storeOf,
  workoutDay,
  type Scenario,
} from './scenarios.js';

const dir = mkdtempSync(`${tmpdir()}/planner-answers-`);
let days: Readonly<Record<'workout' | 'review' | 'end' | 'first' | 'bare', Scenario>>;
const SLOW_DISK_MS = 60_000;
beforeAll(async () => {
  const [workout, review, end, first, bare] = await Promise.all([
    workoutDay(dir),
    reviewDay(dir),
    blockEnd(dir),
    firstWeek(dir),
    fill(dir, 'bare', TODAY, () => Promise.resolve()),
  ]);
  days = { workout, review, end, first, bare };
}, SLOW_DISK_MS);
afterEach(closeAll);
afterAll(() => rmSync(dir, { recursive: true }));

async function view<Q extends PlannerQuery>(source: PlannerSource, query: Q): Promise<ViewOf<Q>> {
  const read = await source.read(query);
  if (read.kind === 'none') throw new Error(`nothing to read for ${query.page}`);
  return read.view;
}
let taps = 0;
const send = (source: PlannerSource, answer: PlannerAnswer) =>
  source.answer(answer, `tap-${(taps += 1)}`);
async function done(source: PlannerSource, answer: PlannerAnswer): Promise<void> {
  expect(await send(source, answer)).toEqual({ outcome: 'done' });
}

async function workoutOf(source: PlannerSource) {
  return (await view(source, { page: 'today' })).workout!;
}

describe('a change for today', () => {
  const DAY = 'week-3-wed';
  const PRESS_ROW = `${DAY}-1`;
  const loadOf = (lbs: number, reads: 'bar_total' | 'each_unit'): PlannerAnswer => ({
    ...{ kind: 'load_today', dayId: DAY, rowId: PRESS_ROW },
    load: { lbs, scale: reads, reads } as ReadLbs,
  });

  it.each([
    ['one unit’s number on a shared bar', loadOf(70, 'each_unit')],
    ['an odd number on a shared bar', loadOf(141, 'bar_total')],
    ['nothing', loadOf(0, 'bar_total')],
  ])('refuses a load that is %s', async (_, answer) => {
    const source = openOn(days.workout);
    const result = await send(source, answer);
    expect(result).toMatchObject({ outcome: 'refused', why: { code: 'wrong_load' } });
    expect((await workoutOf(source)).lifts[0]!.load).toMatchObject({ kind: 'chosen', lbs: 140 });
  });

  it('is gone the next day', async () => {
    const source = openOn(days.workout);
    await done(source, loadOf(150, 'bar_total'));
    await done(source, { kind: 'move_day', dayId: DAY, to: '2026-10-15' });
    const { lifts } = await workoutOf(onDay(source, '2026-10-15'));
    expect(lifts[0]!.load).toMatchObject({ lbs: 140 });
  });

  it('drops the load chosen for the lift before a swap', async () => {
    const source = openOn(days.workout);
    const [first] = (await workoutOf(source)).lifts;
    await done(source, loadOf(150, 'bar_total'));
    const to = first!.swaps[0]!.lift.exerciseId;
    await done(source, { kind: 'swap_today', dayId: DAY, rowId: PRESS_ROW, to });
    expect((await workoutOf(source)).lifts[0]!.load).toEqual(first!.swaps[0]!.load);
  });

  it('logs a dumbbell set with what its number counts, and takes it back', async () => {
    const source = openOn(days.workout);
    const row = { dayId: DAY, rowId: `${DAY}-3` };
    const load = { lbs: 50, scale: 'free_weight', reads: 'each_dumbbell' } as const;
    await done(source, { kind: 'log_set', ...row, set: { reps: 10, load, repsLeft: 2 } });
    await done(source, { kind: 'log_set', ...row, set: { reps: 9, load: null, repsLeft: null } });
    const logged = async () => (await workoutOf(source)).lifts[2]!.logged;

    expect(await logged()).toEqual([
      { reps: 10, load, repsLeft: 2 },
      { reps: 9, load: null, repsLeft: null },
    ]);
    await done(source, { kind: 'undo_set', ...row });
    expect((await logged()).map(({ reps }) => reps)).toEqual([10]);
  });

  it('does not count a set logged earlier today as the last time', async () => {
    const source = openOn(days.workout);
    const row = { dayId: DAY, rowId: `${DAY}-3` };
    await done(source, { kind: 'log_set', ...row, set: { reps: 10, load: null, repsLeft: null } });
    expect((await workoutOf(source)).lifts[2]).toMatchObject({
      lift: { exerciseId: DUMBBELLS },
      last: null,
      since: { kind: 'not_known' },
    });
  });

  it('shows a pair of dumbbells by the weight of one, and the old rows as unclear', async () => {
    const source = openOn(days.workout);
    const now = async () => (await workoutOf(source)).lifts[2]!;
    const row = `${DAY}-3`;
    const weight = { targetWeightLbs: 100 };
    await storeOf(source).patchPlannedExercise(row, (old) => ({ ...old, ...weight }));
    expect((await now()).load).toEqual({ kind: 'unclear', lbs: 100, asks: 'each_or_pair' });

    const from = { rule: 'weekly_step', on: '2026-10-07', liftedLbs: 45 } as const;
    await storeOf(source).patchPlannedExercise(row, (old) => ({
      ...old,
      targetLoadBasis: 'dumbbell_pair',
      loadReason: { code: 'load_weekly_step', from },
    }));

    expect(await now()).toMatchObject({
      load: { kind: 'known', lbs: 50, scale: 'free_weight', reads: 'each_dumbbell', from },
      reason: { code: 'load_weekly_step', text: 'One step from what you lifted last.' },
    });
  });

  it('gives its own reason with a load or a lift that is not the plan’s', async () => {
    const source = openOn(days.workout);
    const [first] = (await workoutOf(source)).lifts;
    const row = { dayId: DAY, rowId: PRESS_ROW };
    const to = first!.swaps[0]!.lift.exerciseId;
    const code = async () => (await workoutOf(source)).lifts[0]!.reason?.code;

    await done(source, { kind: 'swap_today', ...row, to });
    expect(await code()).toBe('swapped_today');
    await done(source, { kind: 'swap_today', ...row, to: null });
    await done(source, loadOf(150, 'bar_total'));
    expect(await code()).toBe('you_changed');
  });

  it('changes how the two units are joined, for every day, and keeps the plan’s rows', async () => {
    const source = openOn(days.workout);
    const pressOf = async () => (await workoutOf(source)).lifts[0]!;
    const join = { kind: 'join_units', dayId: DAY, rowId: PRESS_ROW } as const;
    const planned = await storeOf(source).getPlannedExercise(PRESS_ROW);
    expect((await pressOf()).joined).toBe('one_bar');

    await done(source, { ...join, joined: 'each_side' });
    expect((await pressOf()).joined).toBe('each_side');
    await done(source, { ...join, joined: 'one_bar' });
    expect((await pressOf()).joined).toBe('one_bar');
    expect(await storeOf(source).getPlannedExercise(PRESS_ROW)).toEqual(planned);
  });

  it('has nothing to say of units for a lift done with dumbbells', async () => {
    const source = openOn(days.workout);
    const row = { dayId: DAY, rowId: `${DAY}-3` };
    expect((await workoutOf(source)).lifts[2]!.joined).toBeNull();
    expect(await send(source, { kind: 'join_units', ...row, joined: 'one_bar' })).toMatchObject({
      ...{ outcome: 'refused', why: { code: 'not_on_two_units' } },
    });
  });

  it('offers no swap while nobody has said what gear there is', async () => {
    const source = openOn(days.workout);
    const { gear: _gear, ...rest } = (await storeOf(source).getTrainingProfile(LOCAL_USER_ID))!;
    await storeOf(source).putTrainingProfile(rest);
    expect((await workoutOf(source)).lifts.flatMap(({ swaps }) => swaps)).toEqual([]);
  });
});

describe('a workout logged by hand', () => {
  const LEGS = 'week-4-mon';
  const row = { dayId: LEGS, rowId: `${LEGS}-1` };
  const set = { reps: 8, load: null, repsLeft: null };
  const squatDay = (): PlannerSource => onDay(openOn(days.workout), '2026-10-19');
  const logSets = async (source: PlannerSource, count: number): Promise<void> => {
    for (let n = 0; n < count; n += 1) await done(source, { kind: 'log_set', ...row, set });
  };
  const isDone = async (source: PlannerSource): Promise<boolean> => {
    const links = await storeOf(source).getAssignmentsForTemplate(LEGS);
    const { status } = await workoutOf(source);
    expect(status).toBe(links.length > 0 ? 'done' : 'today');
    return status === 'done';
  };

  it('is done with its last planned set, and not before', async () => {
    const source = squatDay();
    await logSets(source, 2);
    expect(await isDone(source)).toBe(false);
    await logSets(source, 1);
    expect(await isDone(source)).toBe(true);
  });

  it('is open again when that set is taken back', async () => {
    const source = squatDay();
    await logSets(source, 3);
    await done(source, { kind: 'undo_set', ...row });
    expect(await isDone(source)).toBe(false);
  });

  it('with sets left is done only when the lifter says so', async () => {
    const source = squatDay();
    await logSets(source, 2);
    await done(source, { kind: 'finish_today', dayId: LEGS });
    expect(await isDone(source)).toBe(true);
    await done(source, { kind: 'undo_set', ...row });
    expect(await isDone(source)).toBe(true);
    await done(source, { kind: 'undo_set', ...row });
    expect(await isDone(source)).toBe(false);
    await logSets(source, 1);
    expect(await isDone(source)).toBe(false);
  });

  it('cannot be finished before a set of it is logged', async () => {
    const source = squatDay();
    const result = await send(source, { kind: 'finish_today', dayId: LEGS });
    expect(result).toMatchObject({ outcome: 'refused', why: { code: 'nothing_logged' } });
    expect(await isDone(source)).toBe(false);
  });

  it('counts the sets the lifter wants today, not the planned ones', async () => {
    const source = squatDay();
    await logSets(source, 2);
    await done(source, { kind: 'sets_today', ...row, sets: 2 });
    expect(await isDone(source)).toBe(true);
    await done(source, { kind: 'sets_today', ...row, sets: 4 });
    expect(await isDone(source)).toBe(false);
  });

  it('keeps a link the coach made half way', async () => {
    const source = squatDay();
    await logSets(source, 2);
    const store = storeOf(source);
    const [session] = await store.listSessions({ from: at('2026-10-19', '00:00'), kind: 'any' });
    const link = { id: 'coach', sessionId: session!.id, workoutTemplateId: LEGS };
    await store.putProgramAssignment({ ...link, assignedAt: at('2026-10-19') });
    await done(source, { kind: 'undo_set', ...row });
    expect(await isDone(source)).toBe(true);
  });

  it('waits for the lifts that are done on the units', async () => {
    const source = openOn(days.workout);
    const dumbbells = { dayId: 'week-3-wed', rowId: 'week-3-wed-3' };
    for (let n = 0; n < 3; n += 1) await done(source, { kind: 'log_set', ...dumbbells, set });
    expect((await workoutOf(source)).status).toBe('today');
  });
});

describe('a day that was moved or skipped', () => {
  it('is said on Today, and a skip is not a missed day', async () => {
    const source = openOn(days.workout);
    await done(source, { kind: 'skip_day', dayId: 'week-3-mon' });
    const { news, week } = await view(source, { page: 'today' });
    const kinds = news.map(({ kind }) => kind);
    expect(kinds).toContain('day_changed');
    expect(kinds).not.toContain('missed_day');
    expect(week!.days[0]).toMatchObject({ dayId: 'week-3-mon', status: 'skipped' });
  });

  it('goes back to the first day after two moves', async () => {
    const source = openOn(days.workout);
    const dayId = 'week-3-fri';
    await done(source, { kind: 'move_day', dayId, to: '2026-10-15' });
    await done(source, { kind: 'move_day', dayId, to: '2026-10-17' });
    const moves = await storeOf(source).listAdvisoryDecisions(LOCAL_USER_ID, {
      code: WEEK_CHANGE_CODE,
    });
    await done(source, { kind: 'restore_day', dayId });
    // Both taps share a time here, and rows with one time come back in no set order.
    expect(new Set(moves.map(({ issuedAt }) => issuedAt)).size).toBe(2);
    const { day } = await view(source, { page: 'workout', dayId });
    expect(day).toMatchObject({ on: '2026-10-16', plannedOn: '2026-10-16', status: 'planned' });
  });

  it('refuses a workout that is done', async () => {
    const source = openOn(days.workout);
    const result = await send(source, { kind: 'skip_day', dayId: 'week-2-mon' });
    expect(result).toMatchObject({ outcome: 'refused', why: { code: 'already_done' } });
  });
});

describe('a bodyweight', () => {
  it('sent twice in a day is corrected, not added', async () => {
    const source = openOn(days.workout);
    await storeOf(source).putBodyMetric({
      ...{ userId: LOCAL_USER_ID, measuredAt: at(TODAY, '06:00'), bodyweightLbs: 181 },
    });
    await done(source, { kind: 'weigh_in', lbs: 180.5 });
    const { days: weighed } = await view(source, { page: 'bodyweight' });
    expect(weighed).toEqual([{ on: TODAY, lbs: 180.5 }]);
    expect(await storeOf(source).listBodyMetrics(LOCAL_USER_ID)).toHaveLength(1);
  });

  it('that no person has is refused', async () => {
    const result = await send(openOn(days.workout), { kind: 'weigh_in', lbs: 0 });
    expect(result.outcome).toBe('refused');
  });
});

const YOU_CHANGED = { code: 'you_changed', text: 'You changed this.', numbers: [] };
const shownIds = ({ weeks }: DraftView): string[] =>
  weeks.flatMap(({ days: d }) => d.flatMap(({ lifts }) => lifts.map(({ rowId }) => rowId)));

async function rowsOfLastBlock(source: PlannerSource) {
  const { blocks } = await view(source, { page: 'program' });
  const { weeks } = await view(source, { page: 'block', blockId: blocks.at(-1)!.blockId });
  return weeks.flatMap(({ days: d }) => d.flatMap(({ lifts }) => lifts));
}

describe('Build a block', () => {
  const answersOf = async (source: PlannerSource): Promise<BlockAnswers> =>
    (await view(source, { page: 'build' })).answers;

  async function draftOf(source: PlannerSource, more: Partial<BlockAnswers> = {}) {
    const answers = { ...(await answersOf(source)), ...more };
    await done(source, { kind: 'answer_block', answers });
    await done(source, { kind: 'make_draft' });
    return view(source, { page: 'draft' });
  }
  const rowsIn = ({ weeks }: DraftView, week: number) =>
    weeks[week]!.days.flatMap(({ lifts }) => lifts);

  it('says what was not asked, and fills nothing in for it', async () => {
    const { answers, preview, attachments, usualDays } = await view(openOn(days.bare), {
      page: 'build',
    });
    expect(answers).toMatchObject({ gear: null, avoid: null, attachments: {}, first: [] });
    expect(preview).toMatchObject({ needs: [{ field: 'gear' }] });
    expect({ attachments, usualDays }).toEqual({ attachments: [], usualDays: null });
  });

  it('saves only the questions that were answered', async () => {
    const source = openOn(days.bare);
    const gear = { units: 2, bar: true, freeWeights: [] } as const;
    const answers = { ...(await answersOf(source)), gear };
    await done(source, { kind: 'answer_block', answers });
    const profile = await storeOf(source).getTrainingProfile(LOCAL_USER_ID);
    expect(profile).toMatchObject({ gear });
    expect(profile).not.toHaveProperty('avoid');
    expect(profile).not.toHaveProperty('attachments');
  });

  it('cannot be used while nobody has said what to avoid', async () => {
    const source = openOn(days.bare);
    const draft = await draftOf(source, { gear: { units: 2, bar: true, freeWeights: [] } });
    const result = await send(source, { kind: 'approve_draft' });
    expect(draft.blockedBy).toMatchObject({ code: 'avoid_not_asked' });
    expect(result).toMatchObject({ outcome: 'refused', why: draft.blockedBy });
    expect((await view(source, { page: 'program' })).blocks).toEqual([]);
  });

  it('writes the draft with what the lifter changed in it', async () => {
    const source = openOn(days.workout);
    const before = await draftOf(source);
    const [first, second, third] = before.weeks[0]!.days[0]!.lifts;
    const to = second!.swaps[0]!.lift.exerciseId;
    const edit = (rowId: string, one: Extract<PlannerAnswer, { kind: 'edit_draft' }>['edit']) =>
      done(source, { kind: 'edit_draft', rowId, edit: one });
    await edit(first!.rowId, { kind: 'sets', sets: first!.sets + 1 });
    await edit(second!.rowId, { kind: 'swap', to });
    await edit(third!.rowId, { kind: 'remove' });
    const shown = await view(reopen(source), { page: 'draft' });
    await done(source, { kind: 'approve_draft' });

    const { blocks } = await view(source, { page: 'program' });
    const { weeks } = await view(source, { page: 'block', blockId: blocks.at(-1)!.blockId });
    const planOf = (day: { lifts: readonly { lift: { exerciseId: string }; sets: number }[] }) =>
      day.lifts.map(({ lift, sets }) => [lift.exerciseId, sets]);
    expect(blocks.at(-1)).toMatchObject({ name: shown.name, startsOn: shown.startsOn });
    expect(weeks.map(({ days: d }) => d.map(planOf))).toEqual(
      shown.weeks.map(({ days: d }) => d.map(planOf)),
    );
    expect(rowsIn(shown, 1)[0]!.sets).toBe(rowsIn(before, 1)[0]!.sets + 1);
    expect(rowsIn(shown, 0).map(({ lift }) => lift.exerciseId)).toContain(to);
    expect(await source.read({ page: 'draft' })).toEqual({ kind: 'none' });
  });

  it('writes a load the lifter chose for week 1, and only an estimate moves after it', async () => {
    const source = openOn(days.review);
    const before = await draftOf(source, { startsOn: '2026-11-02' });
    const row = rowsIn(before, 0).find(({ load }) => load.kind === 'known')!;
    if (row.load.kind !== 'known') throw new Error('no known load');
    const { lbs, scale, reads } = row.load;
    const load = { lbs: lbs + 10, scale, reads } as ReadLbs;
    await done(source, { kind: 'edit_draft', rowId: row.rowId, edit: { kind: 'load', load } });
    const after = await view(source, { page: 'draft' });
    await done(source, { kind: 'approve_draft' });

    const same = (one: DraftView, week: number) =>
      rowsIn(one, week).find(({ rowId }) => rowId === row.rowId)!.load;
    expect(same(after, 0)).toEqual({ kind: 'chosen', ...load });
    expect(same(after, 1)).toMatchObject({ kind: same(before, 1).kind });
    const { blocks } = await view(source, { page: 'program' });
    const { weeks } = await view(source, { page: 'block', blockId: blocks.at(-1)!.blockId });
    const planned = weeks.map(
      ({ days: d }) =>
        d[0]!.lifts.find(({ lift }) => lift.exerciseId === row.lift.exerciseId)!.load.kind,
    );
    expect(planned[1]).toBe('not_set');
  });

  it('keeps with the plan why each lift has its load, as the draft said it', async () => {
    const source = openOn(days.review);
    const before = await draftOf(source, { startsOn: '2026-11-02' });
    const [first, second] = before.weeks[0]!.days[0]!.lifts;
    const to = second!.swaps[0]!.lift.exerciseId;
    const sets = { kind: 'sets', sets: first!.sets + 1 } as const;
    await done(source, { kind: 'edit_draft', rowId: first!.rowId, edit: sets });
    await done(source, { kind: 'edit_draft', rowId: second!.rowId, edit: { kind: 'swap', to } });
    const shown = await view(source, { page: 'draft' });
    await done(source, { kind: 'approve_draft' });

    const planned = await rowsOfLastBlock(source);
    const why = ({ weeks }: DraftView) =>
      weeks.flatMap(({ days: d }) => d.flatMap(({ lifts }) => lifts.map((one) => one.reason)));
    const asDrafted = why(before);
    const isOwn = why(shown).map((_, at) => shownIds(shown)[at] === second!.rowId);
    expect(planned.map(({ reason }) => reason)).toEqual(
      asDrafted.map((reason, at) => (isOwn[at] ? YOU_CHANGED : reason)),
    );
    expect(asDrafted).not.toContain(null);
    expect(asDrafted.map((reason) => reason!.code)).toContain('easy_week_planned');
  });

  it('puts the chosen areas first when it is approved, and not before', async () => {
    const source = openOn(days.end);
    const firstNow = async (): Promise<string[]> =>
      (await storeOf(source).listPriorities(LOCAL_USER_ID))
        .filter(({ level }) => level === 'specialize')
        .map(({ ref }) => ref);
    await draftOf(source, { first: ['legs', 'arms'] });
    const before = await firstNow();
    await done(source, { kind: 'approve_draft' });
    expect(before).toEqual(['chest']);
    expect((await firstNow()).sort()).toEqual(['arms', 'legs']);
  });

  it('asks again when the answers change', async () => {
    const source = openOn(days.workout);
    await draftOf(source);
    await done(source, { kind: 'answer_block', answers: await answersOf(source) });
    expect(await source.read({ page: 'draft' })).toEqual({ kind: 'none' });
  });
});

describe('the weekly review', () => {
  it('is on Today until it is settled', async () => {
    const source = openOn(days.review);
    const newsOf = () => view(source, { page: 'today_review' });
    const { week, changes } = await view(source, { page: 'week_review' });
    expect(await newsOf()).toEqual({ kind: 'review_due', week, changes: changes.length });
    await done(source, { kind: 'settle_week', week, seen: changes.map(({ change }) => change) });
    expect(await newsOf()).toEqual({ kind: 'review_done', week });
  });

  it('never keeps the workout waiting, whichever was asked for first', async () => {
    const source = openOn(days.review);
    const shown: string[] = [];
    const ask = (page: 'today' | 'today_review') =>
      source.read({ page }).then(() => shown.push(page));
    await Promise.all([ask('today_review'), ask('today')]);
    expect(shown).toEqual(['today', 'today_review']);
  });

  it('compares each lift with the week before', async () => {
    const { lifts, attendance } = await view(openOn(days.review), { page: 'week_review' });
    expect(attendance).toEqual({ done: 3, planned: 3, sets: 27 });
    expect(lifts.map(({ way }) => way)).toEqual(['same', 'same', 'same']);
  });

  it('is not there before a week is over', async () => {
    const source = openOn(days.first);
    expect(await source.read({ page: 'week_review' })).toEqual({ kind: 'none' });
  });
});

describe('the next block', () => {
  const proposed = (source: PlannerSource) => view(source, { page: 'next_block' });
  async function choicesOf(source: PlannerSource) {
    const offer = (await proposed(source)).offers.find(({ kind }) => kind === 'change_priority');
    if (offer?.kind !== 'change_priority') throw new Error('no priority to change');
    return offer;
  }

  it('takes every area it offers to put first, and stores it with the yes', async () => {
    const { ref, choices } = await choicesOf(openOn(days.end));
    expect(choices).toEqual(['back', 'legs', 'shoulders', 'arms']);
    for (const to of choices) {
      const source = openOn(days.end);
      const store = storeOf(source);
      const rolled = await rollOver(coachState({ exercises }, storeOf(openOn(days.end))), {
        changePriority: { ref, to },
      });
      expect(rolled.draftId).not.toBeNull();
      await done(source, { kind: 'take_offer', offer: { kind: 'change_priority', ref, to } });
      const held = (await store.listPriorities(LOCAL_USER_ID)).map((one) => [one.ref, one.level]);
      await done(source, { kind: 'approve_next_block' });
      const now = (await store.listPriorities(LOCAL_USER_ID)).map((one) => [one.ref, one.level]);
      expect(held).toEqual([['chest', 'specialize']]);
      expect(now.sort()).toEqual(
        [
          ['chest', 'maintain'],
          [to, 'specialize'],
        ].sort(),
      );
    }
  });

  it('keeps every other offer when one is undone', async () => {
    const source = openOn(days.end);
    const offers = (await proposed(source)).offers.map(({ kind }) => kind);
    await done(source, { kind: 'take_offer', offer: { kind: 'light_block' } });
    await done(source, { kind: 'take_offer', offer: { kind: 'days', to: 4 } });
    await done(source, { kind: 'undo_offer', offer: { kind: 'light_block' } });
    const { headlines, draft } = await proposed(source);
    expect(offers).toEqual(expect.arrayContaining(['light_block', 'days']));
    expect(headlines.flatMap(({ taken }) => taken ?? [])).toEqual([{ kind: 'days', to: 4 }]);
    expect(draft.weeks[0]!.days).toHaveLength(4);
  });

  it('is refused when it is not the one that was shown', async () => {
    const source = openOn(days.end);
    await proposed(source);
    const other = reopen(source);
    await proposed(other);
    await done(other, { kind: 'take_offer', offer: { kind: 'days', to: 4 } });
    const result = await send(source, { kind: 'approve_next_block' });
    expect(result).toMatchObject({ outcome: 'refused', why: { code: 'DRAFT_OUT_OF_DATE' } });
  });

  it('is the block that follows, once it is approved', async () => {
    const source = openOn(days.end);
    const { draft } = await proposed(source);
    await done(source, { kind: 'approve_next_block' });
    const why = draft.weeks.flatMap(({ days: d }) =>
      d.flatMap(({ lifts }) => lifts.map(({ reason }) => reason)),
    );
    expect((await rowsOfLastBlock(source)).map(({ reason }) => reason)).toEqual(why);
    expect(why).not.toContain(null);
    expect(await proposed(source)).toMatchObject({ isApproved: true, offers: [] });
    const { news } = await view(source, { page: 'today' });
    expect(news).toMatchObject([
      { kind: 'next_block_set', block: { startsOn: draft.startsOn, name: draft.name } },
    ]);
  });

  it('opens in Build a block', async () => {
    const source = openOn(days.end);
    const { draft } = await proposed(source);
    await done(source, { kind: 'edit_next_block' });
    const open = await view(source, { page: 'draft' });
    expect(open.weeks.length).toBe(draft.weeks.length);
    await done(source, { kind: 'approve_draft' });
    expect((await proposed(source)).isApproved).toBe(true);
  });

  it('shows how the block that ended went', async () => {
    const { attendance, gains } = await view(openOn(days.end), { page: 'block_end' });
    expect(attendance).toEqual({ done: 9, planned: 9, sets: 81 });
    expect(gains).toHaveLength(3);
  });
});

/** A store that fails when a decision is written. */
const failing = (tx: SessionStore): SessionStore =>
  Object.create(tx, {
    transaction: {
      value: <T>(fn: (inner: SessionStore) => Promise<T>) =>
        tx.transaction((inner) => fn(failing(inner))),
    },
    putAdvisoryDecision: { value: () => Promise.reject(new Error('disk full')) },
  }) as SessionStore;

describe('an answer', () => {
  it('leaves nothing behind when it breaks half way, and is not called done', async () => {
    const source = openOn(days.workout);
    const store = storeOf(source);
    const transaction = store.transaction.bind(store);
    store.transaction = (fn) => transaction((tx) => fn(failing(tx)));
    const answer = { kind: 'skip_day', dayId: 'week-3-fri' } as const;
    const broke = await source.answer(answer, 'same-tap');
    store.transaction = transaction;

    expect(broke).toEqual({ outcome: 'unknown' });
    expect(await source.answer(answer, 'same-tap')).toEqual({ outcome: 'done' });
  });

  it('waits for the one before it', async () => {
    const source = openOn(days.workout);
    const row = { dayId: 'week-3-wed', rowId: 'week-3-wed-3' };
    const set = { reps: 10, load: null, repsLeft: null };
    await Promise.all([
      done(source, { kind: 'log_set', ...row, set }),
      view(source, { page: 'today' }),
      done(source, { kind: 'log_set', ...row, set }),
      view(source, { page: 'build' }),
    ]);
    expect((await workoutOf(source)).lifts[2]!.logged).toHaveLength(2);
  });

  it('about a lift on the units logs nothing by hand', async () => {
    const source = openOn(days.workout);
    const set = { reps: 10, load: null, repsLeft: null };
    const row = { dayId: 'week-3-wed', rowId: 'week-3-wed-1' };
    const result = await send(source, { kind: 'log_set', ...row, set });
    expect(result).toMatchObject({ outcome: 'refused', why: { code: 'done_on_units' } });
  });
});
