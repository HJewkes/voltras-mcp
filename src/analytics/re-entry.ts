// The re-entry rule after a break from training (VW-851, slice VW-905).
//
// A break is the whole calendar days since the last training day (the VW-462 rule in
// `training-days.ts`), across every lift. Its band says how the first days back are loaded:
//
// - `none`, 14 days or fewer: nothing changes.
// - `short`, 15 to 28 days: the first week back at 0.8 x the last working load, then the plan
//   resumes.
// - `medium`, 29 to 182 days: two weeks at a fixed load of one third of the last working load,
//   20 to 30 reps, one working set per muscle.
// - `long`, over 182 days: no scaled load; the lifter re-enters through the starting
//   prescription's feeler set, under the same guardrails as a medium window for
//   LONG_BREAK_WINDOW_WEEKS (VW-1003).
//
// A declared break (the profile's `returnBreakMonths`, VW-1003) stands in for a stored one only when
// the stored history holds no break of 15 days or more. The most recent break governs, and every
// stored break is more recent than the declared one, which describes the time before the first
// stored training day. So a declaration adds a window where the history shows none, and never
// replaces a stored break's band, shorter or longer. The profile stores no date for the answer,
// so the declared break closes on the earliest stored training day: a declaration given during or
// after that session still opens its window, and a window that has run out never reopens.
//
// The owner ruled on the blend of the two layoff sources on 2026-09-26: the short band is the
// Stronger By Science cut unchanged, and the medium band takes its one-third load with the RP
// layoff video's rep range and single working set. One third of a working load always sits under
// 45% of that lift's e1RM, the other ceiling the medium rule names, so no e1RM is read here.
//
// The short and medium bands also carry effort guardrails for the window (VW-974): a floor on
// reps in reserve by week, no sets to failure, and a cap on velocity loss within a set. They
// leave the load and the volume above unchanged. The short window ends after its first week, so
// only that week's floor falls inside it.
//
// After a short or medium window ends, a climb-back ramp (VW-988) carries each lift from its
// window load back to its last working load before the break, in equal weekly steps over half
// the weeks the break lasted, kept between 2 and 12 weeks. It never goes above that load.
//
// Each ramp step also asks how the return sessions felt (VW-993): two feel ratings below 0 in a
// row hold the load and drop one set, and soreness at the top two check-in levels holds the load.
// That answer moves the set count, never the deload ladder (`deload-ladder.ts`). A passing session
// climbs at most one step, so a held week is not made up by a jump.
//
// Pure: the caller passes the training days and today's local date. Bump RE_ENTRY_VERSION on
// any change to a band edge or a rule.

import type { SourcedValue } from '../coach-copy/fragments.js';

export const RE_ENTRY_VERSION = 5;

export type BreakBand = 'none' | 'short' | 'medium' | 'long';

export type ReEntryPhase = 'training' | 'in_gap' | 'returning' | 'no_history';

/** The fewest reps in reserve a set keeps, by week of the return window. */
export interface RirFloorByWeek {
  readonly week1: number;
  readonly week2: number;
}

/** How the first days back are loaded; `loadFactor` scales the last working load. */
export interface ReEntryRule {
  /** `null` when no old load is scaled at all (the `long` band). */
  readonly loadFactor: number | null;
  readonly repsLow?: number;
  readonly repsHigh?: number;
  readonly setsPerMuscle?: number;
  /** Length of the re-entry window from the first session back; 0 when there is none. */
  readonly weeks: number;
  readonly rirFloor?: SourcedValue<RirFloorByWeek>;
  readonly noFailureSets?: SourcedValue<true>;
  /** The velocity loss, in percent, at which a set ends. */
  readonly velocityLossCapPct?: SourcedValue<number>;
}

const DAY_MS = 24 * 60 * 60 * 1000;

const SHORT_BREAK_SOURCE = 'Nuckols 2022, https://www.strongerbyscience.com/detraining/';

