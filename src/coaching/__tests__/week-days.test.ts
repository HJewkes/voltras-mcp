import { describe, expect, it } from 'vitest';

import { addDays } from '../../plan/block-calendar.js';
import type {
  DoneDay,
  LiftHistory,
  PlannedDay,
  PlannedLift,
  PlannedWeek,
  WeekChange,
  WeekInput,
  Weekday,
} from '../types.js';
import { missedDays, proposeDayChanges, skipCost } from '../week-days.js';
import { checkWeek } from './sim/checks/index.js';
import { fixedRules } from './sim/fixed-rules.js';
import { simMovementOf } from './sim/lift-facts.js';
import { lifterNamed, type Lifter, type LifterName } from './sim/lifters.js';
import { dayOffset } from './sim/plan-view.js';
import { runYear, type WeekAsked } from './sim/year.js';

const MONDAY = '2030-01-07';
const dateIn = (weekday: Weekday, startsOn = MONDAY): string =>
  addDays(startsOn, dayOffset(weekday));

const CHEST = ['cable-chest-press', 'cable-tricep-pushdown'];
const LEGS = ['cable-squat', 'cable-romanian-deadlift'];
const BACK = ['cable-row'];
const ARMS = ['cable-bicep-curl'];

const row = (exerciseId: string, rowId: string, sets: number): PlannedLift => ({
  rowId,
  exerciseId,
  sets,
  repsLow: 8,
  repsHigh: 12,
  rir: 2,
  restSec: 120,
  weight: null,
});

const day = (weekday: Weekday | null, lifts: readonly string[], sets = 3): PlannedDay => {
  const dayId = `day-${weekday ?? 'any'}-${lifts[0] ?? 'rest'}`;
  return {
    dayId,
    weekday,
    name: 'Lifts',
    lifts: lifts.map((id) => row(id, `${dayId}/${id}`, sets)),
  };
};

const weekOf = (days: readonly PlannedDay[], index = 1): PlannedWeek => ({
  index,
  startsOn: addDays(MONDAY, (index - 1) * 7),
  easy: false,
  days,
});

interface Asked {
  readonly days: readonly PlannedDay[];
  readonly today: Weekday;
  /** The planned days that were trained, each on its own weekday unless `on` says another. */
  readonly trained?: readonly { readonly day: PlannedDay; readonly on?: Weekday }[];
  readonly more?: Partial<WeekInput>;
}

function historyOf(trained: NonNullable<Asked['trained']>): LiftHistory[] {
  return trained.flatMap(({ day: done, on }) =>
    done.lifts.map(({ exerciseId }) => ({
      exerciseId,
      units: 'separate',
      trend: { trend: 'too_little_history', slopeLbsPerWeek: null, windowDays: 0 },
      sessions: [
        {
          sessionId: `s-${done.dayId}`,
          on: dateIn(on ?? done.weekday ?? 'Monday'),
          top: { lbs: 40, scale: 'each_unit' },
          sets: [{ id: `set-${exerciseId}` }],
        },
      ],
    })),
  ) as unknown as LiftHistory[];
}

function inputOf({ days, today, trained = [], more = {} }: Asked): WeekInput {
  const on = dateIn(today);
  return {
    today: on,
    tier: 'intermediate',
    tierConfidence: 'confident',
    tierSource: 'declared',
    priorities: [],
    gear: null,
    avoid: null,
    returning: null,
    trainingDays: [],
    lifts: historyOf(trained),
    pastBlocks: [],
    plan: [weekOf(days)],
    finished: 0,
    done: trained.map(({ day: one, on: moved }) => ({
      dayId: one.dayId,
      sessionId: `s-${one.dayId}`,
      on: dateIn(moved ?? one.weekday ?? 'Monday'),
    })),
    reports: [],
    fatigue: {
      muscles: [],
      tier: { tier: 'intermediate', confidence: 'confident' },
      currentWeekIsDeload: false,
      reEntryActive: false,
      priorDecisions: [],
      now: new Date(`${on}T12:00:00.000Z`),
    },
    answered: [],
    ...more,
  };
}

const ask = (asked: Asked) => proposeDayChanges(inputOf(asked));

const brief = (changes: readonly WeekChange[]): string[] =>
  changes.map((change) =>
    change.kind === 'move_day' ? `${change.dayId} to ${change.to}` : change.kind,
  );

const monday = day('Monday', CHEST);

