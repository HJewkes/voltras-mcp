// A check that cannot fail is worth nothing, so each of the nine is shown a plan built to break it.
// Every case starts from a real draft or week that passes, and changes one thing.

import { beforeAll, describe, expect, it } from 'vitest';

import { addDays } from '../../../../plan/block-calendar.js';
import type { CoachNumberKey } from '../../../numbers.js';
import type {
  BlockDraft,
  DraftLift,
  DraftWeek,
  KnownLoad,
  LiftHistory,
  Load,
  PlannedLift,
  ProjectedLoad,
  Reason,
  WeekChange,
} from '../../../types.js';
import { draftCases, checkYear, weekCases } from '../cases.js';
import { fixedRules } from '../fixed-rules.js';
import { lifterNamed, type LifterName } from '../lifters.js';
import { breakOn } from '../return-limit.js';
import type { CoachRules } from '../rules.js';
import { runYear } from '../year.js';
import { mixesOf } from './change-mixes.js';
import { checkDraft, checkSameAnswer, checkWeek } from './index.js';
import type { CheckNumber, DraftCase, Finding, WeekCase } from './index.js';

const PRESS = 'cable-chest-press';
const ROW = 'cable-row';
const PULLDOWN = 'cable-lat-pulldown';

const yearOf = (name: LifterName, weeks: number, rules: CoachRules = fixedRules) =>
  runYear(lifterNamed(name), rules, { seed: 1, weeks });

const textsOf = (check: CheckNumber, findings: readonly Finding[]): string =>
  findings
    .filter((finding) => finding.check === check)
    .map(({ where, text }) => `${where}: ${text}`)
    .join('\n');

// --- one change to a passing case ---

interface At {
  readonly week?: number;
  readonly weekday?: string;
  readonly lift?: string;
}

const editWeeks = (base: DraftCase, edit: (week: DraftWeek) => DraftWeek): DraftCase => ({
  ...base,
  draft: { ...base.draft, weeks: base.draft.weeks.map(edit) },
});

function editLifts(base: DraftCase, at: At, edit: (lift: DraftLift) => DraftLift[]): DraftCase {
  return editWeeks(base, (week) => ({
    ...week,
    days: week.days.map((day) => {
      const here =
        (at.week ?? week.index) === week.index && (at.weekday ?? day.weekday) === day.weekday;
      const lifts = day.lifts.flatMap((lift) =>
        here && (at.lift ?? lift.exerciseId) === lift.exerciseId ? edit(lift) : [lift],
      );
      return { ...day, lifts };
    }),
  }));
}

const withLift = (base: DraftCase, at: At, change: Partial<DraftLift>): DraftCase =>
  editLifts(base, at, (lift) => [{ ...lift, ...change }]);

const withDraft = (base: DraftCase, change: Partial<BlockDraft>): DraftCase => ({
  ...base,
  draft: { ...base.draft, ...change },
});

const withInput = (base: DraftCase, change: Partial<DraftCase['input']>): DraftCase => ({
  ...base,
  input: { ...base.input, ...change },
});

const withChanges = (base: WeekCase, changes: readonly WeekChange[]): WeekCase => ({
  ...base,
  proposal: { ...base.proposal, changes },
});

function openingLoad(base: DraftCase, exerciseId: string): KnownLoad {
  const lifts = base.draft.weeks[0].days.flatMap((day) => day.lifts);
  const load = lifts.find((lift) => lift.exerciseId === exerciseId)?.load;
  if (load?.kind !== 'known') throw new Error(`${exerciseId} opens on no known load`);
  return load;
}

const projected = (lbs: number): ProjectedLoad => ({ kind: 'projected', lbs, scale: 'each_unit' });

// --- passing cases ---

let first: DraftCase;
let steady: DraftCase;
let bar: DraftCase;
let oneUnit: DraftCase;
let avoider: DraftCase;
let back: DraftCase;
let beginner: DraftCase;
let week: WeekCase;
let returnWeek: WeekCase;
let loadChange: Extract<WeekChange, { kind: 'load' }>;

