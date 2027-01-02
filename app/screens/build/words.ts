// What Build a block says. Plain data in, words out.

import type { BlockGoal, FreeWeight, Gear, Movement } from '../../../src/coaching/types';
import { shortDate } from '../../../src/ui/planner/dates';
import { loadText, unitText } from '../../../src/ui/planner/load-words';
import type {
  BuildView,
  DraftLiftView,
  DraftView,
  MuscleArea,
  PlanLoad,
  ReadLbs,
} from '../../../src/ui/planner/types';

export interface Option<T> {
  readonly value: T;
  readonly label: string;
  readonly spoken?: string;
}

const optionsOf = <T extends string>(labels: Readonly<Record<T, string>>): Option<T>[] =>
  (Object.keys(labels) as T[]).map((value) => ({ value, label: labels[value] }));

export const GOALS = optionsOf<BlockGoal>({
  hypertrophy: 'Build muscle',
  strength: 'Lift heavier',
});
export const AREAS = optionsOf<MuscleArea>({
  chest: 'Chest',
  back: 'Back',
  legs: 'Legs',
  shoulders: 'Shoulders',
  arms: 'Arms',
  // "Back" alone is also what the button to the page before is called.
}).map((area) => ({ ...area, spoken: `${area.label} first` }));
export const FREE_WEIGHTS = optionsOf<FreeWeight>({
  dumbbell: 'Dumbbells',
  barbell: 'Barbell',
  safety_squat_bar: 'Safety squat bar',
  machine: 'Machines',
});
export const MOVEMENTS = optionsOf<Movement>({
  press_overhead: 'Press overhead',
  press_flat: 'Press flat',
  pull_overhead: 'Pull down',
  row: 'Row',
  squat: 'Squat',
  hinge: 'Hinge',
  elbow_bend: 'Bend the elbow',
  elbow_straighten: 'Straighten the elbow',
  raise_side: 'Raise to the side',
  trunk_twist: 'Twist',
  trunk_bend: 'Bend the trunk',
  arms_across: 'Arms across the chest',
  raise_front: 'Raise to the front',
  pull_apart: 'Pull apart',
  sweep_down: 'Sweep down with straight arms',
  kick_back: 'Kick back',
  hip_side: 'Leg out or in',
  knee_bend: 'Bend the knee',
  knee_straighten: 'Straighten the knee',
  calf_raise: 'Calf raise',
  wrist_bend: 'Bend the wrist',
});

export type Units = '0' | '1' | '2' | '2-bar';
export const UNITS = optionsOf<Units>({
  '1': 'One unit',
  '2': 'Two units',
  '2-bar': 'Two units and a bar',
  '0': 'No units',
});

export const unitsOf = ({ units, bar }: Gear): Units =>
  units === 2 ? (bar ? '2-bar' : '2') : units === 1 ? '1' : '0';

export function gearOf(units: Units, freeWeights: readonly FreeWeight[]): Gear {
  if (units === '2' || units === '2-bar') return { units: 2, bar: units === '2-bar', freeWeights };
  return { units: units === '1' ? 1 : 0, bar: false, freeWeights };
}

/** The usual picks, and the one in the answers when it is not among them. */
export const numbersWith = (usual: readonly number[], current: number): number[] =>
  [...new Set([...usual, current])].sort((a, b) => a - b);

export const dateRange = ({ startsOn, endsOn }: Pick<DraftView, 'startsOn' | 'endsOn'>): string =>
  `${shortDate(startsOn)} to ${shortDate(endsOn)}`;

// --- what the lifter has to clip on ---

export const SAY_ATTACHMENTS = 'Say what you can clip on.';

/** True when nothing asked about has an answer, so nearly every lift would say what it needs. */
export const isNothingSaid = ({ attachments, answers }: BuildView): boolean =>
  attachments.every((one) => answers.attachments[one] === undefined);

export const hasNeeds = ({ weeks }: DraftView): boolean =>
  weeks.some(({ days }) =>
    days.some(({ lifts }) => lifts.some(({ unconfirmed }) => unconfirmed.length > 0)),
  );

/** For when one line above the weeks asks for all of them. */
export const withoutNeeds = (draft: DraftView): DraftView => ({
  ...draft,
  weeks: draft.weeks.map((week) => ({
    ...week,
    days: week.days.map((day) => ({
      ...day,
      lifts: day.lifts.map((lift) => ({ ...lift, unconfirmed: [] })),
    })),
  })),
});

// --- loads ---

export const FIND_IT = "You'll find the weight in your first session.";

/** The load itself when it has a number that says what it counts. */
export const numberIn = (load: PlanLoad): ReadLbs | null => ('reads' in load ? load : null);

type Dose = Pick<DraftLiftView, 'sets' | 'repsLow' | 'repsHigh'>;

export function doseWords({ sets, repsLow, repsHigh }: Dose): string {
  const low = repsLow ?? repsHigh;
  const high = repsHigh ?? repsLow;
  if (low === null || high === null) return `${sets} ${sets === 1 ? 'set' : 'sets'}, reps not set`;
  return `${sets} × ${low === high ? low : `${low}–${high}`}`;
}

/** `2 × 5–8, about 190 lb total`. */
export const liftWords = (lift: DraftLiftView): string =>
  `${doseWords(lift)}, ${loadText(lift.load)}`;

// --- one lift through the block ---

export interface LiftInWeek {
  readonly week: number;
  readonly isEasy: boolean;
  readonly lift: DraftLiftView;
}

/** The place a lift has in every week: the days and lifts come in the same order in each. */
export interface Spot {
  readonly day: number;
  readonly index: number;
}

export const throughWeeks = ({ weeks }: DraftView, { day, index }: Spot): LiftInWeek[] =>
  weeks.flatMap(({ index: week, isEasy, days }) => {
    const lift = days[day]?.lifts[index];
    return lift === undefined ? [] : [{ week, isEasy, lift }];
  });

/** `Then about 137, 140, 143, and about 70 lb total in the easy week.` `null`: no numbers to come. */
export function laterWords(through: readonly LiftInWeek[]): string | null {
  const numbered = through.slice(1).flatMap(({ isEasy, lift }) => {
    const load = numberIn(lift.load);
    return load === null ? [] : [{ isEasy, load }];
  });
  const hard = numbered.filter(({ isEasy }) => !isEasy).map(({ load }) => load);
  const easy = numbered.find(({ isEasy }) => isEasy)?.load;
  const parts = [
    hard[0] && `about ${hard.map(({ lbs }) => lbs).join(', ')} ${unitText(hard[0])}`,
    easy && `about ${easy.lbs} ${unitText(easy)} in the easy week`,
  ].filter((part) => part !== undefined);
  return parts.length === 0 ? null : `Then ${parts.join(', and ')}.`;
}