const MEDIUM_BREAK_SOURCE =
  `${SHORT_BREAK_SOURCE}; ` +
  'Renaissance Periodization 2021, https://www.youtube.com/watch?v=8vLOHvpwZbo';

const RETURN_WINDOW_GUARDRAILS = {
  // The article states reps-in-reserve floors for a returning lifter's first and last sets;
  // reading them as a floor for week 1 and week 2 is this rule's own adaptation.
  rirFloor: {
    value: { week1: 5, week2: 3 },
    sourceKind: 'paper',
    sourceRef: SHORT_BREAK_SOURCE,
  },
  noFailureSets: { value: true, sourceKind: 'paper', sourceRef: SHORT_BREAK_SOURCE },
  velocityLossCapPct: {
    value: 15,
    sourceKind: 'engineering-default',
    sourceRef:
      '15 is a default picked inside a 10 to 20 percent range; Pareja-Blanco 2017, ' +
      'https://doi.org/10.1111/sms.12678, found that a 20 percent cap built similar squat ' +
      'strength to a 40 percent cap with fewer reps.',
  },
} satisfies Partial<ReEntryRule>;

/** How long the window after a long break holds the return guardrails (VW-1003). */
export const LONG_BREAK_WINDOW_WEEKS: SourcedValue<number> = {
  value: 2,
  sourceKind: 'engineering-default',
  sourceRef:
    'A default, not a paper finding: the coach skill already kept the return limits for two ' +
    'weeks after a long break, and the length is an open owner decision.',
};

/** The last day count each band still holds; a longer break falls in the next band. */
export const BREAK_BAND_MAX_DAYS: Readonly<
  Record<Exclude<BreakBand, 'long'>, SourcedValue<number>>
> = {
  none: {
    value: 14,
    sourceKind: 'paper',
    sourceRef:
      'Hwang 2017, https://pubmed.ncbi.nlm.nih.gov/28328712/; ' +
      'Ogasawara 2011, https://pubmed.ncbi.nlm.nih.gov/21771261/',
  },
  short: { value: 28, sourceKind: 'paper', sourceRef: SHORT_BREAK_SOURCE },
  medium: { value: 182, sourceKind: 'paper', sourceRef: MEDIUM_BREAK_SOURCE },
};

/** The rule for each band that changes anything. */
export const RE_ENTRY_RULES: Readonly<
  Record<Exclude<BreakBand, 'none'>, SourcedValue<ReEntryRule>>
> = {
  short: {
    value: { loadFactor: 0.8, weeks: 1, ...RETURN_WINDOW_GUARDRAILS },
    sourceKind: 'paper',
    sourceRef: SHORT_BREAK_SOURCE,
  },
  medium: {
    value: {
      loadFactor: 1 / 3,
      repsLow: 20,
      repsHigh: 30,
      setsPerMuscle: 1,
      weeks: 2,
      ...RETURN_WINDOW_GUARDRAILS,
    },
    sourceKind: 'paper',
    sourceRef: MEDIUM_BREAK_SOURCE,
  },
  long: {
    value: { loadFactor: null, weeks: LONG_BREAK_WINDOW_WEEKS.value, ...RETURN_WINDOW_GUARDRAILS },
    sourceKind: 'engineering-default',
    sourceRef:
      'After more than six months off an old working load says little about today, so the ' +
      'lifter re-enters through the feeler set; shaped by Nuckols 2022 treating a long layoff ' +
      'as untrained and by the ACSM definition of an untrained lifter.',
  },
};

export interface ReEntryRead {
  readonly lastTrainingDay: string | null;
  readonly daysSinceLastTrainingDay: number | null;
  readonly phase: ReEntryPhase;
  readonly band: BreakBand;
  /** The break the band was read from: the open one, or the last one a returning lifter closed. */
  readonly gapDays: number | null;
  /** The last day of the re-entry window, inclusive; `null` when the band has no window. */
  readonly windowEndsOn: string | null;
  readonly rule: SourcedValue<ReEntryRule> | null;
  readonly reasoning: string;
}