beforeAll(() => {
  [first, steady] = draftCases(yearOf('intermediate-four-days', 5));
  [, bar] = draftCases(yearOf('shared-bar', 5));
  [, oneUnit] = draftCases(yearOf('one-unit', 5));
  [, avoider] = draftCases(yearOf('avoids-overhead-pressing', 5));
  [, beginner] = draftCases(yearOf('beginner', 7));
  const away = yearOf('returns-after-six-weeks', 16);
  back = draftCases(away).find(({ input }) => input.returning?.phase === 'in_gap') as DraftCase;
  returnWeek = weekCases(away).find(({ input }) => input.fatigue.reEntryActive) as WeekCase;
  week = weekCases(yearOf('stalls-on-one-lift', 2))[0];
  loadChange = week.proposal.changes.find((c) => c.kind === 'load') as typeof loadChange;
});

describe('the cases the breaks start from', () => {
  it('pass every check as they are', () => {
    const drafts = [first, steady, bar, oneUnit, avoider, back, beginner];

    expect(drafts.flatMap(checkDraft)).toEqual([]);
    expect([week, returnWeek].flatMap(checkWeek)).toEqual([]);
    expect(loadChange.kind).toBe('load');
  });
});

describe('1: plan warnings', () => {
  const priorities = [
    { kind: 'muscle', ref: 'chest', level: 'specialize', blocksHeld: 0 },
  ] as const;
  const gaps = [{ muscle: 'chest', text: 'Only one chest lift fits.' }] as const;

  it('catches a muscle trained on too few days', () => {
    const broken = editLifts(steady, { weekday: 'Monday', lift: PRESS }, () => []);
    expect(textsOf(1, checkDraft(broken))).toContain('muscle_frequency_below_band');
  });

  it('catches a warning in the last week alone', () => {
    const broken = withLift(steady, { week: 4, lift: PRESS }, { sets: 5 });
    expect(textsOf(1, checkDraft(broken))).toContain('week 4: sets_per_exercise_over_tier_ceiling');
  });

  it('catches a beginner whose lifts nearly all change', () => {
    const pastBlocks = beginner.input.pastBlocks.map((block) => ({
      ...block,
      exerciseIds: ['barbell-curl'],
    }));
    const broken = withInput(beginner, { pastBlocks });
    expect(textsOf(1, checkDraft(broken))).toContain('beginner_rotation_over_quarter');
  });

  it('lets the named gap stay only when the draft states the gap and the warning', () => {
    const silent = withInput(steady, { priorities });
    const warnings = [
      { code: 'specialized_muscle_single_exercise', message: 'one lift', muscleGroup: 'chest' },
    ] as const;

    expect(textsOf(1, checkDraft(silent))).toContain('specialized_muscle_single_exercise');
    expect(textsOf(1, checkDraft(withDraft(silent, { gaps })))).not.toBe('');
    expect(textsOf(1, checkDraft(withDraft(silent, { warnings })))).not.toBe('');
    expect(textsOf(1, checkDraft(withDraft(silent, { gaps, warnings })))).toBe('');
  });
});

