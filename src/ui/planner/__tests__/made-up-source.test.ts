// MUTATION CONTROL: `made-up-source.test.mutations.json`.

import { describe, expect, it } from 'vitest';

import { createMadeUpSource, type Keeper } from '../made-up/source.js';
import { MADE_UP_DAYS, type MadeUpDay } from '../made-up/year.js';
import type { PlannerSource } from '../source.js';
import type { BlockAnswers, DraftView, PlannerAnswer, PlannerQuery, ViewOf } from '../types.js';
import { describePlannerSource } from './planner-source-contract.js';

interface Opened {
  readonly day: MadeUpDay;
  readonly keeper: Keeper;
}
const opened = new WeakMap<PlannerSource, Opened>();

function open({ day, keeper }: Opened): PlannerSource {
  const source = createMadeUpSource(day, keeper);
  opened.set(source, { day, keeper });
  return source;
}
function inMemory(text: string | null = null): Keeper {
  let kept = text;
  return { read: () => kept, write: (next) => void (kept = next) };
}
const openOn = (day: MadeUpDay): PlannerSource => open({ day, keeper: inMemory() });

describePlannerSource('the made-up year', {
  workoutDay: () => openOn('workout'),
  reviewDay: () => openOn('rest'),
  blockEnd: () => openOn('end'),
  missedDay: () => openOn('missed'),
  oldDumbbells: () =>
    open({ day: 'workout', keeper: inMemory('{"format":3,"given":{"saidBasis":{}}}') }),
  reopen: (source) => open(opened.get(source)!),
});

async function view<Q extends PlannerQuery>(source: PlannerSource, query: Q): Promise<ViewOf<Q>> {
  const read = await source.read(query);
  if (read.kind === 'none') throw new Error(`nothing to read for ${query.page}`);
  return read.view;
}
let taps = 0;
const send = (source: PlannerSource, answer: PlannerAnswer) =>
  source.answer(answer, `tap-${(taps += 1)}`);

describe('the made-up year', () => {
  it.each(Object.keys(MADE_UP_DAYS) as MadeUpDay[])('has every page on the %s day', async (day) => {
    const source = openOn(day);
    const { blocks } = await view(source, { page: 'program' });
    for (const { blockId } of blocks) await view(source, { page: 'block', blockId });
    for (const page of ['today', 'build', 'progress', 'calendar', 'records', 'muscles'] as const) {
      await view(source, { page });
    }
    const { goals } = await view(source, { page: 'goals' });
    const { days } = await view(source, { page: 'bodyweight' });
    expect([blocks.length, goals.length]).toEqual([10, 3]);
    expect(days.at(-1)!.on <= MADE_UP_DAYS[day]).toBe(true);
  });

  it('carries three meanings of a number on one day', async () => {
    const { workout } = await view(openOn('workout'), { page: 'today' });
    const { weeks } = await view(openOn('workout'), { page: 'block', blockId: 'b9' });
    const lifts = [...workout!.lifts, ...weeks.flatMap((w) => w.days.flatMap((d) => d.lifts))];
    const reads = new Set(lifts.flatMap(({ load }) => ('reads' in load ? [load.reads] : [])));
    expect(reads).toEqual(new Set(['each_unit', 'bar_total', 'each_dumbbell']));
    expect(workout!.lifts.map(({ load }) => load.kind)).toEqual(Array(5).fill('known'));
  });

  it('comes back from a break at 80% with no dumbbells', async () => {
    const { workout, news } = await view(openOn('back'), { page: 'today' });
    expect(news[0]).toMatchObject({ kind: 'back_after_break', daysOff: 16 });
    expect(workout!.lifts[0]!.load).toMatchObject({ lbs: 105, from: { rule: 'return_window' } });
    expect(workout!.lifts.some(({ lift }) => lift.freeWeight !== null)).toBe(false);
  });

  it('leaves easy weeks out of records', async () => {
    const { days } = await view(openOn('end'), { page: 'lift', exerciseId: 'chest-press' });
    expect(days.at(-1)).toMatchObject({ isEasy: true, isRecord: false });
  });

  it.each(['not json', '{"format":0,"given":{"isWeekSettled":true}}'])(
    'starts fresh from answers it cannot read: %s',
    async (text) => {
      const source = open({ day: 'rest', keeper: inMemory(text) });
      expect((await view(source, { page: 'week_review' })).isSettled).toBe(false);
    },
  );
});

