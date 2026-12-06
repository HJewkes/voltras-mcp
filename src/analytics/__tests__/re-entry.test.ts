// The re-entry rule after a break (VW-905). Pure: every case passes local dates, so no clock
// is read and the zone the suite runs in does not matter.

import { describe, expect, it } from 'vitest';

import { validateSource } from '../../coach-copy/fragments.js';
import {
  BREAK_BAND_MAX_DAYS,
  LONG_BREAK_WINDOW_WEEKS,
  RE_ENTRY_RULES,
  classifyBreak,
  declaredBreakDays,
  selectReEntry,
} from '../re-entry.js';

const DAY_MS = 24 * 60 * 60 * 1000;

const daysAfter = (date: string, days: number): string =>
  new Date(Date.parse(date) + days * DAY_MS).toISOString().slice(0, 10);

const LAST_DAY = '2026-09-01';

const GUARDRAILS = {
  rirFloor: {
    value: { week1: 5, week2: 3 },
    sourceKind: 'paper',
    sourceRef: expect.stringContaining('Nuckols 2022'),
  },
  noFailureSets: {
    value: true,
    sourceKind: 'paper',
    sourceRef: expect.stringContaining('Nuckols 2022'),
  },
  velocityLossCapPct: {
    value: 15,
    sourceKind: 'engineering-default',
    sourceRef: expect.stringContaining('Pareja-Blanco 2017'),
  },
};

describe('selectReEntry on an open break', () => {
  it('reads a 26-day gap as a short break at 0.8 for a 7-day window sourced to Nuckols 2022', () => {
    const today = daysAfter(LAST_DAY, 26);

    const read = selectReEntry({ trainingDays: ['2026-08-28', LAST_DAY], today });

    expect(read).toMatchObject({
      lastTrainingDay: LAST_DAY,
      daysSinceLastTrainingDay: 26,
      phase: 'in_gap',
      band: 'short',
      gapDays: 26,
      windowEndsOn: daysAfter(today, 6),
    });
    expect(read.rule?.value.loadFactor).toBe(0.8);
    expect(read.rule?.value.weeks).toBe(1);
    expect(read.rule?.sourceRef).toContain('Nuckols 2022');
  });

  it('prescribes one third of the last working load, 20 to 30 reps and one set per muscle for medium', () => {
    const read = selectReEntry({ trainingDays: [LAST_DAY], today: daysAfter(LAST_DAY, 60) });

    expect(read.band).toBe('medium');
    expect(read.rule?.value).toEqual({
      loadFactor: 1 / 3,
      repsLow: 20,
      repsHigh: 30,
      setsPerMuscle: 1,
      weeks: 2,
      ...GUARDRAILS,
    });
    expect(read.windowEndsOn).toBe(daysAfter(LAST_DAY, 60 + 13));
  });

  it('scales no load but opens a two-week window after a long break', () => {
    const today = daysAfter(LAST_DAY, 200);

    const read = selectReEntry({ trainingDays: [LAST_DAY], today });

    expect(read).toMatchObject({ band: 'long', windowEndsOn: daysAfter(today, 13) });
    expect(read.rule?.value.loadFactor).toBeNull();
  });
});

describe('selectReEntry after the first session back', () => {
  it('stays returning the day after the first session back from a 26-day break', () => {
    const firstDayBack = daysAfter(LAST_DAY, 26);
    const today = daysAfter(firstDayBack, 1);

    const read = selectReEntry({ trainingDays: [LAST_DAY, firstDayBack], today });

    expect(read).toMatchObject({
      lastTrainingDay: firstDayBack,
      daysSinceLastTrainingDay: 1,
      phase: 'returning',
      band: 'short',
      gapDays: 26,
      windowEndsOn: daysAfter(firstDayBack, 6),
    });
    expect(read.rule?.value.loadFactor).toBe(0.8);
  });

  it('resumes training once the short window has passed', () => {
    const firstDayBack = daysAfter(LAST_DAY, 26);
    const trainingDays = [LAST_DAY, firstDayBack, daysAfter(firstDayBack, 3)];

    const read = selectReEntry({ trainingDays, today: daysAfter(firstDayBack, 7) });

    expect(read).toMatchObject({ phase: 'training', band: 'none', rule: null, windowEndsOn: null });
  });
});