describe('2: set ceilings and time', () => {
  it('catches too many sets of a lift, where the plan checks are silent for an advanced lifter', () => {
    const broken = withLift(bar, { lift: 'vts-row' }, { sets: 5 });
    const findings = checkDraft(broken);

    expect(textsOf(1, findings)).toBe('');
    expect(textsOf(2, findings)).toContain('5 sets of vts-row, over 4');
  });

  it('catches too many sets for a muscle spread over lifts that each pass', () => {
    const add = (exerciseId: string) => (lift: DraftLift) => ({ ...lift, exerciseId, sets: 3 });
    const broken = editLifts(steady, { weekday: 'Monday', lift: ROW }, (lift) =>
      [ROW, 'cable-single-arm-row', PULLDOWN].map((id) => add(id)(lift)),
    );
    expect(textsOf(2, checkDraft(broken))).toContain('9 sets for lats, over 8');
  });

  it('catches a beginner week over 20 sets for a muscle', () => {
    const broken = editLifts(beginner, { lift: ROW }, (lift) => [
      { ...lift, sets: 5 },
      { ...lift, exerciseId: 'cable-single-arm-row', sets: 3 },
      { ...lift, exerciseId: PULLDOWN, sets: 3 },
    ]);
    expect(textsOf(2, checkDraft(broken))).toMatch(/week 1: \d+ sets for lats, over 20/);
  });

  it('catches a day over the lifter’s own time limit, and over 60 minutes when none is given', () => {
    const short = withInput(steady, { sessionMinutes: 30 });
    const long = withLift(steady, {}, { restSec: 400 });

    expect(textsOf(2, checkDraft(short))).toContain('minutes, over 30');
    expect(textsOf(2, checkDraft(long))).toContain('minutes, over 60');
  });

  it('catches a day that says it is shorter than it is', () => {
    const broken = editWeeks(steady, (w) => ({
      ...w,
      days: w.days.map((day) => ({ ...day, minutes: 10 })),
    }));
    expect(textsOf(2, checkDraft(broken))).toContain('says 10 minutes');
  });
});

describe('3: load caps', () => {
  const setTo = (base: DraftCase, lift: string, lbs: number, at: At = { week: 1 }): string => {
    const load: Load = { ...openingLoad(base, lift), lbs };
    return textsOf(3, checkDraft(withLift(base, { ...at, lift }, { load })));
  };

  it('allows 10 lb per unit over last time and catches 11', () => {
    const { liftedLbs } = openingLoad(steady, PRESS).from;

    expect(setTo(steady, PRESS, liftedLbs + 10)).toBe('');
    expect(setTo(steady, PRESS, liftedLbs + 11)).toContain('one week up');
  });

  it('counts both units on a shared bar', () => {
    const { liftedLbs } = openingLoad(bar, 'vts-row').from;

    expect(setTo(bar, 'vts-row', liftedLbs + 20)).toBe('');
    expect(setTo(bar, 'vts-row', liftedLbs + 22)).toContain('one week up');
  });

  it('catches an odd total on a shared bar', () => {
    const { liftedLbs } = openingLoad(bar, 'vts-row').from;
    expect(setTo(bar, 'vts-row', liftedLbs - 1)).toContain('cannot be set on a unit');
  });

  it('catches a load outside what a unit can be set to', () => {
    expect(setTo(steady, PRESS, 4)).toContain("outside a unit's range");
    expect(setTo(steady, PRESS, 201)).toContain("outside a unit's range");
    expect(setTo(bar, 'vts-row', 402)).toContain("outside a unit's range");
  });

  it('catches one unit’s number marked as the total of a bar', () => {
    const load: Load = { ...openingLoad(bar, 'vts-row'), scale: 'each_unit' };
    const broken = withLift(bar, { lift: 'vts-row' }, { load });
    expect(textsOf(3, checkDraft(broken))).toContain('the lift needs bar_total');
  });

  it('catches an estimate that jumps between weeks 2 and 3', () => {
    const load = projected(openingLoad(steady, PRESS).lbs + 11);
    const broken = withLift(steady, { week: 3, lift: PRESS }, { load });
    expect(textsOf(3, checkDraft(broken))).toContain('week 3');
  });

  it('measures both days of a week from the week before, not from before the block', () => {
    const { lbs } = openingLoad(steady, PRESS);
    const climbing = [2, 3].reduce(
      (base, at) =>
        withLift(base, { week: at, lift: PRESS }, { load: projected(lbs + (at - 1) * 10) }),
      steady,
    );
    expect(textsOf(3, checkDraft(climbing))).toBe('');

    const jump = { week: 3, weekday: 'Thursday', lift: PRESS };
    const broken = withLift(climbing, jump, { load: projected(lbs + 21) });
    expect(textsOf(3, checkDraft(broken))).toContain('week 3 Thursday');
  });

  it('catches a proposed load that jumps', () => {
    const to = { ...loadChange.to, lbs: loadChange.to.from.liftedLbs + 11 };
    expect(textsOf(3, checkWeek(withChanges(week, [{ ...loadChange, to }])))).toContain(
      'one week up',
    );
  });

  it('catches more than the load from before a break, even by a pound', () => {
    const before = openingLoad(back, PRESS).from.liftedLbs;
    const load = projected(before + 1);
    const broken = withLift(back, { week: 4, lift: PRESS }, { load });
    expect(textsOf(3, checkDraft(broken))).toContain('from before the break');
  });
});

