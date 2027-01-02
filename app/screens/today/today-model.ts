// What Today works out from its view: which of its four pages to show, and its words. Pure.

import { dayDate, weekdayName } from '../../../src/ui/planner/dates';
import { lbsText, setText } from '../../../src/ui/planner/load-words';
import { MUSCLE_WORDS } from '../../../src/ui/planner/muscle-words';
import type {
  LiftDay,
  PlanDay,
  PlanWeek,
  ReadAs,
  ReadLbs,
  TodayLift,
  TodayNews,
  TodayView,
  TodayWorkout,
} from '../../../src/ui/planner/types';

export const plural = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`;

export type TodayPage =
  | { readonly kind: 'workout'; readonly workout: TodayWorkout }
  | { readonly kind: 'done'; readonly day: PlanDay }
  | { readonly kind: 'rest' }
  | { readonly kind: 'no_plan' };

export function pageOf({ today, workout, week }: TodayView): TodayPage {
  // A page with a workout on it offers to start it, so one that is done has the other page.
  if (workout?.status === 'done') return { kind: 'done', day: workout };
  if (workout !== null) return { kind: 'workout', workout };
  const done = week?.days.find(({ on, status }) => on === today && status === 'done');
  if (done !== undefined) return { kind: 'done', day: done };
  return week === null ? { kind: 'no_plan' } : { kind: 'rest' };
}

export const setsIn = ({ lifts }: Pick<PlanDay, 'lifts'>): number =>
  lifts.reduce((sum, { sets }) => sum + sets, 0);

export function subOf(view: TodayView): string {
  const date = dayDate(view.today);
  const page = pageOf(view);
  switch (page.kind) {
    case 'workout': {
      const { name, minutes } = page.workout;
      const length = minutes === null ? '' : `, about ${minutes} min`;
      return `${date}. ${name}, ${plural(setsIn(page.workout), 'set')}${length}`;
    }
    case 'done':
      return `${date}. ${page.day.name} is done`;
    case 'rest':
      return `${date}. Rest day`;
    case 'no_plan':
      return `${date}. Nothing planned`;
  }
}

/** `Week 2, done`. A week away or on the way back has no number. */
export function weekTitle({ index, kind, days }: PlanWeek): string {
  const unnumbered = kind === 'return' ? 'Your way back' : 'This week';
  const name = index === null ? unnumbered : `Week ${index}`;
  const isDone = days.length > 0 && days.every(({ status }) => status === 'done');
  return isDone ? `${name}, done` : name;
}

/** What a skipped day costs. Nothing when there is no muscle to name. */
export function skipText({ skipCosts }: Extract<TodayNews, { kind: 'missed_day' }>): string {
  const kept = 'Nothing is added to other days.';
  if (skipCosts === null) return kept;
  const { muscle, planned, left } = skipCosts;
  const name = MUSCLE_WORDS[muscle].toLowerCase();
  return `Skip it and the week has ${plural(left, 'set')} for ${name}, not ${planned}. ${kept}`;
}

/** Whether a card already gives the one reason every lift has, so the rows need not repeat it. */
export function isReasonOnCard(news: readonly TodayNews[], lifts: readonly TodayLift[]): boolean {
  const codes = new Set(lifts.map(({ reason }) => reason?.code));
  const [only] = codes;
  if (codes.size !== 1 || only === undefined) return false;
  return news.some((one) => 'reasons' in one && one.reasons.some(({ code }) => code === only));
}

/** What a tap on a day's change says it did. */
export function changedText({ name, status, on }: PlanDay): string {
  if (status === 'skipped') return `${name} is skipped.`;
  return on === null ? `${name} is moved.` : `${name} is now on ${weekdayName(on)}.`;
}

export function shortText({ plannedSets, shortDrops, shortReason, ...day }: TodayWorkout): string {
  const names = shortDrops.map(({ name }) => name).join(', ');
  const why = shortReason === null ? '' : ` ${shortReason.text}`;
  return `${plural(plannedSets, 'set')} becomes ${setsIn(day)}. Left out: ${names}.${why}`;
}

const loadWords = (load: ReadLbs | null): string =>
  load === null ? 'load not recorded' : lbsText(load);

/** `10, 10, 10 reps at 135 lb`. Sets at different loads are each written out. */
export function liftDayText({ sets }: LiftDay): string {
  const loads = new Set(sets.map(({ load }) => loadWords(load)));
  const [only] = loads;
  if (loads.size !== 1 || only === undefined) return sets.map(setText).join('; ');
  const reps = sets.map((set) => set.reps).join(', ');
  return sets[0]?.load == null ? `${reps} reps, ${only}` : `${reps} reps at ${only}`;
}

/**
 * What a load typed for this lift would count. `null`: nothing says, so no number can be set. The
 * plan's own load says first, then the last one lifted, then the kind of weight.
 */
export function readAsOf({ load, last, lift }: TodayLift): ReadAs | null {
  const said = 'reads' in load ? load : last?.top?.load;
  if (said != null) return { scale: said.scale, reads: said.reads } as ReadAs;
  if (lift.freeWeight === null) return null;
  const reads = lift.freeWeight === 'dumbbell' ? 'each_dumbbell' : 'whole_weight';
  return { scale: 'free_weight', reads };
}

/** The number a stepper starts from. `null`: there is none, and it says so. */
export const startLbs = ({ load }: TodayLift): number | null => ('reads' in load ? load.lbs : null);

/** The loads a chart can put on one line: the days that count as the newest one does, no easy weeks. */
export function trendOf(recent: readonly LiftDay[]) {
  const loaded = recent.flatMap(({ on, top, isEasy }) =>
    isEasy || top === null || top.load === null ? [] : [{ on, load: top.load }],
  );
  const reads = loaded.at(-1)?.load.reads ?? null;
  const points = loaded.filter(({ load }) => load.reads === reads);
  return { points: points.map(({ on, load }) => ({ on, lbs: load.lbs })), reads };
}
