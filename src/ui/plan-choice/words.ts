// The plan question's own words (VW-1304). Pure.

import { dayDate, shortDate } from '../planner/dates.js';
import type { Arrival, DatedProgram, PlanQuestion, SentFrom } from './types.js';

export function headlineFor(question: PlanQuestion): string {
  if (question.kind === 'dates') {
    const programs = question.here.length + 1;
    return `${programs === 2 ? 'Two' : programs} programs overlap`;
  }
  const { length } = question.versions;
  return length === 2
    ? 'Your plan was changed on two devices'
    : `Your plan was changed in ${length} places`;
}

/** The line on Today and Program. Answered questions only wait for the other devices. */
export function noticeFor(questions: readonly PlanQuestion[]): string | null {
  const open = questions.filter((one) => one.kind === 'dates' || one.chosen === null);
  if (open.length === 0) return null;
  return open.length === 1 ? headlineFor(open[0]!) : `${open.length} questions about your plans`;
}

export function deviceName(from: SentFrom): string {
  switch (from.kind) {
    case 'this_device':
      return 'This device';
    case 'named':
      return from.name;
    case 'other_device':
      return 'Another device';
  }
}

/** `Mon, Jan 11`, with the time when another one has the same device and day. */
export function arrivalText(one: Arrival, all: readonly Arrival[]): string {
  const twins = all.filter(
    (other) => other.day === one.day && deviceName(other.from) === deviceName(one.from),
  );
  return twins.length > 1 ? `${dayDate(one.day)}, ${one.time}` : dayDate(one.day);
}

export const datesText = (startsOn: string, endsOn: string): string =>
  `${shortDate(startsOn)} – ${shortDate(endsOn)}`;

export const programNames = (programs: readonly DatedProgram[]): string =>
  programs.map(({ program }) => program).join(' and ');

/** `Week 3`, `Weeks 1–3, 5`. */
export function weeksText(weeks: readonly number[]): string {
  const runs: [number, number][] = [];
  for (const week of [...new Set(weeks)].sort((a, b) => a - b)) {
    const last = runs.at(-1);
    if (last !== undefined && last[1] === week - 1) last[1] = week;
    else runs.push([week, week]);
  }
  const text = runs.map(([from, to]) => (from === to ? `${from}` : `${from}–${to}`)).join(', ');
  return `${runs.length === 1 && runs[0]![0] === runs[0]![1] ? 'Week' : 'Weeks'} ${text}`;
}