describe('4: avoided movements and gear', () => {
  const swapTo = (base: DraftCase, exerciseId: string): string =>
    textsOf(4, checkDraft(withLift(base, { week: 3, lift: PRESS }, { exerciseId })));

  it('catches an avoided movement in one later week', () => {
    expect(swapTo(avoider, 'cable-shoulder-press')).toContain('which the lifter avoids');
    expect(swapTo(steady, 'cable-shoulder-press')).toBe('');
  });

  it('catches a shared-bar lift with one unit', () => {
    expect(swapTo(oneUnit, 'vts-bench-press')).toContain('needs two units and a bar');
  });

  it('catches a free weight the lifter does not have', () => {
    expect(swapTo(steady, 'barbell-bench-press')).toContain('needs a barbell');
  });

  it('catches a lift nobody has tagged, rather than passing it', () => {
    expect(swapTo(steady, 'cable-side-bend')).toContain('has no movement');
  });

  it('catches a swap into an avoided movement', () => {
    const swap: WeekChange = {
      ...loadChange,
      kind: 'swap',
      from: PRESS,
      to: 'cable-shoulder-press',
      load: { kind: 'find_it', start: null, topSetRir: 3 },
    };
    const input = { ...week.input, avoid: ['press_overhead'] as const };
    expect(textsOf(4, checkWeek({ ...withChanges(week, [swap]), input }))).toContain('avoids');
  });
});

describe('5: history behind every number', () => {
  const openOn = (base: DraftCase, load: Load, at: At = { week: 1 }): string =>
    textsOf(5, checkDraft(withLift(base, { ...at, lift: PRESS }, { load })));
  const invented: KnownLoad = {
    kind: 'known',
    lbs: 45,
    scale: 'each_unit',
    from: { rule: 'last_working_sets', on: '2030-01-07', liftedLbs: 45 },
  };

  it('catches 45 lb for a lift never lifted', () => {
    expect(openOn(first, invented)).toContain('nothing was lifted on 2030-01-07');
  });

  it('catches a load that misquotes what was lifted', () => {
    const load = openingLoad(steady, PRESS);
    const from = { ...load.from, liftedLbs: load.from.liftedLbs + 2 };
    expect(openOn(steady, { ...load, from })).toContain('was lifted');
  });

  it('catches an estimate for a lift with no weight yet, and one in week 1', () => {
    expect(openOn(first, projected(45), { week: 2 })).toContain('no known load in week 1');
    expect(openOn(steady, projected(45))).toContain('week 1 opens on an estimate');
  });

  it('catches a test set that starts from a guess', () => {
    const start = { weightLbs: 45, source: 'a guess' };
    expect(openOn(first, { kind: 'find_it', start, topSetRir: 3 })).toContain('test set of 45 lb');
  });

  it('catches a number on a lift whose setup cannot be read', () => {
    const lifts = steady.input.lifts.map((lift): LiftHistory => ({ ...lift, units: 'unreadable' }));
    expect(textsOf(5, checkDraft(withInput(steady, { lifts })))).toContain('cannot be read');
  });

  it('catches a proposed load with no history', () => {
    const broken = withChanges(week, [{ ...loadChange, to: invented }]);
    const input = { ...week.input, lifts: [] };
    expect(textsOf(5, checkWeek({ ...broken, input }))).toContain('nothing was lifted');
  });
});