describe('a made-up draft', () => {
  const answersOf = async (source: PlannerSource): Promise<BlockAnswers> =>
    (await view(source, { page: 'build' })).answers;
  const draftOf = (source: PlannerSource): Promise<DraftView> => view(source, { page: 'draft' });
  async function drafted(change: Partial<BlockAnswers> = {}): Promise<PlannerSource> {
    const source = openOn('workout');
    const answers = { ...(await answersOf(source)), ...change };
    await send(source, { kind: 'answer_block', answers });
    await send(source, { kind: 'make_draft' });
    return source;
  }
  const namesIn = ({ weeks }: DraftView): string[] =>
    weeks[0]!.days.flatMap(({ lifts }) => lifts.map(({ lift }) => lift.exerciseId));

  it('asks for the gear instead of guessing it', async () => {
    const source = await drafted({ gear: null });
    const { preview } = await view(source, { page: 'build' });
    expect(preview).toMatchObject({ needs: [{ field: 'gear' }] });
    expect(await source.read({ page: 'draft' })).toEqual({ kind: 'none' });
  });

  it('cannot be used until the movements to avoid are answered', async () => {
    const source = await drafted({ avoid: null });
    expect((await draftOf(source)).blockedBy).not.toBeNull();
    expect((await send(source, { kind: 'approve_draft' })).outcome).toBe('refused');
  });

  it('leaves out an avoided movement and a bar that is not there', async () => {
    const gear = { units: 1, bar: false, freeWeights: [] } as const;
    const names = namesIn(await draftOf(await drafted({ gear, avoid: ['row'] })));
    expect(names.length).toBeGreaterThan(0);
    expect(names).not.toEqual(expect.arrayContaining(['row']));
    expect(names).not.toEqual(expect.arrayContaining(['squat']));
  });

  it('leaves out what needs a thing the lifter does not have, and says what is then missing', async () => {
    const attachments = { handle: false, bench: false, rope: true, straight_bar: true };
    const draft = await draftOf(await drafted({ attachments }));
    const names = namesIn(draft);

    expect(names).toContain('pulldown');
    expect(names.filter((id) => ['chest-press', 'one-arm-row', 'db-incline'].includes(id))).toEqual(
      [],
    );
    expect(draft.gaps).toEqual([expect.stringContaining('chest')]);
  });

  it('asks about a bench on the one lift that needs it', async () => {
    const { weeks } = await draftOf(await drafted());
    const open = weeks[0]!.days.flatMap(({ lifts }) =>
      lifts.filter(({ unconfirmed }) => unconfirmed.length > 0),
    );
    expect(open.map(({ lift, unconfirmed }) => [lift.exerciseId, unconfirmed])).toEqual([
      ['db-incline', [['bench']]],
    ]);
  });

  it('has no number in any week for a lift with no history', async () => {
    const { weeks } = await draftOf(await drafted());
    const kinds = weeks.map(
      ({ days }) => days[2]!.lifts.find(({ lift }) => lift.exerciseId === 'db-incline')!.load.kind,
    );
    expect(kinds).toEqual([
      'find_it',
      'after_week_one',
      'after_week_one',
      'after_week_one',
      'after_week_one',
    ]);
  });

  it('marks what you changed, and becomes the next block when you use it', async () => {
    const source = await drafted();
    const row = (await draftOf(source)).weeks[0]!.days[0]!.lifts[0]!;
    const load = { lbs: 145, scale: 'each_unit', reads: 'each_unit' } as const;
    const { rowId } = row;
    await send(source, { kind: 'edit_draft', rowId, edit: { kind: 'load', load } });
    const changed = (await draftOf(source)).weeks[0]!.days[0]!.lifts[0]!;
    await send(source, { kind: 'approve_draft' });

    const { weeks } = await view(source, { page: 'block', blockId: 'b10' });
    expect(changed).toMatchObject({ isChanged: true, load: { kind: 'chosen', lbs: 145 } });
    expect(weeks[0]!.days[0]!.lifts[0]!.load).toEqual(changed.load);
  });

  it('refuses an odd total on a shared bar', async () => {
    const source = await drafted();
    const lifts = (await draftOf(source)).weeks[0]!.days.flatMap((day) => day.lifts);
    const { rowId } = lifts.find(({ lift }) => lift.exerciseId === 'squat')!;
    const load = { lbs: 187, scale: 'bar_total', reads: 'bar_total' } as const;
    const result = await send(source, { kind: 'edit_draft', rowId, edit: { kind: 'load', load } });
    expect(result.outcome).toBe('refused');
  });
});