describe('a missed day with a free day left', () => {
  it('is offered the next free day', () => {
    const { changes } = ask({ days: [monday, day('Friday', LEGS)], today: 'Tuesday' });

    expect(brief(changes)).toEqual([`${monday.dayId} to ${dateIn('Tuesday')}`]);
  });

  it('is never put on a day that has a workout, planned or done', () => {
    const outside: DoneDay = { dayId: null, sessionId: 's-outside', on: dateIn('Tuesday') };
    const { changes } = ask({
      days: [monday, day('Wednesday', LEGS)],
      today: 'Tuesday',
      more: { done: [outside] },
    });

    expect(brief(changes)).toEqual([`${monday.dayId} to ${dateIn('Thursday')}`]);
  });

  it('passes over a free day beside the same muscles for a later one that is not', () => {
    const { changes } = ask({ days: [monday, day('Wednesday', CHEST)], today: 'Tuesday' });

    expect(brief(changes)).toEqual([`${monday.dayId} to ${dateIn('Friday')}`]);
    expect(changes[0].reason.code).toBe('missed_day_moves');
  });

  it('says so when only a day beside the same muscles is left', () => {
    const { changes } = ask({
      days: [monday, day('Friday', LEGS), day('Saturday', CHEST)],
      today: 'Friday',
    });

    expect(brief(changes)).toEqual([`${monday.dayId} to ${dateIn('Sunday')}`]);
    expect(changes[0].reason.code).toBe('missed_day_moves_beside_same_muscles');
    expect(changes[0].reason.text).toContain('Sunday is next to Saturday (chest, triceps)');
  });

  it('counts what was really lifted yesterday as the day beside it', () => {
    const thursday = day('Thursday', CHEST);
    const { changes } = ask({
      days: [monday, thursday],
      today: 'Friday',
      trained: [{ day: thursday }],
    });

    expect(brief(changes)).toEqual([`${monday.dayId} to ${dateIn('Saturday')}`]);
  });

  it("looks past Sunday to next week's Monday", () => {
    const days = [monday, day('Saturday', LEGS)];
    const { changes } = ask({
      days,
      today: 'Sunday',
      more: { plan: [weekOf(days), weekOf([day('Monday', CHEST)], 2)] },
    });

    expect(changes[0].reason.text).toContain('Sunday is next to next Monday (chest, triceps)');
  });

  it('gives two missed days two different dates', () => {
    const { changes } = ask({ days: [monday, day('Tuesday', BACK)], today: 'Wednesday' });

    const dates = changes.map((change) => (change.kind === 'move_day' ? change.to : null));
    expect(dates).toEqual([dateIn('Wednesday'), dateIn('Thursday')]);
  });

  it('leaves a date for a planned day that has no weekday yet', () => {
    const { changes } = ask({ days: [monday, day(null, LEGS)], today: 'Sunday' });

    expect(brief(changes)).toEqual(['drop_day']);
  });
});