describe('6: any mix of changes', () => {
  /** Next Monday with the back trained by three lifts, and time to spare. */
  const withBackSets = (sets: Record<string, number>): WeekCase => {
    const plan = week.input.plan.map((w) => ({
      ...w,
      days: w.days.map((day) =>
        w.index === 2 && day.weekday === 'Monday'
          ? { ...day, lifts: day.lifts.flatMap((lift) => backLifts(lift, sets)) }
          : day,
      ),
    }));
    return { ...week, input: { ...week.input, plan, sessionMinutes: 180 } };
  };
  const backLifts = (lift: PlannedLift, sets: Record<string, number>): PlannedLift[] =>
    lift.exerciseId !== ROW
      ? [lift]
      : Object.entries(sets).map(([exerciseId, count]) => ({ ...lift, exerciseId, sets: count }));
  const setsChange = (base: WeekCase, exerciseId: string, from: number, to: number): WeekChange => {
    const monday = base.input.plan[1].days.find((day) => day.weekday === 'Monday');
    const { key: _key, kind: _kind, ...rest } = loadChange;
    const dayId = monday?.dayId ?? '';
    return { ...rest, key: `sets/${exerciseId}`, kind: 'sets', exerciseId, dayId, from, to };
  };

  it('catches two added sets that only break the ceiling together', () => {
    const base = withBackSets({ [ROW]: 3, [PULLDOWN]: 2, 'cable-single-arm-row': 2 });
    const row = setsChange(base, ROW, 3, 4);
    const pulldown = setsChange(base, PULLDOWN, 2, 3);

    expect(textsOf(6, checkWeek(withChanges(base, [row])))).toBe('');
    expect(textsOf(6, checkWeek(withChanges(base, [pulldown])))).toBe('');
    expect(textsOf(6, checkWeek(withChanges(base, [row, pulldown])))).toContain(
      '9 sets for lats, over 8',
    );
  });

  it('catches a set that is only safe when another change is taken too', () => {
    const base = withBackSets({ [ROW]: 3, [PULLDOWN]: 3, 'cable-single-arm-row': 2 });
    const changes = [setsChange(base, ROW, 3, 4), setsChange(base, PULLDOWN, 3, 2)];
    const text = textsOf(6, checkWeek(withChanges(base, changes)));

    expect(text).toContain(`sets/${ROW}: `);
    expect(text).not.toContain(' + ');
  });

  it('catches two changes for one lift, and one that starts from an old row', () => {
    const twice = [loadChange, { ...loadChange, key: 'again' }];
    const from = { lbs: 1, scale: 'each_unit' } as const;

    expect(textsOf(6, checkWeek(withChanges(week, twice)))).toContain('two changes for');
    expect(textsOf(6, checkWeek(withChanges(week, [{ ...loadChange, from }])))).toContain(
      'does not start from the plan as it stands',
    );
  });

  it('tries every mix of 8 changes, and none, all and 200 more past that', () => {
    const eight = mixesOf([1, 2, 3, 4, 5, 6, 7, 8]);
    const nine = mixesOf([1, 2, 3, 4, 5, 6, 7, 8, 9]);

    expect(new Set(eight.map(String)).size).toBe(256);
    expect(nine).toHaveLength(202);
    expect(nine[0]).toEqual([]);
    expect(nine[1]).toHaveLength(9);
  });
});