export interface ReEntryInput {
  /** Distinct local training days, oldest first, as `training-days.ts` returns them. */
  readonly trainingDays: readonly string[];
  /** Today's local calendar date, 'YYYY-MM-DD'. */
  readonly today: string;
}

export interface DeclaredReEntryInput extends ReEntryInput {
  /** The lifter's own account of their last break, in days; see {@link declaredBreakDays}. */
  readonly declaredBreakDays?: number | undefined;
}

const DAYS_PER_MONTH = 365.25 / 12;

/** A break declared in months, as whole days. */
export function declaredBreakDays(months: number): number {
  return Math.round(months * DAYS_PER_MONTH);
}

/** The band a break of `days` whole days falls in. */
export function classifyBreak(days: number): BreakBand {
  if (days <= BREAK_BAND_MAX_DAYS.none.value) return 'none';
  if (days <= BREAK_BAND_MAX_DAYS.short.value) return 'short';
  if (days <= BREAK_BAND_MAX_DAYS.medium.value) return 'medium';
  return 'long';
}

/** Local dates parse as UTC midnight, so the difference is whole days with no DST drift. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);
}

/** The smallest load change a re-entry load moves by. */
export const RE_ENTRY_LOAD_STEP_LBS = 5;
// A factor of one third lands a hair under a whole step in floating point (150 / 3).
const ROUNDING_SLACK = 1e-9;

/**
 * `loadLbs` scaled by `factor`, rounded down to a 5 lb step. Never under one step, so a light
 * lift re-enters at 5 lb rather than at 0, and never above `loadLbs`, so a load of 5 lb or less
 * holds where it was.
 */
export function scaleReEntryLoad(loadLbs: number, factor: number): number {
  const steps = Math.floor((loadLbs * factor + ROUNDING_SLACK) / RE_ENTRY_LOAD_STEP_LBS);
  return Math.min(loadLbs, Math.max(1, steps) * RE_ENTRY_LOAD_STEP_LBS);
}

function addDays(date: string, days: number): string {
  return new Date(Date.parse(date) + days * DAY_MS).toISOString().slice(0, 10);
}

function ruleFor(band: BreakBand): SourcedValue<ReEntryRule> | null {
  return band === 'none' ? null : RE_ENTRY_RULES[band];
}

/** The inclusive last day of a window opened on `firstDayBack`, or `null` when there is none. */
function windowEnd(band: BreakBand, firstDayBack: string): string | null {
  const weeks = ruleFor(band)?.value.weeks ?? 0;
  return weeks === 0 ? null : addDays(firstDayBack, weeks * 7 - 1);
}

/** The most recent break that changed anything, and the training day that ended it. */
export function lastClosedBreak(
  days: readonly string[],
): { gapDays: number; endsOn: string } | null {
  for (let index = days.length - 1; index > 0; index -= 1) {
    const gapDays = daysBetween(days[index - 1], days[index]);
    if (classifyBreak(gapDays) !== 'none') return { gapDays, endsOn: days[index] };
  }
  return null;
}

/**
 * What today's session should do about the latest break. An open break of 15+ days is `in_gap`,
 * with the window it would open if the lifter trains today. After the first session back the
 * days-since drops to 0, but the window that break opened still holds: that is `returning`. A
 * declared break counts only where the stored history shows none (see the header).
 */
