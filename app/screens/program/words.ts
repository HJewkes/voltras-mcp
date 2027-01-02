// What Program says. Pure: a view in, words out.

import { dayDate, shortDate } from '../../../src/ui/planner/dates';
import { lbsText, setText } from '../../../src/ui/planner/load-words';
import { liftedFor, shortReason } from '../../../src/ui/planner/reason-words';
import type {
  BlockSummary,
  DayStatus,
  DoneSet,
  FreeDay,
  LiftGain,
  PastWorkout,
  PlanDay,
  PlanLift,
  PlanWeek,
} from '../../../src/ui/planner/types';

export const plural = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`;
export const range = (from: string, to: string): string => `${shortDate(from)} to ${shortDate(to)}`;

// --- blocks ---

const GOALS = { hypertrophy: 'Build muscle', strength: 'Strength' } as const;
const BLOCK_STATUS = { done: 'finished', now: 'now', next: 'planned' } as const;

export const goalText = ({ goal }: BlockSummary): string =>
  goal === null ? 'No goal set' : GOALS[goal];
export const blockDates = ({ startsOn, endsOn }: BlockSummary): string => range(startsOn, endsOn);
export const blockLine = (block: BlockSummary): string =>
  `${goalText(block)}. ${blockDates(block)}, ${BLOCK_STATUS[block.status]}`;

// --- weeks ---

const WEEK_TAGS = { normal: null, easy: 'easy week', away: 'off', return: 'lighter' } as const;

export function weekName({ index, kind, startsOn, note }: PlanWeek): string {
  if (kind === 'away') return 'Away';
  // Two return weeks follow each other, and the reason's code is what tells them apart.
  if (kind === 'return') return note?.code === 'week_climb' ? 'Climbing' : 'Way back';
  return index === null ? `Week of ${shortDate(startsOn)}` : `Week ${index}`;
}
export const weekTag = ({ kind }: PlanWeek): string | null => WEEK_TAGS[kind];
export const weekDates = ({ startsOn, endsOn }: PlanWeek): string => range(startsOn, endsOn);

export const daySets = ({ lifts }: PlanDay): number =>
  lifts.reduce((sum, { sets }) => sum + sets, 0);
/** A skipped day asks for nothing, so it is not counted. */
export const weekSets = ({ days }: PlanWeek): number =>
  days.reduce((sum, day) => (day.status === 'skipped' ? sum : sum + daySets(day)), 0);
export const weekLine = (week: PlanWeek): string =>
  week.kind === 'away' ? weekDates(week) : `${weekDates(week)}, ${plural(weekSets(week), 'set')}`;

// --- days ---

const DAY_STATUS: Record<DayStatus, string> = {
  done: 'done',
  today: 'today',
  missed: 'missed',
  skipped: 'skipped',
  planned: 'planned',
};
export const statusWord = (status: DayStatus): string => DAY_STATUS[status];

const isMoved = ({ on, plannedOn }: PlanDay): boolean => plannedOn !== null && plannedOn !== on;

/** The day it is on, and the day it was planned for once the two differ. */
export function whenText(day: PlanDay): string {
  const now = day.on === null ? 'No day yet' : dayDate(day.on);
  return isMoved(day) && day.plannedOn !== null
    ? `${now}, moved from ${dayDate(day.plannedOn)}`
    : now;
}

/** What a day's card cannot show by itself: missed, skipped or moved. */
export function dayNote(day: PlanDay): string | null {
  const moved =
    isMoved(day) && day.plannedOn !== null ? `moved from ${dayDate(day.plannedOn)}` : null;
  const marked =
    day.status === 'missed' || day.status === 'skipped' ? statusWord(day.status) : null;
  const parts = [marked, moved].filter((part) => part !== null);
  if (parts.length === 0) return null;
  const text = parts.join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export const minutesText = ({ minutes, status }: PlanDay): string => {
  if (minutes === null) return 'time not known';
  return status === 'done' ? `${minutes} min` : `about ${minutes} min`;
};

export function dayLine(day: PlanDay, done: PastWorkout | null): string {
  const mark = day.status === 'missed' || day.status === 'skipped' ? `, ${day.status}` : '';
  const sets = plural(done?.sets ?? daySets(day), 'set');
  return `${whenText(day)}${mark}. ${sets}, ${minutesText(day)}`;
}

/** What puts a moved or skipped day back. `null`: there is nothing to undo. */
export function undoText(day: PlanDay): string | null {
  if (day.status === 'done') return null;
  if (day.status === 'skipped') return 'Undo skip';
  return isMoved(day) && day.plannedOn !== null ? `Back to ${dayDate(day.plannedOn)}` : null;
}

// --- why it is planned so ---

/** The one short reason that every lift has. `null`: they differ, or a lift has none. */
export function sharedReason(lifts: readonly PlanLift[]): string | null {
  const lines = lifts.map(({ reason, load }) =>
    reason === null ? null : shortReason(reason, liftedFor(load)),
  );
  const [first = null] = lines;
  return lines.every((line) => line === first) ? first : null;
}

/** True when the week's own sentence already gives this reason. */
export function isWeeksReason(line: string, { note }: PlanWeek): boolean {
  if (note === null) return false;
  // A climbing week has a code of its own, and its lifts have the rule's.
  const code = note.code === 'week_climb' ? 'climb_back' : note.code;
  return shortReason({ ...note, code }) === line;
}

// --- what was lifted ---

/** `8 × 180 to 8 × 194 lb total`: what the loads count is said once when it is the same. */
export function gainText({ first, best }: LiftGain): string {
  if (first === null || best === null) return 'Not done';
  const isOneUnit = first.load !== null && first.load.reads === best.load?.reads;
  const from = isOneUnit ? `${first.reps} × ${first.load.lbs}` : setText(first);
  return `${from} to ${setText(best)}`;
}

const sameLoad = (sets: readonly DoneSet[]): boolean =>
  sets.every(
    ({ load }) => load?.lbs === sets[0]?.load?.lbs && load?.reads === sets[0]?.load?.reads,
  );

/** `You did 10, 10, 9 reps at 135 lb.`, or each set with its own load when they differ. */
export function doneText(sets: readonly DoneSet[] | undefined): string {
  const first = sets?.[0];
  if (sets === undefined || first === undefined) return 'Not done.';
  if (!sameLoad(sets)) return `You did ${sets.map(setText).join(', ')}.`;
  const reps = `You did ${sets.map((set) => set.reps).join(', ')} reps`;
  return first.load === null ? `${reps}. Load not known.` : `${reps} at ${lbsText(first.load)}.`;
}

// --- moving a day ---

/** What the picked day means. Two days in a row on the same muscles is the one thing to warn of. */
export function moveNote(picked: FreeDay | null, freeDays: readonly FreeDay[]): string {
  if (freeDays.length === 0) return 'No free day is left this week.';
  if (picked === null) return 'Tap a free day.';
  return picked.nextTo === null
    ? 'Nothing next to it trains the same muscles.'
    : `${picked.nextTo} is the day next to it and trains some of the same muscles. It still works.`;
}