describe('selectReEntry with no training day logged', () => {
  it('reads no_history and points at the starting prescription', () => {
    const read = selectReEntry({ trainingDays: [], today: LAST_DAY });

    expect(read).toMatchObject({
      phase: 'no_history',
      band: 'none',
      lastTrainingDay: null,
      daysSinceLastTrainingDay: null,
      rule: null,
    });
    expect(read.reasoning).toContain('starting prescription');
  });
});

describe('the long window length', () => {
  it('is a sourced engineering default that sets the long rule', () => {
    expect(LONG_BREAK_WINDOW_WEEKS.sourceKind).toBe('engineering-default');
    const { sourceKind, sourceRef } = LONG_BREAK_WINDOW_WEEKS;
    expect(validateSource(sourceKind, sourceRef)).toEqual([]);
    expect(RE_ENTRY_RULES.long.value.weeks).toBe(LONG_BREAK_WINDOW_WEEKS.value);
  });
});

describe('selectReEntry with a declared break', () => {
  const longBreak = declaredBreakDays(24);
  const firstDayBack = '2026-03-10';

  it('reads returning in the long window on the second day after one stored training day', () => {
    const read = selectReEntry({
      trainingDays: [firstDayBack],
      today: daysAfter(firstDayBack, 2),
      declaredBreakDays: longBreak,
    });

    expect(read).toMatchObject({
      phase: 'returning',
      band: 'long',
      windowEndsOn: daysAfter(firstDayBack, 13),
    });
    expect(read.rule?.value).toMatchObject({ loadFactor: null, ...GUARDRAILS });
  });

  it('counts for the first session back when declared that same day', () => {
    const read = selectReEntry({
      trainingDays: [firstDayBack],
      today: firstDayBack,
      declaredBreakDays: longBreak,
    });

    expect(read).toMatchObject({ phase: 'returning', windowEndsOn: daysAfter(firstDayBack, 13) });
  });

  it('reads in_gap in the declared band with no training day stored', () => {
    const read = selectReEntry({
      trainingDays: [],
      today: firstDayBack,
      declaredBreakDays: longBreak,
    });

    expect(read).toMatchObject({
      phase: 'in_gap',
      band: 'long',
      lastTrainingDay: null,
      daysSinceLastTrainingDay: null,
      windowEndsOn: daysAfter(firstDayBack, 13),
    });
  });

  it('changes nothing when the declared break is inside the 14-day edge', () => {
    const declaredBreak = { declaredBreakDays: 10 };

    const back = selectReEntry({
      trainingDays: [firstDayBack],
      today: firstDayBack,
      ...declaredBreak,
    });
    const none = selectReEntry({ trainingDays: [], today: firstDayBack, ...declaredBreak });

    expect(back).toMatchObject({ phase: 'training', rule: null });
    expect(none.phase).toBe('no_history');
  });

  it('never reopens the window after steady training', () => {
    const trainingDays = [0, 4, 9, 16, 23, 30, 37].map((n) => daysAfter(firstDayBack, n));

    const lastWindowDay = selectReEntry({
      trainingDays: trainingDays.slice(0, 3),
      today: daysAfter(firstDayBack, 13),
      declaredBreakDays: longBreak,
    });
    const later = selectReEntry({
      trainingDays,
      today: daysAfter(firstDayBack, 38),
      declaredBreakDays: longBreak,
    });

    expect(lastWindowDay.phase).toBe('returning');
    expect(later).toMatchObject({ phase: 'training', band: 'none', windowEndsOn: null });
  });

  it('does not loosen a longer stored break', () => {
    const backAfterStoredGap = daysAfter(LAST_DAY, 200);

    const read = selectReEntry({
      trainingDays: [LAST_DAY, backAfterStoredGap],
      today: daysAfter(backAfterStoredGap, 1),
      declaredBreakDays: declaredBreakDays(1),
    });

    expect(read).toMatchObject({ phase: 'returning', band: 'long', gapDays: 200 });
  });

  it('leaves an open stored break and a stored closed break in charge', () => {
    const open = selectReEntry({
      trainingDays: [LAST_DAY],
      today: daysAfter(LAST_DAY, 20),
      declaredBreakDays: longBreak,
    });
    const back = daysAfter(LAST_DAY, 60);
    const closed = selectReEntry({
      trainingDays: [LAST_DAY, back],
      today: back,
      declaredBreakDays: longBreak,
    });

    expect(open).toMatchObject({ phase: 'in_gap', band: 'short', gapDays: 20 });
    expect(closed).toMatchObject({ phase: 'returning', band: 'medium', gapDays: 60 });
  });

  it('turns months into days so that 24 months is long and half a month is short', () => {
    expect(classifyBreak(declaredBreakDays(24))).toBe('long');
    expect(classifyBreak(declaredBreakDays(0.5))).toBe('short');
    expect(declaredBreakDays(0)).toBe(0);
  });
});