export function selectReEntry({
  trainingDays,
  today,
  declaredBreakDays: declared,
}: DeclaredReEntryInput): ReEntryRead {
  const declaredGap =
    declared !== undefined && classifyBreak(declared) !== 'none' ? declared : null;
  const lastTrainingDay = trainingDays.at(-1);
  if (lastTrainingDay === undefined) {
    return declaredGap === null ? noHistory() : declaredGapRead(declaredGap, today);
  }
  const daysSince = daysBetween(lastTrainingDay, today);
  const last = { lastTrainingDay, daysSinceLastTrainingDay: daysSince };
  if (classifyBreak(daysSince) !== 'none') return breakRead(last, 'in_gap', daysSince, today);
  const closed =
    lastClosedBreak(trainingDays) ??
    (declaredGap === null ? null : { gapDays: declaredGap, endsOn: trainingDays[0] });
  if (closed) {
    const read = breakRead(last, 'returning', closed.gapDays, closed.endsOn);
    if (read.windowEndsOn !== null && today <= read.windowEndsOn) return read;
  }
  return {
    ...last,
    phase: 'training',
    band: 'none',
    gapDays: null,
    windowEndsOn: null,
    rule: null,
    reasoning: `${daysSince} days since the last training day, inside the ${BREAK_BAND_MAX_DAYS.none.value}-day edge: nothing changes.`,
  };
}

/** A declared break with no stored training day: still open, with the window today would open. */
function declaredGapRead(gapDays: number, today: string): ReEntryRead {
  const read = breakRead(
    { lastTrainingDay: null, daysSinceLastTrainingDay: null },
    'in_gap',
    gapDays,
    today,
  );
  const reasoning = `No training day is logged; the lifter declared a ${read.band} break: ${bandSentence(read.band)}.`;
  return { ...read, reasoning };
}

/** A read of the break of `gapDays`, with its window opening on `firstDayBack`. */
function breakRead(
  last: Pick<ReEntryRead, 'lastTrainingDay' | 'daysSinceLastTrainingDay'>,
  phase: 'in_gap' | 'returning',
  gapDays: number,
  firstDayBack: string,
): ReEntryRead {
  const band = classifyBreak(gapDays);
  const windowEndsOn = windowEnd(band, firstDayBack);
  const reasoning =
    phase === 'in_gap'
      ? `${gapDays} days since the last training day, a ${band} break: ${bandSentence(band)}.`
      : `Back after a ${band} break of ${gapDays} days; through ${windowEndsOn}, ${bandSentence(band)}.`;
  return { ...last, phase, band, gapDays, windowEndsOn, rule: ruleFor(band), reasoning };
}

function noHistory(): ReEntryRead {
  return {
    lastTrainingDay: null,
    daysSinceLastTrainingDay: null,
    phase: 'no_history',
    band: 'none',
    gapDays: null,
    windowEndsOn: null,
    rule: null,
    reasoning:
      'No training day is logged yet, so there is no last load to scale; start from the starting prescription.',
  };
}

function bandSentence(band: BreakBand): string {
  switch (band) {
    case 'short':
      return 'the first week back is at 0.8 x the last working load, then the plan resumes';
    case 'medium':
      return 'the first two weeks are at one third of the last working load, 20 to 30 reps, one working set per muscle';
    case 'long':
      return 'no old load is scaled; re-enter through the starting prescription and its feeler set, under the return guardrails';
    case 'none':
      return 'nothing changes';
  }
}

/** How many ramp weeks one week of break earns. */
export const RETURN_RAMP_WEEKS_PER_BREAK_WEEK: SourcedValue<number> = {
  value: 1 / 2,
  sourceKind: 'paper',
  sourceRef: `${SHORT_BREAK_SOURCE}; a practitioner reading: about half the time off to regain it`,
};

/** The shortest and longest ramp, in weeks. */
export const RETURN_RAMP_WEEKS_CLAMP: SourcedValue<{ readonly min: number; readonly max: number }> =
  {
    value: { min: 2, max: 12 },
    sourceKind: 'engineering-default',
    sourceRef:
      'A default: under 2 weeks a ramp is a single jump, and past 12 weeks a long break reads ' +
      'as untrained rather than as a slow climb back.',
  };

export interface ReturnRamp {
  readonly band: 'short' | 'medium';
  /** The first and last day of the ramp, inclusive. */
  readonly startsOn: string;
  readonly endsOn: string;
  readonly weeks: number;
  /** Today's week of the ramp, from 1. */
  readonly week: number;
  /** The load for each ramp week, in order; the last is the pre-break load. */
  readonly steps: readonly number[];
  readonly loadLbs: number;
  readonly preBreakLoadLbs: number;
}