describe('7: reasons and labels', () => {
  const path = `lift/Monday/${PRESS}/sets` as const;
  const withReason = (at: string, reason: Reason | undefined): string => {
    const reasons = { ...steady.draft.reasons, [at]: reason };
    return textsOf(7, checkDraft(withDraft(steady, { reasons })));
  };
  const said: Reason = { code: 'x', text: 'Start low.', numbers: [] };

  it('catches a choice with no reason, for the block and for a lift', () => {
    expect(withReason(path, undefined)).toBe(`${path}: no reason`);
    expect(withReason('block/length', undefined)).toBe('block/length: no reason');
  });

  it('catches a reason that says nothing', () => {
    expect(withReason(path, { ...said, text: ' ' })).toContain('no text');
  });

  it('catches a figure with no label, and a label nobody defined', () => {
    const numbers = ['madeUp' as CoachNumberKey];

    expect(withReason(path, { ...said, text: 'Do 2 sets.' })).toContain('a figure with no label');
    expect(withReason(path, { ...said, numbers })).toContain('madeUp is not a labelled number');
  });

  it('catches a lift that first appears after week 1', () => {
    const broken = withLift(steady, { week: 2, lift: PRESS }, { exerciseId: PULLDOWN });
    expect(textsOf(7, checkDraft(broken))).toContain('not in week 1');
  });

  it('catches a change with no evidence, made-up evidence or no fingerprint', () => {
    const broken = (change: Partial<typeof loadChange>): string =>
      textsOf(7, checkWeek(withChanges(week, [{ ...loadChange, ...change }])));

    expect(broken({ evidence: [] })).toContain('no evidence');
    expect(broken({ evidence: ['s-never'] })).toContain('s-never is not in the input');
    expect(broken({ basedOn: '' })).toContain('no fingerprint');
  });
});

describe('8: the same answer every time', () => {
  it('catches a rule that counts its calls', () => {
    let calls = 0;
    const counting = (): number => (calls += 1);
    expect(textsOf(8, checkSameAnswer(counting, {}))).toContain('two answers');
  });

  it('catches a rule that writes to its input', () => {
    const sorting = ({ days }: { days: string[] }): string[] => days.sort();
    expect(textsOf(8, checkSameAnswer(sorting, { days: ['b', 'a'] }))).toContain(
      'changed its input',
    );
  });

  it('passes a rule that does neither', () => {
    expect(checkSameAnswer(fixedRules.draftBlock, steady.input)).toEqual([]);
  });

  it('is asked of the rules all through a simulated year', () => {
    let calls = 0;
    const draftBlock: CoachRules['draftBlock'] = (input) => {
      const result = fixedRules.draftBlock(input);
      calls += 1;
      return result.ok
        ? { ...result, draft: { ...result.draft, rulesVersion: `v${calls}` } }
        : result;
    };
    const run = yearOf('beginner', 1, { ...fixedRules, draftBlock });
    expect(textsOf(8, checkYear(run))).toContain('two answers');
  });
});