describe('classifyBreak edges', () => {
  it.each([
    [14, 'none'],
    [15, 'short'],
    [28, 'short'],
    [29, 'medium'],
    [182, 'medium'],
    [183, 'long'],
  ] as const)('puts a %i-day break in %s', (days, band) => {
    const read = selectReEntry({ trainingDays: [LAST_DAY], today: daysAfter(LAST_DAY, days) });

    expect(classifyBreak(days)).toBe(band);
    expect(read.band).toBe(band);
  });
});

describe('return-window guardrails', () => {
  const ruleAfter = (days: number) =>
    selectReEntry({ trainingDays: [LAST_DAY], today: daysAfter(LAST_DAY, days) }).rule;

  it.each([
    ['short', 15],
    ['short', 28],
    ['medium', 29],
    ['medium', 182],
  ] as const)(
    'puts an RIR floor, no failure sets and a velocity-loss cap on a %s break of %i days',
    (band, days) => {
      expect(classifyBreak(days)).toBe(band);
      expect(ruleAfter(days)?.value).toMatchObject(GUARDRAILS);
    },
  );

  it('keeps the guardrails on a returning lifter inside the window', () => {
    const firstDayBack = daysAfter(LAST_DAY, 60);

    const read = selectReEntry({
      trainingDays: [LAST_DAY, firstDayBack],
      today: daysAfter(firstDayBack, 8),
    });

    expect(read.phase).toBe('returning');
    expect(read.rule?.value).toMatchObject(GUARDRAILS);
  });

  it('sets none of them when the break changes nothing', () => {
    expect(ruleAfter(14)).toBeNull();
  });

  it('keeps them after a long break, with no load to scale', () => {
    const rule = ruleAfter(183)?.value;

    expect(rule).toEqual({ loadFactor: null, weeks: 2, ...GUARDRAILS });
  });

  it('gives every guardrail a source the fragments validator accepts', () => {
    const guardrails = [RE_ENTRY_RULES.short, RE_ENTRY_RULES.medium].flatMap(({ value }) => [
      value.rirFloor,
      value.noFailureSets,
      value.velocityLossCapPct,
    ]);

    const problems = guardrails.flatMap((guardrail) =>
      validateSource(guardrail?.sourceKind, guardrail?.sourceRef),
    );

    expect(problems).toEqual([]);
  });
});

describe('rule constants', () => {
  it('gives every band edge and rule a source the fragments validator accepts', () => {
    const constants = [...Object.values(BREAK_BAND_MAX_DAYS), ...Object.values(RE_ENTRY_RULES)];

    const problems = constants.flatMap((constant) =>
      validateSource(constant.sourceKind, constant.sourceRef),
    );

    expect(constants).toHaveLength(6);
    expect(problems).toEqual([]);
  });
});