export interface ReturnRampInput extends ReEntryInput {
  /** The lift's last working load before the break. */
  readonly preBreakLoadLbs: number;
}

/** Half the break in weeks, rounded, kept inside the clamp. */
export function returnRampWeeks(gapDays: number): number {
  const { min, max } = RETURN_RAMP_WEEKS_CLAMP.value;
  const weeks = Math.round((gapDays / 7) * RETURN_RAMP_WEEKS_PER_BREAK_WEEK.value);
  return Math.min(max, Math.max(min, weeks));
}

/** Equal weekly steps from `from` to `to`, each rounded down to a load step, the last at `to`. */
export function rampSteps(from: number, to: number, weeks: number): number[] {
  return Array.from({ length: weeks }, (_, index) => {
    const week = index + 1;
    if (week === weeks) return to;
    const raw = from + ((to - from) * week) / weeks;
    const stepped =
      Math.floor((raw + ROUNDING_SLACK) / RE_ENTRY_LOAD_STEP_LBS) * RE_ENTRY_LOAD_STEP_LBS;
    return Math.min(to, Math.max(from, stepped));
  });
}

/**
 * The climb-back ramp in force today, or `null`: none during an open break or inside the window,
 * none after a long break (no window load to climb from), and none once the ramp has ended.
 */
export function selectReturnRamp(input: ReturnRampInput): ReturnRamp | null {
  const read = selectReturnWindow(input);
  if (read === null) return null;
  const { band, gapDays, windowEndsOn, loadFactor } = read;
  const startsOn = addDays(windowEndsOn, 1);
  const elapsed = daysBetween(startsOn, input.today);
  const weeks = returnRampWeeks(gapDays);
  const week = Math.floor(elapsed / 7) + 1;
  if (elapsed < 0 || week > weeks) return null;
  const windowLoad = scaleReEntryLoad(input.preBreakLoadLbs, loadFactor);
  const steps = rampSteps(windowLoad, input.preBreakLoadLbs, weeks);
  return {
    band,
    startsOn,
    endsOn: addDays(startsOn, weeks * 7 - 1),
    weeks,
    week,
    steps,
    loadLbs: steps[week - 1],
    preBreakLoadLbs: input.preBreakLoadLbs,
  };
}

/** The last closed short or medium break, when the lifter is not in a new one. */
function selectReturnWindow({ trainingDays, today }: ReEntryInput): {
  band: 'short' | 'medium';
  gapDays: number;
  windowEndsOn: string;
  loadFactor: number;
} | null {
  const lastTrainingDay = trainingDays.at(-1);
  if (lastTrainingDay === undefined) return null;
  if (classifyBreak(daysBetween(lastTrainingDay, today)) !== 'none') return null;
  const closed = lastClosedBreak(trainingDays);
  if (closed === null) return null;
  const band = classifyBreak(closed.gapDays);
  if (band !== 'short' && band !== 'medium') return null;
  const windowEndsOn = windowEnd(band, closed.endsOn);
  const loadFactor = RE_ENTRY_RULES[band].value.loadFactor;
  if (windowEndsOn === null || loadFactor === null) return null;
  return { band, gapDays: closed.gapDays, windowEndsOn, loadFactor };
}

/**
 * The climb-back load after a session lifted at `liftedLbs`: the week's load, but never more than
 * one ramp step above what was lifted, so a session that passes after a held week does not jump.
 */
export function cappedRampLoad(ramp: ReturnRamp, liftedLbs: number): number {
  if (ramp.loadLbs <= liftedLbs) return ramp.loadLbs;
  const nextStep = ramp.steps.find((step) => step > liftedLbs) ?? ramp.loadLbs;
  return Math.min(ramp.loadLbs, nextStep);
}