describe('9: the pace of a return', () => {
  const inWeek = (at: number, change: Partial<DraftLift>): string =>
    textsOf(9, checkDraft(withLift(back, { week: at, lift: PRESS }, change)));

  it('catches a pound over the window load', () => {
    const load = openingLoad(back, PRESS);
    expect(inWeek(1, { load: { ...load, lbs: load.lbs + 1 } })).toContain('is the most');
  });

  it('catches the old load coming back in the first week of the climb', () => {
    const load = projected(openingLoad(back, PRESS).from.liftedLbs);
    const findings = checkDraft(withLift(back, { week: 3, lift: PRESS }, { load }));

    expect(textsOf(3, findings)).toBe('');
    expect(textsOf(9, findings)).toContain('is the most');
  });

  it('catches a climb of two steps at once, even on a day the calendar allows the old load', () => {
    const climbing = draftCases(yearOf('returns-after-six-weeks', 17)).at(-1) as DraftCase;
    const before = openingLoad(back, PRESS).from.liftedLbs;
    const load: Load = { ...openingLoad(climbing, PRESS), lbs: before };
    const findings = checkDraft(withLift(climbing, { week: 1, lift: PRESS }, { load }));

    expect(checkDraft(climbing)).toEqual([]);
    expect(textsOf(3, findings)).toBe('');
    expect(textsOf(9, findings)).toContain('is the most');
  });

  it('catches a climb of two steps at once, even on a day the calendar allows the old load', () => {
    const climbing = draftCases(yearOf('returns-after-six-weeks', 17)).at(-1) as DraftCase;
    const before = openingLoad(back, PRESS).from.liftedLbs;
    const load: Load = { ...openingLoad(climbing, PRESS), lbs: before };
    const findings = checkDraft(withLift(climbing, { week: 1, lift: PRESS }, { load }));

    expect(checkDraft(climbing)).toEqual([]);
    expect(textsOf(3, findings)).toBe('');
    expect(textsOf(9, findings)).toContain('is the most');
  });

  it('catches a second set or a hard one inside the window', () => {
    expect(inWeek(1, { sets: 2 })).toContain('2 sets for chest in the return window');
    expect(inWeek(1, { rir: 4 })).toContain('leaves 4 in reserve, under 5');
    expect(inWeek(2, { rir: 2 })).toContain('leaves 2 in reserve, under 3');
  });

  it('catches an added set or an easy week offered during a return', () => {
    const target = returnWeek.input.plan[returnWeek.input.finished];
    const day = target.days[0];
    const base = {
      key: 'extra',
      reason: { code: 'x', text: 'Recovered.', numbers: [] },
      evidence: [day.dayId],
      basedOn: 'rows',
    };
    const { exerciseId, sets } = day.lifts[0];
    const { dayId } = day;
    const more: WeekChange = { ...base, kind: 'sets', exerciseId, dayId, from: sets, to: sets + 1 };
    const easy: WeekChange = { ...base, kind: 'easy', scope: 'week', muscles: [] };

    expect(breakOn(returnWeek.input, target.startsOn)).not.toBeNull();
    expect(textsOf(9, checkWeek(withChanges(returnWeek, [more])))).toContain('offers sets');
    expect(textsOf(9, checkWeek(withChanges(returnWeek, [easy])))).toContain('offers easy');
  });

  it('catches any old load after more than six months away', () => {
    const later = addDays(back.input.startsOn, 210);
    const broken = withInput(back, { today: later, startsOn: later });
    expect(textsOf(9, checkDraft(broken))).toContain('no old load may be used');
  });

  it('catches one lift left out for weeks that opens where it stopped', () => {
    const lifts = steady.input.lifts.map((lift) =>
      lift.exerciseId === PRESS
        ? { ...lift, sessions: lift.sessions.filter(({ on }) => on <= '2030-01-14') }
        : lift,
    );
    const session = lifts.find((lift) => lift.exerciseId === PRESS)?.sessions.at(-1);
    const liftedLbs = session?.top?.lbs ?? 0;
    const from = { rule: 'last_working_sets', on: session?.on ?? '', liftedLbs } as const;
    const load: Load = { kind: 'known', lbs: liftedLbs, scale: 'each_unit', from };
    const broken = withLift(withInput(steady, { lifts }), { week: 1, lift: PRESS }, { load });

    expect(textsOf(9, checkDraft(broken))).toContain('is the most');
  });

  it('catches rules that forget the break, over a whole simulated return', () => {
    const oldLoad = (load: Load): Load =>
      load.kind === 'known' ? { ...load, lbs: load.from.liftedLbs } : load;
    const forgetful: CoachRules = {
      ...fixedRules,
      draftBlock: (input) => {
        const result = fixedRules.draftBlock(input);
        if (!result.ok) return result;
        const draftCase = { input, draft: result.draft, movementOf: () => undefined };
        const edited = editLifts(draftCase, {}, (lift) => [{ ...lift, load: oldLoad(lift.load) }]);
        return { ok: true, draft: edited.draft };
      },
    };
    const run = yearOf('returns-after-six-weeks', 14, forgetful);
    expect(textsOf(9, checkYear(run))).toContain('is the most');
  });
});