describe('the end of a made-up block', () => {
  it('judges each goal, then offers the next block', async () => {
    const source = openOn('end');
    const { goals, attendance } = await view(source, { page: 'block_end' });
    await send(source, { kind: 'approve_next_block' });

    expect(goals.map(({ verdict }) => verdict)).toEqual(['met', 'missed', 'met']);
    expect(attendance).toMatchObject({ done: 24, planned: 24 });
    expect((await view(source, { page: 'next_block' })).isApproved).toBe(true);
    expect((await view(source, { page: 'today' })).news[0]!.kind).toBe('next_block_set');
  });

  it('puts every offer that was taken into one proposal, then into the plan', async () => {
    const source = openOn('end');
    await send(source, { kind: 'take_offer', offer: { kind: 'light_block' } });
    await send(source, { kind: 'take_offer', offer: { kind: 'days', to: 5 } });
    const { draft, offers, headlines } = await view(source, { page: 'next_block' });
    await send(source, { kind: 'approve_next_block' });
    const { weeks } = await view(source, { page: 'block', blockId: 'b10' });

    expect(draft.weeks.map(({ days, isEasy }) => [days.length, isEasy])).toEqual([
      [5, false],
      [5, false],
      [5, false],
    ]);
    expect(offers.map(({ kind }) => kind)).toEqual(['change_priority']);
    expect(headlines.map(({ reason }) => reason.code).slice(0, 2)).toEqual([
      'offer_light_block',
      'offer_more_days',
    ]);
    expect(headlines.map(({ taken }) => taken)).toEqual([
      { kind: 'light_block' },
      { kind: 'days', to: 5 },
      null,
      null,
    ]);
    expect(weeks.map(({ kind }) => kind)).toEqual(['normal', 'normal', 'normal']);
  });

  it('undoes one taken offer and keeps the other', async () => {
    const source = openOn('end');
    await send(source, { kind: 'take_offer', offer: { kind: 'light_block' } });
    await send(source, { kind: 'take_offer', offer: { kind: 'days', to: 5 } });
    await send(source, { kind: 'undo_offer', offer: { kind: 'light_block' } });
    const { draft, offers } = await view(source, { page: 'next_block' });

    expect(draft.weeks.map(({ days }) => days.length)).toEqual([5, 5, 5, 5, 5]);
    expect(offers.map(({ kind }) => kind)).toEqual(['light_block', 'change_priority']);
  });

  it('puts another muscle first only once the block is used', async () => {
    const source = openOn('end');
    const offer = { kind: 'change_priority', ref: 'back', to: 'legs' } as const;
    await send(source, { kind: 'take_offer', offer });
    const { headlines } = await view(source, { page: 'next_block' });
    const before = (await view(source, { page: 'build' })).answers.first;
    await send(source, { kind: 'approve_next_block' });

    expect(headlines.map(({ title }) => title)).toContain('Legs first, not back');
    expect(headlines.map(({ title }) => title)).not.toContain('Chest and back still come first');
    expect(before).toEqual(['chest', 'back']);
    expect((await view(source, { page: 'build' })).answers.first).toEqual(['chest', 'legs']);
  });

  it('puts nothing first that already is', async () => {
    const source = openOn('end');
    const offer = { kind: 'change_priority', ref: 'back', to: 'chest' } as const;
    const result = await send(source, { kind: 'take_offer', offer });

    expect(result).toMatchObject({ outcome: 'refused', why: { code: 'ALREADY_FIRST' } });
  });

  it('undoes no offer after the next block is approved', async () => {
    const source = openOn('end');
    await send(source, { kind: 'take_offer', offer: { kind: 'light_block' } });
    await send(source, { kind: 'approve_next_block' });
    const late = await send(source, { kind: 'undo_offer', offer: { kind: 'light_block' } });

    expect(late.outcome).toBe('refused');
  });

  it('takes no offer after the next block is approved', async () => {
    const source = openOn('end');
    await send(source, { kind: 'approve_next_block' });
    const late = await send(source, { kind: 'take_offer', offer: { kind: 'light_block' } });

    expect(late.outcome).toBe('refused');
    expect((await view(source, { page: 'next_block' })).offers).toEqual([]);
  });
});