/** The check-in soreness scale: RP's coarse three points. */
export type SorenessLevel = 'low' | 'medium' | 'high';

/** One return session's own ratings: the latest answer per code, absent when not given. */
export interface ReturnSessionRating {
  /** The local date the ratings were recorded on, 'YYYY-MM-DD'. */
  readonly on: string;
  /** The feel rating, -5 to +5. */
  readonly feel?: number;
  readonly soreness?: SorenessLevel;
}

const AFFECT_SOURCE =
  'Rhodes 2015, https://link.springer.com/10.1007/s12160-015-9704-5, found that how a session ' +
  'feels while it runs predicts later activity';

/** How soon after the last set a feel rating still describes the session, in minutes. */
export const RETURN_FEEL_CAPTURE_MINUTES: SourcedValue<number> = {
  value: 2,
  sourceKind: 'engineering-default',
  sourceRef:
    `A default that keeps the rating next to the session itself; ${AFFECT_SOURCE}, and gives ` +
    'no cutoff of its own.',
};

/** The feel rating a session must fall below, and how many sessions in a row, to hold a step. */
export const RETURN_FEEL_HOLD: SourcedValue<{ readonly below: number; readonly sessions: number }> =
  {
    value: { below: 0, sessions: 2 },
    sourceKind: 'engineering-default',
    sourceRef:
      `An inference, not a tested rule: ${AFFECT_SOURCE}, so two unpleasant sessions in a row ` +
      'repeat the load and drop a set. Read against the decisions it made at day 29.',
  };

/**
 * The soreness answers that hold a step. The research asks soreness on 0 to 3 and holds at 2 or
 * more; on the check-in scale 0 and 1 read as low, 2 as medium and 3 as high.
 */
export const RETURN_SORENESS_HOLD_LEVELS: SourcedValue<readonly SorenessLevel[]> = {
  value: ['medium', 'high'],
  sourceKind: 'engineering-default',
  sourceRef:
    'Progress by response, as practitioner return guidance puts it, with the repeated-bout ' +
    'effect as the reason soreness is expected early: the research holds the load at soreness 2 ' +
    'or more on its 0 to 3 scale, the top two levels of the three-point check-in scale.',
};

/** How far back a rating still speaks for the current ramp step, in days. */
export const RETURN_RATING_LOOKBACK_DAYS: SourcedValue<number> = {
  value: 7,
  sourceKind: 'engineering-default',
  sourceRef:
    'A ramp step lasts a week, so a rating older than a week speaks for an earlier step and ' +
    'cannot keep holding this one.',
};

export type ReturnStepGate =
  | { readonly kind: 'step' }
  | { readonly kind: 'hold'; readonly reason: string; readonly dropSet: boolean };

/**
 * Whether the return sessions' own ratings let a ramp step go up. `ratings` are one per session,
 * oldest first; only those from the last week count.
 */
export function returnStepGate(
  ratings: readonly ReturnSessionRating[],
  today: string,
): ReturnStepGate {
  const recent = ratings.filter(
    (rating) => daysBetween(rating.on, today) < RETURN_RATING_LOOKBACK_DAYS.value,
  );
  const { below, sessions } = RETURN_FEEL_HOLD.value;
  const feels = recent.flatMap((rating) => (rating.feel === undefined ? [] : [rating.feel]));
  const lastFeels = feels.slice(-sessions);
  if (lastFeels.length === sessions && lastFeels.every((feel) => feel < below)) {
    return { kind: 'hold', reason: 'the last two sessions felt unpleasant', dropSet: true };
  }
  const soreness = recent.flatMap((rating) => rating.soreness ?? []).at(-1);
  if (soreness !== undefined && RETURN_SORENESS_HOLD_LEVELS.value.includes(soreness)) {
    return {
      kind: 'hold',
      reason: `soreness was ${soreness} after the last session`,
      dropSet: false,
    };
  }
  return { kind: 'step' };
}