describe('a missed day with no room', () => {
  it('is dropped, with the sets it costs, and nothing goes to another day', () => {
    const { changes } = ask({
      days: [monday, day('Saturday', LEGS), day('Sunday', BACK)],
      today: 'Saturday',
    });

    expect(brief(changes)).toEqual(['drop_day']);
    expect(changes[0].reason.code).toBe('missed_day_drops_no_free_day');
    expect(changes[0].reason.text).toContain(
      'Skipping it costs 6 sets. By muscle: chest 3, triceps 3.',
    );
  });

  it('is dropped when moving it would take the last day off', () => {
    const others = (['Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const).map(
      (weekday) => day(weekday, ARMS, 1),
    );
    const missed = day('Monday', LEGS);
    const walkIn: DoneDay = { dayId: null, sessionId: 's-outside', on: dateIn('Monday') };
    const asked = (done: readonly DoneDay[]) =>
      ask({ days: [missed, ...others], today: 'Tuesday', more: { done } }).changes;

    expect(brief(asked([]))).toEqual([`${missed.dayId} to ${dateIn('Sunday')}`]);
    expect(asked([walkIn])[0].reason.code).toBe('missed_day_drops_keeps_day_off');
  });

  it('is dropped when its own day would put a muscle on too many days', () => {
    const second = { ...day('Monday', ['cable-squat']), dayId: 'second-monday' };
    const { changes } = ask({
      days: [day('Monday', ['cable-squat']), second, day('Thursday', ['cable-squat'])],
      today: 'Friday',
      trained: [{ day: second }, { day: day('Thursday', ['cable-squat']) }],
    });

    expect(changes[0].reason.code).toBe('missed_day_drops_breaks_plan_checks');
  });
});

describe('what counts as missed', () => {
  it('is not a workout that was started and ended with no set done', () => {
    const { changes, kept } = ask({
      days: [monday],
      today: 'Tuesday',
      more: { done: [{ dayId: monday.dayId, sessionId: 's-empty', on: MONDAY }] },
    });

    expect([changes, kept]).toEqual([[], []]);
  });

  it('is not today, and not a day trained on another date', () => {
    const friday = day('Friday', LEGS);
    const { changes } = ask({
      days: [monday, day('Wednesday', BACK), friday],
      today: 'Wednesday',
      trained: [{ day: monday, on: 'Tuesday' }],
    });

    expect(changes).toEqual([]);
  });

  it('takes a day with no weekday only once its week is over', () => {
    const week = weekOf([day(null, LEGS), day('Monday', [])]);

    expect(missedDays(week, [], dateIn('Sunday'))).toEqual([]);
    expect(missedDays(week, [], addDays(MONDAY, 7))).toEqual([week.days[0]]);
  });

  it('leaves the loads alone: only day changes, and the reason is said', () => {
    const { changes, kept } = ask({ days: [monday, day('Friday', LEGS)], today: 'Tuesday' });

    expect(changes.every(({ kind }) => kind === 'move_day' || kind === 'drop_day')).toBe(true);
    expect(kept.map(({ code }) => code)).toEqual(['missed_day_keeps_loads']);
  });

  it('asks about the whole week, not each day, when a week ends untrained', () => {
    const days = [monday, day('Friday', LEGS)];
    const more = { today: addDays(MONDAY, 7) };
    const { changes, kept } = ask({ days, today: 'Sunday', more });

    expect(changes).toEqual([]);
    expect(kept.map(({ code }) => code)).toEqual(['whole_week_missed']);
  });
});

describe('an answer', () => {
  const asked: Asked = { days: [monday, day('Friday', LEGS)], today: 'Tuesday' };
  const firstKey = (): string => ask(asked).changes[0].key;

  it('of no is final for that missed day, on later days too', () => {
    const more: Partial<WeekInput> = { answered: [{ key: firstKey(), response: 'declined' }] };

    expect(ask({ ...asked, more }).changes).toEqual([]);
    expect(ask({ ...asked, today: 'Sunday', more }).changes).not.toContainEqual(
      expect.objectContaining({ dayId: monday.dayId }),
    );
  });

  it('of yes lets the day be offered again when its new date is missed too', () => {
    const moved = { ...monday, weekday: 'Tuesday' as const };
    const { changes } = ask({
      days: [moved, day('Friday', LEGS)],
      today: 'Wednesday',
      more: { answered: [{ key: firstKey(), response: 'accepted' }] },
    });

    expect(brief(changes)).toEqual([`${monday.dayId} to ${dateIn('Wednesday')}`]);
    expect(changes[0].key).not.toBe(firstKey());
  });

  it('rests on the rows as they were: an edited day has another fingerprint', () => {
    const edited = ask({ ...asked, days: [day('Monday', CHEST, 4), day('Friday', LEGS)] });

    expect(edited.changes[0].key).toBe(firstKey());
    expect(edited.changes[0].basedOn).not.toBe(ask(asked).changes[0].basedOn);
  });
});

describe('the cost of a skip', () => {
  it('counts a lift for each muscle it targets, and once in the total', () => {
    const { sets, byMuscle } = skipCost(day('Monday', BACK, 4));

    expect(sets).toBe(4);
    expect([...byMuscle]).toEqual([
      ['lats', 4],
      ['upper_back', 4],
    ]);
  });

  it('says which lifts it could not place', () => {
    const { unknowns } = ask({ days: [day('Monday', ['made-up-lift'])], today: 'Tuesday' });
    expect(unknowns.map(({ field }) => field)).toEqual(['muscles/made-up-lift']);
  });
});

// --- simulated weeks, asked again on each of their days ---

const WEEKS = 20;

/** The week after `before`, as the coach would have seen it on one of its days. */
function midWeek(before: WeekAsked, after: WeekAsked, today: string): WeekInput {
  const { done, lifts, plan } = after.input;
  return {
    ...before.input,
    today,
    plan,
    done: done.filter(({ on }) => on < today),
    lifts: lifts.map((lift) => ({
      ...lift,
      sessions: lift.sessions.filter(({ on }) => on < today),
    })),
  };
}

function midWeeks(lifter: Lifter, seed: number): WeekInput[] {
  const { proposals } = runYear(lifter, fixedRules, { seed, weeks: WEEKS });
  return proposals.slice(1).flatMap((after, at) => {
    const before = proposals[at];
    if (after.input.finished !== before.input.finished + 1) return [];
    const monday = addDays(before.input.today, 1);
    return Array.from({ length: 7 }, (_, offset) =>
      midWeek(before, after, addDays(monday, offset)),
    );
  });
}

describe('simulated weeks with one day in four missed', () => {
  const NAMES: LifterName[] = ['beginner', 'intermediate-four-days', 'shared-bar'];

  it.each(NAMES)('pass every check in any mix of answers, for %s', (name) => {
    const lifter = { ...lifterNamed(name), attendance: { missRate: 0.25, breaks: [] } };
    const cases = [1, 2].flatMap((seed) =>
      midWeeks(lifter, seed).map((input) => ({
        input,
        proposal: proposeDayChanges(input),
        movementOf: simMovementOf,
      })),
    );
    const kinds = new Set(cases.flatMap(({ proposal }) => proposal.changes.map((c) => c.kind)));

    expect(kinds).toContain('move_day');
    expect(cases.flatMap(checkWeek)).toEqual([]);
  });
});
