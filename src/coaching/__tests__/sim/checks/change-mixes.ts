// 6. Any mix of accepted changes still passes the checks: every mix up to 8 changes, and 200 drawn
// ones past that.

import type { PlannedWeek, WeekChange } from '../../../types.js';
import { applyChanges } from '../plan-view.js';
import { streamFor } from '../random.js';
import { weekLiftFindings } from './allowed-lifts.js';
import { weekCeilingFindings } from './ceilings.js';
import type { Finding, WeekCase } from './finding.js';
import { weekWarnings } from './plan-warnings.js';
import { weekAfter } from './planned-loads.js';

const MOST_CHANGES_TRIED_IN_FULL = 8;
const DRAWN_MIXES = 200;

/** As bit masks would give them, so none and all are both in. */
export function mixesOf<T>(changes: readonly T[]): T[][] {
  if (changes.length <= MOST_CHANGES_TRIED_IN_FULL) {
    return Array.from({ length: 2 ** changes.length }, (_, mask) =>
      changes.filter((_change, at) => (mask >> at) & 1),
    );
  }
  const random = streamFor(changes.length, 'mixes');
  const drawn = Array.from({ length: DRAWN_MIXES }, () => changes.filter(() => random() < 0.5));
  return [[], [...changes], ...drawn];
}

function mixProblems(
  { input, movementOf }: WeekCase,
  week: PlannedWeek,
  mix: readonly WeekChange[],
): string[] {
  const changed = applyChanges(week, mix);
  const dropped = mix.some((change) => change.kind === 'drop_day');
  return [
    ...weekWarnings(input, changed)
      // The day is already missed. Dropping it from the plan only says so.
      .filter(({ code }) => !(dropped && code === 'muscle_frequency_below_band'))
      .map(({ code, muscleGroup, exerciseId }) => `${code} ${muscleGroup ?? exerciseId ?? ''}`),
    ...weekCeilingFindings(input, changed).map(({ where, text }) => `${where}: ${text}`),
    ...weekLiftFindings(input, changed, movementOf).map(({ text }) => text),
  ];
}

const liftsTouched = (change: WeekChange): string[] => {
  if (change.kind === 'swap') return [change.from];
  return 'exerciseId' in change ? [change.exerciseId] : [];
};

/** A change must start from the row as it stands, and no lift may have two. */
function rowProblems(week: PlannedWeek, changes: readonly WeekChange[]): string[] {
  const touched = changes.flatMap(liftsTouched);
  const twice = touched.filter((id, at) => touched.indexOf(id) !== at);
  return [
    ...twice.map((id) => `two changes for ${id}`),
    ...changes
      .filter((change) => !startsFromPlan(week, change))
      .map((change) => `${change.key} does not start from the plan as it stands`),
  ];
}

function startsFromPlan(week: PlannedWeek, change: WeekChange): boolean {
  if (change.kind === 'easy') return true;
  if (change.kind === 'move_day' || change.kind === 'drop_day') {
    return week.days.some((day) => day.dayId === change.dayId);
  }
  const days = 'dayId' in change ? week.days.filter((d) => d.dayId === change.dayId) : week.days;
  const [exerciseId] = liftsTouched(change);
  const rows = days.flatMap((day) => day.lifts).filter((row) => row.exerciseId === exerciseId);
  return rows.length > 0 && rows.every((row) => rowMatches(row, change));
}

function rowMatches(
  row: PlannedWeek['days'][number]['lifts'][number],
  change: WeekChange,
): boolean {
  switch (change.kind) {
    case 'load':
      return row.weight?.lbs === change.from?.lbs && row.weight?.scale === change.from?.scale;
    case 'sets':
      return row.sets === change.from;
    case 'reps':
      return row.repsLow === change.from || row.repsHigh === change.from;
    default:
      return true;
  }
}

export function checkChangeMixes(weekCase: WeekCase): Finding[] {
  const week = weekAfter(weekCase);
  const { changes } = weekCase.proposal;
  if (week === undefined) {
    return changes.map(({ key }) => ({ check: 6, where: key, text: 'there is no week to change' }));
  }
  const fromMixes = mixesOf(changes).flatMap((mix) =>
    mixProblems(weekCase, week, mix).map((text) => ({
      check: 6 as const,
      where: mix.map(({ key }) => key).join(' + ') || 'no change',
      text,
    })),
  );
  const fromRows = rowProblems(week, changes).map((text) => ({
    check: 6 as const,
    where: `week ${week.index}`,
    text,
  }));
  return [...fromRows, ...onePerText(fromMixes)];
}

/** The smallest mix that shows a problem stands for the rest. */
function onePerText(findings: readonly Finding[]): Finding[] {
  const shortest = new Map<string, Finding>();
  for (const finding of findings) {
    const kept = shortest.get(finding.text);
    if (kept === undefined || finding.where.length < kept.where.length) {
      shortest.set(finding.text, finding);
    }
  }
  return [...shortest.values()];
}
